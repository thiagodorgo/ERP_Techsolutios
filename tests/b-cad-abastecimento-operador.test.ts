import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test, { type TestContext } from "node:test";

import { grantFleetScreensForRouteTests } from "./helpers/fleet-screen-test-grants.js";

grantFleetScreensForRouteTests();

async function setup(t: TestContext, restrictedReach = false) {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";

  const { createApp } = await import("../src/app.js");
  const { CoreSaasRegistry } = await import("../src/modules/core-saas/services/core-saas.service.js");
  const { MemoryCoreSaasAdapter } = await import("../src/modules/core-saas/services/memory-core-saas.adapter.js");
  const { InMemoryCoreSaasStore } = await import("../src/modules/core-saas/store/core-saas.store.js");
  const { getMemoryVehicleRepositoryForTests, resetVehicleRuntimeForTests } = await import("../src/modules/vehicles/vehicle.service.js");
  const { createMemoryFuelLogService, getMemoryFuelLogRepositoryForTests, resetFuelLogRuntimeForTests } = await import("../src/modules/fuel-logs/fuel-log.service.js");
  const { createMemoryInventoryService, getMemoryInventoryRepositoryForTests, resetInventoryRuntimeForTests } =
    await import("../src/modules/inventory/inventory.service.js");

  const { getMemoryFinancialTitleRepositoryForTests, resetFinancialTitleRuntimeForTests } =
    await import("../src/modules/financial-titles/financial-title.service.js");

  t.after(() => {
    resetFinancialTitleRuntimeForTests();
    resetVehicleRuntimeForTests();
    resetFuelLogRuntimeForTests();
    resetInventoryRuntimeForTests();
  });

  const store = new InMemoryCoreSaasStore();
  const core = new CoreSaasRegistry(store);
  const tenant = core.createTenant({ name: "Frota T-33", modules: ["dashboard", "work_orders", "vehicles", "finance"] });
  const otherTenant = core.createTenant({ name: "Outra frota T-33", modules: ["dashboard"] });
  function seedUser(name: string, tenantId: string, status: "active" | "inactive" = "active") {
    return store.saveUser({
      id: randomUUID(), tenantId, name, email: `${randomUUID()}@example.com`,
      roles: ["manager"], branchIds: [], teams: [], status, createdAt: new Date(),
    });
  }
  const manager = seedUser("Gestor de frota", tenant.id);
  const operator = seedUser("Operador", tenant.id);
  const invalidOperatorIds = {
    inexistente: randomUUID(),
    inativo: seedUser("Operador inativo", tenant.id, "inactive").id,
    "de outra organização": seedUser("Operador de outra frota", otherTenant.id).id,
  };
  const actor = { tenantId: tenant.id, userId: manager.id, roles: [], permissions: [] };
  const vehicle = await getMemoryVehicleRepositoryForTests().create({
    tenantId: tenant.id, plate: "ABC1D23", model: "Caminhão", status: "active",
  });
  const inventory = createMemoryInventoryService();
  const item = await inventory.createItem(actor, { sku: "DIESEL", name: "Diesel", unit: "L", is_fuel: true });
  await inventory.createMovement(actor, { item_id: item.id, type: "entrada", quantidade: 100, unit_cost: 5 });

  const fuelLogs = getMemoryFuelLogRepositoryForTests();
  const externalPayload = {
    vehicle_id: vehicle.id,
    fueled_at: "2026-07-01T10:00:00.000Z",
    fuel_type: "diesel",
    liters: 20,
    total_value: 100,
    odometer: 200,
  };

  const payload = { ...externalPayload, station_type: "internal", stock_item_id: item.id };

  const coreService = new MemoryCoreSaasAdapter(core);
  const outsideOperator = seedUser("Operador de outro pátio", tenant.id);
  let app;
  if (restrictedReach) {
    const { default: express } = await import("express");
    const { createFuelLogRouter } = await import("../src/modules/fuel-logs/fuel-log.routes.js");
    const { resolveUserAccessScope } = await import("../src/modules/core-saas/access-scope/user-access-scope.js");
    const yardScope = () => resolveUserAccessScope([{ type: "YARD", resourceId: randomUUID() }]);
    const actorScope = yardScope();
    const outsideScope = yardScope();
    const service = createMemoryFuelLogService(coreService, async ({ tenantId, actorUserId, userIds }) => {
      assert.equal(tenantId, tenant.id);
      assert.equal(actorUserId, manager.id);
      return {
        actorScope,
        scopeOf: (id) => {
          assert.ok(userIds.includes(id));
          if (id === outsideOperator.id) return outsideScope;
          return id === operator.id ? actorScope : resolveUserAccessScope([]);
        },
      };
    });
    app = express();
    app.use(express.json());
    app.use("/api/v1", createFuelLogRouter(() => service));
  } else {
    app = createApp(coreService);
  }
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");

  const baseUrl = `http://127.0.0.1:${address.port}`;

  async function post(body: Record<string, unknown>, selfOnly = false) {
    const response = await fetch(`${baseUrl}/api/v1/fuel-logs`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tenant-id": tenant.id,
        "x-user-id": manager.id,
        "x-role": "manager",
        ...(selfOnly || restrictedReach ? {
          "x-permissions": selfOnly ? "fuel_logs:create,screen:fleet.fuel" : "fuel_logs:create,screen:fleet.fuel,users.read",
        } : {}),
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

  async function fuelTitles() {
    const { items } = await getMemoryFinancialTitleRepositoryForTests().list({
      tenantId: tenant.id, includeDeleted: false, limit: 10, offset: 0,
    });
    return items.filter((title) => title.sourceType === "fuel_log");
  }

  return { actor, fuelLogs, operatorId: operator.id, outsideOperatorId: outsideOperator.id, invalidOperatorIds, payload, externalPayload, post, state, fuelTitles };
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

for (const scenario of ["inexistente", "inativo", "de outra organização"] as const) {
  test(`J1-2: POST com operador ${scenario} recusa sem lançar nem baixar estoque`, async (t) => {
    const { invalidOperatorIds, payload, externalPayload, post, state, fuelTitles } = await setup(t);
    for (const body of [payload, externalPayload]) {
      const result = await post({ ...body, operator_id: invalidOperatorIds[scenario] });
      assert.deepEqual(
        { status: result.status, motivo: result.body.error?.reason, ...await state(), titulos: (await fuelTitles()).length },
        { status: 422, motivo: "fuel_operator_invalid", lancamentos: 0, baixas: 0, saldo: 100, titulos: 0 },
      );
    }
  });
}

test("J1-2: abastecimento externo com operador ativo gera um título vinculado", async (t) => {
  const { operatorId, externalPayload, post, state, fuelTitles } = await setup(t);
  const created = await post({ ...externalPayload, operator_id: operatorId });

  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.data.operatorId, operatorId);
  assert.deepEqual(await state(), { lancamentos: 1, baixas: 0, saldo: 100 });
  assert.deepEqual((await fuelTitles()).map((title) => title.sourceId), [created.body.data.id]);
});

test("J1-2: criador sem users.read só pode registrar a si mesmo como operador", async (t) => {
  const { actor, operatorId, payload, post, state } = await setup(t);
  const other = await post({ ...payload, operator_id: operatorId }, true);
  assert.deepEqual(
    { status: other.status, motivo: other.body.error?.reason, ...await state() },
    { status: 422, motivo: "fuel_operator_invalid", lancamentos: 0, baixas: 0, saldo: 100 },
  );

  const own = await post({ ...payload, operator_id: actor.userId.toUpperCase() }, true);
  assert.equal(own.status, 201, JSON.stringify(own.body));
  assert.equal(own.body.data.operatorId, actor.userId);
  assert.deepEqual(await state(), { lancamentos: 1, baixas: 1, saldo: 80 });
});

for (const station of ["interno", "externo"] as const) {
  test(`J1-2 alcance: posto ${station} recusa operador fora do alcance sem gravar efeitos`, async (t) => {
    const { outsideOperatorId, payload, externalPayload, post, state, fuelTitles } = await setup(t, true);
    const result = await post({ ...(station === "interno" ? payload : externalPayload), operator_id: outsideOperatorId });

    assert.deepEqual(
      { status: result.status, motivo: result.body.error?.reason, ...await state(), titulos: (await fuelTitles()).length },
      { status: 422, motivo: "fuel_operator_invalid", lancamentos: 0, baixas: 0, saldo: 100, titulos: 0 },
    );
  });
}

test("J1-2 alcance: operador do mesmo pátio e a própria pessoa podem ser selecionados", async (t) => {
  const { actor, operatorId, externalPayload, payload, post, state, fuelTitles } = await setup(t, true);

  const other = await post({ ...externalPayload, operator_id: operatorId });
  assert.equal(other.status, 201, JSON.stringify(other.body));
  assert.equal(other.body.data.operatorId, operatorId);
  assert.deepEqual((await fuelTitles()).map((title) => title.sourceId), [other.body.data.id]);

  const own = await post({ ...payload, operator_id: actor.userId }, true);
  assert.equal(own.status, 201, JSON.stringify(own.body));
  assert.equal(own.body.data.operatorId, actor.userId);
  assert.deepEqual(await state(), { lancamentos: 2, baixas: 1, saldo: 80 });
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
