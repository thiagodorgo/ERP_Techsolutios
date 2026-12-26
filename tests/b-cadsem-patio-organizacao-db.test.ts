import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";

const url = process.env.DATABASE_URL;
assert.ok(url, "DATABASE_URL é obrigatório para o teste HTTP");
process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.NODE_ENV = "test";
process.env.JWT_SECRET ??= "dev-only-change-me";
process.env.JWT_EXPIRES_IN ??= "15m";

test("rota de comissão usa sessão e alcance efetivo, sem gravar pátios negados", async () => {
  const admin = createPrismaClient(url);
  const role = await createEphemeralRole(admin, url);
  const tenantId = randomUUID(), foreignTenant = randomUUID(), userId = randomUUID(), yardA = randomUUID(), yardB = randomUUID(), yardForeign = randomUUID(), suffix = randomUUID();
  try {
    await admin.$executeRawUnsafe("INSERT INTO tenants (id,name,slug,modules) VALUES ($1::uuid,'A',$3,ARRAY['dashboard','commissions','finance']),($2::uuid,'B',$4,ARRAY['dashboard','commissions','finance'])", tenantId, foreignTenant, `f18-http-a-${suffix}`, `f18-http-b-${suffix}`);
    const email = `f18-http-${suffix}@example.test`;
    await admin.$executeRawUnsafe("INSERT INTO users (id,tenant_id,name,email) VALUES ($1::uuid,$2::uuid,'Usuário',$3)", userId, tenantId, email);
    await admin.$executeRawUnsafe("INSERT INTO yards (id,tenant_id,name,address) VALUES ($1::uuid,$4::uuid,'A','Endereço'),($2::uuid,$4::uuid,'B','Endereço'),($3::uuid,$5::uuid,'C','Endereço')", yardA, yardB, yardForeign, tenantId, foreignTenant);
    const profile = await admin.role.create({ data: { tenant_id: tenantId, key: "finance", name: "Financeiro", scope: "tenant" } });
    const permission = await ensurePermission(admin, "commissions:manage_policy");
    await admin.rolePermission.create({ data: { role_id: profile.id, permission_id: permission.id } });
    await admin.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: userId, role_id: profile.id } });
    await admin.userAccessScope.create({ data: { tenant_id: tenantId, user_id: userId, scope_type: "YARD", yard_id: yardA, created_by: userId, updated_by: userId } });
    (globalThis as { prisma?: typeof role.client }).prisma = role.client;
    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repositories, { signAccessToken }] = await Promise.all([
      import("../src/app.js"), import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"), import("../src/modules/core-saas/repositories/index.js"), import("../src/modules/auth/index.js"),
    ]);
    const client = role.client;
    const core = new PrismaCoreSaasService(new PrismaCoreSaasStore(client, new repositories.TenantRepository(client), new repositories.UserRepository(client), new repositories.RoleRepository(client), new repositories.UserRoleRepository(client), new repositories.AuditLogRepository(client)));
    const server = createApp(core).listen(0, "127.0.0.1");
    try {
      await new Promise<void>((resolve) => server.once("listening", resolve));
      const token = await signAccessToken({ user_id: userId, tenant_id: tenantId, email, roles: ["finance"] });
      const send = async (yardId: string) => {
        const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/commissions/policies`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ name: "Política", scope: "yard", yardId, vertical: "field_services", effectiveFrom: "2026-01-01" }) });
        return { status: response.status, body: await response.json() as { error?: { reason?: string } } };
      };
      for (const yardId of [yardA, yardB, yardForeign]) {
        const response = await send(yardId);
        assert.equal(response.status, 403);
        assert.equal(response.body.error?.reason, "area_needs_whole_company");
      }
      assert.equal(await admin.commissionPolicy.count({ where: { tenant_id: tenantId } }), 0);
      await admin.userAccessScope.deleteMany({ where: { tenant_id: tenantId, user_id: userId } });
      await admin.userAccessScope.create({ data: { tenant_id: tenantId, user_id: userId, scope_type: "ORGANIZATION", created_by: userId, updated_by: userId } });
      assert.equal((await send(yardA)).status, 201);
      assert.equal(await admin.commissionPolicy.count({ where: { tenant_id: tenantId } }), 1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    await role.drop();
    await admin.$disconnect();
  }
});
