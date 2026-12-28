import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";

import type { Tenant } from "../src/modules/core-saas/types/core-saas.types.js";
import type { toFuelLogDto } from "../src/modules/fuel-logs/fuel-log.dto.js";
import { grantFleetScreensForRouteTests } from "./helpers/fleet-screen-test-grants.js";

const fleetOnly = ["vehicles"];
const fleetAndFinance = ["vehicles", "finance"];
const fueledAt = "2026-07-10T12:00:00.000Z";
const dueDate = "2026-07-20";
const totalValue = 312.90;

type FuelLogResponse = {
  readonly data: ReturnType<typeof toFuelLogDto>;
  readonly replayed?: boolean;
};

test("[F1] Frota sem Financeiro grava e repete sem título; ligar Financeiro não lança para trás", async () => {
  await withFuelLogApi(fleetOnly, async ({ createAndReplay, enableFinance, listTitles, listFuelLogs }) => {
    const { fuelLogId } = await createAndReplay(0);

    await enableFinance();

    const persisted = await listFuelLogs();
    assert.equal(persisted.total, 1);
    assert.equal(persisted.items[0]?.id, fuelLogId);
    assert.equal((await listTitles()).total, 0, "ligar Financeiro emitiu título retroativo");
  });
});

test("[F1] Frota com Financeiro grava um título vinculado e devolve o mesmo abastecimento no reenvio", async () => {
  await withFuelLogApi(fleetAndFinance, async ({ createAndReplay, supplierId }) => {
    const { fuelLogId, titles } = await createAndReplay(1);
    const [title] = titles;

    assert.ok(title);
    assert.equal(title.sourceType, "fuel_log");
    assert.equal(title.sourceId, fuelLogId);
    assert.equal(title.direction, "payable");
    assert.equal(title.partyId, supplierId);
    assert.equal(title.amount, totalValue);
    assert.equal(title.issueDate.toISOString(), fueledAt);
    assert.equal(title.dueDate.toISOString().slice(0, 10), dueDate);
    assert.equal(title.deletedAt, undefined);
  });
});

type Fixture = Awaited<ReturnType<typeof createFixture>>;

async function withFuelLogApi(modules: readonly string[], run: (fixture: Fixture) => Promise<void>) {
  const fixture = await createFixture(modules);
  try {
    await run(fixture);
  } finally {
    await fixture.close();
  }
}

async function createFixture(modules: readonly string[]) {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  process.env.LOG_LEVEL = "silent";
  grantFleetScreensForRouteTests();

  const [
    { createApp },
    { CoreSaasRegistry },
    { MemoryCoreSaasAdapter },
    { InMemoryCoreSaasStore },
    { getMemoryFuelLogRepositoryForTests },
    { getMemoryFinancialTitleRepositoryForTests },
    { getMemorySupplierRepositoryForTests },
    { getMemoryVehicleRepositoryForTests },
  ] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
    import("../src/modules/fuel-logs/fuel-log.service.js"),
    import("../src/modules/financial-titles/financial-title.service.js"),
    import("../src/modules/suppliers/supplier.service.js"),
    import("../src/modules/vehicles/vehicle.service.js"),
  ]);

  const store = new InMemoryCoreSaasStore();
  const registry = new CoreSaasRegistry(store);
  const core = new MemoryCoreSaasAdapter(registry);
  const tenant: Tenant = {
    id: randomUUID(),
    name: "Organização de teste da Frota",
    status: "active",
    createdAt: new Date(),
    modules,
  };
  registry.registerProvisionedTenant(tenant);
  assert.deepEqual((await core.getTenantForActor(tenant.id, tenant.id)).modules, modules);
  const user = store.saveUser({
    id: randomUUID(), tenantId: tenant.id, name: "Operador de teste", email: "operador-frota@example.invalid",
    roles: ["operator"], branchIds: [], teams: [], status: "active", createdAt: new Date(),
  });
  const vehicle = await getMemoryVehicleRepositoryForTests().create({
    tenantId: tenant.id, plate: "ABC1D23", model: "Viatura de teste", status: "active",
  });
  const suppliers = getMemorySupplierRepositoryForTests();
  const supplier = await suppliers.create({ tenantId: tenant.id, name: "Posto de teste", status: "active" });
  suppliers.accessDirectory.grant(tenant.id, user.id, { type: "ORGANIZATION", resourceId: null });

  const page = { tenantId: tenant.id, limit: 10, offset: 0 };
  const listFuelLogs = () => getMemoryFuelLogRepositoryForTests().list(page);
  const listTitles = () => getMemoryFinancialTitleRepositoryForTests().list({ ...page, includeDeleted: true });

  const server = createApp(core).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/api/v1/fuel-logs`;
  const body = JSON.stringify({
    vehicle_id: vehicle.id,
    operator_id: user.id,
    station_type: "external",
    supplier_id: supplier.id,
    fueled_at: fueledAt,
    fuel_type: "diesel_s10",
    liters: 40,
    total_value: totalValue,
    odometer: 1000,
    client_action_id: randomUUID(),
    payment_mode: "on_account",
    payment_due_date: dueDate,
  });

  async function postFuelLog(expectedStatus: number): Promise<FuelLogResponse> {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tenant-id": tenant.id,
        "x-user-id": user.id,
        "x-role": "operator",
      },
      body,
    });
    const result = await response.text();
    assert.equal(response.status, expectedStatus, result);
    return JSON.parse(result) as FuelLogResponse;
  }

  return {
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
    listFuelLogs,
    listTitles,
    supplierId: supplier.id,
    async enableFinance() {
      // Atualiza a configuração consumida pelo aplicativo neste fixture em memória.
      registry.registerProvisionedTenant({ ...tenant, modules: fleetAndFinance });
      assert.deepEqual((await core.getTenantForActor(tenant.id, tenant.id)).modules, fleetAndFinance);
    },
    async createAndReplay(expectedTitleCount: number) {
      const first = await postFuelLog(201);
      const fuelLogId = first.data.id;
      assert.ok(fuelLogId);
      assert.equal(first.data.stationType, "external");
      assert.equal(first.data.operatorId, user.id);
      assert.equal(first.data.paymentMode, "on_account");
      assert.equal(first.data.paymentDueDate, dueDate);

      const beforeFuelLogs = await listFuelLogs();
      assert.equal(beforeFuelLogs.total, 1);
      const [persisted] = beforeFuelLogs.items;
      assert.equal(persisted?.id, fuelLogId);
      assert.equal(persisted?.paymentMode, "on_account");
      assert.equal(persisted?.paymentDueDate, dueDate);

      const beforeTitles = await listTitles();
      assert.equal(beforeTitles.total, expectedTitleCount, "quantidade de títulos após criar o abastecimento");

      const replay = await postFuelLog(200);
      assert.equal(replay.replayed, true);
      assert.equal(replay.data.id, fuelLogId);
      assert.deepEqual(await listFuelLogs(), beforeFuelLogs);
      const afterTitles = await listTitles();
      assert.equal(afterTitles.total, expectedTitleCount, "quantidade de títulos após o reenvio");
      assert.deepEqual(afterTitles.items.map(({ id }) => id), beforeTitles.items.map(({ id }) => id));
      return { fuelLogId, titles: afterTitles.items };
    },
  };
}
