import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { adaptVehicleLookupPage, adaptVehicleLookupResult } from "../frontend/src/modules/patios/processes/processes.adapter.js";

import { InMemoryExternalLookupRepository } from "../src/modules/parties/external-lookup/external-lookup.repository.js";
import type { VehicleRegistryProvider } from "../src/modules/parties/external-lookup/external-lookup.types.js";
import { ExternalVehicleLookupService } from "../src/modules/parties/external-lookup/external-vehicle-lookup.service.js";

test("T-06B-01: restrição tem fonte e data, preserva a ficha manual e não muda o estado judicial", async () => {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const processId = randomUUID();
  const observedAt = new Date("2026-12-07T00:00:00Z");
  const repository = new InMemoryExternalLookupRepository();
  repository.seedProcess({
    tenantId, processId, plate: "ABC1D23", status: "ACTIVE_CUSTODY",
    vehicleBrand: "Marca manual", vehicleColor: null,
  });
  await repository.setDailyLimit(tenantId, userId, 1, userId);

  const provider: VehicleRegistryProvider = {
    ready: true,
    source: "cadastro-sintetico",
    unitCost: "1.000000",
    vehicleUnitCost: "2.000000",
    currency: "BRL",
    async lookupOwnerByPlate() { throw new Error("esperava consulta veicular"); },
    async lookupVehicleByPlate(plate) {
      assert.equal(plate, "ABC1D23");
      return {
        status: "FOUND",
        vehicle: { brand: "Marca externa", model: null, color: "Azul", year: null, chassis: null, renavam: null },
        restrictions: [{ code: "JUDICIAL_HOLD" }],
        observedAt,
      };
    },
  };
  const service = new ExternalVehicleLookupService(repository, provider, {
    listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }],
  });
  const actor = { tenantId, userId, roles: ["operator"], permissions: ["parties:external_lookup"] } as const;

  const result = await service.lookupVehicle(actor, processId, randomUUID());
  assert.equal(result.remainingToday, 0);
  assert.deepEqual(result.filledFields, ["vehicleColor"]);
  const history = await service.listVehicleCalls(actor, processId, undefined, undefined);
  assert.equal(history.items.length, 1);
  const [entry] = history.items;
  for (const lookup of [result, entry!]) {
    assert.equal(lookup.id, result.id);
    assert.equal(lookup.source, "cadastro-sintetico");
    assert.deepEqual(lookup.observedAt, observedAt);
    assert.deepEqual(lookup.restrictions, [{ code: "JUDICIAL_HOLD" }]);
  }
  const process = repository.getSeededProcess(processId);
  assert.equal(process?.vehicleBrand, "Marca manual");
  assert.equal(process?.vehicleColor, "Azul");
  assert.equal(process?.status, "ACTIVE_CUSTODY");
});

test("T-06B-01-CUSTO: o adaptador preserva o custo autorizado no resultado e histórico", () => {
  const lookup = {
    id: "consulta-sintetica",
    status: "FOUND",
    occurredAt: "2026-12-07T00:00:00.000Z",
  };
  const priced = { ...lookup, unitCost: "2.500000", currency: "BRL" };
  const result = adaptVehicleLookupResult({ data: priced });
  const history = adaptVehicleLookupPage({ data: { items: [priced, lookup] } });

  assert.ok(result);
  assert.equal(result.unitCost, "2.500000");
  assert.equal(result.currency, "BRL");
  assert.equal(history.items[0]?.unitCost, "2.500000");
  assert.equal(history.items[0]?.currency, "BRL");
  assert.ok(history.items[1]);
  assert.equal(Object.hasOwn(history.items[1], "unitCost"), false);
  assert.equal(Object.hasOwn(history.items[1], "currency"), false);
});
