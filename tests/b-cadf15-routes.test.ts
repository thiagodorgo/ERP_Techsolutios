import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { before, after } from "node:test";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { grantFleetScreensForRouteTests } from "./helpers/fleet-screen-test-grants.js";

let server: Server;
let root: string;
let token: string;
let tenantId: string;
before(async () => {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  process.env.JWT_SECRET = "dev-only-change-me";
  process.env.JWT_EXPIRES_IN = "15m";
  delete process.env.DATABASE_URL;
  delete process.env.REDIS_URL;
  grantFleetScreensForRouteTests();
  const { createApp } = await import("../src/app.js");
  const { signAccessToken } = await import("../src/modules/auth/index.js");
  const { CANONICAL_MODULE_KEYS } = await import("../src/modules/platform/platform-modules.service.js");
  const registry = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  server = createApp(new MemoryCoreSaasAdapter(registry)).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  root = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  tenantId = registry.createTenant({ name: "F15", modules: [...CANONICAL_MODULE_KEYS] }).id;
  const email = `f15-${randomUUID()}@example.com`;
  const user = registry.createUser({ tenantId, name: "Admin", email, roles: ["tenant_admin"] });
  token = await signAccessToken({ user_id: user.id, tenant_id: tenantId, email, roles: ["tenant_admin"] });
});
after(async () => { if (server) await new Promise((resolve) => server.close(resolve)); });
async function post(path: string, body: object) {
  const response = await fetch(`${root}${path}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.text() };
}

test("service route rejects missing vehicle declaration and persists only the complete request", async () => {
  const { getMemoryServiceCatalogRepositoryForTests } = await import("../src/modules/service-catalog/service-catalog.service.js");
  const repo = getMemoryServiceCatalogRepositoryForTests();
  const body = { name: "Servico F15", category: "other", serviceType: "other", pricingMode: "on_estimate" };
  const rejected = await post("/service-catalog", body);
  assert.equal(rejected.status, 422, rejected.body);
  assert.match(rejected.body, /service_is_vehicle_required/);
  assert.equal((await repo.list({ tenantId, limit: 20, offset: 0 })).total, 0);
  const accepted = await post("/service-catalog", { ...body, isVehicleService: false });
  assert.equal(accepted.status, 201, accepted.body);
  assert.equal((await repo.list({ tenantId, limit: 20, offset: 0 })).total, 1);
});

test("tariff route rejects missing billing mode and persists only the complete request", async () => {
  const { getMemoryTariffRepositoryForTests } = await import("../src/modules/tariffs/tariff.service.js");
  const repo = getMemoryTariffRepositoryForTests();
  const { getMemoryPriceTableRepositoryForTests } = await import("../src/modules/price-tables/price-table.service.js");
  const table = await getMemoryPriceTableRepositoryForTests().create({ tenantId, name: "F15", currency: "BRL", version: 1, status: "draft" });
  const body = { priceTableId: table.id, unitPrice: 10, origin: "manual", validFrom: "2026-01-01", appliesToAllServices: true };
  const rejected = await post("/tariffs", body);
  assert.equal(rejected.status, 422, rejected.body);
  assert.match(rejected.body, /billing_mode_required_on_create/);
  assert.equal((await repo.list({ tenantId, limit: 20, offset: 0 })).total, 0);
  const accepted = await post("/tariffs", { ...body, billingMode: "DAILY" });
  assert.equal(accepted.status, 201, accepted.body);
  assert.equal((await repo.list({ tenantId, limit: 20, offset: 0 })).total, 1);
});
