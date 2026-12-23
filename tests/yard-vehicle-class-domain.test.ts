import assert from "node:assert/strict";
import test from "node:test";

import { VEHICLE_CATEGORIES } from "../src/modules/vehicle-types/vehicle-types.types.js";
import { VEHICLE_CLASSES, YardError } from "../src/modules/yard/yard.types.js";
import { parseVehicleClass } from "../src/modules/yard/yard.validators.js";

test("B-LEG-M12-06: a lista de vaga/entrada é o domínio fixo do bloco + ANY (sem HEAVY)", () => {
  assert.deepEqual([...VEHICLE_CLASSES], ["ANY", ...VEHICLE_CATEGORIES]);
  assert.ok(VEHICLE_CLASSES.includes("CAR"));
  assert.ok(VEHICLE_CLASSES.includes("TRUCK"));
  assert.ok(!VEHICLE_CLASSES.includes("HEAVY"));
});

test("B-LEG-M12-06: parseVehicleClass aceita CAR/TRUCK e rejeita HEAVY (legado)", () => {
  assert.equal(parseVehicleClass("car"), "CAR");
  assert.equal(parseVehicleClass("truck"), "TRUCK");
  assert.throws(
    () => parseVehicleClass("HEAVY"),
    (e: unknown) => e instanceof YardError && e.statusCode === 400 && e.reason === "invalid_vehicle_class",
  );
});
