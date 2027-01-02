import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
// B-PAGOU-PARA-DIARIA (F1) — quitou tudo, a diária para no dia do pagamento: no PostgreSQL real, pela ROTA, com sessão de
// verdade e sob papel NOSUPERUSER NOBYPASSRLS. Reboque 200 e diária 50, voltas de 24 horas; toda entrada fica meia volta
// depois do dia cheio (há 10,5 dias = 10 diárias). Corrida é barreira observada em pg_stat_activity, nunca relógio.
// Tudo o que o teste usa, ele semeia: passa em banco só migrado, sem seed. As contas de calendário estão na suíte de memória.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after, before } from "node:test";

import { attachReleaseDocument } from "./helpers/release-approval-document.js";
import { closeServer, createEphemeralRole, getBaseUrl, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { buildApplicationName, captureSettled, countBlockedStatements, waitForOwnBlockedStatement, withApplicationName } from "./helpers/pg-barrier.js";
import { recipientForStart } from "./helpers/release-recipient-start.js";

const connectionString = process.env.DATABASE_URL;
const applicationName = buildApplicationName("pagou-para");
const DAY = 86_400_000;
const PERMISSIONS = [
  "impound:read", "impound:transition", "charging:read", "charging:create", "charging:settle", "charging:reverse_settlement",
  "release:process", "release:approve", "screen:impound_charges", "screen:impound_settlement",
];

type Json = Record<string, any>;
type Person = { readonly tenantId: string; readonly userId: string; readonly token: string };
type Reply = { readonly status: number; readonly body: Json };

if (!connectionString) {
  test("quitou, parou: PostgreSQL exige DATABASE_URL", { skip: "Defina DATABASE_URL para executar a suíte -db." });
} else {
  const connection = withApplicationName(connectionString, applicationName);
  const tenants: string[] = [];
  let admin: any;
  let role: EphemeralRole;
  let server: Server;
  let baseUrl = "";
  let charge: any;
  let release: any;
  let signAccessToken: (claims: any) => Promise<string>;

  before(async () => {
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET ??= "dev-only-change-me";
    process.env.JWT_EXPIRES_IN ??= "15m";
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connection);
    role = await createEphemeralRole(admin, connection);
    assert.deepEqual(await role.client.$queryRawUnsafe(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`), [{ rolsuper: false, rolbypassrls: false }]);
    (globalThis as { prisma?: unknown }).prisma = role.client;
    const [{ env }, { createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, auth, charging, releasing] = await Promise.all([
      import("../src/config/env.js"),
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/auth/index.js"),
      import("../src/modules/charging/charge.service.js"),
      import("../src/modules/release/release.service.js"),
    ]);
    (env as unknown as { CORE_SAAS_PERSISTENCE: string }).CORE_SAAS_PERSISTENCE = "prisma";
    signAccessToken = auth.signAccessToken;
    charge = await charging.createDefaultChargeService();
    release = await releasing.createDefaultReleaseService();
    server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(role.client as never), role.client as never)).listen(0, "127.0.0.1");
    baseUrl = `${await getBaseUrl(server)}/api/v1`;
  });

  after(async () => {
    if (server) await closeServer(server);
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

  const rows = (sql: string, ...params: unknown[]): Promise<Json[]> => admin.$queryRawUnsafe(sql, ...params);
  const exec = (sql: string, ...params: unknown[]): Promise<number> => admin.$executeRawUnsafe(sql, ...params);
  const one = async (sql: string, ...params: unknown[]): Promise<string> => (await rows(sql, ...params))[0]!.id as string;

  async function purge(tenantId: string): Promise<void> {
    const tables = await rows(
      `SELECT DISTINCT c.table_name AS name FROM information_schema.columns c
       JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
       WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND c.data_type = 'uuid' AND c.table_name <> 'tenants'`,
    );
    await admin.$transaction(async (tx: any) => {
      await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
      await tx.$executeRawUnsafe(`DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE tenant_id = $1::uuid)`, tenantId);
      for (const { name } of tables) await tx.$executeRawUnsafe(`DELETE FROM "${name}" WHERE tenant_id = $1::uuid`, tenantId);
    }, { timeout: 60_000 });
    await admin.tenant.deleteMany({ where: { id: tenantId } });
  }

  async function seedWorld() {
    const slug = `pagou-${randomUUID().slice(0, 8)}`;
    const tenantId = (await admin.tenant.create({ data: { name: slug, slug, modules: ["dashboard", "patios", "impound", "finance", "users", "audit"] } })).id as string;
    tenants.push(tenantId);
    const branch = await one(`INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, 'Filial', 'F1') RETURNING id`, tenantId);
    const yard = (name: string) => one(`INSERT INTO yards (tenant_id, branch_id, name, address) VALUES ($1::uuid, $2::uuid, $3, 'Rua 1') RETURNING id`, tenantId, branch, name);
    const [yardX, yardY] = [await yard("Pátio X"), await yard("Pátio Y")];
    const account = await one(
      `INSERT INTO financial_accounts (tenant_id, name, kind, currency, opening_balance, status, is_active) VALUES ($1::uuid, 'Conta', 'bank', 'BRL', 0, 'active', true) RETURNING id`, tenantId);
    await exec(`UPDATE yards SET financial_account_id = $1::uuid WHERE tenant_id = $2::uuid`, account, tenantId);
    const catalog = await one(`INSERT INTO service_catalog (tenant_id, name) VALUES ($1::uuid, 'Diária') RETURNING id`, tenantId);
    const table = await one(`INSERT INTO price_tables (tenant_id, name, status) VALUES ($1::uuid, 'Tabela', 'published') RETURNING id`, tenantId);
    await exec(`INSERT INTO tariffs (tenant_id, price_table_id, service_catalog_id, name, unit_price, origin, billing_mode) VALUES ($1::uuid, $2::uuid, $3::uuid, 'Diária', 50, 'test', 'DAILY')`, tenantId, table, catalog);
    const profile = await one(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap, daily_service_catalog_id) VALUES ($1::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS', $2::uuid) RETURNING id`,
      tenantId, catalog);
    const manager = await admin.role.create({ data: { tenant_id: tenantId, key: "manager", name: "Gestor", scope: "tenant" } });
    for (const key of PERMISSIONS) await admin.rolePermission.create({ data: { role_id: manager.id, permission_id: (await ensurePermission(admin, key)).id } });
    const person = async (yardId?: string): Promise<Person> => {
      const email = `${randomUUID().slice(0, 8)}@example.invalid`;
      const { id: userId } = await admin.user.create({ data: { tenant_id: tenantId, name: "Pessoa", email, status: "active" } });
      await admin.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: userId, role_id: manager.id } });
      await admin.userAccessScope.create({ data: { tenant_id: tenantId, user_id: userId, scope_type: yardId ? "YARD" : "ORGANIZATION", yard_id: yardId ?? null, created_by: userId, updated_by: userId } });
      return { tenantId, userId, token: await signAccessToken({ user_id: userId, tenant_id: tenantId, email, roles: ["manager"] }) };
    };
    return { tenantId, yardX, yardY, account, profile, org: await person(), org2: await person(), other: await person(yardY) };
  }
  type World = Awaited<ReturnType<typeof seedWorld>>;

  async function call(who: Person, method: string, route: string, body?: unknown): Promise<Reply> {
    const response = await fetch(baseUrl + route, {
      method,
      headers: { "content-type": "application/json", authorization: `Bearer ${who.token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? (JSON.parse(text) as Json) : {} };
  }
  const said = (reply: Reply): string => `${reply.status} ${reply.body.error?.reason ?? "ok"}`;

  const later = (days: number): Date => new Date(Date.now() + days * DAY);
  const sweep = async (w: World, processId: string, now = new Date()): Promise<number> => (await charge.accrueProcess(w.tenantId, processId, now)).accrued;
  const actor = (w: World, who: Person = w.org) => ({ tenantId: w.tenantId, userId: who.userId, roles: ["manager"], permissions: PERMISSIONS });

  /** Veículo no pátio X há `days` dias, com reboque de 200 e as diárias lançadas pela varredura. */
  async function parked(w: World, days = 10.5): Promise<string> {
    const hash = "a".repeat(64);
    const id = await one(
      `INSERT INTO impound_processes (owner_name, vehicle_plate, vehicle_model, vehicle_color, tenant_id, profile_id, yard_id, origin_authority, vehicle_unidentified, unidentified_reason, status, entered_at, custody_seq_head, custody_hash_head)
       VALUES ('Pessoa proprietária', 'ABC1D23', 'Modelo sintético', 'Prata', $1::uuid, $2::uuid, $3::uuid, 'Autoridade', true, 'Placa adulterada', 'ACTIVE_CUSTODY', $4, 1, $5) RETURNING id`,
      w.tenantId, w.profile, w.yardX, later(-days), hash);
    await exec(
      `INSERT INTO custody_events (tenant_id, process_id, seq, type, payload, occurred_at, prev_hash, hash) VALUES ($1::uuid, $2::uuid, 1, 'STATUS_CHANGE', '{"from":null,"to":"IN_REMOVAL"}'::jsonb, now(), $3, $4)`,
      w.tenantId, id, "b".repeat(64), hash);
    await fee(w, id, "200.00");
    await sweep(w, id);
    return id;
  }

  async function fee(w: World, processId: string, amount: string): Promise<string> {
    const reply = await call(w.org, "POST", `/impound-processes/${processId}/charges`, { kind: "ADDITIONAL", quantity: "1", unit_amount: amount });
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    return reply.body.data.id as string;
  }

  /** O tempo passa: as datas que o processo guarda ficam `days` dias mais velhas. */
  async function age(w: World, processId: string, days: number): Promise<void> {
    await admin.$transaction(async (tx: any) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
      const back = "- make_interval(days => $3::int)";
      const run = (sql: string, key: "id" | "process_id") => tx.$executeRawUnsafe(`${sql} WHERE tenant_id = $1::uuid AND ${key} = $2::uuid`, w.tenantId, processId, days);
      await run(`UPDATE impound_processes SET entered_at = entered_at ${back}, daily_paid_stop_at = daily_paid_stop_at ${back}, daily_paid_stop_recorded_at = daily_paid_stop_recorded_at ${back}`, "id");
      await run(`UPDATE process_charges SET ref_date = ref_date - $3::int, settled_at = settled_at ${back}`, "process_id");
      await run(`UPDATE impound_manual_settlements SET paid_at = paid_at ${back}, created_at = created_at ${back}`, "process_id");
    });
  }

  const settle = (who: Person, w: World, processId: string, amount: string, extra: Json = {}) =>
    call(who, "POST", `/impound-processes/${processId}/charges/settle`, { account_id: w.account, payment_method: "pix", amount, client_action_id: randomUUID(), ...extra });
  async function pay(w: World, processId: string, amount: string, extra: Json = {}): Promise<string> {
    const reply = await settle(w.org, w, processId, amount, extra);
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    return reply.body.data.settlement.id as string;
  }
  const undo = (who: Person, processId: string, settlementId: string) =>
    call(who, "POST", `/impound-processes/${processId}/settlement-receipt/${settlementId}/reverse`, { client_action_id: randomUUID(), reason: "Quitação lançada errada" });

  /** O que o balcão cobra em `now`, e os dias com diária de valor: cada dia uma vez só. */
  async function owed(w: World, processId: string, now = new Date()): Promise<[string, number]> {
    const [row] = await rows(
      `SELECT count(*)::int AS days, count(DISTINCT d.ref_date)::int AS distinct_days FROM process_charges d
       WHERE d.tenant_id = $1::uuid AND d.process_id = $2::uuid AND d.kind = 'DAILY'
         AND d.total_amount + COALESCE((SELECT SUM(a.total_amount) FROM process_charges a WHERE a.adjustment_of_charge_id = d.id), 0) > 0`,
      w.tenantId, processId);
    assert.equal(row!.days, row!.distinct_days, "nenhum dia em dobro");
    return [(await charge.getSettlementPreview(actor(w), processId, now)).amount, row!.days];
  }
  const stop = async (processId: string): Promise<Json> =>
    (await rows(`SELECT daily_paid_stop_at AS at, daily_paid_stop_recorded_at AS recorded FROM impound_processes WHERE id = $1::uuid`, processId))[0]!;
  const RUNNING = { at: null, recorded: null };

  /** Segura o processo em modo compartilhado: as leituras passam, os atos param no FOR UPDATE até a volta ser chamada. */
  async function hold(processId: string): Promise<() => Promise<void>> {
    let free!: () => void;
    let ready!: () => void;
    const freed = new Promise<void>((resolve) => { free = resolve; });
    const holding = new Promise<void>((resolve) => { ready = resolve; });
    const tx = captureSettled(admin.$transaction(async (inner: any) => {
      await inner.$queryRawUnsafe(`SELECT id FROM impound_processes WHERE id = $1::uuid FOR SHARE`, processId);
      ready();
      await freed;
    }, { timeout: 60_000, maxWait: 10_000 }));
    await holding;
    return async () => {
      free();
      assert.equal((await tx).status, "fulfilled");
    };
  }
  async function untilBlocked(count: number, label: string): Promise<void> {
    const where = { applicationName, fragment: "impound_processes" };
    await waitForOwnBlockedStatement(admin, { ...where, label });
    const deadline = Date.now() + 15_000;
    while ((await countBlockedStatements(admin, where)) < count) {
      assert.ok(Date.now() < deadline, `${label}: ${count} atos parados na trava do processo`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  test("quitou tudo pela rota: espera, abre a liberacao e sai sem pagar mais", async () => {
    const w = await seedWorld();
    const p = await parked(w);
    assert.deepEqual(await owed(w, p), ["700.00", 10]);
    await pay(w, p, "700.00");
    const unpaid = await parked(w); // outro veículo, sem pagar: a volta da organização continua cobrando o dele
    const scan = await charge.accrueTenantScan(w.tenantId, later(14));
    assert.deepEqual([scan.accrued, scan.errors], [14, 0], "14 diárias, todas do veículo que não pagou");
    assert.deepEqual([await owed(w, p, later(14)), await owed(w, unpaid, later(14))], [["0.00", 10], ["1400.00", 24]]);

    await age(w, p, 14);
    assert.equal(await sweep(w, p), 0);
    await release.start(actor(w), p, { ...recipientForStart, recipient_name: "Quem Retira" });
    await release.approve(actor(w), p, { authority_reference: "AUT", ...(await attachReleaseDocument(w.org, p, admin)) });
    await release.setRecipient(actor(w), p, { recipient_phone: "11987654321", recipient_street: "Rua Um" });
    assert.equal((await release.consume(actor(w), p)).release.status, "COMPLETED", "sai duas semanas depois, sem pagar mais");
  });

  test("outra organizacao e outro patio nao param nem religam a conta", async () => {
    const [w, b] = [await seedWorld(), await seedWorld()];
    const p = await parked(w);
    for (const who of [w.other, b.org]) {
      assert.equal(said(await settle(who, w, p, "700.00")), "404 process_not_found");
      assert.deepEqual(await stop(p), RUNNING);
    }
    const act = await pay(w, p, "700.00");
    const stopped = await stop(p);
    assert.ok(stopped.at && stopped.recorded);
    for (const who of [w.other, b.org]) {
      assert.equal(said(await undo(who, p, act)), "404 settlement_not_found");
      assert.deepEqual(await stop(p), stopped);
    }
    // Sob a RLS, o contexto da organização B não alcança o processo de A nem quando o pedido traz o id de A.
    const [{ withTenantRls }, { PrismaChargeRepository }] = await Promise.all([import("../src/database/rls.js"), import("../src/modules/charging/charge-prisma.repository.js")]);
    const resume = (context: string) =>
      withTenantRls(role.client as never, context, (tx) =>
        new PrismaChargeRepository(tx).resumeDailiesAfterReversal({ tenantId: w.tenantId, processId: p, reversedActRecordedAt: new Date(0) }));
    await resume(b.tenantId);
    assert.deepEqual(await stop(p), stopped);
    await resume(w.tenantId);
    assert.deepEqual(await stop(p), RUNNING, "controle: no contexto certo a mesma escrita alcança");
  });

  test("estornou o recibo: os dias voltam, uma vez so", async () => {
    const w = await seedWorld();
    const p = await parked(w);
    const first = await pay(w, p, "700.00");
    const extra = await fee(w, p, "80.00");
    const stopped = await stop(p);
    const second = await pay(w, p, "80.00", { charge_ids: [extra] });
    assert.deepEqual(await stop(p), stopped, "a taxa paga depois não empurra a parada");
    assert.equal((await undo(w.org, p, second)).status, 201);
    assert.deepEqual(await stop(p), stopped, "nem o estorno dela religa a conta");
    assert.deepEqual(await owed(w, p, later(5)), ["80.00", 10]);

    await age(w, p, 4);
    // Recusado depois de religar e lançar os dias: a transação devolve tudo.
    await exec(`UPDATE financial_entries SET reconciled = true, reconciled_at = now() WHERE tenant_id = $1::uuid`, w.tenantId);
    const kept = await stop(p);
    assert.equal(said(await undo(w.org, p, first)), "422 entry_reconciled");
    assert.deepEqual([await stop(p), await owed(w, p)], [kept, ["80.00", 10]]);
    await exec(`UPDATE financial_entries SET reconciled = false, reconciled_at = NULL WHERE tenant_id = $1::uuid`, w.tenantId);

    assert.equal((await undo(w.org, p, first)).status, 201);
    assert.deepEqual([await stop(p), await owed(w, p)], [RUNNING, ["980.00", 14]], "200 + 80 + 14 diárias, desde o dia do pagamento");
    assert.equal(await sweep(w, p), 0, "a varredura não repete dia");
    assert.equal(said(await undo(w.org, p, first)), "409 settlement_already_reversed");
    // quitar × estornar × quitar
    await pay(w, p, "980.00");
    assert.equal(await sweep(w, p, later(14)), 0);
    assert.deepEqual(await owed(w, p, later(14)), ["0.00", 14]);
  });

  test("pagamento e varredura ao mesmo tempo", async () => {
    const w = await seedWorld();
    // A varredura vê um dia que vence logo depois do pagamento: já leu a conta correndo e espera a mesma trava.
    for (let round = 0; round < 8; round += 1) {
      const p = await parked(w);
      const free = await hold(p);
      const sweepFirst = round % 2 === 0;
      const acts: Array<Promise<unknown>> = [];
      const start = [() => sweep(w, p, later(1)), () => settle(w.org, w, p, "700.00")];
      for (const act of sweepFirst ? start : start.reverse()) {
        acts.push(act());
        await untilBlocked(acts.length, `rodada ${round}`);
      }
      await free();
      const paid = (await Promise.all(acts))[sweepFirst ? 1 : 0] as Reply;
      assert.equal(paid.status, 200, JSON.stringify(paid.body));
      assert.equal(await sweep(w, p, later(3)), 0, `rodada ${round}: nada nasce depois da parada`);
      assert.deepEqual(await owed(w, p, later(3)), ["0.00", 10], `rodada ${round}, ${sweepFirst ? "varredura" : "pagamento"} na frente`);
    }
    // Sem barreira, na ordem que der, com um dia já vencido que a varredura ainda não tinha lançado: ele não se perde.
    for (let round = 0; round < 12; round += 1) {
      const p = await parked(w, 9.5);
      await age(w, p, 1);
      const [paid] = await Promise.all([settle(w.org, w, p, "650.00"), sweep(w, p)]);
      await sweep(w, p, later(3));
      const [due, days] = await owed(w, p, later(3));
      if (paid.status === 200) assert.deepEqual([due, days], ["50.00", 10], "o 10º dia venceu antes do pagamento");
      else assert.deepEqual([said(paid), due, days], ["409 amount_mismatch", "850.00", 13], "o dia entrou primeiro: o valor mudou, ninguém pagou e a conta corre");
    }
  });

  test("estorno e varredura ao mesmo tempo: cada dia uma vez so", async () => {
    const w = await seedWorld();
    for (let round = 0; round < 6; round += 1) {
      const p = await parked(w);
      const act = await pay(w, p, "700.00");
      await age(w, p, 4);
      const free = await hold(p);
      const undoing = undo(w.org, p, act);
      await untilBlocked(1, "estorno parado no processo");
      const early = sweep(w, p, later(1)); // ainda vê a conta parada
      if (round % 2 === 0) await early;
      await free();
      const late = sweep(w, p, later(1)); // no meio do estorno
      assert.equal((await undoing).status, 201);
      await Promise.all([early, late]);
      await sweep(w, p, later(1));
      assert.deepEqual(await owed(w, p, later(1)), ["950.00", 15], "200 + 15 diárias");
    }
  });

  test("quitado: a parada sobrevive a saida para reparo e a volta", async () => {
    const w = await seedWorld();
    const r = await parked(w);
    await pay(w, r, "700.00");
    const dossier = { repair_deadline: later(20).toISOString(), recipient_name: "Oficina", recipient_phone: "11987654321", recipient_street: "Rua Um" };
    await release.startForRepair(actor(w), r, dossier);
    await release.approve(actor(w), r, { authority_reference: "AUT", ...(await attachReleaseDocument(w.org, r, admin)) });
    assert.equal((await release.startForRepair(actor(w), r, {})).transitioned, true);
    await release.returnFromRepair(actor(w), r);
    assert.equal(await sweep(w, r, later(5)), 0);
    assert.deepEqual(await owed(w, r, later(5)), ["0.00", 10]);
  });

  test("quitado com a liberacao aberta e depois revogada: a diaria nao volta", async () => {
    const w = await seedWorld();
    const v = await parked(w);
    await release.start(actor(w), v, { ...recipientForStart, recipient_name: "Quem Retira" });
    await release.approve(actor(w), v, { authority_reference: "AUT", ...(await attachReleaseDocument(w.org, v, admin)) });
    await pay(w, v, "700.00");
    const [frozen] = await rows(`SELECT frozen_at FROM impound_processes WHERE id = $1::uuid`, v);
    assert.deepEqual((await stop(v)).at, frozen!.frozen_at, "a parada é a do congelamento");
    // Revogar exige a decisão da autoridade registrada, e outra pessoa que não quem aprovou.
    // F13 (credential_unit_not_null): credencial só nasce com unidade; unidade sintética é dado de fixture.
    const unit = await one(`INSERT INTO authority_units (tenant_id, kind, name) VALUES ($1::uuid, 'ORGAO', 'Unidade') RETURNING id`, w.tenantId);
    const credential = await one(`INSERT INTO authority_credentials (tenant_id, authority_name, username, password_hash, authority_unit_id) VALUES ($1::uuid, 'Autoridade', $2, 'sem-senha', $3::uuid) RETURNING id`, w.tenantId, randomUUID(), unit);
    await exec(
      `INSERT INTO release_authority_decisions (tenant_id, release_id, credential_id, decision, decided_at) SELECT tenant_id, id, $2::uuid, 'APPROVED', now() FROM impound_releases WHERE process_id = $1::uuid`,
      v, credential);
    await release.revert(actor(w, w.org2), v, { reason: "Documento vencido", reference: "OF-1", client_action_id: randomUUID() });
    assert.equal(await sweep(w, v, later(5)), 0);
    assert.deepEqual(await owed(w, v, later(5)), ["0.00", 10]);
  });

  test("dispensado sem ninguem pagar, a conta corre; com o reboque pago, o acerto de valor zero para", async () => {
    const w = await seedWorld();
    for (const paid of [false, true]) {
      const d = await parked(w, 2.5);
      const open = await rows(`SELECT id, kind, total_amount::text AS value FROM process_charges WHERE process_id = $1::uuid`, d);
      if (paid) await pay(w, d, "200.00", { charge_ids: [open.find((line) => line.kind === "ADDITIONAL")!.id] });
      for (const line of open.filter((item) => !paid || item.kind === "DAILY")) {
        const waived = await call(w.org, "POST", `/impound-processes/${d}/charges`, {
          kind: "ADJUSTMENT", unit_amount: line.value, total_amount: `-${line.value}`, adjustment_of_charge_id: line.id, description: "Dispensa autorizada pela gerência",
        });
        assert.equal(waived.status, 201, JSON.stringify(waived.body));
      }
      const zero = await call(w.org, "POST", `/impound-processes/${d}/charges/settle`, { amount: "0.00", client_action_id: randomUUID() });
      assert.equal(zero.status, 200, JSON.stringify(zero.body));
      assert.equal(await sweep(w, d, later(3)), paid ? 0 : 3);
    }
  });

  test("pago e abandonado: arremate e inadimplencia nao religam a conta", async () => {
    const w = await seedWorld();
    const a = await parked(w);
    await pay(w, a, "700.00");
    await age(w, a, 5);
    await exec(`UPDATE impound_processes SET status = 'AUCTIONED', frozen_at = now() WHERE id = $1::uuid`, a);
    assert.equal(await sweep(w, a), 0);
    assert.equal((await charge.getCascadeExpenseClaim(w.tenantId, a)).claimCents, 0, "nada de diária a cobrar da venda");
    await exec(`UPDATE impound_processes SET status = 'LOTTED', frozen_at = NULL WHERE id = $1::uuid`, a);
    assert.equal(await sweep(w, a, later(5)), 0);
  });
}
