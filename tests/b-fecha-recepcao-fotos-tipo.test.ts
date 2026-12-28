import { test } from "node:test";
import assert from "node:assert/strict";
import { buildYardPhotoRequirements, resolveRequiredPhotoSets, hasAllRequiredPhotoSets } from "../src/modules/impound/impound.intake.js";

const requirements = (type: string | undefined, configured: readonly string[] | null = null) =>
  buildYardPhotoRequirements(configured, type).filter((item) => item.required).map((item) => item.position);

test("posições obrigatórias respeitam o tipo efetivo e o perfil", () => {
  const car = requirements("CAR");
  assert.deepEqual(requirements(undefined), car);
  assert.deepEqual(requirements("UNKNOWN"), car);
  assert.deepEqual(requirements("MOTORCYCLE"), car.filter((code) => code !== "ROOF" && code !== "INNER_OBJECTS"));
  assert.deepEqual(requirements("TRAILER"), car.filter((code) => !["DASH_PANEL", "ENGINE", "ODOMETER", "INNER_OBJECTS"].includes(code)));
  assert.deepEqual(requirements("MOTORCYCLE", ["ROOF", "FRONT", "ENGINE"]), ["FRONT", "ENGINE"]);
  const required = resolveRequiredPhotoSets(null, "TRAILER");
  assert.equal(hasAllRequiredPhotoSets(required.filter((code) => code !== "FRONT"), required), false);
});
