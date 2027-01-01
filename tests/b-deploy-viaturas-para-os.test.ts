import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { createVehicleOptionsRouter } from "../src/modules/vehicles/vehicle-options.routes.js";
import { InMemoryVehicleRepository } from "../src/modules/vehicles/vehicle.repository.js";
import { VehicleService } from "../src/modules/vehicles/vehicle.service.js";
import { classifyYardArea } from "../src/modules/navigation/yard-areas.js";

const tenantId = randomUUID();
const userId = randomUUID();
const repository = new InMemoryVehicleRepository();
const service = new VehicleService(repository);
const app = express();
app.use(createVehicleOptionsRouter(async () => service));
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const headers = (role: string, tenant = tenantId) => ({ "x-tenant-id": tenant, "x-user-id": userId, "x-role": role });
async function get(path: string, role = "manager", tenant = tenantId) {
  const response = await fetch(`${base}${path}`, { headers: headers(role, tenant) });
  return { status: response.status, body: await response.json() as any };
}
try {
  test("T-21 quem aloca OS lista os veículos sem a Frota", async () => {
    for (let n = 101; n >= 1; n--) {
      await repository.create({ tenantId, plate: `AAA${String(n).padStart(4, "0")}`, model: "Viatura", status: n === 1 ? "maintenance" : "active" });
    }
    for (const role of ["manager", "operator", "field_dispatcher", "tenant_admin"]) {
      const result = await get("/work-orders/vehicle-options", role);
      assert.equal(result.status, 200, role);
      assert.equal(result.body.pagination.total, 101);
      assert.equal(result.body.pagination.limit, 100);
      assert.equal(result.body.items.length, 100);
      assert.deepEqual(result.body.items.slice(0, 21).map((v: any) => v.plate), Array.from({ length: 21 }, (_, i) => `AAA${String(i + 1).padStart(4, "0")}`));
      assert.equal((await get("/work-orders/vehicle-options?offset=100", role)).body.items[0].plate, "AAA0101");
      assert.equal((await get("/work-orders/vehicle-options?search=AAA0101", role)).body.items[0].plate, "AAA0101");
    }
    const area = classifyYardArea("GET", "/api/v1/work-orders/vehicle-options");
    assert.equal(area.class, "DA_ORGANIZACAO");
    assert.deepEqual(area.reach, ["work_orders:create", "work_orders:assign", "field_dispatch:create"]);
  });
  test("T-22 a lista de veículos não abre mais nada da Frota", async () => {
    await repository.create({ tenantId, plate: "ZZZ0001", model: "Inativa", status: "active", isActive: false });
    await repository.create({ tenantId: randomUUID(), plate: "ZZZ0002", model: "Outra", status: "active" });
    const result = await get("/work-orders/vehicle-options?is_active=false");
    assert.equal(result.status, 200);
    assert.equal(result.body.pagination.total, 101);
    assert.deepEqual(Object.keys(result.body.items[0]).sort(), ["id", "model", "plate", "type"]);
    assert.equal(result.body.items[0].type, null);
    for (const role of ["viewer", "finance", "field_technician", "inventory", "auditor"]) assert.equal((await get("/work-orders/vehicle-options", role)).status, 403, role);
  });
} finally {
  test.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
}

test("T-22 aplicativo completo mantém a Frota fechada para operador", async () => {
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../src/app.js"), import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"), import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  const { signAccessToken } = await import("../src/modules/auth/services/jwt.service.js");
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  for (const modules of [["work_orders"], ["work_orders", "fleet"]]) {
    const tenant = core.createTenant({ name: "Organizacao teste", modules });
    const email = `${randomUUID()}@example.test`;
    const person = core.createUser({ tenantId: tenant.id, name: "Operador", email, roles: ["operator"] });
    const fullServer = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => fullServer.once("listening", resolve));
    const url = `http://127.0.0.1:${(fullServer.address() as AddressInfo).port}/api/v1`;
    const token = await signAccessToken({ user_id: person.id, tenant_id: tenant.id, email, roles: ["operator"] });
    const auth = { authorization: `Bearer ${token}` };
    try {
      const mixedEmail = `${randomUUID()}@example.test`;
      const mixed = core.createUser({ tenantId: tenant.id, name: "Perfis combinados", email: mixedEmail, roles: ["operator", "legacy_yard_operator"] });
      const mixedToken = await signAccessToken({ user_id: mixed.id, tenant_id: tenant.id, email: mixedEmail, roles: ["operator", "legacy_yard_operator"] });
      const mixedResult = await fetch(`${url}/work-orders/vehicle-options`, { headers: { authorization: `Bearer ${mixedToken}` } });
      assert.equal(mixedResult.status, 200, "operador combinado com perfil antigo");
      const options = await fetch(`${url}/work-orders/vehicle-options`, { headers: auth });
      assert.equal(options.status, 200);
      // D-DONO-0101-FROTA-TABELA-APROVADA: o escritório consulta a lista e a ficha da viatura; não grava, e o resto segue fechado.
      for (const [method, path, status] of [
        ["GET", "/vehicles", 200], ["GET", "/vehicles/00000000-0000-4000-8000-000000000001", 404],
        ["POST", "/vehicles", 403], ["PATCH", "/vehicles/00000000-0000-4000-8000-000000000001", 403],
      ] as const) {
        const response = await fetch(`${url}${path}`, { method, headers: auth });
        assert.equal(response.status, status, `${method} ${path}`);
      }
      for (const path of ["/fuel-logs", "/maintenance-orders", "/fines", "/insurance-policies", "/damages", "/purchase-orders", "/professional-statements"]) {
        const response = await fetch(`${url}${path}`, { headers: auth });
        assert.equal(response.status, 403, path);
      }
    } finally {
      await new Promise<void>((resolve, reject) => fullServer.close((error) => error ? reject(error) : resolve()));
    }
  }
});


test("T-21 a rota de cadastro preserva sua ordem anterior", async () => {
  const { grantFleetScreensForRouteTests } = await import("./helpers/fleet-screen-test-grants.js");
  const { createVehicleRouter } = await import("../src/modules/vehicles/vehicle.routes.js");
  grantFleetScreensForRouteTests();
  const api = express();
  api.use(createVehicleRouter(async () => service));
  const srv = api.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => srv.once("listening", resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${(srv.address() as AddressInfo).port}/vehicles?limit=100`, { headers: headers("manager") });
    assert.equal(response.status, 200);
    const body = await response.json() as any;
    const earlierOrder = await repository.list({ tenantId, limit: 100, offset: 0 });
    assert.deepEqual(body.items.map((item: any) => item.id), earlierOrder.items.map((item) => item.id));
    assert.notEqual(body.items[0].plate, "AAA0001");
  } finally {
    await new Promise<void>((resolve, reject) => srv.close((error) => error ? reject(error) : resolve()));
  }
});
