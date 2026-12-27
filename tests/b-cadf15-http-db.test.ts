import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { getBaseUrl, closeServer } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";

test("service and tariff HTTP routes validate before writing to Postgres", { timeout: 180_000 }, async () => {
  assert.ok(process.env.DATABASE_URL);
  Object.assign(process.env, { NODE_ENV: "test", LOG_LEVEL: "silent", JWT_SECRET: "dev-only-change-me", JWT_EXPIRES_IN: "15m", CORE_SAAS_PERSISTENCE: "prisma" });
  const db = createPrismaClient(process.env.DATABASE_URL);
  let server: Server | undefined;
  try {
    (globalThis as { prisma?: unknown }).prisma = db;
    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, { signAccessToken }] = await Promise.all([
      import("../src/app.js"), import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"), import("../src/modules/auth/services/jwt.service.js"),
    ]);
    const suffix = randomUUID();
    const tenant = await db.tenant.create({ data: { name: "F15", slug: `f15-${suffix}`, modules: ["patios", "master_data"] } });
    const user = await db.user.create({ data: { tenant_id: tenant.id, name: "Admin", email: `${suffix}@example.test`, status: "active" } });
    // Papel da própria organização, com as permissões que as rotas pedem: não depende de outra suíte ter provisionado o papel global.
    const role = await db.role.create({ data: { tenant_id: tenant.id, key: "tenant_admin", name: `Admin ${suffix}`, scope: "tenant" } });
    for (const key of ["screen:billing_catalog", "service_catalog:create", "tariffs:create"]) {
      const permission = await ensurePermission(db, key);
      await db.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
    }
    await db.userRoleAssignment.create({ data: { tenant_id: tenant.id, user_id: user.id, role_id: role.id } });
    await db.userAccessScope.create({ data: { tenant_id: tenant.id, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id } });
    const session = await db.authSession.create({ data: { tenant_id: tenant.id, user_id: user.id, refresh_token_hash: randomUUID(), expires_at: new Date(Date.now() + 3_600_000) } });
    const token = await signAccessToken({ user_id: user.id, tenant_id: tenant.id, email: user.email, roles: ["tenant_admin"], session_id: session.id });
    const table = await db.priceTable.create({ data: { tenant_id: tenant.id, name: "F15" } });
    server = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(db), db)).listen(0, "127.0.0.1");
    const root = await getBaseUrl(server);
    const post = async (path: string, body: object) => {
      const response = await fetch(`${root}/api/v1${path}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
      return { status: response.status, text: await response.text() };
    };
    const serviceBody = { name: "F15", category: "other", serviceType: "other", pricingMode: "on_estimate" };
    const rejectedService = await post("/service-catalog", serviceBody);
    assert.equal(rejectedService.status, 422, rejectedService.text);
    assert.match(rejectedService.text, /service_is_vehicle_required/);
    assert.equal(await db.serviceCatalog.count({ where: { tenant_id: tenant.id } }), 0);
    const acceptedService = await post("/service-catalog", { ...serviceBody, isVehicleService: false });
    assert.equal(acceptedService.status, 201, acceptedService.text);
    assert.equal(await db.serviceCatalog.count({ where: { tenant_id: tenant.id } }), 1);
    const tariffBody = { priceTableId: table.id, unitPrice: 10, origin: "manual", appliesToAllServices: true, validFrom: "2026-01-01" };
    const rejectedTariff = await post("/tariffs", tariffBody);
    assert.equal(rejectedTariff.status, 422, rejectedTariff.text);
    assert.match(rejectedTariff.text, /billing_mode_required_on_create/);
    assert.equal(await db.tariff.count({ where: { tenant_id: tenant.id } }), 0);
    const acceptedTariff = await post("/tariffs", { ...tariffBody, billingMode: "DAILY" });
    assert.equal(acceptedTariff.status, 201, acceptedTariff.text);
    assert.equal(await db.tariff.count({ where: { tenant_id: tenant.id } }), 1);
  } finally {
    if (server) await closeServer(server);
    await db.$disconnect();
  }
});
