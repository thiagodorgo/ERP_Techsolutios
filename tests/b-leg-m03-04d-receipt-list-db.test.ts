import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
// B-LEG-M03-04d — T-42 (CA-41, CA-42): a lista de recibos de quitação pela ROTA REAL no PostgreSQL, sob papel efêmero
// NOSUPERUSER NOBYPASSRLS. Nada depende de semente: a suíte cria tudo o que usa e roda em banco só migrado.
//
// Cenário: organização A com os pátios X e Y; PX (dois atos com datas diferentes) e PX2 (um ato) no pátio X, PX3 sem
// ato no pátio X, PY (um ato) no pátio Y; A1 = pátio X, A2 = pátio Y, AO = organização. Organização B com B1 e PB (um
// ato). Todo processo vizinho TEM ato: uma lista sem o filtro de processo traria recibo alheio, e os ids exatos acusam.
//   - o próprio pátio passa primeiro (200, ids exatos, na ordem); depois pátio alheio, outra organização e id
//     desconhecido dão o mesmo 404; sem cada uma das duas permissões, 403;
//   - a auditoria da leitura leva só a contagem.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";

import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
const READ = ["impound:read", "screen:financial_receipt_detail"];
const ALL = ["charging:create", "charging:settle", "screen:impound_charges", "screen:impound_settlement", ...READ];
const ITEM_KEYS = ["amount", "currency", "id", "paidAt", "paymentMethod", "reversedAt"];

type Json = Record<string, any>;
type Actor = { readonly tenantId: string; readonly userId: string };
type Reply = { status: number; body: Json };

if (!connectionString) {
  test("B-LEG-M03-04d · lista de recibos sob PostgreSQL exige DATABASE_URL", { skip: "Defina DATABASE_URL para os testes -db." });
} else {
  let admin: any;
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let baseUrl = "";
  const tenants: string[] = [];

  before(async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString);
    role = await createEphemeralRole(admin, connectionString);
    const [posture] = (await admin.$queryRawUnsafe(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`, role.roleName)) as Json[];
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

  async function call(actor: Actor, method: string, route: string, permissions: readonly string[], body?: unknown): Promise<Reply> {
    const response = await fetch(baseUrl + route, {
      method,
      headers: {
        "content-type": "application/json",
        "x-tenant-id": actor.tenantId,
        "x-user-id": actor.userId,
        "x-role": "tenant_admin",
        "x-permissions": permissions.join(","),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = response.headers.get("content-type")?.includes("application/json");
    return { status: response.status, body: json ? ((await response.json()) as Json) : {} };
  }

  const list = (actor: Actor, processId: string, permissions: readonly string[] = READ) =>
    call(actor, "GET", `/api/v1/impound-processes/${processId}/settlement-receipts`, permissions);

  const one = async (sql: string, ...params: unknown[]): Promise<string> =>
    ((await admin.$queryRawUnsafe(sql, ...params)) as Array<{ id: string }>)[0]!.id;

  async function settle(actor: Actor, processId: string, accountId: string, amount: string, method: string, paidAt: Date): Promise<string> {
    const base = `/api/v1/impound-processes/${processId}/charges`;
    const charge = await call(actor, "POST", base, ALL, { kind: "ADDITIONAL", quantity: "1", unit_amount: amount });
    assert.equal(charge.status, 201, `arranjo: cobrança: ${JSON.stringify(charge.body)}`);
    const settled = await call(actor, "POST", `${base}/settle`, ALL, {
      account_id: accountId,
      payment_method: method,
      amount,
      client_action_id: randomUUID(),
      occurred_at: paidAt.toISOString(),
    });
    assert.equal(settled.status, 200, `arranjo: quitação: ${JSON.stringify(settled.body)}`);
    return settled.body.data.settlement.id as string;
  }

  async function seedOrganization(tag: string) {
    const slug = `m0304d-${tag}-${randomUUID().slice(0, 8)}`;
    const tenantId = await one(`INSERT INTO tenants (name, slug) VALUES ($1, $1) RETURNING id`, slug);
    tenants.push(tenantId);
    const branch = await one(`INSERT INTO branches (tenant_id, name, code) VALUES ($1::uuid, 'Filial', 'F1') RETURNING id`, tenantId);
    const account = await one(
      `INSERT INTO financial_accounts (tenant_id, name, kind, currency, opening_balance, status, is_active)
       VALUES ($1::uuid, 'Caixa', 'cash', 'BRL', 0, 'active', true) RETURNING id`,
      tenantId,
    );
    const profile = await one(
      `INSERT INTO jurisdiction_profiles (tenant_id, name, scope, daily_model, daily_cap)
       VALUES ($1::uuid, 'Perfil', 'PUBLIC_AGREEMENT', 'ROLLING_24H', 'SIX_MONTHS') RETURNING id`,
      tenantId,
    );
    const yard = (name: string) =>
      one(
        `INSERT INTO yards (tenant_id, branch_id, name, address, financial_account_id) VALUES ($1::uuid, $2::uuid, $3, 'Rua 1', $4::uuid) RETURNING id`,
        tenantId,
        branch,
        name,
        account,
      );
    const user = async (name: string, yardId?: string): Promise<Actor> => {
      const userId = await one(
        `INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, $2, $3, 'active') RETURNING id`,
        tenantId,
        name,
        `${slug}-${name}@example.invalid`,
      );
      await admin.$executeRawUnsafe(
        `INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, yard_id, created_by, updated_by) VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $2::uuid, $2::uuid)`,
        tenantId,
        userId,
        yardId ? "YARD" : "ORGANIZATION",
        yardId ?? null,
      );
      return { tenantId, userId };
    };
    const process = (yardId: string) =>
      one(
        `INSERT INTO impound_processes (owner_name, vehicle_plate, vehicle_model, vehicle_color, tenant_id, profile_id, yard_id, vehicle_unidentified, unidentified_reason, status, entered_at, origin_authority)
         VALUES ('Pessoa proprietária', 'ABC1D23', 'Modelo sintético', 'Prata', $1::uuid, $2::uuid, $3::uuid, true, 'Aguardando vistoria', 'ACTIVE_CUSTODY', now() - interval '1 hour', 'Órgão') RETURNING id`,
        tenantId,
        profile,
        yardId,
      );
    return { tenantId, account, yard, user, process };
  }

  async function seedWorld(tag: string) {
    const a = await seedOrganization(tag);
    const yardX = await a.yard("Pátio X");
    const yardY = await a.yard("Pátio Y");
    const [a1, a2, ao] = [await a.user("a1", yardX), await a.user("a2", yardY), await a.user("ao")];
    const [px, px2, px3, py] = [await a.process(yardX), await a.process(yardX), await a.process(yardX), await a.process(yardY)];
    const b = await seedOrganization(`${tag}-b`);
    const b1 = await b.user("b1");
    const pb = await b.process(await b.yard("Pátio B"));
    const newer = new Date(Date.now() - 10 * 60_000);
    const older = new Date(Date.now() - 40 * 60_000);
    // O mais novo entra primeiro: a ordem da lista vem da data do pagamento, não da ordem de gravação.
    const pxNew = await settle(ao, px, a.account, "150.00", "boleto", newer);
    const pxOld = await settle(ao, px, a.account, "40.50", "pix", older);
    const px2Only = await settle(ao, px2, a.account, "70.00", "card", newer);
    const pyOnly = await settle(ao, py, a.account, "80.00", "boleto", newer);
    const pbOnly = await settle(b1, pb, b.account, "90.00", "boleto", newer);
    return { tenantId: a.tenantId, a1, a2, ao, b1, px, px2, px3, py, pb, newer, older, pxNew, pxOld, px2Only, pyOnly, pbOnly };
  }

  const ids = (reply: Reply) => (reply.body.data as Array<{ id: string }>).map((item) => item.id);

  test("T-42 cada processo traz só os seus atos; pátio alheio, outra organização e id desconhecido dão o mesmo 404", async () => {
    const w = await seedWorld("escopo");

    // O próprio pátio passa primeiro: sem isso, o 404 abaixo não provaria recorte nenhum.
    const own = await list(w.a1, w.px);
    assert.equal(own.status, 200, JSON.stringify(own.body));
    assert.deepEqual(ids(own), [w.pxNew, w.pxOld], "os dois atos de PX, do mais novo para o mais antigo, e nenhum outro");
    for (const item of own.body.data as Json[]) assert.deepEqual(Object.keys(item).sort(), ITEM_KEYS, "exatamente as 6 chaves do contrato");
    assert.deepEqual(own.body, {
      data: [
        { id: w.pxNew, paidAt: w.newer.toISOString(), amount: "150.00", currency: "BRL", paymentMethod: "boleto", reversedAt: null },
        { id: w.pxOld, paidAt: w.older.toISOString(), amount: "40.50", currency: "BRL", paymentMethod: "pix", reversedAt: null },
      ],
    });
    for (const [label, actor, processId, expected] of [
      ["A1 em PX2 (mesmo pátio)", w.a1, w.px2, [w.px2Only]],
      ["A1 em PX3 (sem ato)", w.a1, w.px3, []],
      ["A2 em PY (outro pátio)", w.a2, w.py, [w.pyOnly]],
      ["AO em PX", w.ao, w.px, [w.pxNew, w.pxOld]],
      ["AO em PY", w.ao, w.py, [w.pyOnly]],
      ["B1 em PB (outra organização)", w.b1, w.pb, [w.pbOnly]],
    ] as const) {
      const reply = await list(actor, processId);
      assert.equal(reply.status, 200, `${label}: ${JSON.stringify(reply.body)}`);
      assert.deepEqual(ids(reply), expected, label);
    }

    const unknown = await list(w.a1, randomUUID());
    assert.equal(unknown.status, 404, JSON.stringify(unknown.body));
    assert.equal(unknown.body.error?.reason, "process_not_found");
    for (const [label, actor, processId] of [
      ["A1 em PY (pátio alheio)", w.a1, w.py],
      ["A2 em PX (pátio alheio)", w.a2, w.px],
      ["B1 em PX (outra organização)", w.b1, w.px],
      ["AO em PB (outra organização)", w.ao, w.pb],
    ] as const) {
      assert.deepEqual(await list(actor, processId), unknown, `${label}: o mesmo 404 do id desconhecido`);
    }
  });

  test("T-42 sem cada uma das duas permissões a resposta é 403; com as duas, a auditoria leva só a contagem", async () => {
    const w = await seedWorld("permissao");
    for (const missing of READ) {
      const reply = await list(w.a1, w.px, ALL.filter((permission) => permission !== missing));
      assert.equal(reply.status, 403, `sem ${missing}: ${JSON.stringify(reply.body)}`);
      assert.equal(reply.body.error?.reason, "permission_required", `sem ${missing}`);
    }
    const audits = async () =>
      (await admin.$queryRawUnsafe(
        `SELECT entity, entity_id, metadata FROM audit_logs WHERE tenant_id = $1::uuid AND action = 'charging.settlement_receipt.list'`,
        w.tenantId,
      )) as Json[];
    assert.deepEqual(await audits(), [], "leitura recusada não registra lista");

    const ok = await list(w.a1, w.px);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const rows = await audits();
    assert.equal(rows.length, 1, "uma linha de auditoria por leitura");
    assert.equal(rows[0]!.entity, "process_charge_settlement");
    assert.equal(rows[0]!.entity_id, w.px);
    assert.equal(rows[0]!.metadata.count, 2);
    const serialized = JSON.stringify(rows[0]!.metadata);
    for (const leaked of [w.pxNew, w.pxOld, "150.00", "40.50"]) assert.equal(serialized.includes(leaked), false, `a auditoria não leva ${leaked}`);
  });
}

// Limpeza por organização: toda tabela com `tenant_id` uuid, com os gatilhos e as FKs suspensos só nesta transação.
async function purgeTenants(admin: any, tenantIds: readonly string[]): Promise<void> {
  const tables = (await admin.$queryRawUnsafe(
    `SELECT table_name FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'tenant_id' AND data_type = 'uuid'
        AND table_name IN (SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE')`,
  )) as Array<{ table_name: string }>;
  await admin.$transaction(
    async (tx: any) => {
      await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
      await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
      for (const { table_name } of tables) {
        await tx.$executeRawUnsafe(`DELETE FROM "${table_name}" WHERE tenant_id = ANY($1::uuid[])`, tenantIds);
      }
      await tx.$executeRawUnsafe(`DELETE FROM tenants WHERE id = ANY($1::uuid[])`, tenantIds);
    },
    { timeout: 60_000 },
  );
}
