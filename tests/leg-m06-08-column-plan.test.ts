import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compileLegacyM06ColumnPlan } from "../src/modules/legacy-import/importers/m06.js";

const rows = readFileSync("docs/migracao-legado/esquema-esperado.csv", "utf8").split(/\r?\n/).map(line => line.split(";"))
  .filter(([table, , module]) => module === "M06" && ["leilao_nome", "leilao_classificacao", "leilao_veiculos", "classificacao_veiculos"].includes(table!))
  .map(([table, column]) => ({ itemId: `${table}.${column}`, description: "", usage: "" }));

test("M06 preserva as 24 colunas e rejeita coluna estranha", () => {
  const plan = compileLegacyM06ColumnPlan(rows);
  assert.equal(plan.length, 24);
  assert.throws(() => compileLegacyM06ColumnPlan([...rows.slice(0, -1), { itemId: "classificacao_veiculos.intrusa", description: "", usage: "" }]));
  assert.throws(() => compileLegacyM06ColumnPlan([...rows, { itemId: "leilao_nome.extra", description: "", usage: "" }]));
});
