import { seedDbDailyPricing } from "./helpers/daily-pricing.js";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
process.env.CORE_SAAS_PERSISTENCE = "prisma";

test("T-64: falha ao vincular pátio desfaz o perfil inteiro", async () => {
  assert.ok(process.env.DATABASE_URL, "DATABASE_URL é obrigatório");
  const [{ createPrismaJurisdictionRepository }, { JurisdictionService }] = await Promise.all([
    import("../src/modules/jurisdiction/jurisdiction-prisma.repository.js"),
    import("../src/modules/jurisdiction/jurisdiction.service.js"),
  ]);
  const db = createPrismaClient(process.env.DATABASE_URL);
  try {
    const tag = randomUUID();
    const rows = await db.$queryRaw<Array<{ id: string }>>`INSERT INTO tenants (name, slug, modules) VALUES (${tag}, ${tag}, ARRAY['patios']) RETURNING id::text`;
    const tenantId = rows[0]!.id;
    await seedDbDailyPricing(db, tenantId);
    const users = await db.$queryRaw<Array<{ id: string }>>`INSERT INTO users (tenant_id, name, email, status) VALUES (${tenantId}::uuid, ${tag}, ${`${tag}@example.com`}, 'active') RETURNING id::text`;
    const fixtureBranchId = await insertFilialSql(db, tenantId);
    const yards = await db.$queryRaw<Array<{ id: string }>>`INSERT INTO yards (tenant_id, name, address, branch_id) VALUES (${tenantId}::uuid, ${tag}, 'Rua de teste', ${fixtureBranchId}::uuid) RETURNING id::text`;
    const userId = users[0]!.id;
    await db.$executeRaw`INSERT INTO user_access_scopes (tenant_id, user_id, scope_type, created_by, updated_by) VALUES (${tenantId}::uuid, ${userId}::uuid, 'ORGANIZATION', ${userId}::uuid, ${userId}::uuid)`;
    const roles = await db.$queryRaw<Array<{ id: string }>>`INSERT INTO roles (tenant_id, key, name, scope) VALUES (${tenantId}::uuid, 'tenant_admin', ${tag}, 'TENANT') RETURNING id::text`;
    const roleId = roles[0]!.id;
    await db.$executeRaw`INSERT INTO permissions (key, description) VALUES ('jurisdiction:create', 'jurisdiction:create') ON CONFLICT (key) DO NOTHING`;
    await db.$executeRaw`INSERT INTO role_permissions (role_id, permission_id) SELECT ${roleId}::uuid, id FROM permissions WHERE key = 'jurisdiction:create'`;
    await db.$executeRaw`INSERT INTO user_role_assignments (tenant_id, user_id, role_id) VALUES (${tenantId}::uuid, ${userId}::uuid, ${roleId}::uuid)`;
    const service = new JurisdictionService(createPrismaJurisdictionRepository(db), { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] });
    const actor = { tenantId, userId: users[0]!.id, roles: [], permissions: [] };
    await assert.rejects(
      () => service.create(actor, { name: tag, scope: "PUBLIC_AGREEMENT" }),
      (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 422 && (error as { reason?: string }).reason === "jurisdiction_scope_required",
    );
    await assert.rejects(
      () => service.create(actor, { name: tag, scope: "PUBLIC_AGREEMENT", appliesToAllYards: false, yardIds: [yards[0]!.id, randomUUID()] }),
      (error: unknown) => (error as { statusCode?: number; reason?: string }).statusCode === 422 && (error as { reason?: string }).reason === "invalid_yard_reference",
    );
    const remaining = await db.$queryRaw<Array<{ count: bigint }>>`SELECT count(*) AS count FROM jurisdiction_profiles WHERE tenant_id = ${tenantId}::uuid AND name = ${tag}`;
    assert.equal(Number(remaining[0]!.count), 0);
    const links = await db.$queryRaw<Array<{ count: bigint }>>`SELECT count(*) AS count FROM jurisdiction_profile_yards WHERE tenant_id = ${tenantId}::uuid`;
    assert.equal(Number(links[0]!.count), 0);
    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repositories, { signAccessToken }] = await Promise.all([
      import("../src/app.js"), import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"), import("../src/modules/core-saas/repositories/index.js"),
      import("../src/modules/auth/index.js"),
    ]);
    const app = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(db, new repositories.TenantRepository(db), new repositories.UserRepository(db), new repositories.RoleRepository(db), new repositories.UserRoleRepository(db), new repositories.AuditLogRepository(db))));
    const server = app.listen(0, "127.0.0.1");
    try {
      await new Promise<void>((resolve) => server.once("listening", resolve));
      const session = await db.authSession.create({ data: { tenant_id: tenantId, user_id: userId, refresh_token_hash: randomUUID(), expires_at: new Date(Date.now() + 3_600_000) } });
      const token = await signAccessToken({ user_id: userId, tenant_id: tenantId, email: `${tag}@example.com`, roles: ["tenant_admin"], session_id: session.id });
      const control = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/jurisdiction-profiles`, {
        method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ name: `${tag}-controle`, scope: "PUBLIC_AGREEMENT", appliesToAllYards: true }),
      });
      assert.equal(control.status, 201, await control.text());
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/jurisdiction-profiles`, {
        method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ name: tag, scope: "PUBLIC_AGREEMENT", appliesToAllYards: false, yardIds: [yards[0]!.id, randomUUID()] }),
      });
      assert.equal(response.status, 422);
      assert.equal((await response.json() as { error: { reason: string } }).error.reason, "invalid_yard_reference");
      const afterRoute = await db.$queryRaw<Array<{ count: bigint }>>`SELECT count(*) AS count FROM jurisdiction_profiles WHERE tenant_id = ${tenantId}::uuid AND name = ${tag}`;
      const linksAfterRoute = await db.$queryRaw<Array<{ count: bigint }>>`SELECT count(*) AS count FROM jurisdiction_profile_yards WHERE tenant_id = ${tenantId}::uuid`;
      assert.equal(Number(afterRoute[0]!.count), 0);
      assert.equal(Number(linksAfterRoute[0]!.count), 0);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
    const saved = await service.create(actor, { name: `${tag}-patio`, scope: "PUBLIC_AGREEMENT", yardIds: [yards[0]!.id] });
    assert.equal(saved.appliesToAllYards, false);
    assert.deepEqual(saved.yardIds, [yards[0]!.id]);
    const persisted = await db.$queryRaw<Array<{ yard_id: string }>>`SELECT yard_id::text FROM jurisdiction_profile_yards WHERE tenant_id = ${tenantId}::uuid AND profile_id = ${saved.id}::uuid`;
    assert.deepEqual(persisted.map((row) => row.yard_id), [yards[0]!.id]);
    const otherYard = await db.$queryRaw<Array<{ id: string }>>`INSERT INTO yards (tenant_id, name, address, branch_id) VALUES (${tenantId}::uuid, ${`${tag}-outro`}, 'Rua de teste', ${fixtureBranchId}::uuid) RETURNING id::text`;
    const hidden = await service.create(actor, { name: `${tag}-fora`, scope: "PUBLIC_AGREEMENT", yardIds: [otherYard[0]!.id] });
    const limited = new JurisdictionService(createPrismaJurisdictionRepository(db), { listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: yards[0]!.id }] });
    const visible = await limited.list(actor, {});
    assert.ok(visible.items.some((item) => item.id === saved.id));
    assert.equal(visible.items.some((item) => item.id === hidden.id), false);
    await assert.rejects(() => limited.get(actor, hidden.id), (error: any) => error.statusCode === 404);
  } finally {
    await db.$disconnect();
  }
});
