import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
// B-GRV-COBRANCA-MANUAL-REENVIO — reenviar uma cobrança lançada à mão não cobra o cliente duas vezes. Pela ROTA REAL, no
// PostgreSQL, sob papel efêmero NOSUPERUSER NOBYPASSRLS. O retrato de cada caso conta cobranças, eventos da cadeia de
// custódia, auditorias e o saldo da guia: é o dinheiro que o balcão cobra.
//   T-01 reenvio em sequência (os 4 lançamentos sem item) e o reenvio depois de quitada, com liberação aberta e com nota;
//   T-02 item do catálogo com a tarifa trocada, e a chave relida quando a tentativa é recusada no meio;
//   T-03 corridas: no mesmo processo, no índice, com o primeiro desfeito e em processos diferentes;
//   T-04 a mesma chave com outro dado, campo a campo; T-05 pátio e organização; T-06 a conta não muda com a chave;
//   T-07 composição da entrada e reboque seguem gravando uma vez.
// Nenhum relógio decide ordem: as corridas param em travas do Postgres e são vistas em `pg_stat_activity`.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after } from "node:test";

import pg from "pg";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import {
  assertApplicationNamePropagated,
  buildApplicationName,
  waitForOwnBlockedOrSettled,
  withApplicationName,
} from "./helpers/pg-barrier.js";
import { attachReleaseDocument } from "./helpers/release-approval-document.js";
import { recipientForStart } from "./helpers/release-recipient-start.js";

const databaseUrl = process.env.DATABASE_URL;
const applicationName = buildApplicationName("cobranca-manual-reenvio");
const PERMISSIONS = [
  "charging:create",
  "charging:entry_items",
  "charging:read",
  "charging:settle",
  "impound:read",
  "impound:transition",
  "release:process",
  "release:approve",
  "screen:impound_charges",
  "screen:impound_settlement",
].join(",");

type Json = Record<string, any>;
type Actor = { readonly tenantId: string; readonly userId: string };
type Reply = { readonly status: number; readonly body: Json };

if (!databaseUrl) {
  test("B-GRV-COBRANCA-MANUAL-REENVIO exige DATABASE_URL", { skip: "Defina DATABASE_URL para os testes -db." });
} else {
  const connectionString = withApplicationName(databaseUrl, applicationName);
  let admin: any;
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let baseUrl = "";
  let setHooks: ((hooks?: Json) => void) | undefined;
  let gateReader: ((actor: any, processId: string) => Promise<unknown>) | undefined;
  const tenants: string[] = [];

  after(async () => {
    setHooks?.({});
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
    await drainCloudUsageBestEffortForTests();
    await role?.drop();
    if (admin && tenants.length > 0) await purgeTenants(admin, tenants);
    await admin?.$disconnect();
    delete (globalThis as { prisma?: unknown }).prisma;
  });

  async function call(actor: Actor, method: string, route: string, body?: unknown): Promise<Reply> {
    const versioned = method === "POST" && /^(\/impound-processes\/[^/]+\/release)\/(?:recipient|transport|consume)$/.exec(route);
    if (versioned) {
      const current = await call(actor, "GET", versioned[1]!);
      const version = current.body.data?.version;
      if (current.status !== 200 || typeof version !== "string") throw new Error(`Falha lendo versão: ${current.status}`);
      body = { ...(body as Record<string, unknown>), expected_version: version };
    }
    const response = await fetch(`${baseUrl}/api/v1${route}`, {
      method,
      headers: {
        "content-type": "application/json",
        "x-tenant-id": actor.tenantId,
        "x-user-id": actor.userId,
        "x-role": "tenant_admin",
        "x-permissions": PERMISSIONS,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? (JSON.parse(text) as Json) : {} };
  }

  const rows = async <T>(sql: string, ...params: unknown[]): Promise<T[]> => (await admin.$queryRawUnsafe(sql, ...params)) as T[];
  const one = async (sql: string, ...params: unknown[]): Promise<string> => (await rows<{ id: string }>(sql, ...params))[0]!.id;
  const exec = (sql: string, ...params: unknown[]) => admin.$executeRawUnsafe(sql, ...params);

  type World = Awaited<ReturnType<typeof seedWorld>>;

  async function seedWorld(tag: string) {
    const slug = `reenvio-${tag}-${randomUUID().slice(0, 8)}`;
    const tenantId = await one(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, slug);
    tenants.push(tenantId);
    const branchId = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, tenantId);
    const yard = (name: string) =>
      one(`INSERT INTO yards (tenant_id, branch_id, name, address, city_ibge_code) VALUES ($1::uuid, $3::uuid, $2, 'Rua 1', '3550308') RETURNING id`, tenantId, name, branchId);
    const yardX = await yard("Pátio X");
    const yardY = await yard("Pátio Y");
    const user = (name: string) =>
      one(`INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, $2, $3, 'active') RETURNING id`, tenantId, name, `${slug}-${name}@example.invalid`);
    const op = await user("op");
    const ao = await user("ao");
    await exec(
      `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by) VALUES ($1::uuid, $2::uuid, 'YARD', $3::uuid, $2::uuid, $2::uuid)`,
      tenantId, op, yardX,
    );
    await exec(
      `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by) VALUES ($1::uuid, $2::uuid, 'ORGANIZATION', $2::uuid, $2::uuid)`,
      tenantId, ao,
    );
    const profile = await one(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap)
       VALUES ($1::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id`,
      tenantId,
    );
    const catalog = (name: string, custodyProfile: string | null = null, allowance: number | null = null) =>
      one(
        `INSERT INTO service_catalog (tenant_id, name, custody_profile_id, free_allowance, is_active) VALUES ($1::uuid, $2, $3::uuid, $4::numeric, true) RETURNING id`,
        tenantId, name, custodyProfile, allowance,
      );
    const km = await catalog("Km rodado", null, 10);
    const kmExtra = await catalog("Km de retorno", null, 10);
    const porValor = await catalog("Despesa avulsa");
    const removal = await catalog("Guincho", profile);
    const table = await one(`INSERT INTO price_tables (tenant_id, name, status) VALUES ($1::uuid, 'Tabela', 'published') RETURNING id`, tenantId);
    for (const [serviceId, price, mode] of [
      [km, "2.50", "DISTANCE"],
      [kmExtra, "2.50", "DISTANCE"],
      [porValor, "0.00", "AMOUNT"],
      [removal, "100.00", "UNIT"],
    ] as const) await newTariff(tenantId, table, serviceId, price, mode);
    const account = await one(
      `INSERT INTO financial_accounts (tenant_id, name, kind, currency, opening_balance, status, is_active)
       VALUES ($1::uuid, 'Caixa', 'cash', 'BRL', 0, 'active', true) RETURNING id`,
      tenantId,
    );
    await exec(`UPDATE yards SET financial_account_id = $1::uuid WHERE tenant_id = $2::uuid`, account, tenantId);
    // B-J4: receber em dinheiro no balcão exige caixa aberto no pátio.
    await exec(
      `INSERT INTO financial_cash_sessions (tenant_id, yard_id, account_id, opening_amount, opened_by) SELECT tenant_id, id, $1::uuid, 0, $2::uuid FROM yards WHERE tenant_id = $3::uuid`,
      account, ao, tenantId,
    );
    return { tenantId, yardX, yardY, profile, km, kmExtra, porValor, removal, table, account, op: { tenantId, userId: op }, ao: { tenantId, userId: ao } };
  }

  const newTariff = (tenantId: string, table: string, serviceId: string, price: string, mode: string) =>
    exec(
      `INSERT INTO tariffs (tenant_id, price_table_id, service_catalog_id, name, unit_price, origin, billing_mode) VALUES ($1::uuid, $2::uuid, $3::uuid, 'Tarifa', $4::numeric, 'test', $5)`,
      tenantId, table, serviceId, price, mode,
    );

  // Processo no pátio, com as linhas já lançadas pedidas pelo caso (reboque de 100,00; diária de 50,00).
  async function newProcess(w: World, options: { yard?: string; removal?: boolean; daily?: boolean } = {}) {
    const id = await one(
      `INSERT INTO impound_processes (owner_name, vehicle_plate, vehicle_model, vehicle_color, tenant_id, profile_id, yard_id, vehicle_unidentified, unidentified_reason, status, entered_at, origin_authority)
       VALUES ('Pessoa proprietária', 'ABC1D23', 'Modelo sintético', 'Prata', $1::uuid, $2::uuid, $3::uuid, true, 'Aguardando vistoria', 'ACTIVE_CUSTODY', now(), 'Órgão') RETURNING id`,
      w.tenantId, w.profile, options.yard ?? w.yardX,
    );
    const removalId = options.removal
      ? await one(
          `INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount) VALUES ($1::uuid, $2::uuid, 'REMOVAL', 1, 100, 100) RETURNING id`,
          w.tenantId, id,
        )
      : undefined;
    const dailyId = options.daily
      ? await one(
          `INSERT INTO process_charges (tenant_id, process_id, kind, period_seq, ref_date, quantity, unit_amount, total_amount)
           VALUES ($1::uuid, $2::uuid, 'DAILY', 1, CURRENT_DATE, 1, 50, 50) RETURNING id`,
          w.tenantId, id,
        )
      : undefined;
    return { id, removalId: removalId!, dailyId: dailyId! };
  }

  const chargesPath = (processId: string) => `/impound-processes/${processId}/charges`;
  const post = (actor: Actor, processId: string, body: unknown) => call(actor, "POST", chargesPath(processId), body);
  const additional = (over: Json = {}) => ({ kind: "ADDITIONAL", description: "Içamento", quantity: "1", unit_amount: "100.00", ...over });
  const adjustment = (target: string, total: string, over: Json = {}) => ({
    kind: "ADJUSTMENT", description: "Correção", quantity: "1", unit_amount: total.replace("-", ""), total_amount: total, adjustment_of_charge_id: target, ...over,
  });
  const settle = (w: World, processId: string, amount: string) =>
    call(w.ao, "POST", `${chargesPath(processId)}/settle`, { account_id: w.account, payment_method: "cash", amount, client_action_id: randomUUID() });

  // O retrato do processo: só as linhas que o caso lançou (as da semente são descontadas pelo chamador quando importam).
  async function picture(w: World, processId: string) {
    const [count] = await rows<{ charges: number; events: number; audits: number; seqs: string }>(
      `SELECT (SELECT count(*)::int FROM process_charges c WHERE c.tenant_id = $1::uuid AND c.process_id = $2::uuid AND c.created_by IS NOT NULL) AS charges,
              (SELECT count(*)::int FROM custody_events e WHERE e.tenant_id = $1::uuid AND e.process_id = $2::uuid AND e.type IN ('CHARGE_ACCRUAL', 'ADJUSTMENT')) AS events,
              (SELECT count(*)::int FROM audit_logs a WHERE a.tenant_id = $1::uuid AND a.action = 'charging.charge.created'
                  AND a.entity_id::text IN (SELECT c.id::text FROM process_charges c WHERE c.process_id = $2::uuid)) AS audits,
              (SELECT coalesce(string_agg(e.seq::text, ',' ORDER BY e.seq), '') FROM custody_events e WHERE e.tenant_id = $1::uuid AND e.process_id = $2::uuid) AS seqs`,
      w.tenantId, processId,
    );
    const statement = await call(w.ao, "GET", `${chargesPath(processId)}/statement`);
    const verified = await call(w.ao, "GET", `/impound-processes/${processId}/verify`);
    return { ...count!, balance: statement.body.balance, chain: verified.body.valid };
  }

  const reason = (reply: Reply) => reply.body.error?.reason;
  const replayOf = (first: Reply, second: Reply) => ({
    status: [first.status, second.status],
    replayed: second.body.replayed,
    sameCharge: second.body.data?.id === first.body.data?.id,
  });
  const REPLAY = { status: [201, 200], replayed: true, sameCharge: true };

  test("setup: papel NOSUPERUSER NOBYPASSRLS e o app real no modo prisma", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString);
    role = await createEphemeralRole(admin, connectionString);
    assert.deepEqual(await rows(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`, role.roleName), [{ rolsuper: false, rolbypassrls: false }]);
    await assertApplicationNamePropagated(role.client as never, applicationName);

    (globalThis as { prisma?: unknown }).prisma = role.client;
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET ??= "dev-only-change-me";
    process.env.JWT_EXPIRES_IN ??= "15m";
    const [envModule, { createApp }, { MemoryCoreSaasAdapter }, { CoreSaasRegistry }, { InMemoryCoreSaasStore }, access] = await Promise.all([
      import("../src/config/env.js"),
      import("../src/app.js"),
      import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
      import("../src/modules/core-saas/services/core-saas.service.js"),
      import("../src/modules/core-saas/store/core-saas.store.js"),
      import("../src/modules/charging/charge.process-access.js"),
    ]);
    setHooks = access.setChargeScopeHooksForTests as never;
    gateReader = access.impoundChargeProcessReader as never;
    (envModule.env as unknown as { CORE_SAAS_PERSISTENCE: string }).CORE_SAAS_PERSISTENCE = "prisma";
    server = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore()))).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  test("T-01 reenvio de adicional, ajuste para mais, para menos e dispensa devolve a mesma cobrança", async (t) => {
    const w = await seedWorld("t01");
    const cases: ReadonlyArray<readonly [string, { removal?: boolean; daily?: boolean }, (p: Awaited<ReturnType<typeof newProcess>>) => Json, string]> = [
      ["adicional de 100,00", {}, () => additional(), "100.00"],
      ["ajuste de +30,00 no reboque", { removal: true }, (p) => adjustment(p.removalId, "30.00"), "130.00"],
      ["ajuste de -20,00 no reboque", { removal: true }, (p) => adjustment(p.removalId, "-20.00"), "80.00"],
      ["dispensa da diária de 50,00", { removal: true, daily: true }, (p) => adjustment(p.dailyId, "-50.00"), "100.00"],
    ];
    for (const [label, seedOptions, build, balance] of cases) {
      await t.test(label, async () => {
        const p = await newProcess(w, seedOptions);
        const body = { ...build(p), client_action_id: randomUUID() };
        const first = await post(w.op, p.id, body);
        const second = await post(w.op, p.id, body);
        assert.deepEqual(
          { ...replayOf(first, second), ...(await picture(w, p.id)) },
          { ...REPLAY, charges: 1, events: 1, audits: 1, seqs: "1", balance, chain: true },
          `${label}: ${JSON.stringify([first.body, second.body])}`,
        );
        assert.deepEqual(second.body.data, first.body.data, "a resposta repete a cobrança gravada, sem nada a mais");
        assert.doesNotMatch(JSON.stringify([first.body, second.body]), new RegExp(`${body.client_action_id}|manual`, "i"), "a chave não volta na resposta");
      });
    }

    const stamps = (processId: string) =>
      rows(`SELECT id, total_amount::text, settled_at, settlement_note, updated_at FROM process_charges WHERE process_id = $1::uuid ORDER BY id`, processId);
    const seqs = async (processId: string) => (await picture(w, processId)).seqs;

    await t.test("depois de quitada: carimbo e saldo intactos", async () => {
      const p = await newProcess(w);
      const body = { ...additional(), client_action_id: randomUUID() };
      const first = await post(w.op, p.id, body);
      const paid = await settle(w, p.id, "100.00");
      assert.equal(paid.status, 200, JSON.stringify(paid.body));
      const before = { stamps: await stamps(p.id), seqs: await seqs(p.id) };
      assert.ok((before.stamps[0] as Json).settled_at, "controle: a cobrança está quitada");
      const second = await post(w.op, p.id, body);
      assert.deepEqual(
        { ...replayOf(first, second), balance: (await picture(w, p.id)).balance, stamps: await stamps(p.id), seqs: await seqs(p.id) },
        { ...REPLAY, balance: "0.00", ...before },
      );
    });

    await t.test("com a liberação aberta: nada novo no processo", async () => {
      const p = await newProcess(w);
      const body = { ...additional(), client_action_id: randomUUID() };
      const first = await post(w.op, p.id, body);
      const started = await call(w.ao, "POST", `/impound-processes/${p.id}/release/start`, { ...recipientForStart, recipient_name: "Pessoa recebedora" });
      assert.equal(started.status, 201, JSON.stringify(started.body));
      const before = { stamps: await stamps(p.id), seqs: await seqs(p.id) };
      const second = await post(w.op, p.id, body);
      assert.deepEqual(
        { ...replayOf(first, second), balance: (await picture(w, p.id)).balance, stamps: await stamps(p.id), seqs: await seqs(p.id) },
        { ...REPLAY, balance: "100.00", ...before },
      );
    });

    await t.test("com a nota emitida: o ajuste gravado volta, e um ajuste novo segue recusado", async () => {
      const p = await newProcess(w, { removal: true });
      const body = { ...adjustment(p.removalId, "-20.00"), client_action_id: randomUUID() };
      const first = await post(w.op, p.id, body);
      await seedFiscalDocument(w, p.id, p.removalId);
      const before = { stamps: await stamps(p.id), seqs: await seqs(p.id) };
      const second = await post(w.op, p.id, body);
      const fresh = await post(w.op, p.id, { ...body, client_action_id: randomUUID() });
      assert.deepEqual([fresh.status, reason(fresh)], [422, "fiscal_rito_required"], "controle: a guarda fiscal vale para pedido novo");
      assert.deepEqual(
        { ...replayOf(first, second), balance: (await picture(w, p.id)).balance, stamps: await stamps(p.id), seqs: await seqs(p.id) },
        { ...REPLAY, balance: "80.00", ...before },
      );
    });
  });

  test("T-02 item do catálogo: reenvio com a tarifa já trocada devolve o gravado", async (t) => {
    const item = (w: World) => ({ kind: "ADDITIONAL", serviceCatalogId: w.km, informedQuantity: "12.00", client_action_id: randomUUID() });
    const expireTariff = (w: World) => exec(`UPDATE tariffs SET is_active = false WHERE tenant_id = $1::uuid AND service_catalog_id = $2::uuid`, w.tenantId, w.km);

    for (const [label, replace] of [["tarifa vencida", false], ["tarifa nova", true]] as const) {
      await t.test(label, async () => {
        const w = await seedWorld("t02");
        const p = await newProcess(w);
        const body = item(w);
        const first = await post(w.op, p.id, body);
        await expireTariff(w);
        if (replace) await newTariff(w.tenantId, w.table, w.km, "9.99", "DISTANCE");
        const second = await post(w.op, p.id, body);
        assert.deepEqual(
          { ...replayOf(first, second), ...(await picture(w, p.id)) },
          { ...REPLAY, charges: 1, events: 1, audits: 1, seqs: "1", balance: "5.00", chain: true },
          JSON.stringify([first.body, second.body]),
        );
      });
    }

    await t.test("o primeiro envio confirma e a tarifa vence no meio da segunda tentativa: a recusa relê a chave", async () => {
      const w = await seedWorld("t02m");
      const p = await newProcess(w);
      const body = item(w);
      let gates = 0;
      let first: Reply | undefined;
      // O 2º portão deste pedido é o da tentativa: a chave já foi procurada (e não havia nada). Só então o outro envio grava.
      setHooks!({
        processReader: async (actor: unknown, processId: string) => {
          gates += 1;
          if (gates === 2) {
            setHooks!({});
            first = await post(w.op, p.id, body);
            await expireTariff(w);
          }
          return gateReader!(actor, processId);
        },
      });
      const second = await post(w.op, p.id, body).finally(() => setHooks!({}));
      assert.ok(first, "controle: o outro envio aconteceu no meio");
      assert.deepEqual(
        { ...replayOf(first, second), ...(await picture(w, p.id)) },
        { ...REPLAY, charges: 1, events: 1, audits: 1, seqs: "1", balance: "5.00", chain: true },
        JSON.stringify([first.body, second.body]),
      );
    });
  });

  test("T-03 dois envios ao mesmo tempo: uma cobrança e um evento", async (t) => {
    const w = await seedWorld("t03");

    // Sessão crua do administrador que só segura uma trava; as conexões do app esperam atrás dela.
    async function withBlocker(lock: (client: pg.Client) => Promise<unknown>, body: (blocker: { pid: number; release(): Promise<void> }) => Promise<void>) {
      const client = new pg.Client({ connectionString: databaseUrl });
      await client.connect();
      let open = true;
      const release = async () => {
        if (open) await client.query("ROLLBACK");
        open = false;
      };
      try {
        await client.query("BEGIN");
        await lock(client);
        await body({ pid: (await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid, release });
      } finally {
        await release();
        await client.end();
      }
    }
    // Reserva a próxima posição da cadeia: o envio insere a cobrança e para ao inserir o evento (mesma chave única).
    const holdNextEvent = (processId: string) => async (client: pg.Client) => {
      await client.query("SET LOCAL session_replication_role = 'replica'");
      await client.query(
        `INSERT INTO custody_events (tenant_id, process_id, seq, type, payload, occurred_at, prev_hash, hash)
         VALUES ($1, $2, 1, 'STATUS_CHANGE', '{}'::jsonb, now(), repeat('a', 64), repeat('b', 64))`,
        [w.tenantId, processId],
      );
    };
    // Trava compartilhada: deixa a leitura da chave passar e segura o FOR UPDATE da gravação.
    const holdProcesses = (ids: readonly string[]) => (client: pg.Client) =>
      client.query(`SELECT id FROM impound_processes WHERE id = ANY($1::uuid[]) FOR SHARE`, [ids]);
    const waitBlocked = async (label: string, loser: Promise<unknown>, extra: { blockedBy?: number; minBlocked?: number; queryFragment?: string } = {}) => {
      const seen = await waitForOwnBlockedOrSettled(admin, { applicationName, loser, label, ...extra });
      assert.match(seen, /^bloqueado: /, `${label}: ${seen}`);
    };
    const statuses = (...replies: Reply[]) => replies.map((reply) => reply.status).sort();

    await t.test("o primeiro parado depois de gravar a cobrança; o segundo espera e recebe a mesma", async () => {
      const p = await newProcess(w);
      const body = { ...additional(), client_action_id: randomUUID() };
      await withBlocker(holdNextEvent(p.id), async (blocker) => {
        const first = post(w.op, p.id, body);
        await waitBlocked("o 1º parou no evento", first, { blockedBy: blocker.pid });
        const second = post(w.op, p.id, body);
        await waitBlocked("o 2º espera", second, { minBlocked: 2 });
        await blocker.release();
        const [a, b] = await Promise.all([first, second]);
        assert.deepEqual(
          { ...replayOf(a, b), ...(await picture(w, p.id)) },
          { ...REPLAY, charges: 1, events: 1, audits: 1, seqs: "1", balance: "100.00", chain: true },
        );
      });
    });

    await t.test("os dois passam pela leitura da chave e colidem no índice", async () => {
      for (const [label, body] of [
        ["sem item", { ...additional(), client_action_id: randomUUID() }],
        ["com item", { kind: "ADDITIONAL", serviceCatalogId: w.km, informedQuantity: "50.00", client_action_id: randomUUID() }],
      ] as const) {
        const p = await newProcess(w);
        await withBlocker(holdProcesses([p.id]), async (blocker) => {
          const both = [post(w.op, p.id, body), post(w.op, p.id, body)];
          await waitBlocked(`${label}: os dois esperam para gravar`, Promise.race(both), { minBlocked: 2, queryFragment: "FOR UPDATE" });
          await blocker.release();
          const replies = await Promise.all(both);
          assert.deepEqual(
            { status: statuses(...replies), ids: new Set(replies.map((reply) => reply.body.data?.id)).size, ...(await picture(w, p.id)) },
            { status: [200, 201], ids: 1, charges: 1, events: 1, audits: 1, seqs: "1", balance: "100.00", chain: true },
            `${label}: ${JSON.stringify(replies.map((reply) => reply.body))}`,
          );
        });
      }
    });

    await t.test("o primeiro se desfaz: o segundo grava, sem buraco na cadeia", async () => {
      const p = await newProcess(w);
      const body = { ...additional(), client_action_id: randomUUID() };
      await withBlocker(holdNextEvent(p.id), async (blocker) => {
        const first = post(w.op, p.id, body);
        await waitBlocked("o 1º parou no evento", first, { blockedBy: blocker.pid });
        const [holder] = await rows<{ pid: number }>(
          `SELECT pid::int AS pid FROM pg_stat_activity WHERE application_name = $1 AND $2::int = ANY(pg_blocking_pids(pid))`,
          applicationName, blocker.pid,
        );
        const second = post(w.op, p.id, body);
        await waitBlocked("o 2º espera", second, { minBlocked: 2 });
        await exec(`SELECT pg_cancel_backend($1::int)`, holder!.pid);
        await blocker.release();
        const [a, b] = await Promise.all([first, second]);
        // O cancelado relê a chave depois de desfeito: responde o erro dele, ou a cobrança que o segundo já gravou.
        assert.ok([400, 500, 200].includes(a.status), `1º: ${a.status} ${JSON.stringify(a.body)}`);
        assert.equal(b.status, 201, JSON.stringify(b.body));
        assert.deepEqual(await picture(w, p.id), { charges: 1, events: 1, audits: 1, seqs: "1", balance: "100.00", chain: true });
      });
    });

    await t.test("a mesma chave em dois processos: só um grava, e o outro não deixa evento", async () => {
      const [p, q] = [await newProcess(w), await newProcess(w)];
      const body = { ...additional(), client_action_id: randomUUID() };
      await withBlocker(holdProcesses([p.id, q.id]), async (blocker) => {
        const both = [post(w.op, p.id, body), post(w.op, q.id, body)];
        await waitBlocked("os dois esperam para gravar", Promise.race(both), { minBlocked: 2, queryFragment: "FOR UPDATE" });
        await blocker.release();
        const replies = await Promise.all(both);
        assert.deepEqual(statuses(...replies), [201, 409], JSON.stringify(replies.map((reply) => reply.body)));
        const refused = replies.find((reply) => reply.status === 409)!;
        assert.equal(reason(refused), "client_action_conflict");
        const pictures = [await picture(w, p.id), await picture(w, q.id)].sort((left, right) => right.charges - left.charges);
        assert.deepEqual(pictures, [
          { charges: 1, events: 1, audits: 1, seqs: "1", balance: "100.00", chain: true },
          { charges: 0, events: 0, audits: 0, seqs: "", balance: "0.00", chain: true },
        ]);
      });
    });
  });

  test("T-04 mesma chave com outro dado é recusada, campo a campo", async (t) => {
    const w = await seedWorld("t04");
    const p = await newProcess(w, { removal: true, daily: true });
    const other = await newProcess(w, { removal: true, daily: true });
    const valueBody = (key: string): Json => ({
      kind: "ADJUSTMENT", description: "Taxa de guarda", quantity: "1", unit_amount: "20.00", total_amount: "20.00", currency: "BRL",
      ref_date: "2026-12-01", adjustment_of_charge_id: p.removalId, client_action_id: key,
    });
    const itemBody = (key: string): Json => ({ kind: "ADDITIONAL", serviceCatalogId: w.km, informedQuantity: "12.00", description: "Km", ref_date: "2026-12-01", client_action_id: key });
    const amountBody = (key: string): Json => ({ kind: "ADDITIONAL", serviceCatalogId: w.porValor, unitAmount: "30.00", client_action_id: key });
    const created = async (processId: string) => (await rows<{ n: number }>(`SELECT count(*)::int AS n FROM process_charges WHERE process_id = $1::uuid AND created_by IS NOT NULL`, processId))[0]!.n;

    type Variant = readonly [string, Json, { actor?: Actor; processId?: string }?];
    const groups: ReadonlyArray<readonly [string, (key: string) => Json, readonly Variant[]]> = [
      ["sem item", valueBody, [
        ["tipo", { kind: "ADDITIONAL" }],
        ["descrição", { description: "Outra taxa" }],
        // Quantidade × unitário não precisa bater no ajuste: o total é o delta. Cada caso muda UM campo.
        ["quantidade", { quantity: "2" }],
        ["unitário", { unit_amount: "21.00" }],
        ["total", { total_amount: "19.00" }],
        ["sinal do total", { total_amount: "-20.00" }],
        ["moeda", { currency: "USD" }],
        ["data", { ref_date: "2026-12-02" }],
        ["encargo corrigido", { adjustment_of_charge_id: p.dailyId }],
        ["pessoa", {}, { actor: w.ao }],
        ["processo", {}, { processId: other.id }],
        ["lançamento com item", { kind: "ADDITIONAL", serviceCatalogId: w.km, informedQuantity: "12.00" }],
      ]],
      ["com item", itemBody, [
        ["tipo", { kind: "REMOVAL" }],
        ["item", { serviceCatalogId: w.kmExtra }],
        ["quantidade informada", { informedQuantity: "13.00" }],
        ["descrição", { description: "Outro km" }],
        ["data", { ref_date: "2026-12-02" }],
        ["pessoa", {}, { actor: w.ao }],
        ["processo", {}, { processId: other.id }],
      ]],
      ["por valor", amountBody, [["unitário do item", { unitAmount: "31.00" }]]],
    ];
    for (const [group, build, variants] of groups) {
      const key = randomUUID();
      const first = await post(w.op, p.id, build(key));
      assert.equal(first.status, 201, `${group}: ${JSON.stringify(first.body)}`);
      const before = [await created(p.id), await created(other.id)];
      for (const [field, over, where] of variants) {
        await t.test(`${group}: ${field}`, async () => {
          const reply = await post(where?.actor ?? w.op, where?.processId ?? p.id, { ...build(key), ...over });
          assert.deepEqual(
            { status: reply.status, body: Object.keys(reply.body.error ?? {}).filter((name) => name === "details"), reason: reason(reply), created: [await created(p.id), await created(other.id)] },
            { status: 409, body: [], reason: "client_action_conflict", created: before },
            JSON.stringify(reply.body),
          );
          assert.ok(!JSON.stringify(reply.body).includes(first.body.data.id), "a recusa não mostra a cobrança");
        });
      }
    }

    await t.test("o mesmo pedido escrito de outro jeito é o mesmo pedido", async () => {
      const key = randomUUID();
      const first = await post(w.op, p.id, { kind: "ADDITIONAL", description: "Lona", unit_amount: "10", client_action_id: key });
      for (const same of [
        { kind: "additional", description: "  Lona ", quantity: "1.00", unitAmount: 10, currency: "brl", clientActionId: key.toUpperCase() },
        { kind: "ADDITIONAL", description: "Lona", quantity: 1, unit_amount: "10.0", total_amount: "10.00", client_action_id: key },
      ]) {
        const reply = await post(w.op, p.id.toUpperCase(), same);
        assert.deepEqual(replayOf(first, reply), REPLAY, JSON.stringify(reply.body));
      }
    });

    await t.test("chave ou corpo inválido é 400 e não grava", async () => {
      const before = await created(p.id);
      const badKey = await post(w.op, p.id, additional({ client_action_id: "abc" }));
      const badBody = await post(w.op, p.id, additional({ client_action_id: randomUUID(), unit_amount: "dez" }));
      assert.deepEqual([badKey.status, reason(badKey), badBody.status, reason(badBody)], [400, "invalid_uuid", 400, "invalid_amount"]);
      assert.equal(await created(p.id), before);
    });
  });

  test("T-05 pátio e organização: repetição não revela cobrança", async (t) => {
    const w = await seedWorld("t05");
    const p = await newProcess(w);
    const body = { ...additional(), client_action_id: randomUUID() };
    const first = await post(w.op, p.id, body);
    assert.equal(first.status, 201, JSON.stringify(first.body));

    await t.test("outra organização usa a mesma chave e grava a sua", async () => {
      const b = await seedWorld("t05b");
      const pb = await newProcess(b);
      const reply = await post(b.op, pb.id, body);
      assert.equal(reply.status, 201, JSON.stringify(reply.body));
      assert.notEqual(reply.body.data.id, first.body.data.id);
      assert.equal((await picture(b, pb.id)).balance, "100.00");
      const foreign = await post(b.op, p.id, body);
      assert.deepEqual([foreign.status, reason(foreign)], [404, "process_not_found"], "o processo da outra organização não existe para ela");
    });

    await t.test("chave de cobrança de um processo que a pessoa não vê: 409 sem detalhes", async () => {
      const hidden = await newProcess(w, { yard: w.yardY });
      const key = randomUUID();
      const secret = await post(w.ao, hidden.id, additional({ client_action_id: key }));
      assert.equal(secret.status, 201);
      const reply = await post(w.op, p.id, additional({ client_action_id: key }));
      assert.deepEqual([reply.status, reason(reply), "details" in reply.body.error], [409, "client_action_conflict", false]);
      assert.ok(!JSON.stringify(reply.body).includes(secret.body.data.id) && !JSON.stringify(reply.body).includes(hidden.id));
    });

    await t.test("sem chave, como hoje: dois envios são duas cobranças", async () => {
      const q = await newProcess(w);
      const replies = [await post(w.op, q.id, additional()), await post(w.op, q.id, additional())];
      assert.deepEqual(replies.map((reply) => reply.status), [201, 201]);
      assert.deepEqual(await picture(w, q.id), { charges: 2, events: 2, audits: 2, seqs: "1,2", balance: "200.00", chain: true });
    });

    await t.test("acesso ao pátio retirado entre os envios: 404, igual ao de processo desconhecido", async () => {
      await exec(`UPDATE user_access_scopes SET yard_id = $1::uuid WHERE tenant_id = $2::uuid AND user_id = $3::uuid`, w.yardY, w.tenantId, w.op.userId);
      const reply = await post(w.op, p.id, body);
      const unknown = await post(w.op, randomUUID(), body);
      assert.equal(reply.status, 404, JSON.stringify(reply.body));
      assert.deepEqual(reply.body, unknown.body);
      assert.equal((await picture(w, p.id)).charges, 1);
    });
  });

  test("T-06 ajuste com chave conta igual a ajuste sem chave", async () => {
    const w = await seedWorld("t06");
    const run = async (keyed: boolean) => {
      const key = () => (keyed ? { client_action_id: randomUUID() } : {});
      const p = await newProcess(w, { removal: true });
      const bodies = [additional({ unit_amount: "40.00", ...key() }), adjustment(p.removalId, "-20.00", key()), adjustment(p.removalId, "5.00", key())];
      for (const body of bodies) {
        // Com chave, cada pedido vai duas vezes: a repetição também não pode mexer em conta nenhuma.
        for (let i = 0; i < (keyed ? 2 : 1); i += 1) assert.ok((await post(w.op, p.id, body)).status < 300);
      }
      const statement = (await call(w.ao, "GET", `${chargesPath(p.id)}/statement`)).body;
      const started = await call(w.ao, "POST", `/impound-processes/${p.id}/release/start`, { ...recipientForStart, recipient_name: "Pessoa recebedora" });
      const approved = await call(w.ao, "POST", `/impound-processes/${p.id}/release/approve`, { authority_reference: "AUT-1", ...(await attachReleaseDocument(w.ao, p.id, admin)) });
      assert.equal((await call(w.ao, "POST", `/impound-processes/${p.id}/release/recipient`, { recipient_phone: "11987654321", recipient_street: "Rua Um" })).status, 200);
      const blocked = await call(w.ao, "POST", `/impound-processes/${p.id}/release/consume`, {});
      const wrong = await settle(w, p.id, "140.00");
      const paid = await settle(w, p.id, "125.00");
      const stamped = await rows(
        `SELECT kind, total_amount::text AS total, settled_at IS NOT NULL AS settled, client_action_id IS NOT NULL AS exit_mark
           FROM process_charges WHERE process_id = $1::uuid ORDER BY kind, total_amount`,
        p.id,
      );
      const [sums] = await rows<Json>(
        `SELECT coalesce(sum(total_amount), 0)::text AS ledger,
                (SELECT coalesce(sum(e.amount), 0)::text FROM financial_entries e JOIN impound_manual_settlements s ON s.entry_id = e.id WHERE s.process_id = $1::uuid) AS received
           FROM process_charges WHERE process_id = $1::uuid`,
        p.id,
      );
      const after = (await call(w.ao, "GET", `${chargesPath(p.id)}/statement`)).body;
      const consumed = await call(w.ao, "POST", `/impound-processes/${p.id}/release/consume`, {});
      const shape = (data: Json) => ({
        total: data.total, paid: data.paidTotal, balance: data.balance, subtotals: data.subtotals,
        lines: data.lines.map((line: Json) => [line.kind, line.quantity, line.unitAmount, line.totalAmount, line.settledAt !== null]),
      });
      return {
        statement: shape(statement), after: shape(after), stamped, sums,
        exits: [started, approved, blocked, wrong, paid, consumed].map((reply) => [reply.status, reason(reply)]),
      };
    };
    const [withoutKey, withKey] = [await run(false), await run(true)];
    assert.deepEqual(withKey, withoutKey);
    assert.equal(withKey.statement.balance, "125.00", "100 + 40 - 20 + 5");
    assert.deepEqual(withKey.sums, { ledger: "125.00", received: "125.00" });
    assert.deepEqual(withKey.stamped, [
      { kind: "ADDITIONAL", total: "40.00", settled: true, exit_mark: false },
      { kind: "ADJUSTMENT", total: "-20.00", settled: false, exit_mark: false },
      { kind: "ADJUSTMENT", total: "5.00", settled: false, exit_mark: false },
      { kind: "REMOVAL", total: "100.00", settled: true, exit_mark: false },
    ]);
    assert.deepEqual(withKey.exits.map(([status]) => status), [201, 200, 409, 409, 200, 200], JSON.stringify(withKey.exits));
  });

  test("T-07 composição da entrada e reboque continuam gravando uma vez", async (t) => {
    const w = await seedWorld("t07");
    const entry = (processId: string, body: unknown) => call(w.op, "POST", `/impound-processes/${processId}/entry-charges`, body);
    const entryBody = () => ({ clientActionId: randomUUID(), items: [{ serviceCatalogId: w.km, kind: "ADDITIONAL", informedQuantity: "12.00" }, { serviceCatalogId: w.porValor, kind: "ADDITIONAL", unitAmount: "30.00" }] });
    const removal = (processId: string, body: unknown) => call(w.op, "POST", `${chargesPath(processId)}/removal`, body);
    const ledger = async (processId: string) => {
      const { charges, events, seqs, balance, chain } = await picture(w, processId);
      return { charges, events, seqs, balance, chain };
    };
    for (const [label, send, build, expected] of [
      ["composição da entrada", entry, entryBody, { charges: 2, events: 2, seqs: "1,2", balance: "35.00", chain: true }],
      ["reboque", removal, () => ({ client_action_id: randomUUID() }), { charges: 1, events: 1, seqs: "1", balance: "100.00", chain: true }],
    ] as const) {
      await t.test(`${label}: em sequência e ao mesmo tempo`, async () => {
        const p = await newProcess(w);
        const body = build();
        const sequence = [await send(p.id, body), await send(p.id, body)];
        assert.ok(sequence.every((reply) => reply.status < 300), JSON.stringify(sequence.map((reply) => reply.body)));
        assert.deepEqual(await ledger(p.id), expected);
        const q = await newProcess(w);
        const raced = build();
        const race = await Promise.all([send(q.id, raced), send(q.id, raced)]);
        assert.ok(race.every((reply) => reply.status < 300), JSON.stringify(race.map((reply) => reply.body)));
        assert.deepEqual(await ledger(q.id), expected);
      });
    }
    assert.deepEqual(await rows(`SELECT count(*)::int AS n FROM process_charges WHERE tenant_id = $1::uuid AND manual_action_id IS NOT NULL`, w.tenantId), [{ n: 0 }], "nenhuma das duas usa a chave nova");
  });

  async function seedFiscalDocument(w: World, processId: string, chargeId: string): Promise<void> {
    const userId = w.ao.userId;
    const classification = await one(
      `INSERT INTO fiscal_service_classifications (tenant_id, service_code, description, is_withheld, is_cte, status, approved_by, approved_at, created_by, updated_by)
       VALUES ($1::uuid, '06.04', 'Estadia', false, false, 'ACTIVE', $2::uuid, now(), $2::uuid, $2::uuid) RETURNING id`,
      w.tenantId, userId,
    );
    const taxRule = await one(
      `INSERT INTO fiscal_tax_rules (tenant_id, yard_id, scope_type, tax_level, tax_code, rate_percent, regime, status, approved_by, approved_at, created_by)
       VALUES ($1::uuid, $2::uuid, 'YARD', 'MUNICIPAL', 'ISS', 5, '1', 'ACTIVE', $3::uuid, now(), $3::uuid) RETURNING id`,
      w.tenantId, w.yardX, userId,
    );
    const issuer = await one(
      `INSERT INTO tenant_fiscal_settings (tenant_id, scope_type, issuer_document, issuer_municipality_code, credential_secret_ref, status, approved_by, approved_at, created_by)
       VALUES ($1::uuid, 'TENANT', '12345678000190', '3550308', 'secret://fiscal/reenvio-db', 'ACTIVE', $2::uuid, now(), $2::uuid) RETURNING id`,
      w.tenantId, userId,
    );
    const recipient = {
      role: "OWNER", partyId: randomUUID(), displayName: "Tomador Sintetico", documentType: "CPF", documentKey: "39053344705", street: "Rua das Flores", number: "120",
      neighborhood: "Centro", city: "Sao Paulo", state: "SP", postalCode: "01310000", ibgeCode: "3550308",
    };
    await exec(
      `INSERT INTO fiscal_documents (tenant_id, process_id, charge_id, yard_id, document_type, status, total_amount, currency, recipient_role, recipient_snapshot,
         classification_id, tax_rule_id, issuer_setting_id, service_snapshot, actor_id, client_action_id, payload_digest, dispatch_state, created_by, updated_by)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'NFSE', 'CONFIRMED', 100, 'BRL', 'OWNER', $5::jsonb, $6::uuid, $7::uuid, $8::uuid,
         '{"serviceCode":"06.04"}'::jsonb, $9::uuid, $10, repeat('d', 64), 'PENDING', $9::uuid, $9::uuid)`,
      w.tenantId, processId, chargeId, w.yardX, JSON.stringify(recipient), classification, taxRule, issuer, userId, `ca-${randomUUID()}`,
    );
  }
}

async function purgeTenants(admin: any, tenantIds: readonly string[]): Promise<void> {
  const tables = (await admin.$queryRawUnsafe(
    `SELECT table_name FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'tenant_id' AND data_type = 'uuid'
        AND table_name IN (SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE')`,
  )) as Array<{ table_name: string }>;
  await admin.$transaction(async (tx: any) => {
    await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
    await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
    for (const { table_name } of tables) await tx.$executeRawUnsafe(`DELETE FROM "${table_name}" WHERE tenant_id = ANY($1::uuid[])`, tenantIds);
    await tx.$executeRawUnsafe(`DELETE FROM branches WHERE tenant_id = ANY($1::uuid[])`, tenantIds);
    await tx.$executeRawUnsafe(`DELETE FROM tenants WHERE id = ANY($1::uuid[])`, tenantIds);
  }, { timeout: 60_000 });
}
