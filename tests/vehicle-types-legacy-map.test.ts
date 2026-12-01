import assert from "node:assert/strict";
import test from "node:test";

import {
  assertMappedCategoriesValid,
  mapLegacyVehicleType,
  mapLegacyVehicleTypeDescription,
  mapLegacyVehicleTypes,
  partitionLegacyVehicleTypes,
  type LegacyVehicleTypeInput,
} from "../src/modules/vehicle-types/legacy-vehicle-type-map.js";
import { LEGACY_VEHICLE_TYPES } from "../src/modules/vehicle-types/legacy-vehicle-type-fixture.js";

test("fixture inventada tem exatamente 88 tipos (a contagem do insumo tipo_veiculo.tv_id)", () => {
  assert.equal(LEGACY_VEHICLE_TYPES.length, 88);
  const ids = new Set(LEGACY_VEHICLE_TYPES.map((item) => item.legacyId));
  assert.equal(ids.size, 88, "legacyId único para cada linha da fixture");
});

test("mapLegacyVehicleTypeDescription: moto → MOTORCYCLE, automóvel → CAR, caminhão → TRUCK", () => {
  assert.equal(mapLegacyVehicleTypeDescription("Motocicleta"), "MOTORCYCLE");
  assert.equal(mapLegacyVehicleTypeDescription("Automóvel"), "CAR");
  assert.equal(mapLegacyVehicleTypeDescription("Caminhão"), "TRUCK");
});

test("mapLegacyVehicleTypeDescription: sem acento não importa (Ônibus → TRUCK, Utilitário → CAR)", () => {
  assert.equal(mapLegacyVehicleTypeDescription("Ônibus"), "TRUCK");
  assert.equal(mapLegacyVehicleTypeDescription("Utilitário"), "CAR");
});

test("mapLegacyVehicleTypeDescription: descrição sem correspondência → null (área de espera)", () => {
  assert.equal(mapLegacyVehicleTypeDescription("Embarcação"), null);
  assert.equal(mapLegacyVehicleTypeDescription("Aeronave"), null);
  assert.equal(mapLegacyVehicleTypeDescription("Veículo Especial"), null);
  assert.equal(mapLegacyVehicleTypeDescription(""), null);
});

test("mapLegacyVehicleType: apagado vira status deleted com a categoria derivada (histórico category NOT NULL)", () => {
  const deleted: LegacyVehicleTypeInput = { legacyId: 99, description: "Moto", deleted: true };
  assert.deepEqual(mapLegacyVehicleType(deleted), { input: deleted, category: "MOTORCYCLE", status: "deleted" });
});

test("a fixture inteira mapeia: 84 matched, 4 unmatched (área de espera), 0 deleted", () => {
  const mappings = mapLegacyVehicleTypes(LEGACY_VEHICLE_TYPES);
  const { matched, unmatched, deleted } = partitionLegacyVehicleTypes(mappings);
  assert.equal(matched.length, 84);
  assert.equal(unmatched.length, 4);
  assert.equal(deleted.length, 0);
  assert.equal(matched.length + unmatched.length + deleted.length, 88);
});

test("toda categoria derivada é uma categoria FIXA do ERP (guard de sanidade)", () => {
  const mappings = mapLegacyVehicleTypes(LEGACY_VEHICLE_TYPES);
  assertMappedCategoriesValid(mappings);
  for (const mapping of mappings) {
    if (mapping.category !== null) {
      assert.ok(["MOTORCYCLE", "CAR", "TRUCK"].includes(mapping.category), `categoria inválida: ${mapping.category}`);
    }
  }
});

test("mapLegacyVehicleTypeDescription: palavra INTEIRA — Motorhome/automotor/carroceria/vanguarda não chutam categoria (área de espera)", () => {
  assert.equal(mapLegacyVehicleTypeDescription("Motorhome"), null);
  assert.equal(mapLegacyVehicleTypeDescription("Veiculo automotor"), null);
  assert.equal(mapLegacyVehicleTypeDescription("Carroceria"), null);
  assert.equal(mapLegacyVehicleTypeDescription("Vanguarda"), null);
  assert.equal(mapLegacyVehicleTypeDescription("Caravana"), null);
  assert.equal(mapLegacyVehicleTypeDescription("Motor-casa"), null);
});

test("mapLegacyVehicleTypeDescription: palavra INTEIRA — Caminhao com motor → TRUCK (a palavra 'caminhao' vence, não a substring 'moto')", () => {
  assert.equal(mapLegacyVehicleTypeDescription("Caminhao com motor"), "TRUCK");
});

test("mapLegacyVehicleType: apagado SEM correspondência vai para a área de espera (nunca chuta categoria)", () => {
  const deletedUnknown: LegacyVehicleTypeInput = { legacyId: 100, description: "Aeronave", deleted: true };
  assert.deepEqual(mapLegacyVehicleType(deletedUnknown), { input: deletedUnknown, category: null, status: "unmatched" });
});
