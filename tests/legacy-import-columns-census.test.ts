import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  compileLegacyColumnPlan,
  type LegacyColumnInventoryRow,
} from "../src/modules/legacy-import/legacy-column-plan.js";

const inventory = readInventory();

test("B-LEG-M14-05 C6: as 330 colunas têm destino executado ou justificativa explícita", () => {
  const plan = compileLegacyColumnPlan(inventory);
  assert.equal(plan.length, 330);
  assert.equal(new Set(plan.map((item) => item.table)).size, 27);
  assert.equal(plan.filter((item) => item.destination === "structure_only").length, 59);
  assert.equal(plan.filter((item) => item.description === "correspondencia → LegacyRecordMap").length, 44);
  assert.equal(plan.filter((item) => item.destination === "record_map").length, 41);
  assert.equal(plan.filter((item) => item.destination === "money_transport").length, 3);
  assert.equal(plan.filter((item) => item.destination === "work_transport").length, 2);
  assert.equal(plan.filter((item) => item.destination === "historical_attachment").length, 0);
  assert.equal(plan.filter((item) => item.destination === "credential_removed").length, 2);
  assert.equal(plan.filter((item) => item.description === "sem_destino → (sem destino)").length, 7);
  assert.equal(plan.filter((item) => item.destination === "historical_fallback").length, 0);
  assert.equal(plan.every((item) => item.destination.length > 0), true);
});

test("B-LEG-M14-05 C6 mutação: retirar uma coluna deixa o censo vermelho", () => {
  assert.throws(() => compileLegacyColumnPlan(inventory.slice(1)), /legacy_column_count:329/);
});

function readInventory(): readonly LegacyColumnInventoryRow[] {
  const lines = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m14.csv", import.meta.url), "utf8")
    .replaceAll("\r\n", "\n")
    .trimEnd()
    .split("\n");
  assert.equal(lines.shift(), "item_id;tipo;origem;descricao;status_erp;em_uso;modulo");
  return lines.map((line) => {
    const columns = line.split(";");
    return { itemId: columns[0]!, description: columns[3]!, usage: columns[5]! };
  });
}
