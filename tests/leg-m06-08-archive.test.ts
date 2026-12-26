import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { archiveLegacyM06 } from "../src/modules/legacy-import/importers/m06.import.js";
import type { LegacyHistoricalRecordInput } from "../src/modules/legacy-import/legacy-import.types.js";
import type { LegacyImportIssueDraft } from "../src/modules/legacy-import/legacy-import-issues.types.js";

const inventory = readFileSync("docs/migracao-legado/esquema-esperado.csv", "utf8").split(/\r?\n/).map(line => line.split(";"))
  .filter(([t, , m]) => m === "M06" && ["leilao_nome", "leilao_classificacao", "leilao_veiculos", "classificacao_veiculos"].includes(t!))
  .map(([t, c]) => ({ itemId: `${t}.${c}`, description: "", usage: "" }));

test("M06 preserva linha com data impossível e envia à espera", async () => {
  const records: LegacyHistoricalRecordInput[] = [];
  const issues: LegacyImportIssueDraft[] = [];
  const row = Object.fromEntries(inventory.filter(x => x.itemId.startsWith("leilao_nome.")).map(x => [x.itemId.split(".")[1]!, null]));
  Object.assign(row, { le_id: "1", le_empresa: "sem-mapa", le_data: "2026-02-30" });
  await archiveLegacyM06({ sourceSystem: "synthetic", importBatchId: "batch", inventory, rows: { leilao_nome: [row] } }, {
    archive: async record => { records.push(record); return true; }, hold: async issue => { issues.push(issue); }, hasMap: async () => false,
  });
  assert.equal(records.length, 1);
  assert.equal(records[0]!.payload.le_data, "2026-02-30");
  assert.ok(records[0]!.recordMaps.some(map => map.sourceTable === "leilao_nome" && map.sourceKey === "1"));
  assert.ok(issues.some(issue => issue.issueCode === "AUC_EVENT_SEM_DATA"));
  assert.ok(issues.some(issue => issue.issueCode === "AUC_EVENT_SEM_ORGANIZACAO"));
});


test("M06 repete sem criar outro histórico e não descarta lotes sem correspondência", async () => {
  const stored = new Map<string, LegacyHistoricalRecordInput>();
  const pending = new Map<string, LegacyImportIssueDraft>();
  const target = {
    archive: async (record: LegacyHistoricalRecordInput) => {
      const key = `${record.sourceTable}:${record.sourceKey}`;
      const created = !stored.has(key);
      stored.set(key, record);
      return created;
    },
    hold: async (issue: LegacyImportIssueDraft) => { pending.set(`${issue.sourceTable}:${issue.sourceKeyRef}:${issue.issueCode}`, issue); },
    hasMap: async () => false,
  };
  const row = Object.fromEntries(inventory.filter(x => x.itemId.startsWith("leilao_veiculos.")).map(x => [x.itemId.split(".")[1]!, null]));
  Object.assign(row, { lv_id: "6", lv_id_leilao: "404", lv_id_veic: "999" });
  const input = { sourceSystem: "synthetic", importBatchId: "batch", inventory, rows: { leilao_veiculos: [row] } };
  assert.equal((await archiveLegacyM06(input, target)).archived, 1);
  assert.equal((await archiveLegacyM06(input, target)).archived, 0);
  assert.equal(stored.size, 1);
  assert.ok([...pending.values()].some(item => item.issueCode === "AUC_LOTE_SEM_EVENTO"));
  assert.ok([...pending.values()].some(item => item.issueCode === "AUC_LOTE_SEM_PROCESSO"));
});

test("M06 fotografa itens por veículo e envia item órfão à espera", async () => {
  const records: LegacyHistoricalRecordInput[] = [];
  const issues: LegacyImportIssueDraft[] = [];
  const lot = Object.fromEntries(inventory.filter(x => x.itemId.startsWith("leilao_veiculos.")).map(x => [x.itemId.split(".")[1]!, null]));
  Object.assign(lot, { lv_id: "6", lv_id_leilao: "1", lv_id_veic: "42" });
  await archiveLegacyM06({ sourceSystem: "synthetic", importBatchId: "batch", inventory,
    rows: { leilao_veiculos: [lot] }, vehicleItems: [{ vei_id: "10", vei_id_veic: "42", vei_travado: "2020-01-02" }, { vei_id: "11", vei_id_veic: "99", vei_travado: "sim" }] }, {
    archive: async record => { records.push(record); return true; }, hold: async issue => { issues.push(issue); }, hasMap: async () => true,
  });
  assert.equal(records.length, 1);
  assert.deepEqual(records[0]!.payload.veiculos_itens, [{ vei_id: "10", vei_travado: "2020-01-02" }]);
  assert.ok(issues.some(issue => issue.sourceTable === "veiculos_itens" && issue.issueCode === "AUC_LOTE_SEM_PROCESSO"));
});
