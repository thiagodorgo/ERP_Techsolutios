import assert from "node:assert/strict";
import test from "node:test";
import { normalizeUnitText } from "../src/modules/authority/authority-unit-text.js";

test("CRED-LINK normaliza espaço, caixa e Unicode sem remover acentos", () => {
  assert.equal(normalizeUnitText("  UNIDADE   SUL  "), "unidade sul");
  assert.equal(normalizeUnitText("COMISSA\u0303O"), normalizeUnitText("Comissão"));
  assert.notEqual(normalizeUnitText("Órgão"), normalizeUnitText("Orgao"));
});
