import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test, { after } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { closeServer, createEphemeralRole, getBaseUrl, requestJson, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

// ---------------------------------------------------------------------------------------------------------------
// B-LEG-M13-08 fatia 08b (plano-B-LEG-M13-08.md §5, §9) — T-08B-02: o ranking Prisma aplica o tenant EXPLÍCITO e
// o RLS (papel efêmero NOSUPERUSER NOBYPASSRLS; pedir o tenant A no contexto da org B volta vazio, com controle
// positivo), isola o tenant no app REAL (JWT + RBAC persistente) e exige `inventory_items:read`.
//
// A seção HTTP é a que mata M04 (âncora `read: "inventory_items:read",` em inventory.routes.ts:19, mapa
// INVENTORY_ITEM_PERMISSIONS): com a mutação read→write, o ator somente-leitura passa de 200 a 403 nesta rota.
//
// Vermelho-controle na base (69ab4d961): `getConsumptionRanking` não existe no repositório Prisma,
// `listConsumptionRanking` não existe no serviço e a rota /inventory-items/consumption-ranking dá 404.
// DB-gated: sem DATABASE_URL o arquivo DECLARA o pulo.
// ---------------------------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("T-08B-02: ranking Prisma aplica tenant explícito e RLS", {
    skip: "Defina DATABASE_URL e aplique as migrations.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ??= "15m";

  type Harness = Awaited<ReturnType<typeof bootstrap>>;
  let harnessPromise: Promise<Harness> | undefined;
  const harness = (): Promise<Harness> => (harnessPromise ??= bootstrap());

  async function bootstrap() {
    const admin = createPrismaClient(connectionString!);
    const role: EphemeralRole = await createEphemeralRole(admin, connectionString!);

    // O cliente GLOBAL do app passa a ser o do papel efêmero: a rota real roda SEM bypass de RLS (padrão bsan315).
    (globalThis as { prisma?: unknown }).prisma = role.client;

    const [inv, service, rls] = await Promise.all([
      import("../src/modules/inventory/inventory-prisma.repository.js"),
      import("../src/modules/inventory/inventory.service.js"),
      import("../src/database/rls.js"),
    ]);

    const stockService = new service.InventoryService(new inv.RlsPrismaInventoryRepository(role.client), {
      resolveActorOperatorProfile: async () => undefined,
    });

    return { admin, role, inv, rls, stockService, tenants: [] as string[] };
  }

  after(async () => {
    if (!harnessPromise) return;
    const h = await harnessPromise;
    try {
      await teardownTenants(h.admin, h.tenants);
    } finally {
      await h.role.drop();
      await h.admin.$disconnect();
    }
  });

  // ------------------------------------------------------------------ semeadura (admin, SQL cru, datas explícitas)

  async function newTenant(h: Harness, tag: string): Promise<string> {
    const slug = `b08b-${tag}-${randomUUID().slice(0, 8)}`;
    const rows = await h.admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO tenants (name, slug, modules) VALUES ($1, $1, ARRAY['inventory']::text[]) RETURNING id`,
      slug,
    );
    h.tenants.push(rows[0]!.id);
    return rows[0]!.id;
  }

  async function newUser(h: Harness, tenantId: string, tag: string): Promise<string> {
    const rows = await h.admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO users (tenant_id, name, email) VALUES ($1::uuid, $2, $3) RETURNING id`,
      tenantId,
      `Usuário ${tag}`,
      `b08b-${tag}-${randomUUID().slice(0, 8)}@example.com`,
    );
    return rows[0]!.id;
  }

  async function newItem(h: Harness, tenantId: string, tag: string): Promise<{ id: string; sku: string }> {
    const sku = `B08B-${tag}-${randomUUID().slice(0, 6)}`.toUpperCase();
    const rows = await h.admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO inventory_items (tenant_id, sku, name, unit, avg_cost) VALUES ($1::uuid, $2, $3, 'un', 2) RETURNING id`,
      tenantId,
      sku,
      `Item ${tag}`,
    );
    return { id: rows[0]!.id, sku };
  }

  async function ledger(
    h: Harness,
    tenantId: string,
    itemId: string,
    type: string,
    quantity: number,
    unitCost: number | null,
    daysAgo = 0,
  ): Promise<void> {
    await h.admin.$executeRawUnsafe(
      `INSERT INTO stock_movements (tenant_id, item_id, type, quantidade_sinalizada, unit_cost, custody_type, created_at)
       VALUES ($1::uuid, $2::uuid, $3, $4::numeric, $5::numeric, 'base', now() - ($6::int * interval '1 day'))`,
      tenantId,
      itemId,
      type,
      quantity,
      unitCost,
      daysAgo,
    );
  }

  async function grantRole(h: Harness, tenantId: string, userId: string, key: string, permissions: readonly string[]): Promise<void> {
    const roles = await h.admin.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO roles (tenant_id, key, name, scope) VALUES ($1::uuid, $2, $3, 'tenant') RETURNING id`,
      tenantId,
      key,
      `Papel ${key} ${randomUUID().slice(0, 6)}`,
    );
    for (const permission of permissions) {
      const rows = await h.admin.$queryRawUnsafe<Array<{ id: string }>>(
        `INSERT INTO permissions (key, description) VALUES ($1, $1) ON CONFLICT (key) DO UPDATE SET key = EXCLUDED.key RETURNING id`,
        permission,
      );
      await h.admin.$executeRawUnsafe(
        `INSERT INTO role_permissions (role_id, permission_id) VALUES ($1::uuid, $2::uuid)`,
        roles[0]!.id,
        rows[0]!.id,
      );
    }
    await h.admin.$executeRawUnsafe(
      `INSERT INTO user_role_assignments (tenant_id, user_id, role_id) VALUES ($1::uuid, $2::uuid, $3::uuid)`,
      tenantId,
      userId,
      roles[0]!.id,
    );
    // A trava por área (B-DEPLOY-ACESSOS-INICIAIS F6) só abre esta rota para quem vê a empresa inteira.
    await h.admin.$executeRawUnsafe("INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by) VALUES ($1::uuid, $2::uuid, 'ORGANIZATION', $2::uuid, $2::uuid)", tenantId, userId);
  }

  const actor = (tenantId: string) =>
    ({ tenantId, userId: randomUUID(), roles: ["manager"], permissions: [] }) as never;

  async function appReal(h: Harness): Promise<Server> {
    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repos] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/core-saas/repositories/index.js"),
    ]);
    const client = h.role.client;
    const core = new PrismaCoreSaasService(
      new PrismaCoreSaasStore(
        client,
        new repos.TenantRepository(client),
        new repos.UserRepository(client),
        new repos.RoleRepository(client),
        new repos.UserRoleRepository(client),
        new repos.AuditLogRepository(client),
      ),
    );
    return createApp(core).listen(0);
  }

  // ------------------------------------------------------------------ caso

  test("T-08B-02: ranking Prisma aplica tenant explícito e RLS", async () => {
    const h = await harness();

    // (a) Postura: papel efêmero NOSUPERUSER NOBYPASSRLS e RLS FORCE nas tabelas lidas pelo ranking.
    const posture = await h.role.client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
    );
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
    const forced = await h.admin.$queryRawUnsafe<Array<{ relname: string; relforcerowsecurity: boolean }>>(
      `SELECT relname, relforcerowsecurity FROM pg_class WHERE relname IN ('inventory_items', 'stock_movements') ORDER BY relname`,
    );
    assert.deepEqual(
      forced.map((row) => `${row.relname}:${row.relforcerowsecurity}`),
      ["inventory_items:true", "stock_movements:true"],
    );

    // (b) Cenário: org A com X (50) > Y (20) e W com saída FORA da janela (400 dias); org B com Z (90).
    const tenantA = await newTenant(h, "a");
    const tenantB = await newTenant(h, "b");
    const x = await newItem(h, tenantA, "x");
    const y = await newItem(h, tenantA, "y");
    const w = await newItem(h, tenantA, "w");
    const z = await newItem(h, tenantB, "z");
    await ledger(h, tenantA, x.id, "entrada", 10, 2);
    await ledger(h, tenantA, x.id, "saida", -10, 5);
    await ledger(h, tenantA, y.id, "entrada", 5, 2);
    await ledger(h, tenantA, y.id, "consumo", -5, 4);
    await ledger(h, tenantA, w.id, "entrada", 5, 2);
    await ledger(h, tenantA, w.id, "saida", -5, 8, 400);
    await ledger(h, tenantB, z.id, "entrada", 10, 2);
    await ledger(h, tenantB, z.id, "saida", -10, 9);

    // (c) Serviço sobre o repositório RLS: org A vê [X, Y] (W fora da janela de 365d); org B vê só [Z].
    const rankingA = await h.stockService.listConsumptionRanking(actor(tenantA), {});
    assert.deepEqual(
      rankingA.items.map((e: { sku: string; consumedQuantity: number; consumedValue: number; abcClass: string; position: number }) => ({
        sku: e.sku,
        qty: e.consumedQuantity,
        valor: e.consumedValue,
        abc: e.abcClass,
        pos: e.position,
      })),
      [
        { sku: x.sku, qty: 10, valor: 50, abc: "A", pos: 1 },
        { sku: y.sku, qty: 5, valor: 20, abc: "A", pos: 2 },
      ],
      `esperado [X,Y] — obtido ${JSON.stringify(rankingA.items)}`,
    );
    const rankingB = await h.stockService.listConsumptionRanking(actor(tenantB), {});
    assert.deepEqual(
      rankingB.items.map((e: { sku: string }) => e.sku),
      [z.sku],
      "a org B nunca vê item da org A",
    );

    // (d) Tenant EXPLÍCITO sob RLS: pedir o tenant A no contexto da org B volta vazio (controle positivo: no
    // contexto da org A, as mesmas leituras voltam).
    const since = new Date(Date.now() - 365 * 86_400_000);
    const controle = await h.rls.withTenantRls(h.role.client, tenantA, (tx) =>
      new h.inv.PrismaInventoryRepository(tx).getConsumptionRanking(tenantA, since, 20),
    );
    assert.deepEqual(
      controle.map((e: { sku: string }) => e.sku).sort(),
      [x.sku, y.sku].sort(),
      "controle positivo: o ranking lê no contexto certo",
    );
    const vazio = await h.rls.withTenantRls(h.role.client, tenantB, (tx) =>
      new h.inv.PrismaInventoryRepository(tx).getConsumptionRanking(tenantA, since, 20),
    );
    assert.deepEqual(vazio, [], "contexto da org B, tenant A explícito: o RLS barra (vazio)");

    // (e) App real (JWT + RBAC persistente, cliente do papel efêmero): somente `inventory_items:read` → 200 com o
    // ranking da própria org (M04 read→write mata aqui: 403); o token da org B vê só Z; limit inválido → 400.
    const userA = await newUser(h, tenantA, "leitor-a");
    const userB = await newUser(h, tenantB, "leitor-b");
    // Papel do CATÁLOGO (DEFAULT_ROLES): `resolveForActor` filtra chaves inválidas (isValidRole) e um papel
    // inventado devolveria roles: [] → 403 role_required. As permissões efetivas vêm do role_permissions semeado.
    await grantRole(h, tenantA, userA, "viewer", ["inventory_items:read"]);
    await grantRole(h, tenantB, userB, "viewer", ["inventory_items:read"]);

    const { signAccessToken } = await import("../src/modules/auth/index.js");
    const server: Server = await appReal(h);
    try {
      const baseUrl = await getBaseUrl(server);
      const tokenA = await signAccessToken({
        user_id: userA,
        tenant_id: tenantA,
        email: "b08b-leitor-a@example.com",
        roles: ["viewer"],
      });
      const rota = "/api/v1/inventory-items/consumption-ranking";

      const respostaA = await requestJson(baseUrl, rota, { headers: { authorization: `Bearer ${tokenA}` } });
      assert.equal(respostaA.status, 200, `somente-leitura com inventory_items:read → 200: ${JSON.stringify(respostaA.body)}`);
      const corpoA = respostaA.body as { items?: Array<Record<string, unknown>>; limit?: number };
      assert.equal(corpoA.limit, 20);
      assert.deepEqual(
        (corpoA.items ?? []).map((e) => ({ sku: e.sku, qty: e.consumedQuantity, valor: e.consumedValue, abc: e.abcClass, pos: e.position })),
        [
          { sku: x.sku, qty: 10, valor: 50, abc: "A", pos: 1 },
          { sku: y.sku, qty: 5, valor: 20, abc: "A", pos: 2 },
        ],
        JSON.stringify(corpoA),
      );
      assert.equal(JSON.stringify(corpoA).includes(z.sku), false, "nada da org B na resposta da org A");

      const tokenB = await signAccessToken({
        user_id: userB,
        tenant_id: tenantB,
        email: "b08b-leitor-b@example.com",
        roles: ["viewer"],
      });
      const respostaB = await requestJson(baseUrl, rota, { headers: { authorization: `Bearer ${tokenB}` } });
      assert.equal(respostaB.status, 200, JSON.stringify(respostaB.body));
      const brutoB = JSON.stringify(respostaB.body);
      assert.deepEqual((respostaB.body as { items?: Array<{ sku?: string }> }).items?.map((e) => e.sku), [z.sku]);
      assert.equal(brutoB.includes(x.sku) || brutoB.includes(y.sku), false, "o token da org B nunca lê a org A");

      const limite = await requestJson(baseUrl, `${rota}?limit=1`, { headers: { authorization: `Bearer ${tokenA}` } });
      assert.equal(limite.status, 200, JSON.stringify(limite.body));
      assert.equal((limite.body as { items?: unknown[] }).items?.length, 1, "limit=1 fatia a resposta");
      const invalido = await requestJson(baseUrl, `${rota}?limit=0`, { headers: { authorization: `Bearer ${tokenA}` } });
      assert.equal(invalido.status, 400, `limit=0 → 400: ${JSON.stringify(invalido.body)}`);
    } finally {
      await closeServer(server);
      const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
      await drainCloudUsageBestEffortForTests();
    }
  });

  async function teardownTenants(admin: Harness["admin"], tenants: readonly string[]): Promise<void> {
    for (const tenantId of tenants) {
      for (const sql of [
        "DELETE FROM stock_movements WHERE tenant_id = $1::uuid",
        "DELETE FROM inventory_items WHERE tenant_id = $1::uuid",
        "DELETE FROM audit_logs WHERE tenant_id = $1::uuid",
        "DELETE FROM cloud_usage_events WHERE tenant_id = $1::uuid",
        "DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE tenant_id = $1::uuid)",
        "DELETE FROM user_access_scopes WHERE tenant_id = $1::uuid",
        "DELETE FROM user_role_assignments WHERE tenant_id = $1::uuid",
        "DELETE FROM roles WHERE tenant_id = $1::uuid",
        "DELETE FROM users WHERE tenant_id = $1::uuid",
        "DELETE FROM tenants WHERE id = $1::uuid",
      ]) {
        await admin.$executeRawUnsafe(sql, tenantId);
      }
    }
  }
}
