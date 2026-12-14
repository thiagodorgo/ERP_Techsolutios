import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  LEGACY_ARCHIVE_PAYLOAD_SCHEMAS,
  assertLegacyArchiveProjection,
} from "../src/modules/legacy-archive/legacy-archive.types.js";
import { transformLegacyRow } from "../src/modules/legacy-import/legacy-row.transformer.js";
import {
  compileLegacyM08ArchivePlan,
  LEGACY_M08_ARCHIVED_TABLES,
  LEGACY_M08_KEY_COLUMNS,
  type LegacyM08Table,
} from "../src/modules/legacy-import/importers/m08.js";

const SOURCE_SYSTEM = "patio_legacy";

function csvColumns(table: string): string[] {
  return readFileSync(new URL("../docs/migracao-legado/esquema-esperado.csv", import.meta.url), "utf8")
    .trimEnd().split(/\r?\n/).slice(1)
    .map((line) => line.split(";"))
    .filter(([t]) => t === table)
    .map(([, column]) => column!);
}

const STRUCTURE_ONLY = new Set<string>(["veiculos_emails", "veiculos_enderecos", "veiculos_fones", "veiculos_pessoas"]);
const FOTO_NAMES = Array.from({ length: 11 }, (_, index) => `ve_nome_foto_adicional${index + 1}`);

function syntheticRow(table: LegacyM08Table, columns: readonly string[]): Record<string, unknown> {
  const key = LEGACY_M08_KEY_COLUMNS[table];
  const row: Record<string, unknown> = {};
  for (const column of columns) {
    if (column === key) row[column] = "1";
    else if (FOTO_NAMES.includes(column)) row[column] = "";
    else if (column === "ve_qnt_foto_reparo") row[column] = "7";
    else if (column === "ve_qnt_foto_docto") row[column] = "3";
    else row[column] = `sintetico-${column}`;
  }
  return row;
}

test("T-F2-ARQ-COMPLETO acervo inteiro das 14 tabelas na ordem do CSV com payload completo", () => {
  for (const table of LEGACY_M08_ARCHIVED_TABLES) {
    const columns = csvColumns(table);
    const plan = compileLegacyM08ArchivePlan(table);
    assert.deepEqual(plan.map((item) => item.column), columns, `ordem CSV ${table}`);
    const schema = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table];

    if (STRUCTURE_ONLY.has(table)) {
      // Quatro tabelas apenas estruturais: todo o destino é structure_only, sem payload.
      assert.ok(plan.every((item) => item.destination === "structure_only"), table);
      assert.equal(schema.payloadFields.length, 0, table);
      const emptyRow = Object.fromEntries(columns.map((column) => [column, ""]));
      assert.throws(
        () => transformLegacyRow({ sourceSystem: SOURCE_SYSTEM, table, keyColumns: [LEGACY_M08_KEY_COLUMNS[table]], columns: plan }, emptyRow),
        /legacy_source_key_missing/,
        `linha toda vazia ${table}`,
      );
      continue;
    }

    const row = syntheticRow(table, columns);
    const { record } = transformLegacyRow(
      { sourceSystem: SOURCE_SYSTEM, table, keyColumns: [LEGACY_M08_KEY_COLUMNS[table]], columns: plan },
      row,
    );
    // Validação final do acervo (hoje vermelha em veiculos: field_not_allowed nas 13 mídias).
    assertLegacyArchiveProjection(table, record.payload);
    assert.deepEqual(Object.keys(record.payload).sort(), [...schema.payloadFields].sort(), `payload ${table}`);
    assert.equal(record.payloadSchemaVersion, table === "veiculos" ? "veiculos@2" : `${table}@1`, table);
    assert.deepEqual(record.attachments, [], `sem anexo físico ${table}`);
    assert.equal(record.recordMaps.length, 0, `acervo sem record_map ${table}`);

    if (table === "veiculos") {
      assert.equal(Object.keys(record.payload).length, 150);
      for (const name of FOTO_NAMES) assert.equal(record.payload[name], "", `nome vazio preservado ${name}`);
      assert.equal(record.payload.ve_qnt_foto_reparo, 7);
      assert.equal(typeof record.payload.ve_qnt_foto_reparo, "number");
      assert.equal(record.payload.ve_qnt_foto_docto, 3);
      assert.equal(typeof record.payload.ve_qnt_foto_docto, "number");
    }
  }
});

test("T-F2-ANEXO treze valores originais ficam no acervo sem vazamento (puro)", () => {
  const columns = csvColumns("veiculos");
  const plan = compileLegacyM08ArchivePlan("veiculos");
  const row = syntheticRow("veiculos", columns);
  const { record } = transformLegacyRow(
    { sourceSystem: SOURCE_SYSTEM, table: "veiculos", keyColumns: ["ve_id"], columns: plan },
    row,
  );
  assertLegacyArchiveProjection("veiculos", record.payload);
  for (const name of FOTO_NAMES) assert.equal(record.payload[name], "");
  assert.equal(record.payload.ve_qnt_foto_reparo, 7);
  assert.equal(record.payload.ve_qnt_foto_docto, 3);
  assert.deepEqual(record.attachments, []);
  // Nome inseguro (caminho) falha fechado, sem eco do valor.
  assert.throws(
    () => assertLegacyArchiveProjection("veiculos", { ve_nome_foto_adicional1: "../segredo.jpg" }),
    /invalid_legacy_archive_projection/,
  );
});
