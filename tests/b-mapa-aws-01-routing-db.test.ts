import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import type { GeoRoutingActor, RouteBatchResponse } from "../src/modules/geo-routing/geo-routing.types.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { clearFleetTrackingFixture, seedFleetTrackingFixture } from "./helpers/fleet-tracking-fixture.js";

const connectionString = process.env.DATABASE_URL ?? "";
const inheritedPersistence = process.env.CORE_SAAS_PERSISTENCE;
const tenantA = randomUUID();
const tenantB = randomUUID();
const assigned = randomUUID();
const other = randomUUID();
const workOrder = randomUUID();
let admin: PrismaClient;
let role: EphemeralRole;
let GeoRoutingService: any;
let loadRouteEndpointsForTenant: any;
let productPrisma: any;

before(async () => {
  assert.ok(connectionString, "DATABASE_URL é obrigatória no teste -db");
  admin = createPrismaClient(connectionString);
  let roleConnectionString = "";
  role = await createEphemeralRole(admin, connectionString, (url) => {
    roleConnectionString = url;
    return createPrismaClient(url);
  });
  await admin.tenant.createMany({ data: [
    { id: tenantA, name: "Route A", slug: `route-a-${tenantA}` },
    { id: tenantB, name: "Route B", slug: `route-b-${tenantB}` },
  ] });
  await seedFleetTrackingFixture(admin, tenantA);
  await admin.user.createMany({ data: [
    { id: assigned, tenant_id: tenantA, name: "Assigned", email: `${assigned}@example.invalid` },
    { id: other, tenant_id: tenantA, name: "Other", email: `${other}@example.invalid` },
  ] });
  // B-SEG-OS-PATIO — quem pede a rota da OS nestes casos vê a empresa inteira.
  await admin.userAccessScope.create({ data: { tenant_id: tenantA, user_id: assigned, scope_type: "ORGANIZATION", created_by: assigned, updated_by: assigned } });
  await admin.workOrder.create({ data: {
    id: workOrder, tenant_id: tenantA, code: `ROUTE-${workOrder.slice(0, 8)}`, title: "Route",
    assigned_user_id: assigned, service_latitude: -23.6, service_longitude: -46.7,
  } });
  await admin.fieldOperatorLocation.createMany({ data: [
    { tenant_id: tenantA, operator_user_id: assigned, source: "mobile", latitude: -23.55, longitude: -46.63, recorded_at: new Date(), metadata: {} },
    { tenant_id: tenantA, operator_user_id: other, source: "mobile", latitude: -22.9, longitude: -43.2, recorded_at: new Date(), metadata: {} },
  ] });
  await admin.operatorProfile.createMany({ data: [assigned, other].map(user_id => ({ tenant_id: tenantA, user_id, tracking_consent: true })) });
  process.env.DATABASE_URL = roleConnectionString;
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  ({ GeoRoutingService, loadRouteEndpointsForTenant } = await import("../src/modules/geo-routing/geo-routing.service.js"));
  ({ prisma: productPrisma } = await import("../src/database/prisma.js"));
});

after(async () => {
  if (admin) {
    await clearFleetTrackingFixture(admin, tenantA);
    await admin.fieldOperatorLocation.deleteMany({ where: { tenant_id: { in: [tenantA, tenantB] } } });
    await admin.operatorProfile.deleteMany({ where: { tenant_id: { in: [tenantA, tenantB] } } });
    await admin.workOrder.deleteMany({ where: { tenant_id: { in: [tenantA, tenantB] } } });
    await admin.userAccessScope.deleteMany({ where: { tenant_id: { in: [tenantA, tenantB] } } });
    await admin.user.deleteMany({ where: { tenant_id: { in: [tenantA, tenantB] } } });
    await admin.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
  }
  if (productPrisma) await productPrisma.$disconnect();
  if (role) await role.drop();
  if (admin) await admin.$disconnect();
  if (inheritedPersistence === undefined) delete process.env.CORE_SAAS_PERSISTENCE;
  else process.env.CORE_SAAS_PERSISTENCE = inheritedPersistence;
});

const actor = (tenantId: string): GeoRoutingActor => ({
  tenantId, userId: assigned, roles: ["manager"], permissions: ["field_location:read", "work_orders:read"],
});

function service(fetches: { value: number }) {
  const values = new Map<string, string>();
  return new GeoRoutingService({
    yards: { async listYards(input) { return { items: [], total: 1, limit: input.limit, offset: input.offset }; } },
    enabled: true,
    loadEndpoints: loadRouteEndpointsForTenant,
    now: () => new Date("2026-12-20T12:00:00Z"),
    routeTenantCap: 100, routeGlobalCap: 100, tollTenantCap: 100, tollGlobalCap: 100,
    redis: { async command(command: string, ...args: readonly string[]) {
      if (command === "GET") return values.get(args[0]!) ?? null;
      if (command === "SET") { values.set(args[0]!, args[1]!); return "OK"; }
      if (command === "EVAL") { const key = args[2]!; const value = Number(values.get(key) ?? 0) + 1; values.set(key, String(value)); return value; }
      return null;
    } },
    client: { async calculateRoute() {
      fetches.value += 1;
      return { distanceMeters: 1, durationSeconds: 1, geometry: [[-46.63, -23.55], [-46.7, -23.6]] as const };
    } },
  });
}

test("T-R13 coordenadas lidas sob RLS (B pedindo OS de A → 404, 0 fetch)", async () => {
  const fetches = { value: 0 };
  const result = await service(fetches).batch(actor(tenantB), [{ workOrderId: workOrder }]);
  assert.deepEqual(result, [{ workOrderId: workOrder, error: "not_found" }]);
  assert.equal(fetches.value, 0);
  const flags = await role.client.$queryRaw<Array<{ super: boolean; bypass: boolean }>>`SELECT rolsuper AS super, rolbypassrls AS bypass FROM pg_roles WHERE rolname=current_user`;
  assert.deepEqual(flags[0], { super: false, bypass: false });
});

test("T-R14 só o técnico atribuído é ponto de partida", async () => {
  const endpoints = await loadRouteEndpointsForTenant(actor(tenantA), workOrder);
  assert.deepEqual(endpoints?.start, [-46.63, -23.55]);
});

test("T-R20 lote não cruza escopo", async () => {
  const fetches = { value: 0 };
  const result = await service(fetches).batch(actor(tenantB), [
    { workOrderId: workOrder, fieldLocationUserId: assigned },
    { workOrderId: randomUUID(), fieldLocationUserId: other },
  ]) as RouteBatchResponse;
  assert.ok(result.every((item) => "error" in item && item.error === "not_found"));
  assert.equal(fetches.value, 0);
});
