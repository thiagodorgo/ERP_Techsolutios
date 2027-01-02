import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { ensurePermission } from "./helpers/db-permissions.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  test("edição de abastecimento respeita pátio no PostgreSQL", { skip: "Defina DATABASE_URL para um banco de teste migrado." });
} else {
  test("edição financeira respeita o pátio e preserva os dados recusados", async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    const admin = createPrismaClient(databaseUrl);
    let role: Awaited<ReturnType<typeof createEphemeralRole>> | undefined;
    let server: Server | undefined;
    let tenantId: string | undefined;
    try {
      role = await createEphemeralRole(admin, databaseUrl);
      (globalThis as { prisma?: unknown }).prisma = role.client;
      process.env.CORE_SAAS_PERSISTENCE = "prisma";
      process.env.LOG_LEVEL = "silent";
      process.env.JWT_SECRET ??= "dev-only-change-me";
      process.env.JWT_EXPIRES_IN ??= "15m";
      const [envModule, { createApp }, { MemoryCoreSaasAdapter }, { CoreSaasRegistry }, { InMemoryCoreSaasStore }, { signAccessToken }] = await Promise.all([
        import("../src/config/env.js"), import("../src/app.js"), import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
        import("../src/modules/core-saas/services/core-saas.service.js"), import("../src/modules/core-saas/store/core-saas.store.js"), import("../src/modules/auth/index.js"),
      ]);
      (envModule.env as unknown as { CORE_SAAS_PERSISTENCE: string }).CORE_SAAS_PERSISTENCE = "prisma";
      const store = new InMemoryCoreSaasStore();
      server = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(store))).listen(0, "127.0.0.1");
      await new Promise<void>((resolve) => server!.once("listening", resolve));
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
      const slug = `n8-${randomUUID()}`;
      tenantId = (await admin.tenant.create({ data: { name: slug, slug, modules: ["vehicles", "finance"] } })).id;
      store.saveTenant({ id: tenantId, name: slug, status: "active", modules: ["vehicles", "finance"], createdAt: new Date() });
      const branch = await admin.branch.create({ data: { tenant_id: tenantId, name: "Filial", code: randomUUID().slice(0, 8) } });
      const yardA = await admin.yard.create({ data: { tenant_id: tenantId, branch_id: branch.id, name: "A", address: "x" } });
      const yardB = await admin.yard.create({ data: { tenant_id: tenantId, branch_id: branch.id, name: "B", address: "x" } });
      const profile = await admin.role.create({ data: { tenant_id: tenantId, key: "operator", name: "Operação", scope: "tenant" } });
      const person = async (yardId: string | null) => {
        const email = `${randomUUID()}@example.invalid`;
        const user = await admin.user.create({ data: { tenant_id: tenantId!, name: "Pessoa", email, status: "active" } });
        store.saveUser({
          id: user.id, tenantId: user.tenant_id, name: user.name, email, roles: ["operator"], branchIds: [], teams: [],
          status: "active", createdAt: user.created_at,
        });
        await admin.userRoleAssignment.create({ data: { tenant_id: tenantId!, user_id: user.id, role_id: profile.id } });
        await admin.userAccessScope.create({ data: { tenant_id: tenantId!, user_id: user.id, scope_type: yardId ? "YARD" : "ORGANIZATION", yard_id: yardId, created_by: user.id, updated_by: user.id } });
        for (const key of ["fuel_logs:create", "fuel_logs:read", "fuel_logs:update", "screen:fleet.fuel"]) {
          const permission = await ensurePermission(admin, key);
          await admin.$executeRawUnsafe(`INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, starts_at, expires_at, reason, created_by, updated_by) VALUES ($1::uuid, $2::uuid, $3::uuid, 'allow', now() - interval '1 minute', now() + interval '1 day', 'teste', $2::uuid, $2::uuid)`, tenantId, user.id, permission.id);
        }
        const token = await signAccessToken({ user_id: user.id, tenant_id: tenantId!, email, roles: ["operator"] });
        return { userId: user.id, token };
      };
      const restricted = await person(yardA.id);
      const organization = await person(null);
      const vehicle = await admin.vehicle.create({ data: { tenant_id: tenantId, plate: randomUUID().slice(0, 7).toUpperCase(), model: "Veículo" } });
      const call = async (token: string, method: string, route: string, body: object) => {
        const response = await fetch(`${base}${route}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
        return { status: response.status, body: await response.json() as any };
      };
      const created = await call(organization.token, "POST", "/fuel-logs", { vehicle_id: vehicle.id, operator_id: organization.userId, fueled_at: "2026-01-02T10:00:00Z", liters: 10, total_value: 100, odometer: 50000 });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const fuelId = created.body.data.id as string;
      const title = await admin.financialTitle.findFirstOrThrow({ where: { tenant_id: tenantId, source_type: "fuel_log", source_id: fuelId, deleted_at: null } });
      await admin.financialTitle.update({ where: { id: title.id }, data: { yard_id: yardB.id } });
      const before = await admin.fuelLog.findUniqueOrThrow({ where: { id: fuelId } });
      const denied = await call(restricted.token, "PATCH", `/fuel-logs/${fuelId}`, { total_value: 200 });
      assert.equal(denied.status, 404, JSON.stringify(denied.body));
      assert.match(JSON.stringify(denied.body), /title_not_found/);
      assert.deepEqual(await admin.fuelLog.findUniqueOrThrow({ where: { id: fuelId } }), before);
      assert.equal(Number((await admin.financialTitle.findUniqueOrThrow({ where: { id: title.id } })).amount), 100);
      const notes = await call(restricted.token, "PATCH", `/fuel-logs/${fuelId}`, { notes: "observação" });
      assert.equal(notes.status, 200, JSON.stringify(notes.body));
      assert.equal(Number((await admin.financialTitle.findUniqueOrThrow({ where: { id: title.id } })).amount), 100);
      const allowed = await call(organization.token, "PATCH", `/fuel-logs/${fuelId}`, { total_value: 200 });
      assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
      await admin.financialTitle.update({ where: { id: title.id }, data: { yard_id: yardA.id } });
      const sameYard = await call(restricted.token, "PATCH", `/fuel-logs/${fuelId}`, { total_value: 300 });
      assert.equal(sameYard.status, 200, JSON.stringify(sameYard.body));
      assert.equal(Number((await admin.financialTitle.findUniqueOrThrow({ where: { id: title.id } })).amount), 300);
    } finally {
      if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
      if (tenantId) await admin.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL); await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'"); await sweepTenant(tx, tenantId!, []); }, { timeout: 60_000 });
      await role?.drop();
      await admin.$disconnect();
      delete (globalThis as { prisma?: unknown }).prisma;
    }
  });
}
