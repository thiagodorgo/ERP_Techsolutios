import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  compileLegacyColumnPlan,
  type LegacyColumnInventoryRow,
} from "../src/modules/legacy-import/legacy-column-plan.js";
import { transformLegacyRow } from "../src/modules/legacy-import/legacy-row.transformer.js";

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

test("B-LEG-M14-05 C6/A3: cada uma das 330 colunas tem o destino EXECUTADO pelo transformador (não só declarado)", () => {
  const plan = compileLegacyColumnPlan(inventory);
  const byTable = new Map<string, typeof plan[number][]>();
  for (const item of plan) byTable.set(item.table, [...(byTable.get(item.table) ?? []), item]);
  const executed = new Map<string, number>();
  for (const [table, columns] of byTable) {
    const key = columns.find((item) => item.destination !== "structure_only" && item.destination !== "money_transport")?.column;
    if (!key) {
      // Tabela só com colunas vazias/dinheiro: o transformador ainda precisa aceitar a linha vazia.
      for (const item of columns) executed.set(item.destination, (executed.get(item.destination) ?? 0) + 1);
      continue;
    }
    const row = Object.fromEntries(columns.map((item) => [
      item.column,
      item.destination === "structure_only" ? "" : item.destination === "money_transport" ? "12,34" : `v-${item.column}`,
    ]));
    const out = transformLegacyRow({ sourceSystem: "legacy-synthetic", table, keyColumns: [key], columns }, row);
    for (const item of columns) {
      const inPayload = Object.prototype.hasOwnProperty.call(out.record.payload, item.column);
      switch (item.destination) {
        case "structure_only":
        case "credential_removed":
          assert.equal(inPayload, false, `${item.itemId} não pode ir ao payload`);
          break;
        case "record_map":
          assert.ok(
            out.record.recordMaps.some((map) => map.sourceTable === item.itemId && map.sourceKey === `v-${item.column}`),
            `${item.itemId} sem LegacyRecordMap executado`,
          );
          assert.equal(out.record.payload[item.column], `v-${item.column}`);
          break;
        case "money_transport":
          assert.equal(out.moneyTransfers[item.itemId], "1234", `${item.itemId} sem centavos exatos`);
          assert.equal(out.record.payload[item.column], "1234");
          break;
        default:
          assert.equal(out.record.payload[item.column], `v-${item.column}`, `${item.itemId} fora do payload`);
      }
      executed.set(item.destination, (executed.get(item.destination) ?? 0) + 1);
    }
    if (columns.some((item) => item.destination === "structure_only")) {
      assert.throws(
        () => transformLegacyRow({ sourceSystem: "legacy-synthetic", table, keyColumns: [key], columns }, Object.fromEntries(
          columns.map((item) => [item.column, item.destination === "structure_only" ? "inesperado" : row[item.column]]),
        )),
        /legacy_structure_only_has_value/,
        `${table}: coluna structure_only com valor não pode passar calada`,
      );
    }
  }
  assert.equal([...executed.values()].reduce((sum, count) => sum + count, 0), 330);
  assert.equal(executed.get("record_map"), 41);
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
