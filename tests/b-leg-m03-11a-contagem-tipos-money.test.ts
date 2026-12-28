import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { diagnoseM03JsonMoneyNumbers } from "../src/modules/legacy-import/importers/m03.import.js";

test("M03 rehearsal counts JSON money numbers by table and column without exposing rows", () => {
  const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m03.csv", import.meta.url), "utf8")
    .trim().split(/\r?\n/).slice(1).map((line) => {
      const [table, column, description, usage] = line.split(";");
      return { itemId: table + "." + column, description, usage };
    });
  const rows = {
    itens_planilha_setor: [
      { its_id: "synthetic-item-1", its_valor_novo: 987.65, its_valor: 0, its_item: 40123 },
      { its_id: "synthetic-item-2", its_valor_novo: "987.65", its_valor: -12.34 },
      { its_id: "synthetic-item-3", its_valor_novo: "", its_valor: null },
    ],
    conta_corrente: [
      { cc_id: "synthetic-account-1", cc_saldo: JSON.parse("9007199254740993") as number },
      { cc_id: "synthetic-account-2", cc_saldo: "9007199254740993" },
    ],
  };
  const original = structuredClone(rows);
  const expected = {
    blocksExtractionAcceptance: true,
    counts: [
      { table: "conta_corrente", column: "cc_saldo", count: 1 },
      { table: "itens_planilha_setor", column: "its_valor", count: 2 },
      { table: "itens_planilha_setor", column: "its_valor_novo", count: 1 },
    ],
  };

  assert.deepEqual(diagnoseM03JsonMoneyNumbers({ inventory, rows }), expected);
  assert.deepEqual(diagnoseM03JsonMoneyNumbers({
    inventory: [...inventory].reverse(),
    rows: {
      conta_corrente: [...rows.conta_corrente].reverse(),
      itens_planilha_setor: [...rows.itens_planilha_setor].reverse(),
    },
  }), expected);
  assert.deepEqual(rows, original);

  assert.deepEqual(diagnoseM03JsonMoneyNumbers({
    inventory,
    rows: {
      conta_corrente: [{ cc_id: 50123, cc_saldo: "9007199254740993" }],
      itens_planilha_setor: [{ its_id: "synthetic-item-4", its_valor: "0", its_valor_novo: null, its_item: 40123 }],
    },
  }), { blocksExtractionAcceptance: false, counts: [] });
});
