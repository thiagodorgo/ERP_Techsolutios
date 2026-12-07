import assert from "node:assert/strict";
import test from "node:test";
import { buildVehicleResultJson, planVehicleFill } from "../../src/modules/parties/external-lookup/external-vehicle-lookup.apply.js";

const empty = { vehicleBrand: null, vehicleModel: null, vehicleColor: null, vehicleYear: null, vehicleChassis: null, vehicleRenavam: null, vehicleUnidentified: false };
const vehicle = { brand: "Marca", model: "Modelo", color: "Azul", year: 2020, chassis: "9BWZZZ377VT004251", renavam: "12345678901" };

test("[P1] preenche só campo vazio e preserva o que o operador escreveu", () => {
  const plan = planVehicleFill({ ...empty, vehicleBrand: "Escrita manual", vehicleColor: "  " }, vehicle);
  assert.equal(plan.vehicleBrand, "Escrita manual");
  assert.equal(plan.vehicleColor, "Azul");
  assert.equal(plan.fields.includes("vehicleBrand"), false);
  assert.equal(plan.fields.includes("vehicleColor"), true);
});

test("[P2] normaliza chassi e renavam; rejeição do validador não preenche", () => {
  const accepted = planVehicleFill(empty, { ...vehicle, chassis: "9bw-zzz377vt004251", renavam: "123.456.789-01" });
  assert.equal(accepted.vehicleChassis, vehicle.chassis);
  assert.equal(accepted.vehicleRenavam, vehicle.renavam);
  const rejected = planVehicleFill(empty, { ...vehicle, chassis: "!!!", renavam: "!!!" });
  assert.equal(rejected.vehicleChassis, null);
  assert.equal(rejected.vehicleRenavam, null);
});

test("[P3] veículo não identificado recebe descritivos sem chassi ou renavam", () => {
  const plan = planVehicleFill({ ...empty, vehicleUnidentified: true }, vehicle);
  assert.equal(plan.vehicleBrand, vehicle.brand);
  assert.equal(plan.vehicleChassis, null);
  assert.equal(plan.vehicleRenavam, null);
  assert.deepEqual(plan.fields.includes("vehicleChassis"), false);
});

test("[P4] resultado persistido descarta campos desconhecidos e dados de pessoa", () => {
  const raw = { ...vehicle, ownerName: "NOME PRIVADO", token: "SEGREDO" };
  const result = buildVehicleResultJson({ status: "FOUND", vehicle: raw, restrictions: [{ code: "ALERTA", description: "NÃO PUBLICAR" }], observedAt: new Date("2026-12-07T00:00:00Z") }, []);
  assert.deepEqual(Object.keys(result).sort(), ["filledFields", "observedAt", "restrictions", "vehicle"]);
  assert.deepEqual(Object.keys(result.vehicle as object).sort(), ["brand", "chassis", "color", "model", "renavam", "year"]);
  assert.deepEqual(result.restrictions, [{ code: "ALERTA" }]);
  assert.equal(JSON.stringify(result).includes("NOME PRIVADO"), false);
  assert.equal(JSON.stringify(result).includes("SEGREDO"), false);
});
