import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import express from "express";
import type { AddressInfo } from "node:net";
import { attachAuthenticatedActor } from "../src/modules/auth/middleware/authenticated-actor.middleware.js";
import { signAccessToken } from "../src/modules/auth/services/jwt.service.js";
import { CoreSaasRegistry } from "../src/modules/core-saas/services/core-saas.service.js";
import { MemoryCoreSaasAdapter } from "../src/modules/core-saas/services/memory-core-saas.adapter.js";
import { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { createMobileRouter } from "../src/modules/mobile/mobile.routes.js";
import { createModuleGate } from "../src/modules/navigation/module-gate.middleware.js";
import { createNavigationSettingsRouter } from "../src/modules/mobile-navigation/navigation-settings.routes.js";
import { MemoryNavigationSettingsStore, NavigationSettingsService } from "../src/modules/mobile-navigation/navigation-settings.js";
import type { NavigationAllowance } from "../src/modules/mobile-navigation/navigation-limits.js";
import { loadNavigationWorkOrder, loadNavigationDestination, NavigationService } from "../src/modules/mobile-navigation/navigation.service.js";
import { InMemoryWorkOrderRepository } from "../src/modules/work-orders/work-order.repository.js";
import { WorkOrderService } from "../src/modules/work-orders/work-order.service.js";

test("T-NAV-HTTP: JWT, bootstrap seguinte, atribuição real da OS, destino, off e erros seguros", async () => {
  const registry = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = registry.createTenant({ name: "Organização de teste", modules: ["work_orders", "field_operations"] });
  const otherTenant = registry.createTenant({ name: "Outra organização", modules: ["work_orders", "field_operations"] });
  const otherUser = registry.createUser({ tenantId: otherTenant.id, name: "Técnico vizinho", email: "neighbor@example.test", roles: ["technician"] });
  const user = registry.createUser({ tenantId: tenant.id, name: "Técnico", email: "navigation@example.test", roles: ["technician"] });
  const group = randomUUID();
  const settings = new NavigationSettingsService(new MemoryNavigationSettingsStore([{ id: group, name: "Grupo" }], { [tenant.id]: group }), {
    openRoutingBaseUrl: "http://routing:8002", awsServerKey: "never-public", awsMobileMapKey: "only-map", awsRoutesEnabled: true, awsTenantIds: [tenant.id], awsRegion: "sa-east-1", dailyTenantCap: 5, dailyGlobalCap: 15, minIntervalSeconds: 30,
  });
  const repo = new InMemoryWorkOrderRepository();
  const wo = await repo.create({ tenantId: tenant.id, code: "NAV-1", title: "Navegação", priority: "medium", yardId: "yard-a", assignedOperatorId: user.id, assignedUserId: user.id, serviceLatitude: -23, serviceLongitude: -46, destinationLatitude: -24, destinationLongitude: -47 });
  const wrongAssignment = await repo.create({ tenantId: tenant.id, code: "NAV-2", title: "Outra atribuição", priority: "medium", yardId: "yard-b", assignedOperatorId: randomUUID(), assignedUserId: user.id, serviceLatitude: -23, serviceLongitude: -46 });
  const otherWo = await repo.create({ tenantId: otherTenant.id, code: "NAV-3", title: "OS vizinha", priority: "medium", yardId: "yard-c", assignedOperatorId: otherUser.id, assignedUserId: otherUser.id, serviceLatitude: -23, serviceLongitude: -46 });
  const workOrders = new WorkOrderService(repo, { resolveActorOperatorProfileIdStrict: async () => undefined });
  const destinations: unknown[] = [];
  let allowance: NavigationAllowance = "granted", upstream = true, reserves = 0;
  const navigation = new NavigationService(settings, {
    authorize: (actor, id) => loadNavigationWorkOrder(workOrders, actor, id),
    loadDestination: (actor, id, leg) => loadNavigationDestination(workOrders, actor, id, leg),
    consume: async () => { reserves++; return allowance; },
    calculate: async (_mode, _origin, destination) => {
      if (!upstream) throw new Error("never-public");
      destinations.push(destination);
      return { route_id: "test-route", distance_meters: 10, duration_seconds: 5, geometry: [[-46, -23], destination], steps: [], attribution: "© OpenStreetMap contributors" };
    },
  });
  const adapter = new MemoryCoreSaasAdapter(registry);
  const app = express(); app.use(express.json()); app.use(attachAuthenticatedActor());
  app.use("/api/v1", createModuleGate(adapter));
  app.use("/api/v1/platform", createNavigationSettingsRouter(async () => settings));
  app.use("/api/v1", createMobileRouter(adapter, {
    resolveNavigationService: async () => navigation,
    resolveAuthorization: async ({ userId }) => ({ roles: ["technician"], permissions: userId === "no-permission" ? [] : ["mobile:tow:access", "work_orders:update", "work_orders:read"], source: "persistent_rbac" }),
  }));
  const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  async function token(role: string, tenantId = "platform", userId = randomUUID()) {
    return signAccessToken({ tenant_id: tenantId, user_id: userId, email: "navigation@example.test", roles: [role] });
  }
  async function request(path: string, bearer?: string, body?: unknown) {
    const response = await fetch(`${base}${path}`, { method: body === undefined ? "GET" : path.startsWith("/platform") ? "PUT" : "POST", headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() };
  }
  try {
    const admin = await token("platform_admin");
    const tech = await token("technician", tenant.id, user.id);
    const body = { leg: "pickup", position: { latitude: -22, longitude: -45 }, reason: "start" };
    const path = `/mobile/work-orders/${wo.id}/navigation-route`;
    assert.equal((await request("/platform/mobile-navigation")).status, 403);
    for (const role of ["super_admin", "tenant_admin", "manager"]) {
      const denied = await token(role);
      assert.equal((await request("/platform/mobile-navigation", denied)).status, 403);
      assert.equal((await request(`/platform/mobile-navigation/${group}`, denied, { mode: "open", version: 0, reason: "Ativar o mapa" })).status, 403);
    }
    assert.equal((await request(path, tech, body)).body.error.reason, "navigation_disabled");
    assert.equal((await request("/mobile/bootstrap", tech)).body.data.navigation.mode, "off");
    const updated = await request(`/platform/mobile-navigation/${group}`, admin, { mode: "open", version: 0, reason: "Ativar o mapa" });
    assert.equal(updated.status, 200);
    assert.equal((await request("/mobile/bootstrap", tech)).body.data.navigation.mode, "open");
    assert.equal((await request(path, tech, body)).status, 200);
    assert.equal((await request(path, tech, { ...body, leg: "dropoff" })).status, 200);
    assert.deepEqual(destinations, [[-46, -23], [-47, -24]]);
    assert.equal((await request(path, await token("technician", otherTenant.id), body)).status, 404);
    assert.equal((await request(path, await token("technician", tenant.id), body)).status, 403);
    assert.equal((await request(path, await token("technician", tenant.id, "no-permission"), body)).status, 403);
    assert.equal((await request(path, tech, { ...body, destination: [-1, -2] })).status, 400);
    assert.equal(destinations.length, 2);
    assert.equal((await request(`/mobile/work-orders/${wrongAssignment.id}/navigation-route`, tech, body)).status, 403, "assigned_user_id não concede a OS atribuída a outro operador");
    assert.equal(destinations.length, 2);
    allowance = "daily_cap";
    const capped = await request(path, tech, body);
    assert.deepEqual([capped.status, capped.body.error.reason], [429, "navigation_limit_reached"]);
    allowance = "interval";
    const early = await request(path, tech, { ...body, reason: "off_route" });
    assert.deepEqual([early.status, early.body.error.reason], [503, "navigation_retry_later"]);
    allowance = "granted";
    // Tudo AWS só no grupo desta organização: o mapa vai com a chave de mapa; a vizinha não recebe mapa nem rota.
    assert.equal((await request(`/platform/mobile-navigation/${group}`, admin, { mode: "aws", version: 1, reason: "Passar para a AWS" })).status, 200);
    const boot = (await request("/mobile/bootstrap", tech)).body.data.navigation;
    assert.equal(boot.mode, "aws");
    assert.match(boot.map_style_url, /[?&]key=only-map(&|$)/);
    const neighbor = await token("technician", otherTenant.id, otherUser.id);
    const neighborBoot = await request("/mobile/bootstrap", neighbor);
    assert.deepEqual(neighborBoot.body.data.navigation, { mode: "off", map_style_url: null });
    assert.equal(JSON.stringify([boot, neighborBoot.body]).includes("never-public"), false);
    const reservesBefore = reserves;
    const neighborRoute = await request(`/mobile/work-orders/${otherWo.id}/navigation-route`, neighbor, body);
    assert.deepEqual([neighborRoute.status, neighborRoute.body.error.reason], [409, "navigation_disabled"]);
    assert.equal(reserves, reservesBefore, "a organização desligada não gasta reserva");
    assert.equal(destinations.length, 2);
    upstream = false;
    const unavailable = await request(path, tech, body);
    assert.equal(unavailable.status, 503);
    assert.equal(unavailable.body.error.reason, "navigation_unavailable");
    assert.equal(JSON.stringify(unavailable.body).includes("never-public"), false);
  } finally { server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
