import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
const registry = JSON.parse(readFileSync(new URL("../config/requisitos-de-criacao.json", import.meta.url), "utf8"));
test("registro de criação declara os campos efetivos de FAQ, feriado e tipo de veículo", () => {
  assert.deepEqual(registry.cadastros.faqItem.exige, ["topic", "subject", "answer"]);
  assert.deepEqual(registry.cadastros.holidayDate.exige, ["name", "month", "day"]);
  assert.deepEqual(registry.cadastros.vehicleType.exige, ["name", "category"]);
});
