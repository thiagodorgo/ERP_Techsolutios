import "dotenv/config";

// B-J5-ITENS-ENTRADA F1 — prova de isolamento entre organizações das rotas da composição de entrada
// (POST/GET /impound-processes/:id/entry-charges e GET /impound-processes/:id/entry-charge-options).
//
// Camada 1 (HTTP): app real sob papel efêmero NOSUPERUSER NOBYPASSRLS (asserido). A organização A não enxerga,
// não grava e não descobre o processo da organização B: o 404 é idêntico ao de um id inexistente (inclusive com
// valor fora do Decimal(12,2), que não pode virar 422 e revelar a existência), o valor gravado por A fica em A, e
// os encargos, recibos e eventos de B ficam byte a byte iguais.
// Camada 2 (repositório): o RLS FORCE isola sozinho a camada 1; por isso o repositório Prisma é chamado também
// por uma conexão que contorna o RLS, para que o filtro `tenant_id` do próprio repositório seja provado.
//
// Papéis: nenhuma permissão é acrescentada a papel global; o contexto vem dos cabeçalhos do ator.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
const PERMISSIONS = "charging:create,charging:entry_items,charging:read,screen:impound_charges";

type Actor = { readonly tenantId: string; readonly userId: string };
type Reply = { readonly status: number; readonly body: Record<string, any> };

const VOLATILE = new Set(["requestId", "request_id", "traceId", "trace_id", "timestamp"]);
function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key]) => !VOLATILE.has(key))
        .map(([key, inner]) => [key, stable(inner)]),
    );
  }
  return value;
}

if (!connectionString) {
  test("T-J5-ISO exige DATABASE_URL", { skip: "PostgreSQL fixture required" });
} else {
  let admin: any;
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let baseUrl = "";

  const one = async (sql: string, ...params: unknown[]): Promise<string> =>
    ((await admin.$queryRawUnsafe(sql, ...params)) as Array<{ id: string }>)[0]!.id;

  async function http(
    actor: Actor,
    method: "GET" | "POST",
    path: string,
    body?: Record<string, unknown>,
  ): Promise<Reply> {
    const response = await fetch(`${baseUrl}/api/v1${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        "x-tenant-id": actor.tenantId,
        "x-user-id": actor.userId,
        "x-role": "tenant_admin",
        "x-permissions": PERMISSIONS,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    return { status: response.status, body: text ? (JSON.parse(text) as Record<string, any>) : {} };
  }

  const post = (actor: Actor, processId: string, items: Array<Record<string, unknown>>, clientActionId = randomUUID()) =>
    http(actor, "POST", `/impound-processes/${processId}/entry-charges`, { clientActionId, items });

  // Retrato do dinheiro de uma organização: toda linha de encargo, recibo e evento de acúmulo, com os valores.
  async function snapshot(tenantId: string): Promise<string> {
    const rows = await admin.$queryRawUnsafe(
      `SELECT
         (SELECT coalesce(json_agg(c ORDER BY c.id), '[]'::json)::text FROM (
            SELECT id, tenant_id, process_id, kind, quantity::text, unit_amount::text, total_amount::text,
                   informed_quantity::text
            FROM process_charges WHERE tenant_id = $1::uuid) c) AS charges,
         (SELECT coalesce(json_agg(r ORDER BY r.process_id, r.client_action_id), '[]'::json)::text FROM (
            SELECT tenant_id, process_id, actor_user_id, client_action_id, request_hash, exempt, result_charge_ids
            FROM charge_entry_receipts WHERE tenant_id = $1::uuid) r) AS receipts,
         (SELECT coalesce(json_agg(e ORDER BY e.id), '[]'::json)::text FROM (
            SELECT id, tenant_id, process_id, seq, type, hash
            FROM custody_events WHERE tenant_id = $1::uuid AND type = 'CHARGE_ACCRUAL') e) AS events`,
      tenantId,
    ) as Array<{ charges: string; receipts: string; events: string }>;
    return JSON.stringify(rows[0]);
  }

  async function chargeRows(processId: string) {
    return admin.$queryRawUnsafe(
      `SELECT tenant_id::text, process_id::text, quantity::text, unit_amount::text, total_amount::text
       FROM process_charges WHERE process_id = $1::uuid ORDER BY created_at`,
      processId,
    ) as Promise<Array<{ tenant_id: string; process_id: string; quantity: string; unit_amount: string; total_amount: string }>>;
  }

  async function seedOrg(label: string, price: string) {
    const slug = `j5-iso-${label}-${randomUUID().slice(0, 8)}`;
    const tenantId = await one(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, slug);
    const branchId = await one(
      `INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, 'Filial', 'J5I') RETURNING id`,
      tenantId,
    );
    const yardId = await one(
      `INSERT INTO yards (tenant_id, branch_id, name, address) VALUES ($1::uuid, $2::uuid, 'Pátio', 'Rua 1') RETURNING id`,
      tenantId,
      branchId,
    );
    const userId = await one(
      `INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, 'Operador', $2, 'active') RETURNING id`,
      tenantId,
      `${slug}@example.invalid`,
    );
    await admin.$executeRawUnsafe(
      `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by)
       VALUES ($1::uuid, $2::uuid, 'ORGANIZATION', $2::uuid, $2::uuid)`,
      tenantId,
      userId,
    );
    const profileId = await one(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap)
       VALUES ($1::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id`,
      tenantId,
    );
    const processFor = () => one(
      `INSERT INTO impound_processes
         (tenant_id, profile_id, yard_id, vehicle_unidentified, unidentified_reason, status, entered_at, origin_authority)
       VALUES ($1::uuid, $2::uuid, $3::uuid, true, 'Aguardando vistoria', 'ACTIVE_CUSTODY', now(), 'Órgão') RETURNING id`,
      tenantId,
      profileId,
      yardId,
    );
    const tableId = await one(
      `INSERT INTO price_tables (tenant_id, name, status) VALUES ($1::uuid, 'Tabela', 'published') RETURNING id`,
      tenantId,
    );
    const catalogId = await one(
      `INSERT INTO service_catalog (tenant_id, name, is_active) VALUES ($1::uuid, $2, true) RETURNING id`,
      tenantId,
      `Remoção ${label}`,
    );
    await admin.$executeRawUnsafe(
      `INSERT INTO tariffs
         (tenant_id, price_table_id, service_catalog_id, name, unit_price, currency, origin, status, billing_mode)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'Tarifa', $4::numeric, 'BRL', 'test', 'active', 'DISTANCE')`,
      tenantId,
      tableId,
      catalogId,
      price,
    );
    return {
      actor: { tenantId, userId } as Actor,
      main: await processFor(),
      second: await processFor(),
      catalogId,
    };
  }

  before(async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString);
    role = await createEphemeralRole(admin, connectionString);
    const [posture] = await admin.$queryRawUnsafe(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`,
      role.roleName,
    ) as Array<{ rolsuper: boolean; rolbypassrls: boolean }>;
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

  after(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await role?.drop();
    await admin?.$disconnect();
    delete (globalThis as { prisma?: unknown }).prisma;
  });

  test("T-J5-ISO-01 HTTP sob papel sem bypass — A não lê, não grava e não descobre o processo de B; dinheiro não cruza", async () => {
    const a = await seedOrg("a", "2.50");
    const b = await seedOrg("b", "3.10");

    // B grava a própria composição: 12,34 × 3,10 = 38,25 (meio centavo para cima).
    const bAction = randomUUID();
    const bOwn = await post(b.actor, b.main, [{ serviceCatalogId: b.catalogId, informedQuantity: "12.34" }], bAction);
    assert.equal(bOwn.status, 201, JSON.stringify(bOwn.body));
    assert.equal(bOwn.body.data.charges[0].totalAmount, "38.25");
    const bBefore = await snapshot(b.actor.tenantId);
    assert.deepEqual(await chargeRows(b.main), [
      { tenant_id: b.actor.tenantId, process_id: b.main, quantity: "12.34", unit_amount: "3.10", total_amount: "38.25" },
    ]);

    const ghost = randomUUID();
    const cases: Array<[string, "GET" | "POST", (id: string) => string, Array<Record<string, unknown>> | undefined]> = [
      ["GET composição", "GET", (id) => `/impound-processes/${id}/entry-charges`, undefined],
      ["GET opções", "GET", (id) => `/impound-processes/${id}/entry-charge-options`, undefined],
      ["POST válido com catálogo de A", "POST", (id) => `/impound-processes/${id}/entry-charges`,
        [{ serviceCatalogId: a.catalogId, informedQuantity: "1.00" }]],
      ["POST válido com catálogo de B", "POST", (id) => `/impound-processes/${id}/entry-charges`,
        [{ serviceCatalogId: b.catalogId, informedQuantity: "1.00" }]],
      ["POST quantidade fora do Decimal(12,2)", "POST", (id) => `/impound-processes/${id}/entry-charges`,
        [{ serviceCatalogId: b.catalogId, informedQuantity: "10000000000.00" }]],
      ["POST unitário fora do Decimal(12,2)", "POST", (id) => `/impound-processes/${id}/entry-charges`,
        [{ serviceCatalogId: b.catalogId, unitAmount: "10000000000.00" }]],
    ];
    for (const [label, method, path, items] of cases) {
      const body = items ? { clientActionId: bAction, items } : undefined;
      const foreign = await http(a.actor, method, path(b.main), body);
      const missing = await http(a.actor, method, path(ghost), body);
      assert.equal(foreign.status, 404, `${label}: ${JSON.stringify(foreign.body)}`);
      assert.equal(foreign.body.error?.reason, "process_not_found", label);
      assert.deepEqual(stable(foreign.body), stable(missing.body), `${label}: o 404 revela a existência do processo de B`);
      assert.equal(missing.status, 404, label);
    }
    assert.equal(await snapshot(b.actor.tenantId), bBefore, "o dinheiro de B mudou depois das tentativas de A");

    // A grava no próprio processo REUTILIZANDO o clientActionId de B: não é replay de B; o valor é o de A, em A.
    const aOwn = await post(a.actor, a.main, [{ serviceCatalogId: a.catalogId, informedQuantity: "3.00" }], bAction);
    assert.equal(aOwn.status, 201, JSON.stringify(aOwn.body));
    assert.equal(aOwn.body.data.idempotentReplay ?? false, false);
    assert.equal(aOwn.body.data.charges.length, 1);
    assert.equal(aOwn.body.data.charges[0].totalAmount, "7.50");
    assert.deepEqual(await chargeRows(a.main), [
      { tenant_id: a.actor.tenantId, process_id: a.main, quantity: "3.00", unit_amount: "2.50", total_amount: "7.50" },
    ]);

    // A usa o catálogo de B no próprio processo: a tarifa de B não serve a A (422) e nada é gravado.
    const crossCatalog = await post(a.actor, a.second, [{ serviceCatalogId: b.catalogId, informedQuantity: "1.00" }]);
    assert.equal(crossCatalog.status, 422, JSON.stringify(crossCatalog.body));
    assert.deepEqual(await chargeRows(a.second), []);

    // A lê a própria composição: um item; as opções de A não trazem o catálogo de B.
    const aRead = await http(a.actor, "GET", `/impound-processes/${a.main}/entry-charges`);
    assert.equal(aRead.status, 200, JSON.stringify(aRead.body));
    assert.equal(aRead.body.data.registered, true);
    assert.equal(aRead.body.data.itemCount, 1);
    const aOptions = await http(a.actor, "GET", `/impound-processes/${a.second}/entry-charge-options`);
    assert.equal(aOptions.status, 200, JSON.stringify(aOptions.body));
    const optionIds = (aOptions.body.data.items as Array<{ serviceCatalogId: string }>).map((item) => item.serviceCatalogId);
    assert.ok(optionIds.includes(a.catalogId));
    assert.ok(!optionIds.includes(b.catalogId), "as opções de A trazem o catálogo de B");

    // B, no próprio processo, com valor fora do teto: 422 e nada muda em B.
    const bOver = await post(b.actor, b.second, [{ serviceCatalogId: b.catalogId, informedQuantity: "10000000000.00" }]);
    assert.equal(bOver.status, 422, JSON.stringify(bOver.body));
    assert.equal(bOver.body.error.reason, "informed_quantity_out_of_range");
    assert.equal(await snapshot(b.actor.tenantId), bBefore, "o dinheiro de B mudou");

    // Nenhum encargo cruza organização: todo encargo de um processo é da organização do processo.
    const [cross] = await admin.$queryRawUnsafe(
      `SELECT count(*)::int AS n FROM process_charges pc JOIN impound_processes ip ON ip.id = pc.process_id
       WHERE pc.tenant_id <> ip.tenant_id AND pc.tenant_id IN ($1::uuid, $2::uuid)`,
      a.actor.tenantId,
      b.actor.tenantId,
    ) as Array<{ n: number }>;
    assert.equal(cross!.n, 0);
  });

  test("T-J5-ISO-02 repositório por conexão que contorna o RLS — o filtro tenant_id do próprio repositório isola", async () => {
    const [adminPosture] = await admin.$queryRawUnsafe(
      `SELECT rolsuper OR rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user`,
    ) as Array<{ bypass: boolean }>;
    assert.equal(adminPosture!.bypass, true, "a camada 2 exige conexão que contorna o RLS");

    const a = await seedOrg("ra", "2.50");
    const b = await seedOrg("rb", "3.10");
    const bOwn = await post(b.actor, b.main, [{ serviceCatalogId: b.catalogId, informedQuantity: "2.00" }]);
    assert.equal(bOwn.status, 201, JSON.stringify(bOwn.body));
    const bBefore = await snapshot(b.actor.tenantId);

    const { PrismaChargeRepository } = await import("../src/modules/charging/charge-prisma.repository.js");
    const repo = new PrismaChargeRepository(admin) as any;

    assert.ok(await repo.loadAccrualContext(b.actor.tenantId, b.main), "controle: B enxerga o próprio processo");
    assert.equal(await repo.loadAccrualContext(a.actor.tenantId, b.main), undefined, "VAZAMENTO: loadAccrualContext(A, processo de B)");
    assert.ok(await repo.getEntryComposition(b.actor.tenantId, b.main), "controle: B enxerga o próprio recibo");
    assert.equal(await repo.getEntryComposition(a.actor.tenantId, b.main), undefined, "VAZAMENTO: getEntryComposition(A, processo de B)");
    assert.equal(await repo.lockProcess(a.actor.tenantId, b.main), undefined, "VAZAMENTO: lockProcess(A, processo de B)");

    await assert.rejects(
      repo.registerEntryComposition({
        tenantId: a.actor.tenantId,
        actorUserId: a.actor.userId,
        clientActionId: randomUUID(),
        processId: b.main,
        requestHash: "iso992",
        exemptionReason: "isolamento",
        charges: [],
      }),
      (error: any) => error?.statusCode === 404 && error?.reason === "process_not_found",
      "VAZAMENTO: registerEntryComposition(A, processo de B) não devolveu 404",
    );
    assert.equal(await snapshot(b.actor.tenantId), bBefore, "o dinheiro de B mudou pela camada 2");
    assert.equal(await snapshot(a.actor.tenantId), JSON.stringify({ charges: "[]", receipts: "[]", events: "[]" }));
  });
}
