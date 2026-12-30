import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { dropDisposableGlobalRoles, ensureSharedGlobalRole } from "./helpers/shared-global-roles.js";

// -----------------------------------------------------------------------------------------------
// B-GRAVE-HIERARQUIA-ACESSO, Fatia B1 — caminho de produção (Prisma). Espelha a disciplina de
// `core-saas-role-authority-db.test.ts`: AUTO-SKIP sem DATABASE_URL; com DATABASE_URL presente,
// fixa CORE_SAAS_PERSISTENCE=prisma ANTES de qualquer import da aplicação; rota real sobre o
// Postgres; a concessão do ator é linha de `user_permission_grants`; teardown ESCOPADO aos ids
// desta execução, em ordem de FK. TB-10..TB-14 exercem POST/PATCH /users pela rota.
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-GRAVE-HIER B1 db exige DATABASE_URL e um PostgreSQL migrado", {
    skip: "Defina DATABASE_URL e rode as migrations para executar esta suíte.",
  });
} else {
  test("B-GRAVE-HIER B1 db", async (t) => {
    process.env.LOG_LEVEL = "silent";
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.JWT_SECRET = "dev-only-change-me";
    process.env.JWT_EXPIRES_IN = "15m";

    const [
      { createPrismaClient },
      { createApp },
      { PrismaCoreSaasService },
      { PrismaCoreSaasStore },
      { AuditLogRepository, RoleRepository, TenantRepository, UserRepository, UserRoleRepository },
      { signAccessToken },
      { createDefaultPlatformOrganizationsService },
    ] = await Promise.all([
      import("../src/database/pg-connection.js"),
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/core-saas/repositories/index.js"),
      import("../src/modules/auth/index.js"),
      import("../src/modules/platform/platform-organizations.service.js"),
    ]);

    const client = createPrismaClient(connectionString);
    (globalThis as { prisma?: unknown }).prisma = client;

    const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const createdGlobalRoleIds: string[] = [];
    let server: Server | undefined;
    let tenantId: string | undefined;

    const assignmentsOf = async (userId: string): Promise<string[]> => {
      const rows = await client.userRoleAssignment.findMany({
        where: { tenant_id: tenantId, user_id: userId },
        select: { role: { select: { key: true } } },
      });
      return rows.map((row) => row.role.key).sort();
    };

    const globalRole = async (key: string): Promise<string> => {
      const role = await ensureSharedGlobalRole(client, { key, name: key, scope: "system" });
      if (role.created) createdGlobalRoleIds.push(role.id);
      return role.id;
    };

    const ensurePermission = async (key: string): Promise<string> => {
      const row = await client.permission.upsert({
        where: { key },
        update: {},
        create: { key, description: `Permissão ${key}` },
        select: { id: true },
      });
      return row.id;
    };

    try {
      const tenant = await client.tenant.create({
        data: { name: `B-GRAVE-HIER B1 ${suffix}`, slug: `b-grave-hier-b1-${suffix}` },
      });
      tenantId = tenant.id;

      await globalRole("tenant_admin");
      const managerGlobalId = await globalRole("manager");
      const operatorGlobalId = await globalRole("operator");

      const papelFinance = await client.role.create({
        data: { tenant_id: tenant.id, key: "finance", name: `Finance ${suffix}`, scope: "tenant" },
      });
      const finance = await client.user.create({
        data: {
          tenant_id: tenant.id,
          name: "Financeiro B1",
          email: `b1-finance-${suffix}@example.com`,
          status: "active",
        },
      });
      await client.userRoleAssignment.create({
        data: { tenant_id: tenant.id, user_id: finance.id, role_id: papelFinance.id },
      });
      // A trava por área (B-DEPLOY-ACESSOS-INICIAIS F6) só abre esta rota para quem vê a empresa inteira.
      await client.userAccessScope.create({ data: { tenant_id: tenant.id, user_id: finance.id, scope_type: "ORGANIZATION", created_by: finance.id, updated_by: finance.id } });
      await client.userPermissionGrant.create({
        data: {
          tenant_id: tenant.id,
          user_id: finance.id,
          permission_id: await ensurePermission("users.manage"),
          effect: "allow",
          starts_at: new Date(),
          expires_at: new Date(Date.now() + 365 * 24 * 3_600_000),
          revoked_at: null,
          reason: "concessão individual do teste B1",
          created_by: finance.id,
          updated_by: finance.id,
        },
      });

      const papelAdmin = await client.role.create({
        data: { tenant_id: tenant.id, key: "tenant_admin", name: `Admin ${suffix}`, scope: "tenant" },
      });
      for (const key of ["users.manage", "users.read"]) {
        await client.rolePermission.create({
          data: { role_id: papelAdmin.id, permission_id: await ensurePermission(key) },
        });
      }
      const admin = await client.user.create({
        data: {
          tenant_id: tenant.id,
          name: "Admin B1",
          email: `b1-admin-${suffix}@example.com`,
          status: "active",
        },
      });
      await client.userRoleAssignment.create({
        data: { tenant_id: tenant.id, user_id: admin.id, role_id: papelAdmin.id },
      });

      const victim = await client.user.create({
        data: {
          tenant_id: tenant.id,
          name: "Vítima B1",
          email: `b1-victim-${suffix}@example.com`,
          status: "active",
        },
      });
      await client.userRoleAssignment.create({
        data: { tenant_id: tenant.id, user_id: victim.id, role_id: managerGlobalId },
      });
      const operator = await client.user.create({
        data: {
          tenant_id: tenant.id,
          name: "Operador B1",
          email: `b1-operator-${suffix}@example.com`,
          status: "active",
        },
      });
      await client.userRoleAssignment.create({
        data: { tenant_id: tenant.id, user_id: operator.id, role_id: operatorGlobalId },
      });

      const service = new PrismaCoreSaasService(
        new PrismaCoreSaasStore(
          client,
          new TenantRepository(client),
          new UserRepository(client),
          new RoleRepository(client),
          new UserRoleRepository(client),
          new AuditLogRepository(client),
        ),
      );
      const app = createApp(service);
      server = app.listen(0);
      const baseUrl = await getBaseUrl(server);

      const financeHeaders = {
        authorization: `Bearer ${await signAccessToken({
          user_id: finance.id,
          tenant_id: tenant.id,
          email: finance.email,
          roles: ["finance"],
        })}`,
      };
      const adminHeaders = {
        authorization: `Bearer ${await signAccessToken({
          user_id: admin.id,
          tenant_id: tenant.id,
          email: admin.email,
          roles: ["tenant_admin"],
        })}`,
      };

      await client.authSession.create({
        data: {
          tenant_id: tenant.id,
          user_id: finance.id,
          refresh_token_hash: `hash-${suffix}`,
          expires_at: new Date(Date.now() + 3_600_000),
        },
      });

      await t.test("TB-10 autopromocao pela rota", async () => {
        const before = await assignmentsOf(finance.id);
        const sessionsBefore = await client.authSession.count({
          where: { tenant_id: tenant.id, user_id: finance.id, revoked_at: null },
        });
        const auditBefore = await client.auditLog.count({
          where: { tenant_id: tenant.id, action: "user.updated" },
        });

        const response = await requestJson(baseUrl, `/api/v1/users/${finance.id}`, {
          method: "PATCH",
          headers: financeHeaders,
          body: { roles: ["finance", "tenant_admin"] },
        });

        assert.equal(response.status, 403);
        assert.equal((response.body.error as { reason?: string }).reason, "role_not_assignable");
        assert.deepEqual(await assignmentsOf(finance.id), before, "papéis do ator iguais");
        assert.equal(
          await client.authSession.count({
            where: { tenant_id: tenant.id, user_id: finance.id, revoked_at: null },
          }),
          sessionsBefore,
          "sessões vivas",
        );
        assert.equal(
          await client.auditLog.count({ where: { tenant_id: tenant.id, action: "user.updated" } }),
          auditBefore,
          "nenhuma auditoria de sucesso",
        );
      });

      await t.test("TB-11 outro usuario e criacao pela rota", async () => {
        const victimBefore = await assignmentsOf(victim.id);
        const usersBefore = await client.user.count({ where: { tenant_id: tenant.id } });
        const emailEscalada = `b1-escalada-${suffix}@example.com`;
        const auditCreatedBefore = await client.auditLog.count({
          where: { tenant_id: tenant.id, action: "user.created" },
        });

        const patchResponse = await requestJson(baseUrl, `/api/v1/users/${victim.id}`, {
          method: "PATCH",
          headers: financeHeaders,
          body: { roles: ["manager", "tenant_admin"] },
        });

        assert.equal(patchResponse.status, 403);
        assert.equal((patchResponse.body.error as { reason?: string }).reason, "role_not_assignable");
        assert.deepEqual(await assignmentsOf(victim.id), victimBefore, "a vítima continua sem tenant_admin");

        const createResponse = await requestJson(baseUrl, "/api/v1/users", {
          method: "POST",
          headers: financeHeaders,
          body: { cpf: "10000000108", name: "Escalador", email: emailEscalada, roles: ["tenant_admin"] },
        });

        assert.equal(createResponse.status, 403);
        assert.equal((createResponse.body.error as { reason?: string }).reason, "role_not_assignable");
        assert.equal(usersBefore, await client.user.count({ where: { tenant_id: tenant.id } }), "nenhum usuário novo");
        assert.equal(
          await client.user.count({ where: { tenant_id: tenant.id, email: emailEscalada } }),
          0,
          "nenhum usuário parcial do POST negado",
        );
        assert.equal(
          await client.auditLog.count({ where: { tenant_id: tenant.id, action: "user.created" } }),
          auditCreatedBefore,
          "nenhuma linha user.created",
        );
      });

      await t.test("TB-12 administrador atribui pela rota", async () => {
        const createResponse = await requestJson(baseUrl, "/api/v1/users", {
          method: "POST",
          headers: adminHeaders,
          body: { cpf: "10000000280", name: "Subadmin", email: `b1-subadmin-${suffix}@example.com`, roles: ["tenant_admin"], scopes: [{ scope_type: "ORGANIZATION" }] },
        });

        assert.equal(createResponse.status, 201);
        const subadmin = (createResponse.body.data as { id: string });
        assert.deepEqual(await assignmentsOf(subadmin.id), ["tenant_admin"]);

        await client.userAccessScope.create({
          data: { tenant_id: tenant.id, user_id: victim.id, scope_type: "ORGANIZATION", created_by: admin.id, updated_by: admin.id },
        });

        const patchResponse = await requestJson(baseUrl, `/api/v1/users/${victim.id}`, {
          method: "PATCH",
          headers: adminHeaders,
          body: { roles: ["manager", "tenant_admin"], expected_roles: ["manager"] },
        });

        assert.equal(patchResponse.status, 200);
        assert.deepEqual(await assignmentsOf(victim.id), ["manager", "tenant_admin"]);
      });

      await t.test("TB-13 manter pela rota", async () => {
        const before = await assignmentsOf(admin.id);
        const pedido = { method: "PATCH", body: { name: "Admin Renomeado", roles: ["tenant_admin"], expected_roles: ["tenant_admin"] } };

        // B-HIER-SUPERIOR (D-DONO-2212-RODADA-9 item 2): quem está abaixo não renomeia o administrador.
        const fotoDoAdmin = () => client.user.findUniqueOrThrow({ where: { id: admin.id }, select: { name: true, updated_at: true } });
        const antes = await fotoDoAdmin();
        const recusado = await requestJson(baseUrl, `/api/v1/users/${admin.id}`, { ...pedido, headers: financeHeaders });
        assert.equal(recusado.status, 403);
        assert.equal((recusado.body.error as { reason?: string }).reason, "target_not_manageable");
        assert.deepEqual(await fotoDoAdmin(), antes, "nada muda");
        assert.deepEqual(await assignmentsOf(admin.id), before);

        const response = await requestJson(baseUrl, `/api/v1/users/${admin.id}`, { ...pedido, headers: adminHeaders });

        assert.equal(response.status, 200);
        assert.deepEqual(await assignmentsOf(admin.id), before, "reenviar o mesmo papel não é atribuição");
      });

      await t.test("TB-14 plataforma cria administrador", async () => {
        const platform = await createDefaultPlatformOrganizationsService(service);
        const result = await platform.createTenantAdminUser(
          tenant.id,
          { name: "Admin de plataforma", email: `b1-platform-${suffix}@example.com`, accessScope: "ORGANIZATION" },
          admin.id,
        );

        assert.ok(result.user.id, "usuário criado pela plataforma");
        assert.deepEqual(await assignmentsOf(result.user.id), ["tenant_admin"]);
      });
    } finally {
      if (server) {
        await closeServer(server);
      }

      if (tenantId) {
        await client.userPermissionGrant.deleteMany({ where: { tenant_id: tenantId } });
        await client.authSession.deleteMany({ where: { tenant_id: tenantId } });
        await client.auditLog.deleteMany({ where: { tenant_id: tenantId } });
        await client.userCreationLog.deleteMany({ where: { tenant_id: tenantId } });
        await client.userRoleAssignment.deleteMany({ where: { tenant_id: tenantId } });
        await client.$executeRawUnsafe(
          "delete from role_permissions where role_id in (select id from roles where tenant_id = $1::uuid)",
          tenantId,
        );
        await client.userAccessScope.deleteMany({ where: { tenant_id: tenantId } });
        await client.user.deleteMany({ where: { tenant_id: tenantId } });
        await client.role.deleteMany({ where: { tenant_id: tenantId } });
        await client.tenant.deleteMany({ where: { id: tenantId } });

        assert.equal(await client.tenant.count({ where: { id: tenantId } }), 0, "teardown deixou organização para trás");
      }

      // Papel de chave provisionada é catálogo compartilhado entre as suítes: fica (helpers/shared-global-roles.ts).
      await dropDisposableGlobalRoles(client, createdGlobalRoleIds);

      await client.$disconnect();
    }
  });
}

async function requestJson(
  baseUrl: string,
  pathName: string,
  init: {
    readonly method?: string;
    readonly headers?: Record<string, string>;
    readonly body?: Record<string, unknown>;
  } = {},
) {
  const response = await fetch(`${baseUrl}${pathName}`, {
    method: init.method ?? "GET",
    headers: {
      "content-type": "application/json",
      ...(init.headers ?? {}),
    },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
  });

  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown> & {
      data?: unknown;
      error?: unknown;
    },
  };
}

async function getBaseUrl(server: Server): Promise<string> {
  await new Promise<void>((resolve) => {
    server.once("listening", resolve);
  });

  const address = server.address();

  assert.notEqual(address, null);
  assert.notEqual(typeof address, "string");

  return `http://127.0.0.1:${(address as AddressInfo).port}`;
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}