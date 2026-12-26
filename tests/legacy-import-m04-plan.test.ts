import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compileLegacyM04ColumnPlan, legacyM04MoneyToCents } from "../src/modules/legacy-import/importers/m04.js";

const lines = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m04.csv", import.meta.url), "utf8").trimEnd().split(/\r?\n/).slice(1);
const rows = lines.map((line) => {
  const [itemId, , origin, description, , usage] = line.split(";");
  return { itemId: itemId!, origin: origin!, description: description!, usage: usage! };
});
test("M04 censo financeiro tem 191 colunas e 14 tabelas", () => {
  const plan = compileLegacyM04ColumnPlan(rows);
  assert.equal(plan.length, 191);
  assert.equal(new Set(plan.map((row) => row.table)).size, 14);
  assert.throws(() => compileLegacyM04ColumnPlan(rows.slice(1)), /count/);
});
test("M04 preserva centavos exatos e não inventa valor vazio", () => {
  assert.equal(legacyM04MoneyToCents("9007199254740993,21"), 900719925474099321n);
  assert.equal(legacyM04MoneyToCents(""), null);
  assert.throws(() => legacyM04MoneyToCents("1,234"));
});
