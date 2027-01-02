import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
// B-GRV-PATIO-INTEGRACOES (-db, job `backend-postgres`) — no MVP o pátio só recebe por baixa manual auditada
// (maquininha), na conta CADASTRADA do pátio; a conexão de pagamento nunca nasce por pátio. Rota real no PostgreSQL,
// sob papel efêmero NOSUPERUSER NOBYPASSRLS (o dono do banco atravessa a RLS e não provaria nada).
//
// Mundo (por teste, novo): organização A com a filial BR e os pátios X (conta CX), Y (conta CY) e Z (SEM conta);
// processos PX/PX2 em X, PY em Y, PZ em Z e P0 sem pátio. Usuários de A: A1 = YARD X; AO = ORGANIZATION. Organização B
// com a conta CB, o pátio BX (conta CB) e o processo PB; organização C com o processo PC.
//   GRV-PI-02b — chave de credencial recusada não grava em nenhuma organização (CA-01);
//   GRV-PI-03  — baixa na maquininha grava `charging.settled` com `paymentMethod: card` e sem valor (CA-02);
//   GRV-PI-04  — reconciliação sem dinheiro não leva meio; o replay repete o meio (CA-02);
//   GRV-PI-05  — conexão de pagamento por pátio é recusada pelo banco (CA-03);
//   GRV-PI-07  — baixa na maquininha de pátio alheio ou de outra organização dá 404 e nada é gravado (CA-04);
//   GRV-PI-10  — a baixa usa só a conta cadastrada do pátio e recusa sem escrita (CA-05).
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after } from "node:test";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
const PERMISSIONS = [
  "charging:create",
  "charging:read",
  "charging:project",
  "charging:settle",
  "impound:read",
  "screen:impound_charges",
  "screen:impound_settlement",
  "screen:financial_receipt_detail",
  "tenant_settings:read",
  "tenant_settings:update",
].join(",");

type Json = Record<string, any>;
type Actor = { readonly tenantId: string; readonly userId: string };
type Reply = { status: number; body: Json };

if (!connectionString) {
  test("B-GRV-PATIO-INTEGRACOES · suíte -db exige DATABASE_URL", { skip: "Defina DATABASE_URL para os testes -db." });
} else {
  let admin: any;
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let baseUrl = "";
  let withTenantRls: any;
  const tenants: string[] = [];

  after(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    try {
      const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
      await drainCloudUsageBestEffortForTests();
    } catch {
      // o módulo de uso de nuvem é opcional para esta suíte
    }
    await role?.drop();
    if (admin && tenants.length > 0) await purgeTenants(admin, tenants);
    await admin?.$disconnect();
    delete (globalThis as { prisma?: unknown }).prisma;
  });

  async function call(actor: Actor, method: string, route: string, body?: unknown): Promise<Reply> {
    const response = await fetch(baseUrl + route, {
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

  const one = async (sql: string, ...params: unknown[]): Promise<string> =>
    ((await admin.$queryRawUnsafe(sql, ...params)) as Array<{ id: string }>)[0]!.id;

  type World = Awaited<ReturnType<typeof seedWorld>>;

  async function newTenant(slug: string): Promise<string> {
    const tenantId = await one(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, slug);
    tenants.push(tenantId);
    return tenantId;
  }

  async function newAccount(tenantId: string, name: string): Promise<string> {
    return one(
      `INSERT INTO financial_accounts (tenant_id, name, kind, currency, opening_balance, status, is_active)
       VALUES ($1::uuid, $2, 'cash', 'BRL', 0, 'active', true) RETURNING id`,
      tenantId,
      name,
    );
  }

  async function newProfile(tenantId: string): Promise<string> {
    return one(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap)
       VALUES ($1::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id`,
      tenantId,
    );
  }

  async function newProcess(tenantId: string, profileId: string, yardId: string | null, enteredAt = "now() - interval '1 hour'"): Promise<string> {
    return one(
      `INSERT INTO impound_processes (owner_name, vehicle_plate, vehicle_model, vehicle_color, tenant_id, profile_id, yard_id, vehicle_unidentified, unidentified_reason, status, entered_at, origin_authority)
       VALUES ('Pessoa proprietária', 'ABC1D23', 'Modelo sintético', 'Prata', $1::uuid, $2::uuid, $3::uuid, true, 'Aguardando vistoria', 'ACTIVE_CUSTODY', ${enteredAt}, 'Órgão') RETURNING id`,
      tenantId,
      profileId,
      yardId,
    );
  }

  async function newUser(tenantId: string, slug: string, name: string, scope: "ORGANIZATION" | "YARD", yardId?: string): Promise<string> {
    const userId = await one(
      `INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, $2, $3, 'active') RETURNING id`,
      tenantId,
      name,
      `${slug}-${name}@example.invalid`,
    );
    await admin.$executeRawUnsafe(
      yardId
        ? `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by) VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $2::uuid, $2::uuid)`
        : `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by) VALUES ($1::uuid, $2::uuid, $3, $2::uuid, $2::uuid)`,
      tenantId,
      userId,
      scope,
      ...(yardId ? [yardId] : []),
    );
    return userId;
  }

  async function seedWorld(tag: string) {
    const slug = `grvpi-${tag}-${randomUUID().slice(0, 8)}`;
    const tenantId = await newTenant(slug);
    const branch = await one(`INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, 'Filial BR', 'BR') RETURNING id`, tenantId);
    const accountX = await newAccount(tenantId, "Caixa do pátio X");
    const accountY = await newAccount(tenantId, "Caixa do pátio Y");
    const yard = (name: string, accountId: string | null) =>
      one(
        `INSERT INTO yards (tenant_id, branch_id, name, address, financial_account_id) VALUES ($1::uuid, $2::uuid, $3, 'Rua 1', $4::uuid) RETURNING id`,
        tenantId,
        branch,
        name,
        accountId,
      );
    const yardX = await yard("Pátio X", accountX);
    const yardY = await yard("Pátio Y", accountY);
    const yardZ = await yard("Pátio Z", null);
    const profile = await newProfile(tenantId);
    const a1 = await newUser(tenantId, slug, "a1", "YARD", yardX);
    const ao = await newUser(tenantId, slug, "ao", "ORGANIZATION");

    const tenantB = await newTenant(`${slug}-b`);
    const accountB = await newAccount(tenantB, "Caixa B");
    const branchB = await one(`INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, 'Filial B', 'BB') RETURNING id`, tenantB);
    const yardB = await one(
      `INSERT INTO yards (tenant_id, branch_id, name, address, financial_account_id) VALUES ($1::uuid, $2::uuid, 'Pátio B', 'Rua 2', $3::uuid) RETURNING id`,
      tenantB,
      branchB,
      accountB,
    );
    const profileB = await newProfile(tenantB);
    const b1 = await newUser(tenantB, `${slug}-b`, "b1", "ORGANIZATION");

    const tenantC = await newTenant(`${slug}-c`);
    const profileC = await newProfile(tenantC);
    const c1 = await newUser(tenantC, `${slug}-c`, "c1", "ORGANIZATION");

    return {
      tenantId,
      tenantB,
      tenantC,
      yardX,
      yardY,
      yardZ,
      profile,
      accountX,
      accountY,
      accountB,
      px: await newProcess(tenantId, profile, yardX),
      px2: await newProcess(tenantId, profile, yardX),
      py: await newProcess(tenantId, profile, yardY),
      pz: await newProcess(tenantId, profile, yardZ),
      p0: await newProcess(tenantId, profile, null),
      pb: await newProcess(tenantB, profileB, yardB),
      pc: await newProcess(tenantC, profileC, null),
      a1: { tenantId, userId: a1 },
      ao: { tenantId, userId: ao },
      b1: { tenantId: tenantB, userId: b1 },
      c1: { tenantId: tenantC, userId: c1 },
    };
  }

  const charges = (processId: string) => `/api/v1/impound-processes/${processId}/charges`;
  const settle = (processId: string) => `${charges(processId)}/settle`;
  const card = (accountId: string, key = randomUUID()) => ({ account_id: accountId, payment_method: "card", amount: "40.00", client_action_id: key });

  async function seedCharge(actor: Actor, processId: string): Promise<void> {
    const created = await call(actor, "POST", charges(processId), { kind: "ADDITIONAL", quantity: "1", unit_amount: "40.00" });
    assert.equal(created.status, 201, `semente: cobrança em ${processId}: ${JSON.stringify(created.body)}`);
  }

  async function counts(tenantId: string): Promise<Record<string, number>> {
    const tables = [
      "process_charges",
      "impound_manual_settlements",
      "impound_manual_settlement_lines",
      "custody_events",
      "financial_titles",
      "financial_entries",
      "audit_logs",
    ];
    const result: Record<string, number> = {};
    for (const table of tables) {
      const [row] = (await admin.$queryRawUnsafe(`SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1::uuid`, tenantId)) as Array<{ n: number }>;
      result[table] = row!.n;
    }
    const [settled] = (await admin.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id = $1::uuid AND action = 'charging.settled'`,
      tenantId,
    )) as Array<{ n: number }>;
    result["audit_logs:charging.settled"] = settled!.n;
    return result;
  }

  async function settledAudits(tenantId: string, processId: string): Promise<Json[]> {
    const rows = (await admin.$queryRawUnsafe(
      `SELECT metadata FROM audit_logs WHERE tenant_id = $1::uuid AND action = 'charging.settled' AND entity_id = $2 ORDER BY created_at, id`,
      tenantId,
      processId,
    )) as Array<{ metadata: Json }>;
    return rows.map((row) => row.metadata);
  }

  test("setup: papel NOSUPERUSER NOBYPASSRLS e o app real no modo prisma", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString!);
    role = await createEphemeralRole(admin, connectionString!);
    const [posture] = (await admin.$queryRawUnsafe(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`, role.roleName)) as Array<{
      rolsuper: boolean;
      rolbypassrls: boolean;
    }>;
    assert.deepEqual(posture, { rolsuper: false, rolbypassrls: false });

    (globalThis as { prisma?: unknown }).prisma = role.client;
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET ??= "dev-only-change-me";
    process.env.JWT_EXPIRES_IN ??= "15m";
    const [envModule, { createApp }, { MemoryCoreSaasAdapter }, { CoreSaasRegistry }, { InMemoryCoreSaasStore }, rls] = await Promise.all([
      import("../src/config/env.js"),
      import("../src/app.js"),
      import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
      import("../src/modules/core-saas/services/core-saas.service.js"),
      import("../src/modules/core-saas/store/core-saas.store.js"),
      import("../src/database/rls.js"),
    ]);
    withTenantRls = rls.withTenantRls;
    (envModule.env as unknown as { CORE_SAAS_PERSISTENCE: string }).CORE_SAAS_PERSISTENCE = "prisma";
    server = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore()))).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  test("GRV-PI-02b chave de credencial recusada não grava em nenhuma organização sob papel sem bypass", async () => {
    const w = await seedWorld("t02b");
    const countKey = async (tenantId: string, key: string) =>
      ((await admin.$queryRawUnsafe(`SELECT count(*)::int AS n FROM tenant_settings WHERE tenant_id = $1::uuid AND key = $2`, tenantId, key)) as Array<{ n: number }>)[0]!.n;

    const refused = await call(w.ao, "PUT", "/api/v1/tenant-settings/payment.api_key", { value: "sk_live_nao_pode_ficar" });
    assert.equal(refused.status, 422, JSON.stringify(refused.body));
    assert.equal(refused.body.error?.code, "TENANT_SETTING_INVALID");
    assert.equal(refused.body.error?.reason, "integration_credential_not_supported");
    assert.ok(!JSON.stringify(refused.body).includes("sk_live_nao_pode_ficar"), "a resposta não ecoa o valor");
    assert.equal(await countKey(w.tenantId, "payment.api_key"), 0, "organização A: nada gravado");
    assert.equal(await countKey(w.tenantB, "payment.api_key"), 0, "organização B: nada gravado");
    const read = await call(w.ao, "GET", "/api/v1/tenant-settings/payment.api_key");
    assert.equal(read.status, 404, JSON.stringify(read.body));

    // Controle positivo: pela mesma rota, sob o mesmo papel, uma chave em uso grava só na organização A.
    const ok = await call(w.ao, "PUT", "/api/v1/tenant-settings/organization.theme", { value: "enterprise_blue" });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(await countKey(w.tenantId, "organization.theme"), 1, "o caminho de escrita está ligado (controle positivo)");
    assert.equal(await countKey(w.tenantB, "organization.theme"), 0, "a organização B não é alcançada");
  });

  test("GRV-PI-03 baixa na maquininha grava charging.settled com paymentMethod card e sem valor", async () => {
    const w = await seedWorld("t03");
    await seedCharge(w.a1, w.px);
    const reply = await call(w.a1, "POST", settle(w.px), card(w.accountX));
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    const settlementId = reply.body.data.settlement.id as string;

    const audits = await settledAudits(w.tenantId, w.px);
    assert.equal(audits.length, 1, "uma linha charging.settled");
    const metadata = audits[0]!;
    assert.equal(metadata.paymentMethod, "card");
    assert.equal(metadata.replayed, false);
    for (const forbidden of ["amount", "settledTotal", "paidAmount", "tenant_id", "tenantId", "accountId", "account_id"]) {
      assert.equal(Object.prototype.hasOwnProperty.call(metadata, forbidden), false, `metadata sem ${forbidden}: ${JSON.stringify(metadata)}`);
    }

    // Fonte autoritativa e atômica do meio: o ato, o evento SETTLEMENT e o cruzamento na cadeia de custódia.
    const [act] = (await admin.$queryRawUnsafe(
      `SELECT payment_method, account_id::text AS account_id FROM impound_manual_settlements WHERE tenant_id = $1::uuid AND id = $2::uuid`,
      w.tenantId,
      settlementId,
    )) as Array<{ payment_method: string; account_id: string }>;
    assert.deepEqual(act, { payment_method: "card", account_id: w.accountX });
    const [events] = (await admin.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM custody_events WHERE tenant_id = $1::uuid AND process_id = $2::uuid AND type = 'SETTLEMENT'`,
      w.tenantId,
      w.px,
    )) as Array<{ n: number }>;
    assert.equal(events!.n, 1, "evento SETTLEMENT gravado");
    const [crossed] = (await admin.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id = $1::uuid AND action = 'impound.custody_event.appended'`,
      w.tenantId,
    )) as Array<{ n: number }>;
    assert.ok(crossed!.n >= 1, "cruzamento impound.custody_event.appended presente");
  });

  test("GRV-PI-04 reconciliação sem dinheiro não leva meio e o replay repete o meio", async () => {
    const w = await seedWorld("t04");
    // Replay da baixa na maquininha: a segunda linha charging.settled tem replayed: true e o mesmo meio.
    await seedCharge(w.a1, w.px);
    const key = randomUUID();
    const first = await call(w.a1, "POST", settle(w.px), card(w.accountX, key));
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const replay = await call(w.a1, "POST", settle(w.px), card(w.accountX, key));
    assert.equal(replay.status, 200, JSON.stringify(replay.body));
    const audits = await settledAudits(w.tenantId, w.px);
    assert.equal(audits.length, 2);
    assert.deepEqual(
      audits.map((metadata) => ({ replayed: metadata.replayed, paymentMethod: metadata.paymentMethod })),
      [
        { replayed: false, paymentMethod: "card" },
        { replayed: true, paymentMethod: "card" },
      ],
    );

    // Reconciliação (devido zero): a única pendência é a diária sobre-acumulada com um ADJUSTMENT parcial (molde de
    // b-leg-m03-04a-settlement-db R-0/T-05). Nenhum dinheiro, nenhuma conta, nenhum meio.
    const service = await one(`INSERT INTO service_catalog (tenant_id, name, is_active) VALUES ($1::uuid, 'Diária', true) RETURNING id`, w.tenantId);
    await admin.$executeRawUnsafe(`UPDATE jurisdiction_profiles SET daily_service_catalog_id = $1::uuid WHERE tenant_id = $2::uuid AND id = $3::uuid`, service, w.tenantId, w.profile);
    const table = await one(`INSERT INTO price_tables (tenant_id, name, currency, status, is_active) VALUES ($1::uuid, 'Tabela', 'BRL', 'published', true) RETURNING id`, w.tenantId);
    await admin.$executeRawUnsafe(
      `INSERT INTO tariffs (tenant_id, price_table_id, service_catalog_id, name, unit_price, currency, origin, status, is_active, billing_mode)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'Diária', 40.00, 'BRL', 'test', 'active', true, 'DAILY')`,
      w.tenantId,
      table,
      service,
    );
    const reconciled = await newProcess(w.tenantId, w.profile, w.yardX, "now() - interval '26 hours'");
    const dailies = (await admin.$queryRawUnsafe(
      `INSERT INTO process_charges (tenant_id, process_id, kind, period_seq, ref_date, quantity, unit_amount, total_amount, settled_at)
       VALUES ($1::uuid, $2::uuid, 'DAILY', 1, CURRENT_DATE, 1, 40.00, 40.00, now()),
              ($1::uuid, $2::uuid, 'DAILY', 2, CURRENT_DATE, 1, 40.00, 40.00, NULL)
       RETURNING id, period_seq`,
      w.tenantId,
      reconciled,
    )) as Array<{ id: string; period_seq: number }>;
    const overAccrued = dailies.find((daily) => daily.period_seq === 2)!;
    await admin.$executeRawUnsafe(
      `INSERT INTO process_charges (tenant_id, process_id, kind, quantity, unit_amount, total_amount, adjustment_of_charge_id)
       VALUES ($1::uuid, $2::uuid, 'ADJUSTMENT', 1, 20.00, -20.00, $3::uuid)`,
      w.tenantId,
      reconciled,
      overAccrued.id,
    );
    const zero = await call(w.a1, "POST", settle(reconciled), { amount: "0.00", client_action_id: randomUUID() });
    assert.equal(zero.status, 200, JSON.stringify(zero.body));
    const zeroAudits = await settledAudits(w.tenantId, reconciled);
    assert.equal(zeroAudits.length, 1);
    assert.equal(zeroAudits[0]!.reconciliation, true, JSON.stringify(zeroAudits[0]));
    assert.equal(Object.prototype.hasOwnProperty.call(zeroAudits[0]!, "paymentMethod"), false, "reconciliação sem meio");
  });

  test("GRV-PI-05 conexão de pagamento por pátio é recusada pelo banco", async () => {
    const w = await seedWorld("t05");
    const [definition] = (await admin.$queryRawUnsafe(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'payment_connections_scope_chk'`,
    )) as Array<{ def: string }>;
    assert.equal(definition?.def, "CHECK ((scope = ANY (ARRAY['organization'::text, 'group'::text])))", "a restrição pelo texto inteiro");
    const countConnections = async () =>
      ((await admin.$queryRawUnsafe(`SELECT count(*)::int AS n FROM payment_connections WHERE tenant_id = $1::uuid`, w.tenantId)) as Array<{ n: number }>)[0]!.n;
    const insert = (scope: string) =>
      withTenantRls(role!.client, w.tenantId, (tx: any) =>
        tx.$executeRawUnsafe(
          `INSERT INTO payment_connections (tenant_id, provider, scope, methods) VALUES ($1::uuid, 'stripe', $2, ARRAY['pix']::text[])`,
          w.tenantId,
          scope,
        ),
      );
    const before = await countConnections();
    let failure: any;
    try {
      await insert("yard");
    } catch (error) {
      failure = error;
    }
    assert.ok(failure, "o INSERT com scope='yard' tinha de falhar");
    const text = `${failure?.message ?? ""} ${JSON.stringify(failure?.meta ?? {})}`;
    assert.match(text, /23514/, `SQLSTATE 23514: ${text}`);
    assert.match(text, /payment_connections_scope_chk/, `restrição nomeada: ${text}`);
    assert.equal(await countConnections(), before, "nenhuma conexão nova");
    // Controle positivo: a mesma escrita com scope='organization' passa sob o mesmo papel.
    await insert("organization");
    assert.equal(await countConnections(), before + 1);
  });

  test("GRV-PI-07 baixa na maquininha de pátio alheio ou de outra organização dá 404 e nada é gravado", async () => {
    const w = await seedWorld("t07");
    await seedCharge(w.ao, w.py);
    await seedCharge(w.c1, w.pc);
    const beforeA = await counts(w.tenantId);
    const beforeC = await counts(w.tenantC);
    const yardForeign = await call(w.a1, "POST", settle(w.py), card(w.accountY));
    const otherOrg = await call(w.a1, "POST", settle(w.pc), card(w.accountX));
    const unknown = await call(w.a1, "POST", settle(randomUUID()), card(w.accountX));
    assert.deepEqual([yardForeign.status, otherOrg.status, unknown.status], [404, 404, 404], JSON.stringify([yardForeign.body, otherOrg.body]));
    assert.deepEqual(yardForeign.body, unknown.body, "pátio alheio × id desconhecido");
    assert.deepEqual(otherOrg.body, unknown.body, "outra organização × id desconhecido");
    assert.equal(unknown.body.error?.reason, "process_not_found");
    assert.deepEqual(await counts(w.tenantId), beforeA, "organização A: nada gravado");
    assert.deepEqual(await counts(w.tenantC), beforeC, "organização C: nada gravado");
  });

  test("GRV-PI-10 baixa usa só a conta cadastrada do pátio e recusa sem escrita", async () => {
    const w = await seedWorld("t10");
    for (const processId of [w.px, w.px2, w.pz, w.p0]) await seedCharge(w.ao, processId);
    await seedCharge(w.b1, w.pb);
    const refusals: Array<[string, Actor, string, string]> = [
      ["outra conta ativa da mesma organização (conta do pátio Y no pátio X)", w.ao, w.px2, w.accountY],
      ["pátio do processo sem conta cadastrada", w.ao, w.pz, w.accountX],
      ["processo sem pátio", w.ao, w.p0, w.accountX],
      ["conta de outra organização", w.ao, w.px2, w.accountB],
      ["ator do pátio com a conta de outro pátio", w.a1, w.px2, w.accountY],
    ];
    const bodies: Json[] = [];
    for (const [label, actor, processId, accountId] of refusals) {
      const beforeA = await counts(w.tenantId);
      const beforeB = await counts(w.tenantB);
      const reply = await call(actor, "POST", settle(processId), card(accountId));
      assert.equal(reply.status, 400, `${label}: ${reply.status} ${JSON.stringify(reply.body)}`);
      assert.equal(reply.body.error?.code, "FINANCIAL_ENTRY_INVALID", `${label}: ${JSON.stringify(reply.body)}`);
      assert.equal(reply.body.error?.reason, "invalid_account_reference", `${label}: ${JSON.stringify(reply.body)}`);
      bodies.push(reply.body);
      assert.deepEqual(await counts(w.tenantId), beforeA, `${label}: nada gravado na organização A`);
      assert.deepEqual(await counts(w.tenantB), beforeB, `${label}: nada gravado na organização B`);
    }
    for (const body of bodies.slice(1)) assert.deepEqual(body, bodies[0], "a recusa é a mesma, não revela o motivo");

    // A conta cadastrada do pátio passa (pelo ator do pátio e pela organização), e o ato grava essa conta.
    const viaYard = await call(w.a1, "POST", settle(w.px), card(w.accountX));
    assert.equal(viaYard.status, 200, JSON.stringify(viaYard.body));
    const viaOrg = await call(w.ao, "POST", settle(w.px2), card(w.accountX));
    assert.equal(viaOrg.status, 200, JSON.stringify(viaOrg.body));
    const accounts = (await admin.$queryRawUnsafe(
      `SELECT DISTINCT account_id::text AS id FROM impound_manual_settlements WHERE tenant_id = $1::uuid`,
      w.tenantId,
    )) as Array<{ id: string }>;
    assert.deepEqual(accounts.map((row) => row.id), [w.accountX]);
  });
}

// Limpeza por organização: toda tabela com `tenant_id` uuid, com os gatilhos e as FKs suspensos só nesta transação.
async function purgeTenants(admin: any, tenantIds: readonly string[]): Promise<void> {
  const tables = (await admin.$queryRawUnsafe(
    `SELECT table_name FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'tenant_id' AND data_type = 'uuid'
        AND table_name IN (SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE')`,
  )) as Array<{ table_name: string }>;
  await admin.$transaction(async (tx: any) => {
    await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
    await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
    for (const { table_name } of tables) {
      await tx.$executeRawUnsafe(`DELETE FROM "${table_name}" WHERE tenant_id = ANY($1::uuid[])`, tenantIds);
    }
    await tx.$executeRawUnsafe(`DELETE FROM tenants WHERE id = ANY($1::uuid[])`, tenantIds);
  }, { timeout: 60_000 });
}
