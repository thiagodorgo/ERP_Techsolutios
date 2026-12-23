import "dotenv/config";

import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";

// B-LEG-M04-02a (T-A6) — a negação INDIVIDUAL vigente em `user_permission_grants`, lida pelo resolvedor
// persistente real e levada ao contexto da requisição. Quem tem a chave GERAL de editar e a negação de
// `financial_payables:update` edita a receber e NÃO edita a pagar; negada a geral, não edita nenhum lado.
// Molde do arnês: tests/financial-title-invariants-db.test.ts (Prisma + JWT + app real).

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("T-A6 exige DATABASE_URL e PostgreSQL migrado", {
    skip: "Defina DATABASE_URL e aplique as migrations para executar esta suíte.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ??= "15m";

  test("T-A6: negação de financial_payables:update bloqueia editar a pagar e mantém editar a receber", async () => {
    await withDenialHarness(async (h) => {
      await h.deny("financial_payables:update");

      const payable = await h.patch(h.payableId, 120);
      assert.equal(payable.status, 403, "editar a pagar com o lado negado");
      assert.equal(payable.body.error.reason, "direction_forbidden");

      const receivable = await h.patch(h.receivableId, 130);
      assert.equal(receivable.status, 200, "editar a receber continua");
      assert.equal(receivable.body.data.amount, 130);
    });
  });

  test("T-A6: negação da chave GERAL bloqueia os dois lados", async () => {
    await withDenialHarness(async (h) => {
      await h.deny("financial_titles:update");

      for (const titleId of [h.payableId, h.receivableId]) {
        const response = await h.patch(titleId, 140);
        assert.equal(response.status, 403, "a geral negada tira os dois lados");
        assert.equal(response.body.error.reason, "permission_required");
      }
    });
  });

  test("T-A6: negação VENCIDA não tira nada (a negação tem de estar vigente)", async () => {
    await withDenialHarness(async (h) => {
      await h.deny("financial_payables:update", {
        startsAt: new Date(Date.now() - 120_000),
        expiresAt: new Date(Date.now() - 60_000),
      });
      assert.equal((await h.patch(h.payableId, 150)).status, 200);
      assert.equal((await h.patch(h.receivableId, 160)).status, 200);
    });
  });
}

type DenialHarness = {
  readonly payableId: string;
  readonly receivableId: string;
  readonly patch: (titleId: string, amount: number) => Promise<{ status: number; body: any }>;
  readonly deny: (permissionKey: string, options?: { readonly startsAt?: Date; readonly expiresAt?: Date }) => Promise<void>;
};

async function withDenialHarness(work: (h: DenialHarness) => Promise<void>): Promise<void> {
  const [{ createPrismaClient }, { withTenantRls }, { createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repositories, { signAccessToken }, { deriveCompetencia }] =
    await Promise.all([
      import("../src/database/pg-connection.js"),
      import("../src/database/rls.js"),
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/core-saas/repositories/index.js"),
      import("../src/modules/auth/index.js"),
      import("../src/modules/financial-titles/index.js"),
    ]);

  const client = createPrismaClient(connectionString!);
  const servers: Server[] = [];
  const mark = `m0402a-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  let tenantId = "";

  try {
    const tenant = await client.tenant.create({ data: { name: `M04 02a ${mark}`, slug: `m0402a-${mark}`, modules: [...TODOS_OS_MODULOS] } });
    tenantId = tenant.id;
    const user = await withTenantRls(client, tenantId, (tx) =>
      tx.user.create({ data: { tenant_id: tenantId, name: "Tesouraria 02a", email: `${mark}@example.com` } }),
    );
    const role = await client.role.create({ data: { tenant_id: tenantId, key: "finance", name: `Financeiro ${mark}`, scope: "tenant" } });
    for (const key of ["financial_titles:read", "financial_titles:create", "financial_titles:update"]) {
      const permission = await ensurePermission(client, key);
      await client.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
    }
    await client.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: user.id, role_id: role.id } });
    // A trava por área (B-DEPLOY-ACESSOS-INICIAIS F6) só abre esta rota para quem vê a empresa inteira.
    await client.userAccessScope.create({ data: { tenant_id: tenantId, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id } });

    const now = new Date();
    const competencia = deriveCompetencia(now);
    const titles: Record<string, string> = {};
    for (const direction of ["payable", "receivable"] as const) {
      const title = await withTenantRls(client, tenantId, (tx) =>
        tx.financialTitle.create({
          data: {
            tenant_id: tenantId,
            direction,
            party_type: direction === "payable" ? "supplier" : "customer",
            party_name: `Pessoa ${direction} ${mark}`,
            amount: 100,
            currency: "BRL",
            issue_date: now,
            due_date: now,
            paid_amount: 0,
            status: "open",
            competencia,
          },
        }),
      );
      titles[direction] = title.id;
    }

    const service = new PrismaCoreSaasService(
      new PrismaCoreSaasStore(
        client,
        new repositories.TenantRepository(client),
        new repositories.UserRepository(client),
        new repositories.RoleRepository(client),
        new repositories.UserRoleRepository(client),
        new repositories.AuditLogRepository(client),
      ),
    );
    const server = createApp(service).listen(0);
    servers.push(server);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const token = await signAccessToken({ user_id: user.id, tenant_id: tenantId, email: `${mark}@example.com`, roles: ["finance"] });
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };

    await work({
      payableId: titles.payable!,
      receivableId: titles.receivable!,
      patch: async (titleId, amount) => {
        const response = await fetch(`${baseUrl}/api/v1/financial-titles/${titleId}`, {
          method: "PATCH",
          headers,
          body: JSON.stringify({ amount }),
        });
        const text = await response.text();
        return { status: response.status, body: text ? JSON.parse(text) : null };
      },
      deny: async (permissionKey, options = {}) => {
        const permission = await ensurePermission(client, permissionKey);
        await withTenantRls(client, tenantId, (tx) =>
          tx.userPermissionGrant.create({
            data: {
              tenant_id: tenantId,
              user_id: user.id,
              permission_id: permission.id,
              effect: "deny",
              reason: "T-A6 negação individual vigente",
              starts_at: options.startsAt ?? new Date(),
              expires_at: options.expiresAt ?? null,
              created_by: user.id,
              updated_by: user.id,
            },
          }),
        );
      },
    });
  } finally {
    for (const server of servers) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (tenantId) {
      await client.$executeRawUnsafe("delete from user_permission_grants where tenant_id=$1::uuid", tenantId);
      // B-LEG-M04-02c: o histórico (financial_title_changes) é só-inserção (gatilho) e tem FK
      // RESTRICT composta para financial_titles: apagar as linhas da organização ANTES dos títulos.
      await client.$transaction([
        client.$executeRawUnsafe("alter table financial_title_changes disable trigger financial_title_changes_block_mutation"),
        client.$executeRawUnsafe("delete from financial_title_changes where tenant_id=$1::uuid", tenantId),
        client.$executeRawUnsafe("alter table financial_title_changes enable trigger financial_title_changes_block_mutation"),
      ]);
      await client.$executeRawUnsafe("delete from financial_titles where tenant_id=$1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from audit_logs where tenant_id=$1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from cloud_usage_events where tenant_id=$1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from role_permissions where role_id in (select id from roles where tenant_id=$1::uuid)", tenantId);
      await client.$executeRawUnsafe("delete from user_access_scopes where tenant_id=$1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from user_role_assignments where tenant_id=$1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from roles where tenant_id=$1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from users where tenant_id=$1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from tenants where id=$1::uuid", tenantId);
    }
    await client.$disconnect();
  }
}
