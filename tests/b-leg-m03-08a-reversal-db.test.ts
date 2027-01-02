import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
// B-LEG-M03-08a — ESTORNO da quitação de balcão no PostgreSQL real, pela ROTA e sob papel NOSUPERUSER NOBYPASSRLS.
//   T-01 dinheiro e título voltam juntos · T-02 reabre exatamente as cobranças do ato e trava a saída · T-03 falha no
//   meio não grava nada · T-04 repetição e disputa dão um estorno só (estorno × estorno, × saída, × nova quitação) ·
//   T-05 outra organização e outro pátio recebem 404 · T-07 cada recusa tem seu motivo e não grava · T-08 quitar de
//   novo funciona e o banco não aceita dois atos vigentes para a mesma cobrança.
//   Emenda 1 — o estorno lança os dias devidos que faltavam, com o motor da varredura, na mesma transação.
// T-06 (quem pode) está na suíte de memória, papel a papel; aqui, com token de sessão e a permissão lida do banco. T-11 (pátio e caixa do contra-lançamento) nasce com o caixa do dia (#1081).
// Corrida é barreira observada em pg_stat_activity, nunca relógio. Tudo o que o teste usa, ele semeia: passa em banco só
// migrado, sem seed.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";

import { attachReleaseDocument } from "./helpers/release-approval-document.js";
import { abrirCaixa } from "./helpers/financeiro-montagem.js";
import { closeServer, createEphemeralRole, getBaseUrl, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import {
  assertApplicationNamePropagated,
  buildApplicationName,
  captureSettled,
  countBlockedStatements,
  expectRejected,
  waitForOwnBlockedStatement,
  withApplicationName,
} from "./helpers/pg-barrier.js";
import { recipientForStart } from "./helpers/release-recipient-start.js";

const connectionString = process.env.DATABASE_URL;
const applicationName = buildApplicationName("m0308a-reversal");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const REASON = "Quitação lançada no veículo errado";
const PERMISSIONS = [
  "charging:create",
  "charging:read",
  "charging:settle",
  "charging:reverse_settlement",
  "impound:read",
  "screen:impound_charges",
  "screen:impound_settlement",
  "screen:financial_receipt_detail",
].join(",");

type Json = Record<string, any>;
type Actor = { readonly tenantId: string; readonly userId: string };
type Reply = { readonly status: number; readonly body: Json };

if (!connectionString) {
  test("estorno da quitação sob PostgreSQL exige DATABASE_URL", { skip: "Defina DATABASE_URL para executar a suíte -db." });
} else {
  const connection = withApplicationName(connectionString, applicationName);
  let admin: any;
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let baseUrl = "";
  let release: any;
  let hooks: any;
  const services: { charge?: any; impound?: any } = {};
  let deriveCompetencia: (at: Date) => string;
  const tenants: string[] = [];

  before(async () => {
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET ??= "dev-only-change-me";
    process.env.JWT_EXPIRES_IN ??= "15m";
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connection);
    role = await createEphemeralRole(admin, connection);
    await assertApplicationNamePropagated(role.client as never, applicationName);
    const [posture] = (await role.client.$queryRawUnsafe(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`)) as Array<Json>;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });
    (globalThis as { prisma?: unknown }).prisma = role.client;
    const [envModule, { createApp }, { MemoryCoreSaasAdapter }, { CoreSaasRegistry }, { InMemoryCoreSaasStore }, releaseModule, time] = await Promise.all([
      import("../src/config/env.js"),
      import("../src/app.js"),
      import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
      import("../src/modules/core-saas/services/core-saas.service.js"),
      import("../src/modules/core-saas/store/core-saas.store.js"),
      import("../src/modules/release/release.service.js"),
      import("../src/config/business-time.js"),
    ]);
    (envModule.env as unknown as { CORE_SAAS_PERSISTENCE: string }).CORE_SAAS_PERSISTENCE = "prisma";
    deriveCompetencia = time.deriveCompetencia;
    release = await releaseModule.createDefaultReleaseService();
    services.charge = await (await import("../src/modules/charging/charge.service.js")).createDefaultChargeService();
    services.impound = await (await import("../src/modules/impound/impound.service.js")).createDefaultImpoundService();
    hooks = await import("../src/modules/charging/charge.process-access.js");
    server = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore()))).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  });

  after(async () => {
    hooks?.setChargeScopeHooksForTests({});
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    try {
      const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
      await drainCloudUsageBestEffortForTests();
    } catch {
      // opcional para esta suíte
    }
    await role?.drop();
    for (const tenantId of tenants) await purge(tenantId);
    await admin?.$disconnect();
    delete (globalThis as { prisma?: unknown }).prisma;
  });

  // ── arnês ────────────────────────────────────────────────────────────────────────────────────────────────────────

  /** O Financeiro da organização: papel administrador inteiro (sem o recorte de chaves dos atos do pátio). */
  const finance = (actor: Actor, method: string, route: string, body?: unknown) => call(actor, method, route, body, true);

  async function call(actor: Actor, method: string, route: string, body?: unknown, fullRole = false): Promise<Reply> {
    const response = await fetch(baseUrl + route, {
      method,
      headers: {
        "content-type": "application/json",
        "x-tenant-id": actor.tenantId,
        "x-user-id": actor.userId,
        "x-role": "tenant_admin",
        ...(fullRole ? {} : { "x-permissions": PERMISSIONS }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? (JSON.parse(text) as Json) : {} };
  }

  const said = (reply: Reply): string => `${reply.status} ${reply.body.error?.reason ?? (reply.body.data?.replayed ? "replayed" : "ok")}`;
  const rows = (sql: string, ...params: unknown[]): Promise<Json[]> => admin.$queryRawUnsafe(sql, ...params);
  const exec = (sql: string, ...params: unknown[]): Promise<number> => admin.$executeRawUnsafe(sql, ...params);
  const one = async (sql: string, ...params: unknown[]): Promise<string> => (await rows(sql, ...params))[0]!.id as string;

  async function seedWorld(tag: string) {
    const slug = `m0308a-${tag}-${randomUUID().slice(0, 8)}`;
    const tenantId = await one(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, slug);
    tenants.push(tenantId);
    const branch = await one(`INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, 'Filial', 'F1') RETURNING id`, tenantId);
    const yard = (name: string) =>
      one(`INSERT INTO yards (tenant_id, branch_id, name, address) VALUES ($1::uuid, $2::uuid, $3, 'Rua 1') RETURNING id`, tenantId, branch, name);
    const yardX = await yard("Pátio X");
    const yardY = await yard("Pátio Y");
    const user = async (name: string, yardId?: string): Promise<Actor> => {
      const userId = await one(
        `INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, $2, $3, 'active') RETURNING id`,
        tenantId, name, `${slug}-${randomUUID().slice(0, 6)}@example.invalid`,
      );
      await exec(
        `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by) VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $2::uuid, $2::uuid)`,
        tenantId, userId, yardId ? "YARD" : "ORGANIZATION", yardId ?? null,
      );
      return { tenantId, userId };
    };
    const profile = await one(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap)
       VALUES ($1::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id`,
      tenantId,
    );
    const account = await one(
      `INSERT INTO financial_accounts (tenant_id, name, kind, currency, opening_balance, status, is_active)
       VALUES ($1::uuid, 'Caixa', 'cash', 'BRL', 0, 'active', true) RETURNING id`,
      tenantId,
    );
    await exec(`UPDATE yards SET financial_account_id = $1::uuid WHERE tenant_id = $2::uuid`, account, tenantId);
    await abrirCaixa(admin, tenantId, account); // B-J4: receber em dinheiro no balcão exige caixa
    return {
      tenantId, yardX, yardY, profile, account,
      org: await user("Organização"), org2: await user("Outro da organização"),
      ax: await user("Do pátio X", yardX), ay: await user("Do pátio Y", yardY),
    };
  }
  type World = Awaited<ReturnType<typeof seedWorld>>;

  async function newProcess(w: World, enteredAt = new Date(Date.now() - HOUR), yardId = w.yardX): Promise<string> {
    const hash = "a".repeat(64);
    const id = await one(
      `INSERT INTO impound_processes (owner_name, vehicle_plate, vehicle_model, vehicle_color, tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, custody_seq_head, custody_hash_head)
       VALUES ('Pessoa proprietária', 'ABC1D23', 'Modelo sintético', 'Prata', $1::uuid, $2::uuid, $3::uuid, 'Autoridade', true, 'Placa adulterada', 'ACTIVE_CUSTODY', $4, 1, $5) RETURNING id`,
      w.tenantId, w.profile, yardId, enteredAt, hash,
    );
    await exec(
      `INSERT INTO custody_events (tenant_id, process_id, seq, type, payload, occurred_at, prev_hash, hash)
       VALUES ($1::uuid, $2::uuid, 1, 'STATUS_CHANGE', '{"from":null,"to":"IN_REMOVAL"}'::jsonb, now(), $3, $4)`,
      w.tenantId, id, "b".repeat(64), hash,
    );
    return id;
  }

  async function addCharge(w: World, processId: string, amount: string): Promise<string> {
    const reply = await call(w.org, "POST", `/impound-processes/${processId}/charges`, { kind: "ADDITIONAL", quantity: "1", unit_amount: amount });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    return reply.body.data.id as string;
  }

  async function addDailies(w: World, processId: string, from: number, to: number): Promise<void> {
    for (let seq = from; seq <= to; seq += 1) {
      await exec(
        `INSERT INTO process_charges (tenant_id, process_id, kind, period_seq, ref_date, quantity, unit_amount, total_amount)
         VALUES ($1::uuid, $2::uuid, 'DAILY', $3::int, CURRENT_DATE - 30 + $3::int, 1, 50.00, 50.00)`,
        w.tenantId, processId, seq,
      );
    }
  }

  const settleBody = (w: World, amount: string, extra: Json = {}): Json => ({
    account_id: w.account, payment_method: "cash", amount, client_action_id: randomUUID(), ...extra,
  });
  const settle = (w: World, processId: string, body: Json, actor: Actor = w.org) =>
    call(actor, "POST", `/impound-processes/${processId}/charges/settle`, body);

  async function pay(w: World, processId: string, amount: string, extra: Json = {}): Promise<{ id: string; titleId: string; entryId: string; paidAt: string; body: Json; chargeIds: string[] }> {
    const body = settleBody(w, amount, extra);
    const reply = await settle(w, processId, body);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return { ...reply.body.data.settlement, body, chargeIds: reply.body.data.chargeIds };
  }

  const reverseBody = (reason = REASON): Json => ({ client_action_id: randomUUID(), reason });
  const undo = (actor: Actor, processId: string, settlementId: string, body: Json = reverseBody()) =>
    call(actor, "POST", `/impound-processes/${processId}/settlement-receipt/${settlementId}/reverse`, body);

  /** O retrato das tabelas que o ato alcança, linha a linha: uma recusa ou uma falha não pode mudar um byte. */
  async function picture(tenantId: string): Promise<Json> {
    const result: Json = {};
    for (const table of [
      "process_charges", "impound_manual_settlements", "impound_manual_settlement_lines", "impound_settlement_reversals",
      "financial_titles", "financial_title_changes", "financial_entries", "custody_events", "impound_processes",
      "impound_releases", "release_requirement_checks",
    ]) {
      const [row] = await rows(`SELECT COALESCE(json_agg(to_jsonb(t) ORDER BY t.id), '[]'::json)::text AS all FROM ${table} t WHERE t.tenant_id = $1::uuid`, tenantId);
      result[table] = row!.all;
    }
    return result;
  }

  async function money(w: World, processId: string): Promise<Json> {
    const [row] = await rows(
      `SELECT
         (SELECT COALESCE(SUM(CASE WHEN direction = 'in' THEN amount ELSE -amount END), 0)::text FROM financial_entries WHERE tenant_id = $1::uuid AND account_id = $3::uuid AND deleted_at IS NULL) AS cash,
         (SELECT COALESCE(SUM(total_amount), 0)::text FROM process_charges WHERE tenant_id = $1::uuid AND process_id = $2::uuid AND settled_at IS NULL) AS due,
         (SELECT count(*)::int FROM financial_titles WHERE tenant_id = $1::uuid AND deleted_at IS NULL AND status IN ('open','partially_paid')) AS "openTitles",
         (SELECT count(*)::int FROM impound_settlement_reversals WHERE tenant_id = $1::uuid) AS reversals`,
      w.tenantId, processId, w.account,
    );
    return row!;
  }

  /** Segura o processo em modo compartilhado: as leituras passam, os atos param no FOR UPDATE até `release`. */
  async function holdProcess(w: World, processId: string): Promise<{ release: () => Promise<void> }> {
    let free!: () => void;
    let ready!: () => void;
    const freed = new Promise<void>((resolve) => { free = resolve; });
    const holding = new Promise<void>((resolve) => { ready = resolve; });
    const tx = captureSettled(
      admin.$transaction(
        async (inner: any) => {
          await inner.$queryRawUnsafe(`SELECT id FROM impound_processes WHERE tenant_id = $1::uuid AND id = $2::uuid FOR SHARE`, w.tenantId, processId);
          ready();
          await freed;
        },
        { timeout: 60_000, maxWait: 10_000 },
      ),
    );
    await holding;
    return {
      release: async () => {
        free();
        assert.equal((await tx).status, "fulfilled");
      },
    };
  }

  /** Segura o lançamento em modo compartilhado: pátio e Financeiro param no FOR UPDATE dele, na ordem em que chegam. */
  const holdEntry = (entryId: string) => holdRow("financial_entries", entryId);

  async function holdRow(table: "financial_entries" | "financial_titles" | "impound_releases", id: string): Promise<() => Promise<void>> {
    let free!: () => void;
    let ready!: () => void;
    const freed = new Promise<void>((resolve) => { free = resolve; });
    const holding = new Promise<void>((resolve) => { ready = resolve; });
    const tx = captureSettled(
      admin.$transaction(
        async (inner: any) => {
          await inner.$queryRawUnsafe(`SELECT id FROM ${table} WHERE id = $1::uuid FOR SHARE`, id);
          ready();
          await freed;
        },
        { timeout: 60_000, maxWait: 10_000 },
      ),
    );
    await holding;
    return async () => {
      free();
      assert.equal((await tx).status, "fulfilled");
    };
  }

  /** Espera os atos parados na trava do título ou do lançamento OU já respondidos (o que recusa antes não chega à trava). */
  async function untilParkedOrDone(acts: readonly Promise<unknown>[], label: string): Promise<void> {
    let done = 0;
    for (const act of acts) void act.then(() => { done += 1; });
    const deadline = Date.now() + 15_000;
    while (done + (await countBlockedStatements(admin, { applicationName, fragment: "financial_" })) < acts.length) {
      assert.ok(Date.now() < deadline, `${label}: ${acts.length} atos parados ou respondidos`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  async function untilBlocked(count: number, label: string, fragment = "impound_processes"): Promise<void> {
    await waitForOwnBlockedStatement(admin, { applicationName, fragment, label });
    const deadline = Date.now() + 15_000;
    while ((await countBlockedStatements(admin, { applicationName, fragment })) < count) {
      assert.ok(Date.now() < deadline, `${label}: ${count} atos parados na trava do processo`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  test("T-A-DB-03: falha depois das escritas responde erro e não deixa quitação nem linha em Recebidos", async () => {
    const w = await seedWorld("m0405-falha");
    const p = await newProcess(w);
    await addCharge(w, p, "123.45");
    const before = await picture(w.tenantId);
    const receivedBefore = await finance(w.org, "GET", "/financial-settlements?view=received");
    assert.equal(receivedBefore.status, 200);
    const name = `m0405_fail_${randomUUID().replaceAll("-", "")}`;
    await exec(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN IF NEW.tenant_id = '${w.tenantId}'::uuid THEN RAISE EXCEPTION 'falha sintética'; END IF; RETURN NEW; END; $fn$`);
    try {
      await exec(`CREATE TRIGGER ${name} BEFORE INSERT ON impound_manual_settlements FOR EACH ROW EXECUTE FUNCTION ${name}()`);
      const response = await settle(w, p, settleBody(w, "123.45"));
      assert.ok(response.status >= 400, `a gravação falhou: ${response.status}`);
      assert.deepEqual(await picture(w.tenantId), before);
      const receivedAfter = await finance(w.org, "GET", "/financial-settlements?view=received");
      assert.equal(receivedAfter.status, 200);
      assert.deepEqual(receivedAfter.body, receivedBefore.body);
    } finally {
      await exec(`DROP TRIGGER IF EXISTS ${name} ON impound_manual_settlements`);
      await exec(`DROP FUNCTION IF EXISTS ${name}()`);
    }
  });

  test("T-A-DB-06: período fechado recusa pela rota e nada muda no banco nem em Recebidos", async () => {
    const w = await seedWorld("m0405-periodo");
    const p = await newProcess(w);
    await addCharge(w, p, "123.45");
    await closeMonth(w, deriveCompetencia(new Date()));
    const before = await picture(w.tenantId);
    const receivedBefore = await finance(w.org, "GET", "/financial-settlements?view=received");
    assert.equal(receivedBefore.status, 200);
    const response = await settle(w, p, settleBody(w, "123.45"));
    assert.equal(said(response), "422 period_closed");
    assert.deepEqual(await picture(w.tenantId), before);
    const receivedAfter = await finance(w.org, "GET", "/financial-settlements?view=received");
    assert.equal(receivedAfter.status, 200);
    assert.deepEqual(receivedAfter.body, receivedBefore.body);
  });
  test("T-A-DB-04: POST, GET detalhado e recebimento de outra organização ficam 404/invisíveis", async () => {
    const a = await seedWorld("m0405-a");
    const b = await seedWorld("m0405-b");
    const p = await newProcess(a);
    await addCharge(a, p, "123.45");
    const act = await pay(a, p, "123.45");
    const beforeA = await picture(a.tenantId);
    const beforeB = await picture(b.tenantId);
    const otherPost = await settle(b, p, settleBody(b, "123.45"));
    assert.equal(otherPost.status, 404);
    const otherReceipt = await call(b.org, "GET", `/impound-processes/${p}/settlement-receipt/${act.id}`);
    assert.equal(otherReceipt.status, 404);
    const receivedA = await finance(a.org, "GET", "/financial-settlements?view=received");
    const receivedB = await finance(b.org, "GET", "/financial-settlements?view=received");
    assert.equal(receivedA.status, 200);
    assert.equal(receivedB.status, 200);
    assert.ok(receivedA.body.items.some((item: Json) => item.entryId === act.entryId));
    assert.equal(receivedB.body.items.some((item: Json) => item.entryId === act.entryId), false);
    assert.equal(receivedB.body.aggregate.count, 0);
    assert.deepEqual(await picture(a.tenantId), beforeA);
    assert.deepEqual(await picture(b.tenantId), beforeB);
  });
  test("ponte HTTP: recibo aparece uma vez em Recebidos e desaparece no estorno", async () => {
    const w = await seedWorld("m0405-http");
    const p = await newProcess(w);
    await addCharge(w, p, "123.45");
    const act = await pay(w, p, "123.45");
    const received = await finance(w.org, "GET", "/financial-settlements?view=received");
    assert.equal(received.status, 200);
    assert.deepEqual(received.body.aggregate, { count: 1, amountCents: 12345 });
    assert.equal(received.body.items.length, 1);
    const item = received.body.items[0];
    assert.deepEqual([item.entryId, item.titleId, item.accountId, item.amountCents, item.paymentMethod, item.occurredAt],
      [act.entryId, act.titleId, w.account, 12345, "cash", act.paidAt]);
    assert.equal((await undo(w.org, p, act.id)).status, 201);
    const after = await finance(w.org, "GET", "/financial-settlements?view=received");
    assert.equal(after.status, 200);
    assert.deepEqual(after.body.aggregate, { count: 0, amountCents: 0 });
    assert.deepEqual(after.body.items, []);
  });
  // ── T-01 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  test("estorno: dinheiro e titulo voltam juntos", async () => {
    const w = await seedWorld("t01");
    const p = await newProcess(w);
    await addCharge(w, p, "100.01");
    await addCharge(w, p, "49.98");
    const before = await money(w, p);
    assert.deepEqual([before.cash, before.due], ["0", "149.99"]);
    const act = await pay(w, p, "149.99");
    assert.equal((await money(w, p)).cash, "149.99");

    const reply = await undo(w.org, p, act.id);
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    assert.deepEqual(
      { settlementId: reply.body.data.settlementId, amount: reply.body.data.amount, currency: reply.body.data.currency, reopened: reply.body.data.reopenedChargeCount, replayed: reply.body.data.replayed },
      { settlementId: act.id, amount: "149.99", currency: "BRL", reopened: 2, replayed: false },
    );
    const after = await money(w, p);
    assert.equal(Number(after.cash), 0, "o saldo da conta volta ao de antes");
    assert.equal(after.due, "149.99", "o devido volta ao de antes, centavo a centavo");
    assert.equal(after.openTitles, 0, "nada em aberto sobra no Financeiro");
    const [title] = await rows(`SELECT status, paid_amount::text AS paid, amount::text FROM financial_titles WHERE id = $1::uuid`, act.titleId);
    assert.deepEqual([title!.status, Number(title!.paid), title!.amount], ["cancelled", 0, "149.99"]);
    const history = await rows(`SELECT kind, changes, actor_user_id FROM financial_title_changes WHERE title_id = $1::uuid AND kind = 'status_changed'`, act.titleId);
    assert.deepEqual(history, [{ kind: "status_changed", changes: { status: { from: "open", to: "cancelled" } }, actor_user_id: w.org.userId }]);
    const counters = await rows(`SELECT direction, amount::text, title_id, account_id FROM financial_entries WHERE reversal_of = $1::uuid`, act.entryId);
    assert.deepEqual(counters, [{ direction: "out", amount: "149.99", title_id: null, account_id: w.account }]);
    const stamps = await rows(`SELECT id, yard_id FROM financial_entries WHERE tenant_id = $1::uuid AND (id = $2::uuid OR reversal_of = $2::uuid) ORDER BY direction`, w.tenantId, act.entryId);
    assert.equal(stamps.length, 2);
    assert.ok(stamps.every((entry) => entry.yard_id === w.yardX), "recebimento e contrapartida preservam o pátio");

    const read = await call(w.org, "GET", `/impound-processes/${p}/settlement-receipt/${act.id}`);
    assert.equal(read.status, 200);
    assert.equal(read.body.data.reversal.reason, REASON);
    assert.deepEqual(Object.keys(read.body.data.reversal).sort(), ["reason", "reversedAt", "reversedByName"]);
    const list = await call(w.org, "GET", `/impound-processes/${p}/settlement-receipts`);
    assert.equal(list.body.data[0].reversedAt, read.body.data.reversal.reversedAt, "a lista marca o recibo estornado");
    const audit = await rows(`SELECT metadata FROM audit_logs WHERE tenant_id = $1::uuid AND action = 'charging.settlement_reversed'`, w.tenantId);
    assert.equal(audit.length, 1);
    assert.equal(JSON.stringify(audit).includes(REASON), false, "o motivo não vai para a auditoria");
  });

  // ── T-02 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  test("estorno: reabre exatamente as cobrancas do ato", async () => {
    const w = await seedWorld("t02");
    const p = await newProcess(w);
    const first = await addCharge(w, p, "150.00");
    const second = await addCharge(w, p, "40.00");
    const one150 = await pay(w, p, "150.00", { charge_ids: [first] });
    await pay(w, p, "40.00", { charge_ids: [second] });
    assert.equal((await undo(w.org, p, one150.id)).status, 201);
    const state = await rows(`SELECT id, settled_at IS NOT NULL AS paid FROM process_charges WHERE process_id = $1::uuid`, p);
    assert.deepEqual(Object.fromEntries(state.map((row) => [row.id, row.paid])), { [first]: false, [second]: true });

    // Diária além do teto: a quitação total a zera e marca; o estorno reabre também ela.
    const enteredAt = new Date(Date.now() - 2.5 * DAY);
    const q = await newProcess(w, enteredAt);
    await addDailies(w, q, 1, 4);
    const daily = await pay(w, q, "100.00"); // 2 devidas em 2,5 dias; a 3ª e a 4ª estão além
    assert.equal(daily.chargeIds.length, 4);
    const undone = await undo(w.org, q, daily.id);
    assert.equal(undone.status, 201, JSON.stringify(undone.body));
    assert.equal(undone.body.data.reopenedChargeCount, 4);
    const [open] = await rows(`SELECT count(*)::int AS n FROM process_charges WHERE process_id = $1::uuid AND kind = 'DAILY' AND settled_at IS NULL`, q);
    assert.equal(open!.n, 4);

    // Liberação em andamento: a quitação volta a pendente, a autorização não muda e a saída é recusada.
    const r = await readyToLeave(w);
    const [before] = await rows(`SELECT authority_approved_at, status FROM impound_releases WHERE process_id = $1::uuid`, r.processId);
    assert.equal((await undo(w.org, r.processId, r.act.id)).status, 201);
    const [check] = await rows(`SELECT c.satisfied, c.checked_at, c.checked_by, c.note FROM release_requirement_checks c JOIN impound_releases i ON i.id = c.release_id WHERE i.process_id = $1::uuid AND c.code = 'DEBTS_SETTLED'`, r.processId);
    assert.deepEqual(check, { satisfied: false, checked_at: null, checked_by: null, note: "Pago no balcão" });
    const [after] = await rows(`SELECT authority_approved_at, status FROM impound_releases WHERE process_id = $1::uuid`, r.processId);
    assert.deepEqual(after, before, "a autorização da autoridade não muda");
    await assert.rejects(() => release.consume(releaseActor(w), r.processId), (error: any) => /^release_(debts_unsettled|requirement_unmet)$/.test(error?.reason));

    // Carimbo que não é o do ato: nada é reaberto e nada muda.
    const t = await newProcess(w);
    await addCharge(w, t, "70.00");
    const other = await pay(w, t, "70.00");
    await exec(`UPDATE process_charges SET settled_at = settled_at - interval '1 minute' WHERE process_id = $1::uuid`, t);
    const untouched = await picture(w.tenantId);
    assert.equal(said(await undo(w.org, t, other.id)), "409 settlement_state_changed");
    assert.deepEqual(await picture(w.tenantId), untouched);
  });

  const releaseActor = (w: World) => ({
    ...w.org,
    roles: ["manager"],
    permissions: ["impound:read", "impound:transition", "release:process", "release:approve", "charging:read", "charging:create", "charging:settle"],
  });

  /** Processo com liberação aprovada, quitado e com o requisito de quitação marcado: pronto para sair. */
  async function readyToLeave(w: World): Promise<{ processId: string; act: Awaited<ReturnType<typeof pay>> }> {
    const processId = await newProcess(w);
    await addCharge(w, processId, "150.00");
    await release.start(releaseActor(w), processId, { ...recipientForStart, recipient_name: "Quem Retira" });
    await release.approve(releaseActor(w), processId, { authority_reference: "AUT", ...(await attachReleaseDocument(w, processId, admin)) });
    await release.setRecipient(releaseActor(w), processId, { recipient_phone: "11987654321", recipient_street: "Rua Um" });
    const act = await pay(w, processId, "150.00");
    await exec(
      `INSERT INTO release_requirement_checks (tenant_id, release_id, code, label, required, satisfied, note, checked_by, checked_at, updated_at)
       SELECT tenant_id, id, 'DEBTS_SETTLED', 'Quitação', true, true, 'Pago no balcão', $2::uuid, now(), now() FROM impound_releases WHERE process_id = $1::uuid
       ON CONFLICT (tenant_id, release_id, code) DO UPDATE SET satisfied = true, note = 'Pago no balcão', checked_by = $2::uuid, checked_at = now()`,
      processId, w.org.userId,
    );
    return { processId, act };
  }

  // ── T-03 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  test("estorno: falha no meio nao grava nada", async () => {
    const w = await seedWorld("t03");
    const p = await newProcess(w);
    await addCharge(w, p, "150.00");
    const act = await pay(w, p, "150.00");
    const before = await picture(w.tenantId);
    // Gatilho descartável, só para a organização deste teste: a ÚLTIMA escrita do ato falha.
    const name = `m0308a_fail_${randomUUID().slice(0, 8).replace(/-/g, "")}`;
    await exec(
      `CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN IF NEW.tenant_id = '${w.tenantId}'::uuid THEN RAISE EXCEPTION 'falha provocada'; END IF; RETURN NEW; END; $fn$`,
    );
    try {
      await exec(`CREATE TRIGGER ${name} BEFORE INSERT ON impound_settlement_reversals FOR EACH ROW EXECUTE FUNCTION ${name}()`);
      const reply = await undo(w.org, p, act.id);
      assert.ok(reply.status >= 400, `a falha do banco não vira sucesso: ${reply.status} ${JSON.stringify(reply.body)}`);
      assert.deepEqual(await picture(w.tenantId), before, "caixa, título, cobranças, trilha e recibo voltam ao que eram");
    } finally {
      await exec(`DROP TRIGGER IF EXISTS ${name} ON impound_settlement_reversals`);
      await exec(`DROP FUNCTION IF EXISTS ${name}()`);
    }
    // Sem a falha, o mesmo estorno passa — e o recibo e as linhas originais seguem iguais byte a byte.
    assert.equal((await undo(w.org, p, act.id)).status, 201);
    const after = await picture(w.tenantId);
    assert.equal(after.impound_manual_settlements, before.impound_manual_settlements);
    assert.equal(after.impound_manual_settlement_lines, before.impound_manual_settlement_lines);
    for (const sql of ["UPDATE impound_settlement_reversals SET reason = 'outro' WHERE tenant_id = $1::uuid", "DELETE FROM impound_settlement_reversals WHERE tenant_id = $1::uuid"]) {
      await assert.rejects(exec(sql, w.tenantId), /append-only/);
    }
  });

  // ── T-04 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  test("estorno: repetir ou disputar gera um so", async () => {
    const w = await seedWorld("t04");
    const p = await newProcess(w);
    await addCharge(w, p, "150.00");
    const act = await pay(w, p, "150.00");
    const body = reverseBody();
    const first = await undo(w.org, p, act.id, body);
    assert.equal(first.status, 201);
    const settled = await picture(w.tenantId);
    // Repetição depois de o veículo sair e com o mês fechado: devolve o mesmo registro.
    await exec(`UPDATE impound_processes SET status = 'RELEASED' WHERE id = $1::uuid`, p);
    await closeMonth(w, deriveCompetencia(new Date()));
    const again = await undo(w.org, p, act.id, body);
    assert.deepEqual([again.status, again.body.data?.id, again.body.data?.replayed], [200, first.body.data.id, true]);
    await reopenMonths(w);
    await exec(`UPDATE impound_processes SET status = 'ACTIVE_CUSTODY' WHERE id = $1::uuid`, p);
    assert.equal(said(await undo(w.org, p, act.id, { ...body, reason: "Outro motivo" })), "409 duplicate_action");
    assert.equal(said(await undo(w.org2, p, act.id)), "409 settlement_already_reversed");
    const later = await picture(w.tenantId);
    assert.deepEqual({ ...later, impound_processes: "" }, { ...settled, impound_processes: "" });

    // Duas pessoas ao mesmo tempo, as duas paradas na trava do processo: um 201 e um 409.
    const act2 = await pay(w, p, "150.00");
    const holder = await holdProcess(w, p);
    const race = [undo(w.org, p, act2.id), undo(w.org2, p, act2.id)];
    await untilBlocked(2, "estorno × estorno");
    await holder.release();
    assert.deepEqual((await Promise.all(race)).map(said).sort(), ["201 ok", "409 settlement_already_reversed"]);
    assert.equal(Number((await money(w, p)).cash), 0, "o dinheiro saiu uma vez só");

    // Clique duplo (mesmo ator, mesma chave) ao mesmo tempo: um grava, o outro repete.
    const act3 = await pay(w, p, "150.00");
    const doubleBody = reverseBody();
    const holder3 = await holdProcess(w, p);
    const double = [undo(w.org, p, act3.id, doubleBody), undo(w.org, p, act3.id, doubleBody)];
    await untilBlocked(2, "clique duplo");
    await holder3.release();
    const replies = await Promise.all(double);
    assert.deepEqual(replies.map(said).sort(), ["200 replayed", "201 ok"]);
    assert.equal(new Set(replies.map((reply) => reply.body.data.id)).size, 1);

    // Mesma chave em dois processos ao mesmo tempo: a unicidade do banco decide, e só um fica.
    const [pa, pb] = [await newProcess(w), await newProcess(w)];
    await addCharge(w, pa, "10.00");
    await addCharge(w, pb, "20.00");
    const [aa, ab] = [await pay(w, pa, "10.00"), await pay(w, pb, "20.00")];
    const sameKey = reverseBody();
    const cross = (await Promise.all([undo(w.org, pa, aa.id, sameKey), undo(w.org, pb, ab.id, sameKey)])).map(said).sort();
    assert.deepEqual(cross, ["201 ok", "409 duplicate_action"]);
    const [pair] = await rows(`SELECT count(*)::int AS n FROM financial_entries WHERE reversal_of IN ($1::uuid, $2::uuid)`, aa.entryId, ab.entryId);
    assert.equal(pair!.n, 1, "o perdedor não deixou contra-lançamento");

    // Estorno × saída, nas duas ordens de chegada: ou o veículo sai quitado, ou fica com o débito aberto. Nunca os dois.
    const end = async (processId: string) =>
      (await rows(
        `SELECT p.status, (SELECT count(*)::int FROM process_charges c WHERE c.process_id = p.id AND c.settled_at IS NULL) AS open FROM impound_processes p WHERE p.id = $1::uuid`,
        processId,
      ))[0]!;

    const a = await readyToLeave(w);
    // A saída já tem a trava do processo e para na linha da liberação; o estorno chega depois e espera o processo.
    const freeA = await holdRow("impound_releases", await one(`SELECT id FROM impound_releases WHERE process_id = $1::uuid`, a.processId));
    const leavingA = captureSettled(release.consume(releaseActor(w), a.processId));
    await untilBlocked(1, "saída parada na liberação", "impound_releases");
    const undoingA = undo(w.org, a.processId, a.act.id);
    await untilBlocked(1, "estorno espera a saída");
    await freeA();
    const leftA = await leavingA;
    assert.equal(leftA.status, "fulfilled", `quitado, o veículo sai: ${String((leftA as { reason?: unknown }).reason)}`);
    assert.equal(said(await undoingA), "409 reversal_not_allowed");
    assert.deepEqual(await end(a.processId), { status: "RELEASED", open: 0 });

    const b = await readyToLeave(w);
    // O estorno já tem a trava do processo e para no lançamento; a saída chega depois e espera o processo.
    const freeB = await holdEntry(b.act.entryId);
    const undoingB = undo(w.org, b.processId, b.act.id);
    await untilBlocked(1, "estorno parado no lançamento", "financial_entries");
    const leavingB = captureSettled(release.consume(releaseActor(w), b.processId));
    await untilBlocked(1, "saída espera o estorno");
    await freeB();
    assert.equal((await undoingB).status, 201);
    assert.match(String((expectRejected(await leavingB, "a saída") as any).reason), /^release_(debts_unsettled|requirement_unmet)$/);
    assert.deepEqual(await end(b.processId), { status: "RELEASE_IN_PROGRESS", open: 1 });
  });

  async function closeMonth(w: World, period: string): Promise<void> {
    await exec(
      `INSERT INTO financial_period_closes (tenant_id, period, status, updated_at) VALUES ($1::uuid, $2, 'closed', now())`,
      w.tenantId, period,
    );
  }
  const reopenMonths = (w: World) => exec(`DELETE FROM financial_period_closes WHERE tenant_id = $1::uuid`, w.tenantId);

  // Junção do trem: B-LEG-M03-08a × desfazer em conta desativada. A sequência do estorno é uma só; a porta do Financeiro pede o
  // motivo quando a conta está desativada, e a da quitação já traz o seu: ela segue funcionando e grava o motivo no ato.
  test("estorno: conta desativada depois da quitacao nao impede o estorno, que grava o proprio motivo", async () => {
    const w = await seedWorld("tjconta");
    const p = await newProcess(w);
    await addCharge(w, p, "150.00");
    const act = await pay(w, p, "150.00");
    await exec(`UPDATE financial_accounts SET is_active = false WHERE id = $1::uuid`, w.account);
    const reply = await undo(w.org, p, act.id);
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    assert.deepEqual(await money(w, p), { cash: "0.00", due: "150.00", openTitles: 0, reversals: 1 });
    const [stored] = await rows(`SELECT reason FROM impound_settlement_reversals WHERE tenant_id = $1::uuid`, w.tenantId);
    assert.equal(stored!.reason, REASON);
  });

  // ── T-05 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  test("estorno: outra organizacao e outro patio recebem 404", async () => {
    const [w, b] = [await seedWorld("t05a"), await seedWorld("t05b")];
    const own = await newProcess(w);
    await addCharge(w, own, "150.00");
    assert.equal((await undo(w.ax, own, (await pay(w, own, "150.00")).id)).status, 201, "o próprio pátio estorna");

    const p = await newProcess(w);
    await addCharge(w, p, "150.00");
    const act = await pay(w, p, "150.00");
    const sibling = await newProcess(w);
    const before = await picture(w.tenantId);
    const refused = [
      await undo(w.ay, p, act.id), // pátio Y
      await undo(b.org, p, act.id), // organização B
      await undo(w.org, sibling, act.id), // recibo de outro processo
      await undo(w.org, p, randomUUID()), // recibo inexistente
      await undo(w.org, randomUUID(), act.id), // processo inexistente
    ];
    for (const reply of refused) {
      assert.equal(reply.status, 404, JSON.stringify(reply.body));
      assert.equal(reply.body.error.reason, "settlement_not_found");
      assert.deepEqual(reply.body, refused[0]!.body, "o mesmo corpo em todos: nada diz qual dos casos é");
    }
    assert.deepEqual(await picture(w.tenantId), before);

    // O alcance do ator muda DEPOIS do portão e da leitura, com o ato parado na trava do processo: a transação decide.
    const holder = await holdProcess(w, p);
    const pending = undo(w.ax, p, act.id);
    await untilBlocked(1, "estorno parado antes do recorte na transação");
    await exec(`UPDATE user_access_scopes SET yard_id = $2::uuid WHERE user_id = $1::uuid`, w.ax.userId, w.yardY);
    await holder.release();
    assert.deepEqual((await pending).body, refused[0]!.body, "perdeu o pátio no meio do caminho: 404 uniforme");
    assert.deepEqual(await picture(w.tenantId), before);

    // RLS: com o contexto da organização B, o estorno de A não existe.
    const { withTenantRls } = await import("../src/database/rls.js");
    const seen = (tenantId: string) =>
      withTenantRls(role!.client as never, tenantId, (tx: any) => tx.$queryRawUnsafe(`SELECT count(*)::int AS n FROM impound_settlement_reversals`)) as Promise<Array<{ n: number }>>;
    assert.equal((await seen(b.tenantId))[0]!.n, 0);
    assert.equal((await seen(w.tenantId))[0]!.n, 1);
  });

  // ── T-07 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  // ── T-06 no banco ────────────────────────────────────────────────────────────────────────────────────────────────
  // Os outros testes autenticam pelos cabeçalhos de desenvolvimento. Aqui o app sobe no modo prisma, a pessoa entra com
  // token de sessão e o servidor lê papel, permissão, negação e pátio nas tabelas.
  test("estorno: com sessao real, quem decide e a permissao gravada no banco", async () => {
    const w = await seedWorld("t06");
    await admin.tenant.update({ where: { id: w.tenantId }, data: { modules: ["dashboard", "patios", "impound", "finance", "users", "audit"] } });
    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, { signAccessToken }] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/auth/index.js"),
    ]);
    const sessionServer = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(role!.client as never), role!.client as never)).listen(0, "127.0.0.1");
    try {
      const url = await getBaseUrl(sessionServer);
      const KEY = "charging:reverse_settlement";
      const persistRole = async (key: string, permissions: readonly string[]): Promise<string> => {
        const { id } = await admin.role.create({ data: { tenant_id: w.tenantId, key, name: key, scope: "tenant" } });
        for (const permission of permissions) {
          await admin.rolePermission.create({ data: { role_id: id, permission_id: (await ensurePermission(admin, permission)).id } });
        }
        return id;
      };
      const read = ["impound:read", "charging:read", "screen:impound_settlement"];
      // Pelo catálogo do código os dois papéis têm a chave; no banco, só um deles a recebeu.
      const withKey = await persistRole("manager", [...read, KEY]);
      const withoutKey = await persistRole("tenant_admin", read);
      const session = async (roleKey: string, roleId: string, yardId: string, denied = false) => {
        const email = `${randomUUID().slice(0, 8)}@example.invalid`;
        const user = await admin.user.create({ data: { tenant_id: w.tenantId, name: roleKey, email, status: "active" } });
        const by = { tenant_id: w.tenantId, user_id: user.id, created_by: user.id, updated_by: user.id };
        await admin.userRoleAssignment.create({ data: { tenant_id: w.tenantId, user_id: user.id, role_id: roleId } });
        await admin.userAccessScope.create({ data: { ...by, scope_type: "YARD", yard_id: yardId } });
        if (denied) {
          await admin.userPermissionGrant.create({
            data: { ...by, permission_id: (await ensurePermission(admin, KEY)).id, effect: "deny", starts_at: new Date(Date.now() - HOUR), reason: "negação individual do teste" },
          });
        }
        return signAccessToken({ user_id: user.id, tenant_id: w.tenantId, email, roles: [roleKey] });
      };
      const p = await newProcess(w);
      await addCharge(w, p, "150.00");
      const act = await pay(w, p, "150.00");
      const reverse = async (token: string | undefined): Promise<Reply> => {
        const response = await fetch(`${url}/api/v1/impound-processes/${p}/settlement-receipt/${act.id}/reverse`, {
          method: "POST",
          // O cabeçalho que dá a chave nos outros testes vai junto e não pode valer nada aqui.
          headers: { "content-type": "application/json", "x-permissions": PERMISSIONS, "x-role": "tenant_admin", ...(token ? { authorization: `Bearer ${token}` } : {}) },
          body: JSON.stringify(reverseBody()),
        });
        return { status: response.status, body: (await response.json()) as Json };
      };
      const before = await picture(w.tenantId);
      for (const [label, token, status] of [
        ["papel sem a chave no banco", await session("tenant_admin", withoutKey, w.yardX), 403],
        ["chave negada à pessoa", await session("manager", withKey, w.yardX, true), 403],
        ["com a chave, de outro pátio", await session("manager", withKey, w.yardY), 404],
      ] as const) {
        const reply = await reverse(token);
        assert.equal(reply.status, status, `${label}: ${JSON.stringify(reply.body)}`);
        assert.deepEqual(await picture(w.tenantId), before, `${label}: nada gravado`);
      }
      const allowed = await reverse(await session("manager", withKey, w.yardX));
      assert.equal(allowed.status, 201, `com a chave, no próprio pátio: ${JSON.stringify(allowed.body)}`);
      assert.deepEqual([(await money(w, p)).cash, (await money(w, p)).reversals], ["0.00", 1]);
    } finally {
      await closeServer(sessionServer);
    }
  });

  test("estorno: cada recusa tem seu motivo e nao grava", async () => {
    const w = await seedWorld("t07");
    const refuses = async (label: string, processId: string, settlementId: string, expected: string): Promise<void> => {
      const before = await picture(w.tenantId);
      assert.equal(said(await undo(w.org, processId, settlementId)), expected, label);
      assert.deepEqual(await picture(w.tenantId), before, `${label}: nada gravado`);
    };

    // Mês fechado: o de hoje, e só o do recebimento.
    const old = await newProcess(w, new Date(Date.now() - 40 * DAY));
    await addCharge(w, old, "150.00");
    const paidAt = new Date(Date.now() - 35 * DAY); // sempre outro mês
    const oldAct = await pay(w, old, "150.00", { occurred_at: paidAt.toISOString(), payment_method: "pix" });
    for (const month of [deriveCompetencia(new Date()), deriveCompetencia(paidAt)]) {
      await closeMonth(w, month);
      await refuses(`mês ${month}`, old, oldAct.id, "422 period_closed");
      await reopenMonths(w);
    }

    // Conciliado; nota viva.
    await exec(`UPDATE financial_entries SET reconciled = true, reconciled_at = now() WHERE id = $1::uuid`, oldAct.entryId);
    await refuses("conciliado", old, oldAct.id, "422 entry_reconciled");
    await exec(`UPDATE financial_entries SET reconciled = false, reconciled_at = NULL WHERE id = $1::uuid`, oldAct.entryId);
    await admin.$transaction(async (tx: any) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'"); // só para a nota não exigir o cadastro fiscal
      await tx.$executeRawUnsafe(
        `INSERT INTO fiscal_documents (tenant_id, process_id, charge_id, yard_id, document_type, status, total_amount, currency, recipient_role, recipient_snapshot,
           classification_id, tax_rule_id, issuer_setting_id, service_snapshot, actor_id, client_action_id, payload_digest, dispatch_state, created_by, updated_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'NFSE', 'DRAFT', 10.00, 'BRL', 'OWNER', $5::jsonb, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
           '{"serviceCode":"06.04"}'::jsonb, $6::uuid, $7, repeat('a', 64), 'PENDING', $6::uuid, $6::uuid)`,
        w.tenantId, old, oldAct.chargeIds[0], w.yardX, JSON.stringify({ name: "Fulano", documentType: "CPF", document: "52998224725" }), w.org.userId, `nota-${randomUUID()}`,
      );
    });
    await refuses("nota viva", old, oldAct.id, "422 fiscal_rito_required");

    // Título mexido: aumentado e pago em parte; só aumentado; recebimento já desfeito pelo Financeiro.
    for (const [label, sql] of [
      ["aumentado e pago em parte", `UPDATE financial_titles SET amount = 200, paid_amount = 160, status = 'partially_paid' WHERE id = $1::uuid`],
      ["só aumentado", `UPDATE financial_titles SET amount = 200, status = 'partially_paid' WHERE id = $1::uuid`],
    ] as const) {
      const p = await newProcess(w);
      await addCharge(w, p, "150.00");
      const act = await pay(w, p, "150.00");
      await exec(sql, act.titleId);
      await refuses(label, p, act.id, "409 settlement_title_changed");
    }
    const undoneElsewhere = await newProcess(w);
    await addCharge(w, undoneElsewhere, "150.00");
    const elsewhere = await pay(w, undoneElsewhere, "150.00");
    await exec(
      `INSERT INTO financial_entries (tenant_id, account_id, direction, amount, currency, payment_method, occurred_at, competencia, reversal_of, updated_at)
       SELECT tenant_id, account_id, 'out', amount, currency, payment_method, now(), competencia, id, now() FROM financial_entries WHERE id = $1::uuid`,
      elsewhere.entryId,
    );
    await refuses("recebimento já estornado no Financeiro", undoneElsewhere, elsewhere.id, "409 settlement_title_changed");

    // Já estornado.
    const twice = await newProcess(w);
    await addCharge(w, twice, "150.00");
    const twiceAct = await pay(w, twice, "150.00");
    assert.equal((await undo(w.org, twice, twiceAct.id)).status, 201);
    await refuses("já estornado", twice, twiceAct.id, "409 settlement_already_reversed");

    // Todas as situações do processo, uma a uma, contra a lista do que pode.
    const { IMPOUND_TRANSITIONS } = await import("../src/modules/impound/impound.transitions.js");
    const allowed = new Set(["RECEPTION", "ACTIVE_CUSTODY", "JUDICIAL_HOLD", "RELEASE_IN_PROGRESS", "AUCTION_ELIGIBLE", "AUCTION_PREP", "LOTTED"]);
    for (const status of Object.keys(IMPOUND_TRANSITIONS)) {
      const p = await newProcess(w);
      await addCharge(w, p, "150.00");
      const act = await pay(w, p, "150.00");
      await exec(`UPDATE impound_processes SET status = $2 WHERE id = $1::uuid`, p, status);
      if (allowed.has(status) || ["AUCTIONED", "AUCTION_CLOSED", "CLOSED"].includes(status)) {
        const reply = await undo(w.org, p, act.id);
        assert.equal(reply.status, 201, `${status} ${JSON.stringify(reply.body)}`);
        // Arrematado ou encerrado: só o Financeiro volta (título cancelado, contra-lançamento); as cobranças seguem quitadas.
        const [charges] = await rows(`SELECT count(*)::int AS total, count(*) FILTER (WHERE settled_at IS NULL)::int AS open FROM process_charges WHERE process_id = $1::uuid`, p);
        const [counter] = await rows(`SELECT count(*)::int AS n, min(direction) AS direction, min(amount)::text AS amount FROM financial_entries WHERE reversal_of = $1::uuid`, act.entryId);
        const [title] = await rows(`SELECT status, paid_amount::text AS paid FROM financial_titles WHERE id = $1::uuid`, act.titleId);
        const [process] = await rows(`SELECT status FROM impound_processes WHERE id = $1::uuid`, p);
        assert.deepEqual(counter, { n: 1, direction: "out", amount: "150.00" }, status);
        assert.deepEqual([title!.status, Number(title!.paid)], ["cancelled", 0], status);
        assert.equal(process!.status, status);
        const [record] = await rows(`SELECT reopened_charge_count AS n FROM impound_settlement_reversals WHERE settlement_id = $1::uuid`, act.id);
        if (allowed.has(status)) assert.ok(record!.n > 0 && charges!.open === record!.n, `${status}: cobranças reabertas`);
        else assert.deepEqual([record!.n, charges!.open], [0, 0], `${status}: nenhuma cobrança reaberta`);
      }
      else await refuses(status, p, act.id, "409 reversal_not_allowed");
    }
  });

  test("T-04a-10/11/15: faturamento e Financeiro reconhecem recebimento e estorno em seus dias", async () => {
    const w = await seedWorld("relatorio-estorno");
    const processId = await newProcess(w, new Date(Date.now() - 3 * DAY));
    await addCharge(w, processId, "150.00");
    const act = await pay(w, processId, "150.00", {
      occurred_at: new Date(Date.now() - 2 * DAY).toISOString(),
      payment_method: "pix",
    });
    assert.equal((await undo(w.org, processId, act.id)).status, 201);
    const [counter] = await rows(`
      SELECT r.occurred_at, e.amount::text AS amount, e.direction FROM impound_settlement_reversals r
      JOIN financial_entries e ON e.tenant_id = r.tenant_id AND e.id = r.counter_entry_id
      WHERE r.tenant_id = $1::uuid AND r.settlement_id = $2::uuid
    `, w.tenantId, act.id);
    assert.equal(counter?.direction, "out");
    const { deriveBusinessDate } = await import("../src/config/business-time.js");
    const { PrismaBillingSource } = await import("../src/modules/reports/billing/billing.repository.js");
    const { BillingReportService } = await import("../src/modules/reports/billing/billing.service.js");
    const { RlsUserAccessScopeRepository } = await import("../src/modules/core-saas/repositories/user-access-scope.repository.js");
    assert.ok(role);
    const service = new BillingReportService(new PrismaBillingSource(role.client), new RlsUserAccessScopeRepository(role.client));
    const paid = deriveBusinessDate(new Date(act.paidAt));
    const reversed = deriveBusinessDate(new Date(counter.occurred_at));
    assert.notEqual(paid, reversed);
    const query = (date: string) => ({ view: "vehicles" as const, from: date, to: date });
    const billingActor = (actor: Actor) => ({ ...actor, roles: ["finance"] });
    const receipts = await service.list(billingActor(w.org), query(paid));
    const reversals = await service.list(billingActor(w.org), query(reversed));
    assert.equal(receipts.totals.total, "150.00");
    assert.equal(reversals.totals.total, "-150.00");
    assert.equal(reversals.totals.total, `-${counter.amount}`);
    assert.deepEqual(receipts.items[0]?.lines?.map((line) => [line.date, line.eventKind]), [[paid, "receipt"]]);
    assert.deepEqual(reversals.items[0]?.lines?.map((line) => [line.date, line.eventKind]), [[reversed, "reversal"]]);
    assert.equal((await service.list(billingActor(w.org), { ...query(paid), situation: "settled" })).total, 0);
    assert.equal((await service.list(billingActor(w.ax), query(reversed))).totals.total, "-150.00");
    const outside = await service.list(billingActor(w.ay), query(reversed));
    assert.equal(outside.total, 0);
    assert.equal(outside.totals.total, "0.00");
    assert.equal(outside.series12Months.length, 12);
    assert.ok(outside.series12Months.every((month) => month.total === "0.00"));
    const other = await seedWorld("relatorio-outra-organizacao");
    const tenantControl = await service.list(billingActor(other.org), query(reversed));
    assert.equal(tenantControl.total, 0);
    assert.equal(tenantControl.totals.total, "0.00");
    assert.deepEqual(tenantControl.series12Months, outside.series12Months);
  });

  // ── o Financeiro e os dois lançamentos do estorno ────────────────────────────────────────────────────────────────

  const reconcile = async (w: World, entryId: string, reconciled: boolean): Promise<Reply> => {
    const [row] = await rows(`SELECT reconciled, reconciled_at FROM financial_entries WHERE id = $1::uuid`, entryId);
    return finance(w.org, "PATCH", `/financial-entries/${entryId}/reconcile`, {
      reconciled, expected_reconciled: row!.reconciled, expected_reconciled_at: row!.reconciled_at?.toISOString() ?? null,
    });
  };

  test("estorno: o Financeiro nao desfaz o recebimento nem o contra-lancamento", async () => {
    const w = await seedWorld("fin");
    const p = await newProcess(w);
    await addCharge(w, p, "150.00");
    const act = await pay(w, p, "150.00");
    assert.equal((await undo(w.org, p, act.id)).status, 201);
    const [stored] = await rows(`SELECT original_entry_id, counter_entry_id FROM impound_settlement_reversals WHERE settlement_id = $1::uuid`, act.id);
    assert.equal(stored!.original_entry_id, act.entryId);
    const before = [await picture(w.tenantId), await money(w, p)];
    for (const [label, method, route, expected] of [
      ["excluir o contra-lançamento", "DELETE", `/financial-entries/${stored!.counter_entry_id}`, /^422 reversal_pair_immutable$/],
      ["estornar o contra-lançamento", "POST", `/financial-entries/${stored!.counter_entry_id}/reverse`, /^422 reversal_pair_immutable$/],
      ["excluir o recebimento desfeito", "DELETE", `/financial-entries/${act.entryId}`, /^422 reversal_pair_immutable$/],
      // Com o B-GRV-ESTORNO-QUITACAO (#1084) na base, a porta fecha antes, com o motivo da quitação do pátio.
      ["estornar o recebimento desfeito", "POST", `/financial-entries/${act.entryId}/reverse`, /^(409 already_reversed|422 yard_settlement_entry_immutable)$/],
    ] as const) {
      assert.match(said(await finance(w.org, method, route)), expected, label);
      assert.deepEqual([await picture(w.tenantId), await money(w, p)], before, `${label}: lançamento, título, saldo e estorno iguais`);
    }
    // Conciliar o recebimento DEPOIS do estorno é só marca de extrato: o dinheiro e o estorno não mudam.
    assert.equal((await reconcile(w, act.entryId, true)).status, 200);
    assert.deepEqual(await money(w, p), before[1]);
    assert.equal(said(await undo(w.org, p, act.id)), "409 settlement_already_reversed");
  });

  test("estorno: disputa com o Financeiro nunca tira o dinheiro duas vezes", async () => {
    const w = await seedWorld("fin-corrida");
    const paid = async () => {
      const p = await newProcess(w);
      await addCharge(w, p, "150.00");
      return { p, act: await pay(w, p, "150.00") };
    };
    const state = async (p: string, entryId: string) => {
      const [row] = await rows(
        `SELECT (SELECT count(*)::int FROM financial_entries WHERE reversal_of = $2::uuid AND deleted_at IS NULL) AS counters,
                (SELECT deleted_at IS NULL FROM financial_entries WHERE id = $2::uuid) AS "originalAlive",
                (SELECT count(*)::int FROM process_charges WHERE process_id = $1::uuid AND settled_at IS NOT NULL) AS settled,
                (SELECT count(*)::int FROM impound_settlement_reversals WHERE process_id = $1::uuid) AS reversals,
                (SELECT t.status FROM financial_titles t JOIN impound_manual_settlements s ON s.title_id = t.id WHERE s.process_id = $1::uuid) AS title`,
        p, entryId,
      );
      return row!;
    };
    const UNDONE = { counters: 1, originalAlive: true, settled: 0, reversals: 1, title: "cancelled" };

    for (const [door, method, suffix] of [["estornar", "POST", "/reverse"], ["excluir", "DELETE", ""]] as const) {
      // Pátio primeiro na fila: ele completa, e o Financeiro acorda com o recebimento já desfeito.
      const a = await paid();
      const freeA = await holdEntry(a.act.entryId);
      const yardA = undo(w.org, a.p, a.act.id);
      await untilParkedOrDone([yardA], `${door}: pátio parado`);
      const financeA = finance(w.org2, method, `/financial-entries/${a.act.entryId}${suffix}`);
      await untilParkedOrDone([yardA, financeA], `${door}: os dois`);
      await freeA();
      assert.equal((await yardA).status, 201, door);
      assert.ok((await financeA).status >= 400, `${door}: recusado`);
      assert.deepEqual(await state(a.p, a.act.entryId), UNDONE, `${door}: quitação inteiramente desfeita, uma vez`);

      // Financeiro primeiro na fila.
      const b = await paid();
      const freeB = await holdEntry(b.act.entryId);
      const financeB = finance(w.org2, method, `/financial-entries/${b.act.entryId}${suffix}`);
      await untilParkedOrDone([financeB], `${door}: Financeiro parado ou recusado`);
      const yardB = undo(w.org, b.p, b.act.id);
      await untilParkedOrDone([financeB, yardB], `${door}: os dois`);
      await freeB();
      const [fin, yard] = [await financeB, await yardB];
      const end = await state(b.p, b.act.entryId);
      assert.equal(end.counters, 1, `${door}: um contra-lançamento só, em qualquer ordem`);
      if (fin.status < 400) {
        // A porta do Financeiro que o B-GRV-ESTORNO-QUITACAO (#1084) fecha: sem ele, o Financeiro desfaz só o dinheiro.
        // O que se prova aqui é o lado do pátio: ele recusa por inteiro e não tira o dinheiro de novo.
        assert.equal(door, "estornar", "excluir uma liquidação nunca passa");
        assert.equal(said(yard), "409 settlement_title_changed");
        assert.equal(end.reversals, 0);
      } else {
        assert.equal(yard.status, 201);
        assert.deepEqual(end, UNDONE);
      }
    }

    // Ordem única das travas: parado no título, o estorno ainda não prendeu o lançamento (com ele preso, a baixa e o
    // estorno do Financeiro, que pedem o título primeiro, fechariam o ciclo).
    const t = await paid();
    const freeT = await holdRow("financial_titles", t.act.titleId);
    const yardT = undo(w.org, t.p, t.act.id);
    await untilBlocked(1, "estorno parado no título", "financial_titles");
    await rows(`SELECT id FROM financial_entries WHERE id = $1::uuid FOR UPDATE NOWAIT`, t.act.entryId);
    await freeT();
    assert.equal((await yardT).status, 201);
    assert.deepEqual(await state(t.p, t.act.entryId), UNDONE, "parado no título");

    // Conciliação do recebimento, nas duas ordens.
    const c = await paid();
    const freeC = await holdEntry(c.act.entryId);
    const marking = reconcile(w, c.act.entryId, true);
    await untilParkedOrDone([marking], "conciliação parada");
    const yardC = undo(w.org, c.p, c.act.id);
    await untilParkedOrDone([marking, yardC], "conciliação antes do estorno");
    await freeC();
    assert.equal((await marking).status, 200);
    assert.equal(said(await yardC), "422 entry_reconciled");
    assert.deepEqual(await state(c.p, c.act.entryId), { counters: 0, originalAlive: true, settled: 1, reversals: 0, title: "paid" }, "nada desfeito");
    const d = await paid();
    const freeD = await holdEntry(d.act.entryId);
    const yardD = undo(w.org, d.p, d.act.id);
    await untilParkedOrDone([yardD], "estorno parado");
    const markingD = reconcile(w, d.act.entryId, true);
    await untilParkedOrDone([yardD, markingD], "estorno antes da conciliação");
    await freeD();
    assert.equal((await yardD).status, 201);
    assert.equal((await markingD).status, 200);
    assert.deepEqual(await state(d.p, d.act.entryId), UNDONE, "a marca de extrato não mexe no estorno");
  });

  // ── T-08 ─────────────────────────────────────────────────────────────────────────────────────────────────────────

  test("estorno: quitar de novo depois de estornar", async () => {
    const w = await seedWorld("t08");
    const p = await newProcess(w);
    const charge = await addCharge(w, p, "150.00");
    const first = await pay(w, p, "150.00");
    assert.equal((await undo(w.org, p, first.id)).status, 201);
    assert.equal(said(await settle(w, p, first.body)), "409 settlement_reversed", "o pedido antigo não responde quitado");

    // Duas novas quitações ao mesmo tempo: só uma entra.
    const holder = await holdProcess(w, p);
    const race = [settle(w, p, settleBody(w, "150.00")), settle(w, p, settleBody(w, "150.00"), w.org2)];
    await untilBlocked(2, "quitação × quitação depois do estorno");
    await holder.release();
    const replies = await Promise.all(race);
    assert.deepEqual(replies.map(said).sort(), ["200 ok", "409 no_pending_charges"]);
    const second = replies.find((reply) => reply.status === 200)!.body.data.settlement;
    assert.notEqual(second.titleId, first.titleId);
    assert.notEqual(second.id, first.id);
    assert.equal((await money(w, p)).cash, "150.00", "150 entrou, 150 saiu, 150 entrou");

    // A troca do índice não abriu quitação em dobro: o BANCO recusa a segunda baixa da mesma cobrança, sem o serviço.
    const [qa, qb] = [await newProcess(w), await newProcess(w)];
    await addCharge(w, qa, "150.00");
    await addCharge(w, qb, "150.00");
    const [sa, sb] = [await pay(w, qa, "150.00"), await pay(w, qb, "150.00")];
    const line = `INSERT INTO impound_manual_settlement_lines (tenant_id, settlement_id, charge_id, amount) VALUES ($1::uuid, $2::uuid, $3::uuid, 150)`;
    await assert.rejects(exec(line, w.tenantId, sa.id, charge), /active settlement|23505|[Uu]nique/, "cobrança com ato vigente");

    // Nem com dois inserts crus ao mesmo tempo sobre uma cobrança livre: o segundo espera o primeiro e é recusado.
    const free = await addCharge(w, qa, "150.00");
    let commit!: () => void;
    let inserted!: () => void;
    const mayCommit = new Promise<void>((resolve) => { commit = resolve; });
    const hasInserted = new Promise<void>((resolve) => { inserted = resolve; });
    const winner = captureSettled(
      admin.$transaction(async (tx: any) => {
        await tx.$executeRawUnsafe(line, w.tenantId, sa.id, free);
        inserted();
        await mayCommit;
      }, { timeout: 60_000, maxWait: 10_000 }),
    );
    await hasInserted;
    const loser = captureSettled(exec(line, w.tenantId, sb.id, free));
    await waitForOwnBlockedStatement(admin, { applicationName, fragment: "impound_manual_settlement_lines", label: "segunda baixa parada na trava da cobrança" });
    commit();
    assert.equal((await winner).status, "fulfilled");
    assert.match(String(expectRejected(await loser, "a segunda baixa")), /active settlement|23505|[Uu]nique/);
    const [active] = await rows(`SELECT count(*)::int AS n FROM impound_manual_settlement_lines WHERE charge_id = $1::uuid`, free);
    assert.equal(active!.n, 1);
  });

  // ── Emenda 1: os dias devidos ────────────────────────────────────────────────────────────────────────────────────
  // Remoção 200 e diária 50, voltas de 24 horas. Toda entrada fica meia volta depois do dia cheio: há 10,5 dias = 10 diárias.

  async function seedTariffed(tag: string) {
    const w = await seedWorld(tag);
    const catalog = await one(`INSERT INTO service_catalog (tenant_id, name) VALUES ($1::uuid, 'Diária') RETURNING id`, w.tenantId);
    const table = await one(`INSERT INTO price_tables (tenant_id, name, status) VALUES ($1::uuid, 'Tabela', 'published') RETURNING id`, w.tenantId);
    const tariff = await one(
      `INSERT INTO tariffs (tenant_id, price_table_id, service_catalog_id, name, unit_price, origin, billing_mode) VALUES ($1::uuid, $2::uuid, $3::uuid, 'Diária', 50, 'test', 'DAILY') RETURNING id`,
      w.tenantId, table, catalog,
    );
    const profile = (cap: string) =>
      one(
        `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap, daily_service_catalog_id)
         VALUES ($1::uuid, $2, 'PUBLIC_AGREEMENT', 'ROLLING_24H', $2, $3::uuid) RETURNING id`,
        w.tenantId, cap, catalog,
      );
    return { ...w, catalog, table, tariff, profile: await profile("SIX_MONTHS"), capped: { ...w, profile: await profile("THIRTY_DAYS_LEGACY") } };
  }
  type Tariffed = Awaited<ReturnType<typeof seedTariffed>>;

  const daysAgo = (days: number): Date => new Date(Date.now() - days * DAY);
  const sweep = (w: World, processId: string) => services.charge.accrueProcess(w.tenantId, processId, new Date());
  const setTariff = (w: Tariffed, active: boolean) =>
    exec(`UPDATE tariffs SET is_active = $2, status = $3 WHERE id = $1::uuid`, w.tariff, active, active ? "active" : "inactive");

  async function parked(w: World, days: number): Promise<string> {
    const processId = await newProcess(w, daysAgo(days));
    await addCharge(w, processId, "200.00");
    await sweep(w, processId);
    return processId;
  }

  async function correctEntry(w: World, processId: string, entry: Date): Promise<void> {
    const who = (actor: Actor) => ({ ...actor, roles: ["manager"], permissions: ["impound:read", "impound:update", "impound:correct_entry_date", "late_entry:grant"] });
    await services.impound.grantLateEntry(who(w.org2), { requester_user_id: w.org.userId, reason: "Documento recebido após conferência" });
    await services.impound.update(who(w.org), processId, { entered_at: entry.toISOString(), entry_date_reason: "Correção documental" });
  }

  /** Teto de 30 diárias cheio, liberação aberta e entrada corrigida DEPOIS de pagar: faltam 2 dias que ninguém mais varre. */
  async function paidThenCorrectedInRelease(w: Tariffed): Promise<{ processId: string; settlementId: string }> {
    const processId = await parked(w.capped, 200.5);
    await release.start(releaseActor(w), processId, { ...recipientForStart, recipient_name: "Quem Retira" });
    await release.approve(releaseActor(w), processId, { authority_reference: "AUT", ...(await attachReleaseDocument(w, processId, admin)) });
    await release.setRecipient(releaseActor(w), processId, { recipient_phone: "11987654321", recipient_street: "Rua Um" });
    const act = await pay(w, processId, "1700.00");
    await correctEntry(w, processId, daysAgo(198.5));
    return { processId, settlementId: act.id };
  }

  /** O devido, e os dias com diária de valor: cada dia uma vez só. */
  async function owed(w: World, processId: string): Promise<{ due: string; days: number }> {
    const [row] = await rows(
      `SELECT count(*)::int AS days, count(DISTINCT d.ref_date)::int AS distinct_days FROM process_charges d
       WHERE d.tenant_id = $1::uuid AND d.process_id = $2::uuid AND d.kind = 'DAILY'
         AND d.total_amount + COALESCE((SELECT SUM(a.total_amount) FROM process_charges a WHERE a.adjustment_of_charge_id = d.id), 0) > 0`,
      w.tenantId, processId,
    );
    assert.equal(row!.days, row!.distinct_days, "nenhum dia em dobro");
    return { due: (await services.charge.getSettlementPreview(releaseActor(w), processId)).amount, days: row!.days };
  }

  test("estorno: os dias devidos que faltavam entram no mesmo ato", async () => {
    const w = await seedTariffed("e1a");
    // Caso 3: total com data para trás, antes da varredura. Pagou 5 dias; os outros 5 foram zerados.
    const p = await parked(w, 10.5);
    const act = await pay(w, p, "450.00", { occurred_at: daysAgo(5).toISOString(), payment_method: "pix" });
    // C-N2: mês fechado recusa inteiro, e nenhum dia é lançado.
    const before = await picture(w.tenantId);
    await closeMonth(w, deriveCompetencia(new Date()));
    assert.equal(said(await undo(w.org, p, act.id)), "422 period_closed");
    assert.deepEqual(await picture(w.tenantId), before);
    await reopenMonths(w);
    // Conciliado recusa DEPOIS de os dias serem lançados: a transação desfaz tudo, inclusive a trilha.
    await exec(`UPDATE financial_entries SET reconciled = true, reconciled_at = now() WHERE id = $1::uuid`, act.entryId);
    const conciliated = await picture(w.tenantId);
    assert.equal(said(await undo(w.org, p, act.id)), "422 entry_reconciled");
    assert.deepEqual(await picture(w.tenantId), conciliated, "os dias lançados somem com a recusa");
    await exec(`UPDATE financial_entries SET reconciled = false, reconciled_at = NULL WHERE id = $1::uuid`, act.entryId);
    assert.equal((await undo(w.org, p, act.id)).status, 201);
    assert.deepEqual([await owed(w, p), (await money(w, p)).cash], [{ due: "700.00", days: 10 }, "0.00"]);
    assert.equal((await sweep(w, p)).accrued, 0, "a varredura seguinte não repete dia");

    // Caso 6: entrada corrigida 2 dias para a frente depois de pagar. Ficam 8 dias.
    const q = await parked(w, 10.5);
    const paid = await pay(w, q, "700.00");
    await correctEntry(w, q, daysAgo(8.5));
    assert.equal((await undo(w.org, q, paid.id)).status, 201);
    assert.deepEqual(await owed(w, q), { due: "600.00", days: 8 });

    // Caso 7: teto cheio e liberação aberta. Volta a dever 30 diárias, paga de novo e sai.
    const r = await paidThenCorrectedInRelease(w);
    assert.equal((await undo(w.org, r.processId, r.settlementId)).status, 201);
    assert.deepEqual(await owed(w, r.processId), { due: "1700.00", days: 30 });
    await pay(w, r.processId, "1700.00");
    assert.equal((await release.consume(releaseActor(w), r.processId)).release.status, "COMPLETED", "quitado de novo, o veículo sai");
  });

  test("estorno: o dia que volta usa a tarifa da entrada", async () => {
    const w = await seedTariffed("e1b");
    const p = await parked(w, 10.5);
    const act = await pay(w, p, "450.00", { occurred_at: daysAgo(5).toISOString(), payment_method: "pix" });
    // De 7 dias para cá a diária é 60: o veículo que já estava no pátio segue em 50 (com a tarifa do dia seriam 750).
    await exec(`UPDATE tariffs SET valid_to = $2 WHERE id = $1::uuid`, w.tariff, daysAgo(7));
    await exec(
      `INSERT INTO tariffs (tenant_id, price_table_id, service_catalog_id, name, unit_price, origin, valid_from, billing_mode) VALUES ($1::uuid, $2::uuid, $3::uuid, 'Diária nova', 60, 'test', $4, 'DAILY')`,
      w.tenantId, w.table, w.catalog, daysAgo(7),
    );
    assert.equal((await undo(w.org, p, act.id)).status, 201);
    assert.deepEqual(await owed(w, p), { due: "700.00", days: 10 });
  });

  test("estorno: dia devido sem tarifa recusa e nao grava", async () => {
    const w = await seedTariffed("e1c");
    const p = await parked(w, 10.5); // caso 13
    const act = await pay(w, p, "450.00", { occurred_at: daysAgo(5).toISOString(), payment_method: "pix" });
    const r = await paidThenCorrectedInRelease(w); // caso 14
    await setTariff(w, false);
    for (const [processId, settlementId] of [[p, act.id], [r.processId, r.settlementId]] as const) {
      const before = await picture(w.tenantId);
      assert.equal(said(await undo(w.org, processId, settlementId)), "409 reversal_needs_daily_review");
      assert.deepEqual(await picture(w.tenantId), before);
    }
    await setTariff(w, true);
    assert.equal((await undo(w.org, p, act.id)).status, 201, "com a tarifa de volta, o mesmo estorno passa");
    assert.equal((await undo(w.org, r.processId, r.settlementId)).status, 201);
    assert.deepEqual([await owed(w, p), await owed(w, r.processId)], [{ due: "700.00", days: 10 }, { due: "1700.00", days: 30 }]);
  });

  test("estorno: ao mesmo tempo que a varredura, cada dia entra uma vez so", async () => {
    const w = await seedTariffed("e1d");
    const p = await parked(w, 10.5);
    const act = await pay(w, p, "450.00", { occurred_at: daysAgo(5).toISOString(), payment_method: "pix" });
    const holder = await holdProcess(w, p);
    const undoing = undo(w.org, p, act.id);
    await untilBlocked(1, "estorno parado no processo");
    const sweeping = sweep(w, p); // já leu os 5 dias sem cobrança e espera a mesma trava
    await untilBlocked(2, "varredura parada no processo");
    await holder.release();
    assert.equal((await undoing).status, 201);
    await sweeping;
    assert.deepEqual(await owed(w, p), { due: "700.00", days: 10 });
  });

  test("estorno em lote real mantém lote e reabre cobranças", async () => {
    const w = await seedWorld("real-lot");
    const p = await newProcess(w);
    await addCharge(w, p, "100.00");
    const act = await pay(w, p, "100.00");
    const eventId = await one(`INSERT INTO auction_events (tenant_id, name, auction_on, created_by, updated_by, client_action_id)
      VALUES ($1::uuid, 'Leilão', CURRENT_DATE, $2::uuid, $2::uuid, $3::uuid) RETURNING id`, w.tenantId, w.org.userId, randomUUID());
    const lotId = await one(`INSERT INTO auction_lots (tenant_id, event_id, process_id, created_by, updated_by)
      VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $4::uuid) RETURNING id`, w.tenantId, eventId, p, w.org.userId);
    await exec(`UPDATE impound_processes SET status = 'LOTTED' WHERE id = $1::uuid`, p);
    const before = await rows(`SELECT status, withdrawn_at, withdraw_reason, withdrawn_by FROM auction_lots WHERE id = $1::uuid`, lotId);
    const result = await undo(w.org, p, act.id);
    assert.equal(result.status, 201, JSON.stringify(result.body));
    assert.deepEqual(await rows(`SELECT status, withdrawn_at, withdraw_reason, withdrawn_by FROM auction_lots WHERE id = $1::uuid`, lotId), before);
    const charges = await rows(`SELECT settled_at FROM process_charges WHERE tenant_id = $1::uuid AND process_id = $2::uuid AND id = ANY($3::uuid[])`, w.tenantId, p, act.chargeIds);
    assert.equal(charges.length, act.chargeIds.length);
    assert.ok(charges.every((charge) => charge.settled_at === null));
  });
  test("estorno após saída real mantém saída e reabre o débito", async () => {
    const w = await seedWorld("outside");
    const r = await readyToLeave(w);
    assert.equal((await release.consume(releaseActor(w), r.processId)).release.status, "COMPLETED");
    const before = await rows(`SELECT status, frozen_at, billing_entered_at, billing_entry_locked_at FROM impound_processes WHERE id = $1::uuid`, r.processId);
    const exits = await rows(`SELECT status, released_at FROM impound_releases WHERE process_id = $1::uuid`, r.processId);
    const reply = await undo(w.org, r.processId, r.act.id, { ...reverseBody(), vehicle_location: "OUTSIDE" });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    assert.deepEqual(await rows(`SELECT status, frozen_at, billing_entered_at, billing_entry_locked_at FROM impound_processes WHERE id = $1::uuid`, r.processId), before);
    assert.deepEqual(await rows(`SELECT status, released_at FROM impound_releases WHERE process_id = $1::uuid`, r.processId), exits);
    const charges = await rows(`SELECT settled_at FROM process_charges WHERE tenant_id = $1::uuid AND process_id = $2::uuid AND id = ANY($3::uuid[])`, w.tenantId, r.processId, r.act.chargeIds);
    assert.equal(charges.length, r.act.chargeIds.length);
    assert.ok(charges.every((charge) => charge.settled_at === null));
  });
  test("estorno após saída indevida devolve veículo ao pátio e ocupa vaga", async () => {
    const w = await seedWorld("inside");
    const r = await readyToLeave(w);
    assert.equal((await release.consume(releaseActor(w), r.processId)).release.status, "COMPLETED");
    const area = await one(`INSERT INTO yard_areas (tenant_id, yard_id, kind, name) VALUES ($1::uuid, $2::uuid, 'BLOCK', 'Quadra') RETURNING id`, w.tenantId, w.yardX);
    const spot = await one(`INSERT INTO yard_spots (tenant_id, area_id, code) VALUES ($1::uuid, $2::uuid, 'A1') RETURNING id`, w.tenantId, area);
    const blocked = await one(`INSERT INTO yard_spots (tenant_id, area_id, code, status) VALUES ($1::uuid, $2::uuid, 'A2', 'BLOCKED') RETURNING id`, w.tenantId, area);
    await exec(`UPDATE impound_processes SET billing_entry_locked_at = now(), billing_entered_at = entered_at - interval '1 day' WHERE id = $1::uuid`, r.processId);
    const before = await picture(w.tenantId);
    assert.equal(said(await undo(w.org, r.processId, r.act.id, { ...reverseBody(), vehicle_location: "IN_YARD", spot_id: blocked })), "409 spot_not_available");
    assert.deepEqual(await picture(w.tenantId), before, "vaga indisponível não altera dinheiro nem custódia");
    const reply = await undo(w.org, r.processId, r.act.id, { ...reverseBody(), vehicle_location: "IN_YARD", spot_id: spot });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    const [process] = await rows(`SELECT status, frozen_at, billing_entry_locked_at, billing_entered_at FROM impound_processes WHERE id = $1::uuid`, r.processId);
    assert.equal(process.status, "ACTIVE_CUSTODY");
    assert.equal(process.frozen_at, null);
    assert.equal(process.billing_entry_locked_at, null);
    assert.equal(process.billing_entered_at, null);
    // A liberação antiga continua concluída, mas o veículo está no pátio: não há saída para consultar.
    assert.deepEqual(await rows(`SELECT status FROM impound_releases WHERE process_id = $1::uuid`, r.processId), [{ status: "COMPLETED" }]);
    await assert.rejects(() => release.get(releaseActor(w), r.processId), (error: any) => error?.reason === "release_not_found");
    const [occupied] = await rows(`SELECT status, current_process_id FROM yard_spots WHERE id = $1::uuid`, spot);
    assert.deepEqual(occupied, { status: "OCCUPIED", current_process_id: r.processId });
    const charges = await rows(`SELECT settled_at FROM process_charges WHERE tenant_id = $1::uuid AND process_id = $2::uuid AND id = ANY($3::uuid[])`, w.tenantId, r.processId, r.act.chargeIds);
    assert.equal(charges.length, r.act.chargeIds.length);
    assert.ok(charges.every((charge) => charge.settled_at === null));
  });
  async function releasedForReversal(tag: string) {
    const w = await seedWorld(tag);
    const { processId, act } = await readyToLeave(w);
    assert.equal((await release.consume(releaseActor(w), processId)).release.status, "COMPLETED");
    const area = await one(`INSERT INTO yard_areas (tenant_id, yard_id, kind, name) VALUES ($1::uuid, $2::uuid, 'BLOCK', 'Quadra') RETURNING id`, w.tenantId, w.yardX);
    const spot = await one(`INSERT INTO yard_spots (tenant_id, area_id, code) VALUES ($1::uuid, $2::uuid, 'A1') RETURNING id`, w.tenantId, area);
    const request = reverseBody();
    const reverse = () => undo(w.org, processId, act.id, { ...request, vehicle_location: "IN_YARD", spot_id: spot });
    const reenter = async (): Promise<{ status: number; reason?: string }> => {
      try {
        await services.impound!.reenterProcess({
          ...w.org2, roles: ["tenant_admin"], permissions: ["impound:read", "impound:create", "impound:transition"],
        }, processId, { client_action_id: randomUUID(), reason: "NEW_REMOVAL" });
        return { status: 201 };
      } catch (error) {
        if (!(error instanceof Error) || !("statusCode" in error) || !("reason" in error)) throw error;
        return { status: Number(error.statusCode), reason: String(error.reason) };
      }
    };
    const passages = () => rows(`SELECT status FROM impound_processes WHERE tenant_id = $1::uuid AND (id = $2::uuid OR origin_process_id = $2::uuid) ORDER BY origin_process_id NULLS FIRST`, w.tenantId, processId);
    return { w, processId, act, spot, request, reverse, reenter, passages };
  }

  for (const kind of ["reentrada", "revogação pós-saída"] as const) {
    test(`N9 banco: retorno por ${kind} recusa o estorno inteiro; OUTSIDE continua permitido`, async () => {
      const { w, processId, act, spot, request, reverse, reenter, passages } = await releasedForReversal("n9-return");
      if (kind === "reentrada") {
        assert.deepEqual(await reenter(), { status: 201 });
      } else {
        // F13 (credential_unit_not_null): credencial só nasce com unidade; unidade sintética é dado de fixture.
        const unit = await one(`INSERT INTO authority_units (tenant_id, kind, name)
          VALUES ($1::uuid, 'ORGAO', 'Unidade de teste') RETURNING id`, w.tenantId);
        const credential = await one(`INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash, authority_unit_id)
          VALUES ($1::uuid, 'Órgão de teste', $2, 'scrypt$1024$8$1$c2FsdA$aGFzaA', $3::uuid) RETURNING id`, w.tenantId, randomUUID(), unit);
        await exec(`INSERT INTO release_authority_decisions (tenant_id, release_id, credential_id, decision, decided_at)
          SELECT tenant_id, id, $3::uuid, 'APPROVED', now() FROM impound_releases
          WHERE tenant_id = $1::uuid AND process_id = $2::uuid`, w.tenantId, processId, credential);
        const view = await release.revert({
          ...releaseActor(w), ...w.org2, permissions: ["impound:read", "impound:transition", "impound:create", "release:revert"],
        }, processId, { client_action_id: randomUUID(), reason: "Reanálise", reference: "OF" });
        assert.ok(view.returnProcessId);
      }
      const before = await picture(w.tenantId);
      const beforeSpot = await rows(`SELECT * FROM yard_spots WHERE id = $1::uuid`, spot);
      const outcome = await reverse();
      assert.deepEqual([said(outcome), ...(await passages()).map(({ status }) => status)], ["409 reversal_return_in_progress", "RELEASED", "IN_REMOVAL"]);
      assert.deepEqual(await picture(w.tenantId), before);
      assert.deepEqual(await rows(`SELECT * FROM yard_spots WHERE id = $1::uuid`, spot), beforeSpot);
      assert.equal(said(await undo(w.org, processId, act.id, { ...request, vehicle_location: "OUTSIDE" })), "201 ok");
      assert.deepEqual(await passages(), [{ status: "RELEASED" }, { status: "IN_REMOVAL" }]);
    });
  }

  for (const status of ["CLOSED", "CANCELLED"] as const) {
    test(`N9 banco: retorno ${status} permite estornar no pátio`, async () => {
      const { w, processId, reverse, reenter, passages } = await releasedForReversal("n9-terminal");
      assert.deepEqual(await reenter(), { status: 201 });
      await exec(`UPDATE impound_processes SET status = $3 WHERE tenant_id = $1::uuid AND origin_process_id = $2::uuid`, w.tenantId, processId, status);
      assert.equal(said(await reverse()), "201 ok");
      assert.deepEqual(await passages(), [{ status: "ACTIVE_CUSTODY" }, { status }]);
    });
  }

  for (const first of ["reentrada", "estorno"] as const) {
    test(`N9 banco: corrida com ${first} na frente da trava do processo`, async () => {
      const { w, processId, reverse, reenter, passages } = await releasedForReversal("n9-race");
      const gate = await holdProcess(w, processId);
      const reverseFirst = first === "estorno";
      type RaceReply = Reply | Awaited<ReturnType<typeof reenter>>;
      const lead = captureSettled<RaceReply>((reverseFirst ? reverse : reenter)());
      let follow: typeof lead | undefined;
      try {
        await untilBlocked(1, first);
        follow = captureSettled<RaceReply>((reverseFirst ? reenter : reverse)());
        await untilBlocked(2, first);
      } finally {
        await gate.release();
      }
      const [reversed, reentered] = reverseFirst ? [await lead, await follow] : [await follow, await lead];
      assert.ok(reversed?.status === "fulfilled" && "body" in reversed.value, JSON.stringify(reversed));
      assert.ok(reentered?.status === "fulfilled" && !("body" in reentered.value), JSON.stringify(reentered));
      assert.equal(said(reversed.value), reverseFirst ? "201 ok" : "409 reversal_return_in_progress");
      assert.deepEqual(reentered.value, reverseFirst ? { status: 409, reason: "reentry_origin_not_exited" } : { status: 201 });
      assert.deepEqual(await passages(), reverseFirst ? [{ status: "ACTIVE_CUSTODY" }] : [{ status: "RELEASED" }, { status: "IN_REMOVAL" }]);
      assert.equal((await money(w, processId)).reversals, reverseFirst ? 1 : 0);
    });
  }

  async function purge(tenantId: string): Promise<void> {
    await admin.$transaction(async (tx: any) => {
      await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
      await tx.$executeRawUnsafe(`DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE tenant_id = $1::uuid)`, tenantId);
      for (const table of [
        "impound_settlement_reversals", "impound_manual_settlement_lines", "impound_manual_settlements", "fiscal_documents",
        "financial_title_changes", "financial_entries", "financial_cash_sessions", "financial_titles", "financial_period_closes", "release_requirement_checks",
        "auction_lots", "auction_events", "release_authority_reversals", "release_authority_decisions", "authority_credentials", "authority_units", "impound_releases", "impound_late_entry_grants", "process_charges", "impound_outbox_events", "custody_events", "impound_reentries", "impound_processes", "attachments",
        "yard_spots", "yard_areas", "yards", "branches", "financial_accounts", "tariffs", "price_tables", "jurisdiction_profiles", "service_catalog", "user_permission_grants", "user_role_assignments", "roles", "user_access_scopes", "users", "audit_logs",
      ]) {
        await tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = $1::uuid`, tenantId);
      }
    });
    await admin.tenant.deleteMany({ where: { id: tenantId } });
  }
}
