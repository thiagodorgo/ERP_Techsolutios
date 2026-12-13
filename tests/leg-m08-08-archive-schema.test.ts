import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  LEGACY_ARCHIVE_PAYLOAD_SCHEMAS,
  assertLegacyArchiveProjection,
  payloadSchemaVersion,
} from "../src/modules/legacy-archive/legacy-archive.types.js";
import {
  LEGACY_M08_ARCHIVED_TABLES,
  LEGACY_M08_KEY_COLUMNS,
  LEGACY_M08_PROJECT_ONLY_TABLES,
  LEGACY_M08_TABLES,
  compileLegacyM08ArchivePlan,
  compileLegacyM08ColumnPlan,
} from "../src/modules/legacy-import/importers/m08.js";
import { transformLegacyRow } from "../src/modules/legacy-import/legacy-row.transformer.js";

function expectedRows(): { table: string; column: string; module: string }[] {
  return readFileSync(new URL("../docs/migracao-legado/esquema-esperado.csv", import.meta.url), "utf8")
    .trimEnd().split(/\r?\n/).slice(1).map((line) => {
      const [table, column, module] = line.split(";");
      return { table: table!, column: column!, module: module! };
    });
}

function inventoryRows() {
  const lines = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m08.csv", import.meta.url), "utf8")
    .trimEnd().split(/\r?\n/);
  assert.equal(lines.shift(), "item_id;tipo;origem;descricao;status_erp;em_uso;modulo");
  return lines.map((line) => {
    const fields = line.split(";");
    assert.equal(fields.length, 7);
    assert.equal(fields[1], "COL");
    assert.equal(fields[6], "M08");
    return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
  });
}

test("T-A1 compiler exige 184 itens, unicidade e contagem por tabela", () => {
  const rows = inventoryRows();
  assert.equal(compileLegacyM08ColumnPlan(rows).length, 184);
  assert.throws(() => compileLegacyM08ColumnPlan(rows.slice(1)), /legacy_m08_column_count:183/);
  assert.throws(() => compileLegacyM08ColumnPlan([...rows, rows[0]!]), /legacy_m08_column_count:185/);
  assert.throws(() => compileLegacyM08ColumnPlan([...rows.slice(0, -1), rows[0]!]), /legacy_m08_column_duplicate/);
  assert.throws(() => compileLegacyM08ColumnPlan([...rows.slice(0, -1), { ...rows[0]!, itemId: "inexistente.campo" }]), /legacy_m08_table_unknown/);
  const replaced = [...rows];
  replaced[0] = { ...replaced[0]!, itemId: "veiculos.nova_coluna" };
  assert.throws(() => compileLegacyM08ColumnPlan(replaced), /legacy_m08_table_column_count/);
});

test("T-A2 inventário M08 coincide com o esquema canônico em 19 tabelas", () => {
  const expected = expectedRows().filter((row) => row.module === "M08");
  assert.equal(expected.length, 184);
  const actual = inventoryRows();
  assert.deepEqual(actual.map((row) => row.itemId).sort(), expected.map((row) => `${row.table}.${row.column}`).sort());
  const counts = new Map<string, number>();
  for (const row of expected) counts.set(row.table, (counts.get(row.table) ?? 0) + 1);
  assert.deepEqual([...counts.values()].sort((a, b) => b - a), [43, 34, 22, 14, 11, 11, 10, 10, 11, 4, 4, 2, 2, 1, 1, 1, 1, 1, 1].sort((a, b) => b - a));
  assert.deepEqual([...LEGACY_M08_TABLES].sort(), [...counts.keys()].sort());
  assert.equal(new Set([...LEGACY_M08_ARCHIVED_TABLES, ...LEGACY_M08_PROJECT_ONLY_TABLES]).size, 19);
  for (const table of LEGACY_M08_TABLES) assert.ok(expectedRows().some((row) => row.table === table && row.column === LEGACY_M08_KEY_COLUMNS[table]));
  assert.equal(compileLegacyM08ColumnPlan(actual).filter((item) => item.destination === "structure_only").length, 41);
});

test("T-A3 as 14 tabelas do acervo cobrem cada coluna exatamente uma vez", () => {
  assert.equal(LEGACY_M08_ARCHIVED_TABLES.length, 14);
  for (const table of LEGACY_M08_ARCHIVED_TABLES) {
    const schema = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table];
    const expected = expectedRows().filter((row) => row.table === table).map((row) => row.column).sort();
    const classified = [...schema.payloadFields, ...schema.attachmentFields, ...schema.redactedFields, ...schema.structureFields].sort();
    assert.deepEqual(classified, expected, table);
    assert.equal(new Set(classified).size, classified.length, table);
  }
});

test("T-A4 nove credenciais redigidas e treze metadados de veiculo no payload", () => {
  const secretFields = ["pa_url_cameras", "pa_s2p_token", "pa_s2p_secretkey", "pa_s2p_tokensandbox", "pa_s2p_secretkeysandbox", "pp_token", "pp_secretkey", "pp_tokensandbox", "pp_secretkeysandbox"];
  const mediaFields = ["ve_qnt_foto_reparo", "ve_qnt_foto_docto", ...Array.from({ length: 11 }, (_, index) => `ve_nome_foto_adicional${index + 1}`)];
  const schemas = LEGACY_M08_ARCHIVED_TABLES.map((table) => LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table]);
  assert.deepEqual(schemas.flatMap((schema) => [...schema.redactedFields]).sort(), secretFields.sort());
  assert.deepEqual(schemas.flatMap((schema) => [...schema.attachmentFields]).sort(), []);
  assert.deepEqual(LEGACY_ARCHIVE_PAYLOAD_SCHEMAS.veiculos.payloadFields.filter((field) => mediaFields.includes(field)).sort(), mediaFields.sort());
  assert.ok(!LEGACY_ARCHIVE_PAYLOAD_SCHEMAS.patios.payloadFields.includes("pa_url_cameras"));
  for (const field of secretFields) {
    const table = field.startsWith("pa_") ? "patios" : "plataforma_pessoa";
    assert.throws(() => assertLegacyArchiveProjection(table, { [field]: "synthetic-secret" }), /field_not_allowed/);
  }
  for (const field of mediaFields) assert.throws(() => assertLegacyArchiveProjection("veiculos", { [field]: "../synthetic-path" }), /invalid_legacy_archive_projection/);
});

test("T-A5 versão de esquema e quatro tabelas apenas estruturais", () => {
  const empty = new Set(["veiculos_pessoas", "veiculos_enderecos", "veiculos_emails", "veiculos_fones"]);
  for (const table of LEGACY_M08_ARCHIVED_TABLES) {
    const schema = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table];
    const expectedVersion = table === "veiculos" ? "veiculos@2" : `${table}@1`;
    assert.equal(schema.version, expectedVersion);
    assert.equal(payloadSchemaVersion(table), expectedVersion);
    assert.equal(schema.structureOnly, empty.has(table));
    if (empty.has(table)) assert.equal(schema.payloadFields.length, 0);
    assert.match(schema.version, /^[a-z0-9_]+@[1-9][0-9]*$/);
  }
});

test("T-F2-ARQ-COMPLETO plano de arquivo cobre 437 colunas na ordem do CSV", () => {
  const expected = expectedRows();
  let total = 0;
  for (const table of LEGACY_M08_ARCHIVED_TABLES) {
    const columns = expected.filter((row) => row.table === table).map((row) => row.column);
    const actual = compileLegacyM08ArchivePlan(table);
    assert.deepEqual(actual.map((item) => item.column), columns, table);
    assert.equal(new Set(actual.map((item) => item.column)).size, columns.length, table);
    total += actual.length;
  }
  assert.equal(total, 437);
  assert.equal(compileLegacyM08ArchivePlan("veiculos").length, 150);
  assert.equal(compileLegacyM08ColumnPlan(inventoryRows()).filter((item) => item.table === "veiculos").length, 43);

  const structural = new Set(["veiculos_emails", "veiculos_enderecos", "veiculos_fones", "veiculos_pessoas"]);
  for (const table of LEGACY_M08_ARCHIVED_TABLES) {
    const plan = compileLegacyM08ArchivePlan(table);
    const row: Record<string, unknown> = Object.fromEntries(plan.map((item) => [item.column, ""]));
    if (structural.has(table)) {
      assert.ok(plan.every((item) => item.destination === "structure_only"));
      assert.throws(() => transformLegacyRow({ sourceSystem: "synthetic", table, keyColumns: [LEGACY_M08_KEY_COLUMNS[table]], columns: plan }, row),
        new RegExp(`legacy_source_key_missing:${LEGACY_M08_KEY_COLUMNS[table]}`));
      row[LEGACY_M08_KEY_COLUMNS[table]] = "synthetic";
      assert.throws(() => transformLegacyRow({ sourceSystem: "synthetic", table, keyColumns: [LEGACY_M08_KEY_COLUMNS[table]], columns: plan }, row),
        /legacy_structure_only_has_value/);
      continue;
    }
    row[LEGACY_M08_KEY_COLUMNS[table]] = "synthetic";
    if (table === "veiculos") {
      row.ve_qnt_foto_reparo = "7";
      row.ve_qnt_foto_docto = "3";
    }
    const { record } = transformLegacyRow({ sourceSystem: "synthetic", table, keyColumns: [LEGACY_M08_KEY_COLUMNS[table]], columns: plan }, row);
    assert.deepEqual(Object.keys(record.payload).sort(), [...LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table].payloadFields].sort());
    assertLegacyArchiveProjection(table, record.payload);
    const canonical = JSON.stringify(Object.fromEntries(Object.entries(record.payload).sort(([a], [b]) => a.localeCompare(b))));
    assert.equal(record.integritySha256, createHash("sha256").update(canonical).digest("hex"));
    if (table === "veiculos") {
      assert.equal(record.payload.ve_qnt_foto_reparo, 7);
      assert.equal(record.payload.ve_qnt_foto_docto, 3);
      assert.equal(record.payload.ve_nome_foto_adicional1, "");
      assert.equal(record.attachments.length, 0);
    }
  }
});
