import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
// B-LEG-M03-03r (fatia 03r) — recorte de pátio nas 11 rotas da cobrança, pela ROTA REAL no PostgreSQL, sob papel
// efêmero NOSUPERUSER NOBYPASSRLS (o dono do banco atravessa a RLS e não provaria nada).
//
// Cenário (por teste, mundo novo): organização A com a filial BR (pátios X e Y) e a filial BR2 (pátio Z); processos
// PX/PX2 no pátio X, PY/PY2 no pátio Y e PZ no pátio Z. Usuários: A1 = YARD X; A2 = YARD Y; AO = ORGANIZATION;
// AB = BRANCH BR2 (pátio derivado, Q-VOLTA-01 = A). Organização B com B1 (ORGANIZATION) e PB. Um UUID desconhecido.
//   T-R-DB-01 a T-R-DB-12 — por rota: pátio alheio, outra organização e id desconhecido dão 404; o dono do pátio e a
//     organização passam com o status de hoje;
//   T-R-DB-UNIF — por rota, o corpo do 404 é o mesmo nos três casos (o recibo mantém `settlement_not_found`);
//   T-R-DB-DIN — os valores da cobrança são os mesmos para a organização e para o pátio (ouro escrito no teste);
//   T-R-DB-WRITE — a escrita recusada por pátio não grava nada (contagem por SELECT nas tabelas do ato);
//   T-C9-FLUXO / T-C9-HTTP — a transição autorizada segue a guarda da entrada (409/200) e a rota da entrada só
//     responde ao ator humano no recorte.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after } from "node:test";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { abrirCaixa } from "./helpers/financeiro-montagem.js";

const connectionString = process.env.DATABASE_URL;
const PERMISSIONS = [
  "charging:create",
  "charging:entry_items",
  "charging:read",
  "charging:project",
  "charging:settle",
  "charging:reverse_settlement",
  "impound:read",
  "impound:receive",
  "impound:transition",
  "screen:impound_charges",
  "screen:impound_settlement",
  "screen:financial_receipt_detail",
].join(",");

type Json = Record<string, any>;
type Actor = { readonly tenantId: string; readonly userId: string };
type Reply = { status: number; body: Json };

if (!connectionString) {
  test("B-LEG-M03-03r · recorte de pátio da cobrança exige DATABASE_URL", { skip: "Defina DATABASE_URL para os testes -db." });
} else {
  let admin: any;
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let baseUrl = "";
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

  async function seedWorld(tag: string) {
    const slug = `m0303r-${tag}-${randomUUID().slice(0, 8)}`;
    const tenantId = await one(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, slug);
    tenants.push(tenantId);
    const branch = await one(`INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, 'Filial BR', 'BR') RETURNING id`, tenantId);
    const branch2 = await one(`INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, 'Filial BR2', 'BR2') RETURNING id`, tenantId);
    const yard = (name: string, branchId: string) =>
      one(`INSERT INTO yards (tenant_id, branch_id, name, address) VALUES ($1::uuid, $2::uuid, $3, 'Rua 1') RETURNING id`, tenantId, branchId, name);
    const yardX = await yard("Pátio X", branch);
    const yardY = await yard("Pátio Y", branch);
    const yardZ = await yard("Pátio Z", branch2);
    const user = (name: string) =>
      one(`INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, $2, $3, 'active') RETURNING id`, tenantId, name, `${slug}-${name}@example.invalid`);
    const grant = (userId: string, type: string, column?: "yard_id" | "branch_id", resource?: string) =>
      admin.$executeRawUnsafe(
        column
          ? `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, ${column}, created_by, updated_by) VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $2::uuid, $2::uuid)`
          : `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by) VALUES ($1::uuid, $2::uuid, $3, $2::uuid, $2::uuid)`,
        tenantId,
        userId,
        type,
        ...(column ? [resource] : []),
      );
    const a1 = await user("a1");
    const a2 = await user("a2");
    const ao = await user("ao");
    const ab = await user("ab");
    await grant(a1, "YARD", "yard_id", yardX);
    await grant(a2, "YARD", "yard_id", yardY);
    await grant(ao, "ORGANIZATION");
    await grant(ab, "BRANCH", "branch_id", branch2);
    const profile = await one(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap)
       VALUES ($1::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id`,
      tenantId,
    );
    const km = await one(
      `INSERT INTO service_catalog (tenant_id, name, free_allowance, is_active) VALUES ($1::uuid, 'Km rodado', 10::numeric, true) RETURNING id`,
      tenantId,
    );
    const removal = await one(
      `INSERT INTO service_catalog (tenant_id, name, custody_profile_id, is_active) VALUES ($1::uuid, 'Guincho', $2::uuid, true) RETURNING id`,
      tenantId,
      profile,
    );
    const table = await one(`INSERT INTO price_tables (tenant_id, name, status) VALUES ($1::uuid, 'Tabela', 'published') RETURNING id`, tenantId);
    for (const [serviceId, price, mode] of [
      [km, "2.50", "DISTANCE"],
      [removal, "125.50", "UNIT"],
    ]) {
      await admin.$executeRawUnsafe(
        `INSERT INTO tariffs (tenant_id, price_table_id, service_catalog_id, name, unit_price, origin, billing_mode) VALUES ($1::uuid, $2::uuid, $3::uuid, 'Tarifa', $4::numeric, 'test', $5)`,
        tenantId,
        table,
        serviceId,
        price,
        mode,
      );
    }
    const account = await one(
      `INSERT INTO financial_accounts (tenant_id, name, kind, currency, opening_balance, status, is_active)
       VALUES ($1::uuid, 'Caixa', 'cash', 'BRL', 0, 'active', true) RETURNING id`,
      tenantId,
    );
    // B-GRV-PATIO-INTEGRACOES (fixture): a baixa só entra na conta CADASTRADA do pátio; os pátios da organização usam a
    // conta do mundo, para as quitações desta suíte seguirem decidindo só pelo recorte.
    await admin.$executeRawUnsafe(`UPDATE yards SET financial_account_id = $1::uuid WHERE tenant_id = $2::uuid`, account, tenantId);
    await abrirCaixa(admin, tenantId, account); // B-J4: receber em dinheiro exige caixa (D-DONO-2212-CINCO, item 3)
    const process = (yardId: string, status = "ACTIVE_CUSTODY", profileId = profile) =>
      one(
        `INSERT INTO impound_processes (owner_name, vehicle_plate, vehicle_model, vehicle_color, tenant_id, profile_id, yard_id, vehicle_unidentified, unidentified_reason, status, entered_at, origin_authority)
         VALUES ('Pessoa proprietária', 'ABC1D23', 'Modelo sintético', 'Prata', $1::uuid, $2::uuid, $3::uuid, true, 'Aguardando vistoria', $4, now() - interval '1 hour', 'Órgão') RETURNING id`,
        tenantId,
        profileId,
        yardId,
        status,
      );
    const px = await process(yardX);
    const px2 = await process(yardX);
    const py = await process(yardY);
    const py2 = await process(yardY);
    const pz = await process(yardZ);

    const slugB = `${slug}-b`;
    const tenantB = await one(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, slugB);
    tenants.push(tenantB);
    const b1 = await one(`INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, 'b1', $2, 'active') RETURNING id`, tenantB, `${slugB}@example.invalid`);
    await admin.$executeRawUnsafe(
      `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by) VALUES ($1::uuid, $2::uuid, 'ORGANIZATION', $2::uuid, $2::uuid)`,
      tenantB,
      b1,
    );
    const profileB = await one(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap)
       VALUES ($1::uuid, 'Perfil B', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id`,
      tenantB,
    );
    const pb = await one(
      `INSERT INTO impound_processes (owner_name, vehicle_plate, vehicle_model, vehicle_color, tenant_id, profile_id, vehicle_unidentified, unidentified_reason, status, entered_at, origin_authority)
       VALUES ('Pessoa proprietária', 'ABC1D23', 'Modelo sintético', 'Prata', $1::uuid, $2::uuid, true, 'Aguardando vistoria', 'ACTIVE_CUSTODY', now() - interval '1 hour', 'Órgão') RETURNING id`,
      tenantB,
      profileB,
    );
    return {
      tenantId,
      yardX,
      yardY,
      profile,
      km,
      removal,
      account,
      px,
      px2,
      py,
      py2,
      pz,
      pb,
      unknown: randomUUID(),
      a1: { tenantId, userId: a1 },
      a2: { tenantId, userId: a2 },
      ao: { tenantId, userId: ao },
      ab: { tenantId, userId: ab },
      b1: { tenantId: tenantB, userId: b1 },
    };
  }

  // Cada rota: como chamar, e o que ela devolve hoje a quem PODE (o status de hoje). `prepare` monta, com o ator de
  // organização, o que a rota exige existir no processo (uma cobrança para quitar, um ato para o recibo).
  type RouteCase = {
    readonly id: string;
    readonly label: string;
    readonly method: "GET" | "POST";
    readonly okStatus: number;
    readonly reason: string;
    path(processId: string, ref: string): string;
    body?(): unknown;
    prepare?(w: World, processId: string): Promise<string>;
  };

  const charges = (processId: string) => `/api/v1/impound-processes/${processId}/charges`;
  const manual = () => ({ kind: "ADDITIONAL", quantity: "1", unit_amount: "40.00" });

  async function seedCharge(w: World, processId: string): Promise<string> {
    const created = await call(w.ao, "POST", charges(processId), manual());
    assert.equal(created.status, 201, `semente: cobrança em ${processId}: ${JSON.stringify(created.body)}`);
    return "";
  }

  async function seedSettlement(w: World, processId: string): Promise<string> {
    await seedCharge(w, processId);
    const settled = await call(w.ao, "POST", `${charges(processId)}/settle`, settleBody(w));
    assert.equal(settled.status, 200, `semente: quitação em ${processId}: ${JSON.stringify(settled.body)}`);
    return settled.body.data.settlement.id as string;
  }

  let currentWorld: World;
  const settleBody = (w: World) => ({ account_id: w.account, payment_method: "cash", amount: "40.00", client_action_id: randomUUID() });

  const ROUTES: readonly RouteCase[] = [
    { id: "01", label: "GET charges", method: "GET", okStatus: 200, reason: "process_not_found", path: (p) => charges(p) },
    { id: "02", label: "POST charges sem item", method: "POST", okStatus: 201, reason: "process_not_found", path: (p) => charges(p), body: manual },
    {
      id: "03",
      label: "POST charges com item",
      method: "POST",
      okStatus: 201,
      reason: "process_not_found",
      path: (p) => charges(p),
      body: () => ({ kind: "ADDITIONAL", serviceCatalogId: currentWorld.km, informedQuantity: "12.00" }),
    },
    { id: "04", label: "GET statement", method: "GET", okStatus: 200, reason: "process_not_found", path: (p) => `${charges(p)}/statement` },
    {
      id: "05",
      label: "POST removal",
      method: "POST",
      okStatus: 201,
      reason: "process_not_found",
      path: (p) => `${charges(p)}/removal`,
      body: () => ({ client_action_id: randomUUID() }),
    },
    {
      id: "06",
      label: "POST settle",
      method: "POST",
      okStatus: 200,
      reason: "process_not_found",
      path: (p) => `${charges(p)}/settle`,
      body: () => settleBody(currentWorld),
      prepare: seedCharge,
    },
    {
      id: "07",
      label: "GET settlement-receipt",
      method: "GET",
      okStatus: 200,
      reason: "settlement_not_found",
      path: (p, ref) => `/api/v1/impound-processes/${p}/settlement-receipt/${ref || randomUUID()}`,
      prepare: seedSettlement,
    },
    {
      id: "14",
      label: "POST settlement-receipt reverse",
      method: "POST",
      okStatus: 201,
      reason: "settlement_not_found",
      path: (p, ref) => `/api/v1/impound-processes/${p}/settlement-receipt/${ref || randomUUID()}/reverse`,
      body: () => ({ client_action_id: randomUUID(), reason: "Quitação lançada no veículo errado" }),
      prepare: seedSettlement,
    },
    { id: "08", label: "GET charge-comments", method: "GET", okStatus: 200, reason: "process_not_found", path: (p) => `/api/v1/impound-processes/${p}/charge-comments` },
    {
      id: "09",
      label: "POST charge-comments",
      method: "POST",
      okStatus: 201,
      reason: "process_not_found",
      path: (p) => `/api/v1/impound-processes/${p}/charge-comments`,
      body: () => ({ body: "Observação do balcão" }),
    },
    { id: "10", label: "GET entry-charges", method: "GET", okStatus: 200, reason: "process_not_found", path: (p) => `/api/v1/impound-processes/${p}/entry-charges` },
    {
      id: "11",
      label: "POST entry-charges",
      method: "POST",
      okStatus: 201,
      reason: "process_not_found",
      path: (p) => `/api/v1/impound-processes/${p}/entry-charges`,
      body: () => ({ clientActionId: randomUUID(), exemptionReason: "Isento por convênio" }),
    },
    {
      id: "12",
      label: "GET entry-charge-options",
      method: "GET",
      okStatus: 200,
      reason: "process_not_found",
      path: (p) => `/api/v1/impound-processes/${p}/entry-charge-options`,
    },
    {
      id: "13",
      label: "GET settlement-receipts",
      method: "GET",
      okStatus: 200,
      reason: "process_not_found",
      path: (p) => `/api/v1/impound-processes/${p}/settlement-receipts`,
    },
    {
      id: "14",
      label: "GET settlement-preview",
      method: "GET",
      okStatus: 200,
      reason: "process_not_found",
      path: (p) => `${charges(p)}/settlement-preview`,
    },
  ];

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
    const [envModule, { createApp }, { MemoryCoreSaasAdapter }, { CoreSaasRegistry }, { InMemoryCoreSaasStore }] = await Promise.all([
      import("../src/config/env.js"),
      import("../src/app.js"),
      import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
      import("../src/modules/core-saas/services/core-saas.service.js"),
      import("../src/modules/core-saas/store/core-saas.store.js"),
    ]);
    (envModule.env as unknown as { CORE_SAAS_PERSISTENCE: string }).CORE_SAAS_PERSISTENCE = "prisma";
    server = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(new InMemoryCoreSaasStore()))).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  for (const route of ROUTES) {
    test(`T-R-DB-${route.id} ${route.label}: pátio alheio, outra organização e id desconhecido dão 404`, async () => {
      const w = await seedWorld(`r${route.id}`);
      currentWorld = w;
      const refs: Record<string, string> = {};
      for (const processId of [w.px, w.px2, w.py, w.py2, w.pz]) refs[processId] = route.prepare ? await route.prepare(w, processId) : "";
      const hit = (actor: Actor, processId: string) => call(actor, route.method, route.path(processId, refs[processId] ?? ""), route.body?.());

      // Recusas primeiro: no código sem o recorte, a escrita de A1 em PY acontece e o teste morre aqui.
      for (const [who, actor, processId] of [
        ["A1 em PY", w.a1, w.py],
        ["A2 em PX", w.a2, w.px],
        ["B1 em PX", w.b1, w.px],
        ["A1 no UUID desconhecido", w.a1, w.unknown],
      ] as const) {
        const reply = await hit(actor, processId);
        assert.equal(reply.status, 404, `${who}: ${reply.status} ${JSON.stringify(reply.body)}`);
        assert.equal(reply.body.error?.reason, route.reason, `${who}: ${JSON.stringify(reply.body)}`);
      }
      // Quem pode passa, com o status de hoje (cada escrita no seu processo, para não colidir com a anterior).
      for (const [who, actor, processId] of [
        ["A1 em PX", w.a1, w.px],
        ["A2 em PY", w.a2, w.py],
        ["AO em PX2", w.ao, w.px2],
        ["AO em PY2", w.ao, w.py2],
      ] as const) {
        const reply = await hit(actor, processId);
        assert.equal(reply.status, route.okStatus, `${who}: ${JSON.stringify(reply.body)}`);
      }
      if (route.id === "01") {
        // Pátio derivado da filial (BRANCH BR2 → pátio Z): o mesmo leitor canônico do impound.
        const derived = await hit(w.ab, w.pz);
        assert.equal(derived.status, 200, `AB em PZ: ${JSON.stringify(derived.body)}`);
        const foreign = await hit(w.ab, w.px);
        assert.equal(foreign.status, 404, `AB em PX: ${JSON.stringify(foreign.body)}`);
      }
    });
  }

  test("T-R-DB-UNIF corpo do 404 igual nos três casos, por rota", async () => {
    const w = await seedWorld("unif");
    currentWorld = w;
    const refs: Record<string, string> = {};
    // Só o recibo precisa de um ato real em PY (a quitação da semente consome a cobrança; a rota de quitar não precisa
    // de nada quitável para o 404 de recorte).
    const receiptRoute = ROUTES.find((route) => route.id === "07")!;
    refs[`07:${w.py}`] = await receiptRoute.prepare!(w, w.py);
    for (const route of ROUTES) {
      const ref = refs[`${route.id}:${w.py}`] ?? "";
      const yardForeign = await call(w.a1, route.method, route.path(w.py, ref), route.body?.());
      const otherOrg = await call(w.b1, route.method, route.path(w.px, ref), route.body?.());
      const unknown = await call(w.a1, route.method, route.path(w.unknown, ref), route.body?.());
      assert.deepEqual(
        [yardForeign.status, otherOrg.status, unknown.status],
        [404, 404, 404],
        `${route.label}: ${JSON.stringify([yardForeign.body, otherOrg.body, unknown.body])}`,
      );
      assert.deepEqual(yardForeign.body, unknown.body, `${route.label}: pátio alheio × id desconhecido`);
      assert.deepEqual(otherOrg.body, unknown.body, `${route.label}: outra organização × id desconhecido`);
      assert.equal(unknown.body.error?.reason, route.reason, route.label);
    }
  });

  test("T-R-DB-DIN valores da cobrança iguais para organização e pátio", async () => {
    const w = await seedWorld("din");
    const item = await call(w.ao, "POST", charges(w.px), { kind: "ADDITIONAL", serviceCatalogId: w.km, informedQuantity: "12.00" });
    assert.equal(item.status, 201, JSON.stringify(item.body));
    assert.equal(item.body.data.totalAmount, "5.00", "12,00 km − franquia 10 × 2,50");
    const added = await call(w.ao, "POST", charges(w.px), manual());
    assert.equal(added.status, 201, JSON.stringify(added.body));
    assert.equal(added.body.data.totalAmount, "40.00");

    const ledgerOrg = await call(w.ao, "GET", charges(w.px));
    const ledgerYard = await call(w.a1, "GET", charges(w.px));
    assert.equal(ledgerOrg.status, 200);
    assert.deepEqual(ledgerYard, ledgerOrg, "o ledger é o mesmo para quem tem a organização e para quem tem o pátio");
    const statementOrg = await call(w.ao, "GET", `${charges(w.px)}/statement`);
    const statementYard = await call(w.a1, "GET", `${charges(w.px)}/statement`);
    assert.equal(statementOrg.status, 200);
    // `asOf` é o instante de cada leitura (o relógio do servidor), não dinheiro: fica fora da comparação.
    const withoutInstant = (reply: Reply) => ({ status: reply.status, body: { ...reply.body, asOf: undefined } });
    assert.deepEqual(withoutInstant(statementYard), withoutInstant(statementOrg), "a memória de cálculo é a mesma");
    assert.equal(statementOrg.body.total, "45.00");
    assert.equal(statementOrg.body.balance, "45.00");
  });

  test("T-R-DB-WRITE escrita recusada por pátio não grava nada", async () => {
    const w = await seedWorld("write");
    currentWorld = w;
    await seedCharge(w, w.py); // a quitação precisa de algo a quitar; a semente é da organização
    const before = await counts(w.tenantId);
    const attempts: Array<[string, string, unknown]> = [
      ["POST charges sem item", charges(w.py), manual()],
      ["POST charges com item", charges(w.py), { kind: "ADDITIONAL", serviceCatalogId: w.km, informedQuantity: "12.00" }],
      ["POST removal", `${charges(w.py)}/removal`, { client_action_id: randomUUID() }],
      ["POST settle", `${charges(w.py)}/settle`, settleBody(w)],
      ["POST charge-comments", `/api/v1/impound-processes/${w.py}/charge-comments`, { body: "Não deveria gravar" }],
      ["POST entry-charges", `/api/v1/impound-processes/${w.py}/entry-charges`, { clientActionId: randomUUID(), exemptionReason: "Isento por convênio" }],
    ];
    for (const [label, route, body] of attempts) {
      const reply = await call(w.a1, "POST", route, body);
      assert.equal(reply.status, 404, `${label}: ${reply.status} ${JSON.stringify(reply.body)}`);
    }
    assert.deepEqual(await counts(w.tenantId), before, "nenhuma linha nova em nenhuma tabela do ato");
  });

  test("T-C9-FLUXO transição autorizada segue a guarda da entrada; ator sem pátio não lê a entrada", async () => {
    const w = await seedWorld("fluxo");
    const profile = await one(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, entry_composition_required, required_photo_sets)
       VALUES ($1::uuid, 'Perfil com entrada', 'PUBLIC_AGREEMENT', true, $2::jsonb) RETURNING id`,
      w.tenantId,
      JSON.stringify(["FRONT"]),
    );
    const processId = await one(
      `INSERT INTO impound_processes (owner_name, vehicle_plate, vehicle_model, vehicle_color, tenant_id, profile_id, yard_id, vehicle_unidentified, unidentified_reason, origin_authority, status)
       VALUES ('Pessoa proprietária', 'ABC1D23', 'Modelo sintético', 'Prata', $1::uuid, $2::uuid, $3::uuid, true, 'Aguardando', 'Autoridade', 'RECEPTION') RETURNING id`,
      w.tenantId,
      profile,
      w.yardX,
    );
    const inspection = await one(
      `INSERT INTO impound_intake_inspections (tenant_id, process_id, inspected_at, bodywork_state, paint_state, tires_state, internal_objects, missing_equipment, signature_status, completed_at, completed_by)
       VALUES ($1::uuid, $2::uuid, now(), 'OK', 'OK', 'OK', 'Nenhum', 'Nenhum', 'ABSENT', now(), $3::uuid) RETURNING id`,
      w.tenantId,
      processId,
      w.a1.userId,
    );
    await admin.$executeRawUnsafe(
      `INSERT INTO attachments (tenant_id, entity_type, entity_id, file_url, status, metadata, uploaded_by)
       VALUES ($1::uuid, 'impound_intake_inspection', $2::uuid, 'opaque-fixture', 'stored', $3::jsonb, $4::uuid)`,
      w.tenantId,
      inspection,
      JSON.stringify({ stage: "ENTRY", position: "FRONT" }),
      w.a1.userId,
    );

    const outside = await call(w.a2, "GET", `/api/v1/impound-processes/${processId}/entry-charges`);
    assert.equal(outside.status, 404, `ator sem o pátio: ${JSON.stringify(outside.body)}`);

    const confirmed = await call(w.a1, "POST", `/api/v1/impound-processes/${processId}/reception-documents/confirm`, { paper: ["trv"], version: 0 });
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));

    const transition = () => call(w.a1, "POST", `/api/v1/impound-processes/${processId}/transitions`, { to: "ACTIVE_CUSTODY" });
    const blocked = await transition();
    assert.equal(blocked.status, 409, JSON.stringify(blocked.body));
    assert.equal(blocked.body.error?.reason, "entry_composition_missing");
    await admin.$executeRawUnsafe(
      `INSERT INTO charge_entry_receipts (tenant_id, actor_user_id, client_action_id, process_id, request_hash, exempt, exemption_reason, result_charge_ids)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, true, 'Isenção válida', '[]')`,
      w.tenantId,
      w.a1.userId,
      randomUUID(),
      processId,
      "d".repeat(64),
    );
    const allowed = await transition();
    assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
    assert.equal(allowed.body.data.status, "ACTIVE_CUSTODY");
  });

  test("T-C9-HTTP a rota da entrada só responde ao ator humano no recorte", async () => {
    const w = await seedWorld("http");
    await admin.$executeRawUnsafe(
      `INSERT INTO charge_entry_receipts (tenant_id, actor_user_id, client_action_id, process_id, request_hash, exempt, exemption_reason, result_charge_ids)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, true, 'Isenção válida', '[]')`,
      w.tenantId,
      w.ao.userId,
      randomUUID(),
      w.px,
      "e".repeat(64),
    );
    const outside = await call(w.a2, "GET", `/api/v1/impound-processes/${w.px}/entry-charges`);
    const unknown = await call(w.a2, "GET", `/api/v1/impound-processes/${w.unknown}/entry-charges`);
    assert.equal(outside.status, 404, `recibo existente, ator sem o pátio: ${JSON.stringify(outside.body)}`);
    assert.deepEqual(outside.body, unknown.body, "404 uniforme");
    const inside = await call(w.a1, "GET", `/api/v1/impound-processes/${w.px}/entry-charges`);
    assert.equal(inside.status, 200, JSON.stringify(inside.body));
    assert.equal(inside.body.data.registered, true);
    assert.equal(inside.body.data.exempt, true);
  });

  async function counts(tenantId: string): Promise<Record<string, number>> {
    const tables = [
      "process_charges",
      "process_charge_comments",
      "impound_manual_settlements",
      "impound_settlement_reversals",
      "impound_manual_settlement_lines",
      "charge_entry_receipts",
      "custody_events",
      "financial_titles",
      "financial_entries",
    ];
    const result: Record<string, number> = {};
    for (const table of tables) {
      const [row] = (await admin.$queryRawUnsafe(`SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1::uuid`, tenantId)) as Array<{ n: number }>;
      result[table] = row!.n;
    }
    return result;
  }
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
