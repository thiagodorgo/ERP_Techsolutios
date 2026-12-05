import assert from "node:assert/strict";
import test from "node:test";

import {
  IDENTIFIER_FIELDS,
  VEHICLE_FILL_FIELDS,
  VEHICLE_RESTRICTION_LIMIT,
  buildVehicleResultJson,
  isBlankFichaValue,
  pickRestrictions,
  planVehicleFill,
  readVehicleResultJson,
} from "../../src/modules/parties/external-lookup/external-vehicle-lookup.apply.js";
import type { VehicleFichaCurrent } from "../../src/modules/parties/external-lookup/external-vehicle-lookup.types.js";
import type { VehicleRegistryVehicleResult } from "../../src/modules/parties/external-lookup/external-lookup.types.js";
import { parseChassis, parseRenavam } from "../../src/modules/impound/impound.validators.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M01-13a1 §8.2 — funções PURAS da regra de dado (§3.3, §3.7). Sem I/O. Prende:
//   [P1] só campo vazio é preenchido; o que o operador escreveu fica intacto (A1.4, M1);
//   [P2] chassi/renavam normalizados como na correção manual; valor recusado vira ausente (A1.4, M2);
//   [P3] veículo não identificado: descritivos entram, identificadores não (A1.4, M3);
//   [P4] vehicle_result só com a allowlist; chave desconhecida ou de pessoa é descartada (A1.16, M19).
// Dados só sintéticos.
// -----------------------------------------------------------------------------------------------

function ficha(overrides: Partial<VehicleFichaCurrent> = {}): VehicleFichaCurrent {
  return {
    vehicleUnidentified: false,
    vehicleChassis: null,
    vehicleRenavam: null,
    vehicleBrand: null,
    vehicleModel: null,
    vehicleColor: null,
    vehicleYear: null,
    ...overrides,
  };
}

const PROVEIDOR_COMPLETO = {
  chassis: "9BWZZZ3778332011",
  renavam: "12345678901",
  brand: "Marca Externa",
  model: "Modelo Externo",
  color: "Vermelho",
  year: 2020,
};

test("[P1] preenche só campo vazio e preserva o que o operador escreveu (A1.4)", () => {
  const current = ficha({ vehicleBrand: "Marca do Operador", vehicleModel: "   ", vehicleColor: "Prata", vehicleYear: 2010 });
  const plan = planVehicleFill(current, PROVEIDOR_COMPLETO);
  assert.deepEqual(plan.patch, {
    vehicleChassis: "9BWZZZ3778332011",
    vehicleRenavam: "12345678901",
    vehicleModel: "Modelo Externo",
  }, "campo preenchido pelo operador fica FORA do patch — igual, byte a byte; texto em branco conta como vazio");
  assert.deepEqual(plan.fields, ["vehicleChassis", "vehicleModel", "vehicleRenavam"], "nomes ordenados para o evento ADJUSTMENT");
  assert.equal("vehicleBrand" in plan.patch, false);
  assert.equal("vehicleColor" in plan.patch, false);
  assert.equal("vehicleYear" in plan.patch, false);
  // ficha toda preenchida → nada a fazer (A1.5: sem campo a preencher, 0 evento)
  const cheio = planVehicleFill(ficha({ vehicleChassis: "C1", vehicleRenavam: "R1", vehicleBrand: "B", vehicleModel: "M", vehicleColor: "C", vehicleYear: 2001 }), PROVEIDOR_COMPLETO);
  assert.deepEqual(cheio.patch, {});
  assert.deepEqual(cheio.fields, []);
  assert.equal(isBlankFichaValue(null), true);
  assert.equal(isBlankFichaValue("  "), true);
  assert.equal(isBlankFichaValue(2010), false);
});

test("[P2] normaliza chassi e renavam como a correção manual; valor recusado pelo validador é tratado como ausente (A1.4)", () => {
  const sujo = { chassis: "9bw zz z37-7833 2011", renavam: "0012.3456-789", brand: "  Marca Externa  ", color: "", year: "2020" };
  const plan = planVehicleFill(ficha(), sujo);
  assert.equal(plan.patch.vehicleChassis, parseChassis(sujo.chassis), "mesma função da correção manual (impound.validators)");
  assert.equal(plan.patch.vehicleChassis, "9BWZZZ3778332011");
  assert.equal(plan.patch.vehicleRenavam, parseRenavam(sujo.renavam), "mesma função da correção manual");
  assert.equal(plan.patch.vehicleRenavam, "00123456789", "zeros à esquerda preservados, pontuação removida");
  assert.equal(plan.patch.vehicleBrand, "Marca Externa", "texto aparado");
  assert.equal("vehicleColor" in plan.patch, false, "string vazia do provedor não limpa a ficha: tratada como ausente");
  assert.equal(plan.patch.vehicleYear, 2020, "ano em texto é aceito como inteiro");
  // recusados pelo validador → ausentes, sem arrastar os outros campos nem lançar
  const recusado = planVehicleFill(ficha(), { chassis: "X".repeat(41), renavam: "abc", year: 1850, brand: "Marca Externa" });
  assert.deepEqual(recusado.patch, { vehicleBrand: "Marca Externa" });
  assert.deepEqual(recusado.fields, ["vehicleBrand"]);
});

test("[P3] veículo não identificado: descritivos entram, chassi e renavam não (A1.4)", () => {
  assert.deepEqual([...IDENTIFIER_FIELDS].sort(), ["vehicleChassis", "vehicleRenavam"]);
  const plan = planVehicleFill(ficha({ vehicleUnidentified: true }), PROVEIDOR_COMPLETO);
  assert.deepEqual(plan.patch, { vehicleBrand: "Marca Externa", vehicleModel: "Modelo Externo", vehicleColor: "Vermelho", vehicleYear: 2020 });
  assert.deepEqual(plan.fields, ["vehicleBrand", "vehicleColor", "vehicleModel", "vehicleYear"]);
  assert.equal("vehicleChassis" in plan.patch, false);
  assert.equal("vehicleRenavam" in plan.patch, false);
  // com a ficha identificada, os seis campos são candidatos (controle do P3)
  const identificado = planVehicleFill(ficha({ vehicleUnidentified: false }), PROVEIDOR_COMPLETO);
  assert.deepEqual(identificado.fields, [...VEHICLE_FILL_FIELDS].sort());
});

test("[P4] vehicle_result tem as chaves exatas; chave desconhecida ou de pessoa é descartada (A1.16)", () => {
  const result: Extract<VehicleRegistryVehicleResult, { status: "FOUND" }> = {
    status: "FOUND",
    vehicle: {
      ...PROVEIDOR_COMPLETO,
      plate: "ABC1D23",
      ownerName: "Pessoa Sintética da Base",
      ownerDocument: "00000000000",
      unitCost: "9.99",
      currency: "BRL",
      tenantId: "00000000-0000-4000-8000-000000000000",
    },
    restrictions: [{ code: "  RJ-1  ", detail: "privado" }, { code: "" }, { descricao: "sem code" }, { code: "SP-2" }],
    observedAt: "  2026-12-01T10:00:00Z  ",
  };
  const json = buildVehicleResultJson(result, ["vehicleBrand"]);
  assert.deepEqual(Object.keys(json).sort(), ["filledFields", "observedAt", "restrictions", "vehicle"]);
  assert.deepEqual(Object.keys(json.vehicle).sort(), ["brand", "chassis", "color", "model", "renavam", "year"]);
  assert.deepEqual(json.vehicle, { brand: "Marca Externa", model: "Modelo Externo", color: "Vermelho", year: 2020, chassis: "9BWZZZ3778332011", renavam: "12345678901" });
  assert.deepEqual(json.restrictions, [{ code: "RJ-1" }, { code: "SP-2" }], "código aparado; restrição sem código não é restrição; chave extra descartada");
  assert.equal(json.observedAt, "2026-12-01T10:00:00Z");
  assert.deepEqual(json.filledFields, ["vehicleBrand"]);
  const serializado = JSON.stringify(json);
  for (const vazamento of ["ownerName", "ownerDocument", "unitCost", "currency", "tenantId", "plate", "Pessoa Sintética", "00000000000", "privado", "detail"]) {
    assert.equal(serializado.includes(vazamento), false, `chave/valor indevido no vehicle_result: ${vazamento}`);
  }
  // limite de 50 restrições (§3.7)
  const muitas = pickRestrictions(Array.from({ length: 60 }, (_, index) => ({ code: `R${index}` })));
  assert.equal(muitas.length, VEHICLE_RESTRICTION_LIMIT);
  // leitura de volta tolerante: round-trip fiel e lixo vira "desconhecido", nunca valor inventado
  assert.deepEqual(readVehicleResultJson(json), json);
  assert.equal(readVehicleResultJson("texto"), null);
  assert.equal(readVehicleResultJson(null), null);
  assert.deepEqual(readVehicleResultJson({}), { vehicle: { brand: null, model: null, color: null, year: null, chassis: null, renavam: null }, restrictions: [], observedAt: null, filledFields: [] });
});
