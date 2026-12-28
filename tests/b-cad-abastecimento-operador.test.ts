import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test, { type TestContext } from "node:test";

import { grantFleetScreensForRouteTests } from "./helpers/fleet-screen-test-grants.js";

grantFleetScreensForRouteTests();

async function setup(t: TestContext) {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";

  const { createApp } = await import("../src/app.js");
  const { CoreSaasRegistry } = await import("../src/modules/core-saas/services/core-saas.service.js");
  const { MemoryCoreSaasAdapter } = await import("../src/modules/core-saas/services/memory-core-saas.adapter.js");
  const { InMemoryCoreSaasStore } = await import("../src/modules/core-saas/store/core-saas.store.js");
  const { getMemoryVehicleRepositoryForTests, resetVehicleRuntimeForTests } = await import("../src/modules/vehicles/vehicle.service.js");
  const { getMemoryFuelLogRepositoryForTests, resetFuelLogRuntimeForTests } = await import("../src/modules/fuel-logs/fuel-log.service.js");
  const { createMemoryInventoryService, getMemoryInventoryRepositoryForTests, resetInventoryRuntimeForTests } =
    await import("../src/modules/inventory/inventory.service.js");

  t.after(() => {
    resetVehicleRuntimeForTests();
    resetFuelLogRuntimeForTests();
    resetInventoryRuntimeForTests();
  });

  const store = new InMemoryCoreSaasStore();
  const core = new CoreSaasRegistry(store);
  const tenant = core.createTenant({ name: "Frota T-33", modules: ["dashboard", "work_orders"] });
  const manager = core.createUser({
    tenantId: tenant.id, name: "Gestor de frota", email: "gestor@example.com", roles: ["manager"],
  });
  const operator = store.saveUser({
    id: randomUUID(),
    tenantId: tenant.id,
    name: "Operador",
    email: "operador@example.com",
    roles: ["operator"],
    branchIds: [],
    teams: [],
    status: "active",
    createdAt: new Date(),
  });
  const actor = { tenantId: tenant.id, userId: manager.id, roles: [], permissions: [] };
  const vehicle = await getMemoryVehicleRepositoryForTests().create({
    tenantId: tenant.id, plate: "ABC1D23", model: "Caminhão", status: "active",
  });
  const inventory = createMemoryInventoryService();
  const item = await inventory.createItem(actor, { sku: "DIESEL", name: "Diesel", unit: "L", is_fuel: true });
  await inventory.createMovement(actor, { item_id: item.id, type: "entrada", quantidade: 100, unit_cost: 5 });

  const fuelLogs = getMemoryFuelLogRepositoryForTests();
  const payload = {
    vehicle_id: vehicle.id,
    station_type: "internal",
    stock_item_id: item.id,
    fueled_at: "2026-07-01T10:00:00.000Z",
    fuel_type: "diesel",
    liters: 20,
    total_value: 100,
    odometer: 200,
  };

  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");

  const baseUrl = `http://127.0.0.1:${address.port}`;

  async function post(body: Record<string, unknown>) {
    const response = await fetch(`${baseUrl}/api/v1/fuel-logs`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tenant-id": tenant.id,
        "x-user-id": manager.id,
        "x-role": "manager",
      },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }

  async function state() {
    const { total: lancamentos } = await fuelLogs.list({
      tenantId: tenant.id, vehicleId: vehicle.id, limit: 10, offset: 0,
    });
    const { total: baixas } = await getMemoryInventoryRepositoryForTests().listMovements({
      tenantId: tenant.id, itemId: item.id, type: "saida", limit: 10, offset: 0,
    });
    return { lancamentos, baixas, saldo: (await inventory.getItem(actor, item.id)).saldo };
  }

  return { actor, fuelLogs, operatorId: operator.id, payload, post, state };
}

test("T-33 operador: POST novo sem operador devolve 422 sem lançamento nem baixa", async (t) => {
  const { payload, post, state } = await setup(t);
  const result = await post(payload);

  assert.deepEqual(
    { status: result.status, motivo: result.body.error?.reason, ...await state() },
    { status: 422, motivo: "fuel_operator_required", lancamentos: 0, baixas: 0, saldo: 100 },
  );
});

test("T-33 operador: POST novo com operador grava o lançamento e baixa o estoque", async (t) => {
  const { operatorId, payload, post, state } = await setup(t);
  const result = await post({ ...payload, operator_id: operatorId });

  assert.equal(result.status, 201, JSON.stringify(result.body));
  assert.equal(result.body.data.operatorId, operatorId);
  assert.deepEqual(await state(), { lancamentos: 1, baixas: 1, saldo: 80 });
});

test("T-33 operador: replay de abastecimento antigo sem operador devolve o mesmo lançamento", async (t) => {
  const { actor, fuelLogs, payload, post, state } = await setup(t);
  const { buildFuelLogFingerprint } = await import("../src/modules/fuel-logs/fuel-log.validators.js");
  const legado = {
    tenantId: actor.tenantId,
    vehicleId: payload.vehicle_id,
    stationType: "internal" as const,
    stockItemId: payload.stock_item_id,
    fueledAt: new Date(payload.fueled_at),
    fuelType: payload.fuel_type,
    liters: payload.liters,
    totalValue: payload.total_value,
    odometer: payload.odometer,
    isActive: true,
  };
  const clientActionId = randomUUID();
  const recorded = await fuelLogs.create({
    ...legado,
    clientActionId,
    clientActionFingerprint: buildFuelLogFingerprint({
      ...legado, userId: actor.userId, ignorePreviousOdometer: false,
    }),
  });
  const partida = await state();
  const result = await post({ ...payload, client_action_id: clientActionId });

  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.replayed, true);
  assert.equal(result.body.data.id, recorded.id);
  assert.equal(result.body.data.operatorId, null);
  assert.deepEqual(await state(), partida);
});
