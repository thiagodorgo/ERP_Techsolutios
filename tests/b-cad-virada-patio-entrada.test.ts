import assert from "node:assert/strict";
import test from "node:test";

import { parseLegacyImportRunInput } from "../src/modules/legacy-import/legacy-import-run-input.js";
import {
  projectLegacyImportYardInput,
  type LegacyImportYardSnapshot,
} from "../src/modules/legacy-import/legacy-import-yard-input.js";

const yard7 = Object.freeze({ pa_id: "007" });
const yard8 = Object.freeze({ pa_id: 8 });
const item7 = Object.freeze({ vei_id: 31, vei_id_veic: "0101" });
const item8 = Object.freeze({ vei_id: 32, vei_id_veic: 202 });
const snapshot = Object.freeze({
  sourceSnapshot: "snapshot-aprovado",
  extractorVersion: "extrator-1",
  transformerVersion: "transformador-1",
  dictionaryVersion: "dicionario-1",
  scope: "organization",
  manifest: Object.freeze({ patios: 2, veiculos: 2, veiculos_itens: 2, contas: 1 }),
  tables: Object.freeze([
    { name: "patios", keyColumns: ["pa_id"], rows: Object.freeze([yard7, yard8]) },
    { name: "veiculos", keyColumns: ["ve_id"], rows: Object.freeze([
      { ve_id: 101, ve_patio: 7 }, { ve_id: 202, ve_patio: 8 },
    ]) },
    { name: "veiculos_itens", keyColumns: ["vei_id"], rows: Object.freeze([item7, item8]) },
    { name: "contas", keyColumns: ["con_id"], rows: Object.freeze([{ con_id: 1 }]) },
  ]),
} satisfies LegacyImportYardSnapshot);

test("T-15: projeta só as tabelas pedidas, com referência de veículo do snapshot", () => {
  const run = projectLegacyImportYardInput(snapshot, parseLegacyImportRunInput({
    targetYardLegacyId: " 007 ", dryRun: false, tables: ["veiculos_itens"],
  }));
  const preview = projectLegacyImportYardInput(snapshot, parseLegacyImportRunInput({
    targetYardLegacyId: 8, dryRun: true, tables: ["veiculos_itens"],
  }));

  assert.deepEqual(run.tables, [{ name: "veiculos_itens", keyColumns: ["vei_id"], rows: [item7] }]);
  assert.deepEqual(preview.tables, [{ name: "veiculos_itens", keyColumns: ["vei_id"], rows: [item8] }]);
  assert.strictEqual(run.tables[0].rows[0], item7);
  assert.equal(run.targetYardLegacyId, "7");
  assert.equal(preview.targetYardLegacyId, "8");
  assert.equal(run.dryRun, false);
  assert.equal(preview.dryRun, true);
  assert.strictEqual(run.snapshot, snapshot);
  assert.strictEqual(preview.snapshot, snapshot);
  assert.deepEqual(snapshot.manifest, { patios: 2, veiculos: 2, veiculos_itens: 2, contas: 1 });
  assert.deepEqual(snapshot.tables[2].rows, [item7, item8]);
});

test("T-15: sem lista, projeta as tabelas com vínculo de pátio", () => {
  const projection = projectLegacyImportYardInput(snapshot, parseLegacyImportRunInput({
    targetYardLegacyId: 7, dryRun: true,
  }));
  assert.deepEqual(projection.tables.map((table) => table.name), ["patios", "veiculos", "veiculos_itens"]);
  assert.deepEqual(projection.tables[0].rows, [yard7]);
});

test("T-15: confere manifesto original, inclusive tabela excluída que não é referência", () => {
  const input = parseLegacyImportRunInput({ targetYardLegacyId: 7, dryRun: false, tables: ["veiculos_itens"] });
  for (const [manifest, message] of [
    [{ ...snapshot.manifest, contas: 2 }, "legacy_table_count:contas:1:2"],
    [{ ...snapshot.manifest, veiculos_itens: 1 }, "legacy_table_count:veiculos_itens:2:1"],
    [{ ...snapshot.manifest, contas: -1 }, "legacy_manifest_rows_invalid:contas"],
    [{ patios: 2, veiculos: 2, veiculos_itens: 2, extra: 0 }, "legacy_manifest_counts:missing=contas:extra=extra"],
  ] as const) {
    assert.throws(() => projectLegacyImportYardInput({ ...snapshot, manifest }, input), { message });
  }
});

test("T-15: rejeita um snapshot com tabela repetida, mesmo se ela não foi pedida", () => {
  const duplicate = { ...snapshot, tables: [...snapshot.tables, snapshot.tables[3]] };
  const input = parseLegacyImportRunInput({ targetYardLegacyId: 7, dryRun: false, tables: ["patios"] });
  assert.throws(() => projectLegacyImportYardInput(duplicate, input), {
    message: "legacy_manifest_table_duplicate:contas",
  });
});

test("T-15: recusa nomes sem vínculo ou fora do snapshot", () => {
  for (const [name, message] of [
    ["contas", "legacy_import_yard_table_unsupported:contas"],
    ["ausente", "legacy_import_yard_table_not_found:ausente"],
  ]) {
    const input = parseLegacyImportRunInput({ targetYardLegacyId: 7, dryRun: true, tables: [name] });
    assert.throws(() => projectLegacyImportYardInput(snapshot, input), { message });
  }
});

test("T-15: exige que o pátio alvo exista, mesmo que patios fique fora do recorte", () => {
  const input = parseLegacyImportRunInput({ targetYardLegacyId: 9, dryRun: false, tables: ["veiculos_itens"] });
  assert.throws(() => projectLegacyImportYardInput(snapshot, input), { message: "legacy_import_yard_target_not_found" });
});

test("T-15: recusa string de dryRun ao preparar o DTO da projeção", () => {
  assert.throws(() => projectLegacyImportYardInput(snapshot, parseLegacyImportRunInput({
    targetYardLegacyId: 7, dryRun: "false", tables: ["patios"],
  })), { reason: "legacy_import_dry_run_invalid" });
});
