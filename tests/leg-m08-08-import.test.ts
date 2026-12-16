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
  LEGACY_M08_TABLES,
  type LegacyM08Table,
} from "../src/modules/legacy-import/importers/m08.js";
import {
  applyLegacyM08People,
  type M08ProjectionTarget,
  type M08ProjectionTargetTx,
} from "../src/modules/legacy-import/importers/m08.import.js";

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

function inventoryRows() {
  return readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m08.csv", import.meta.url), "utf8")
    .trimEnd().split(/\r?\n/).slice(1).map((line) => {
      const fields = line.split(";");
      return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
    });
}

function recordingTarget(actions: string[]): M08ProjectionTarget {
  let sequence = 0;
  const tx: M08ProjectionTargetTx = {
    async resolveMap() { return null; },
    async putMap(input) { actions.push(`map:${input.targetModel}`); },
    async archive() { actions.push("archive"); },
    async hold() { actions.push("hold"); },
    async resolveProcessId() { return "process"; },
    async ensureParty() { sequence += 1; actions.push("party"); return { id: `party-${sequence}`, created: true }; },
    async ensurePartyDocument() { actions.push("document"); return { id: "document", created: true }; },
    async ensurePartyContact() { actions.push("contact"); return { id: "contact", created: true }; },
    async ensurePartyKind() { actions.push("kind"); return { id: "kind", created: true }; },
    async ensureProcessPartyRole() { actions.push("role"); return { id: "role", created: true }; },
    async checkpoint() { actions.push("checkpoint"); },
  };
  return {
    async resolveBranchId(id) { return id; },
    async resolveYardId() { return "yard"; },
    async resolveAuthorityUnitId() { return "authority"; },
    async runTable(table, _context, work) { actions.push(`begin:${table}`); const value = await work(tx); actions.push(`commit:${table}`); return value; },
  };
}

test("T-I1 dezenove tabelas geram contagens fixas", async () => {
  const actions: string[] = [];
  const rows = Object.fromEntries(
    LEGACY_M08_TABLES.map((table) => {
      const row = syntheticRow(table, csvColumns(table));
      for (const organizationColumn of ["at_empresa", "au_empresa", "mt_empresa", "pa_empresa", "pe_empresa", "ve_empresa", "vea_empresa", "va_empresa", "vd_empresa"]) {
        if (organizationColumn in row) row[organizationColumn] = "EMP1";
      }
      return [table, [row]];
    }),
  ) as Partial<Record<LegacyM08Table, readonly Record<string, unknown>[]>>;
  Object.assign(rows.veiculos_documentos![0], {
    vd_id: "15",
    vd_empresa: "EMP1",
    vd_data: "2024-03-10",
    vd_tipo_documento: "Liberacao",
    vd_lib_nome: "Pessoa Destinataria Sintetica",
    vd_lib_cpfcnpj: "52998224725",
  });

  const result = await applyLegacyM08People({
    sourceSystem: SOURCE_SYSTEM,
    importBatchId: "batch-t-i1",
    inventory: inventoryRows(),
    sourceOrganizationMap: { EMP1: "branch-1" },
    rows,
    target: recordingTarget(actions),
  });

  assert.deepEqual(
    {
      rowsRead: result.rowsRead,
      archived: result.archived,
      structureOnly: result.structureOnly,
      partiesCreated: result.partiesCreated,
      partiesReused: result.partiesReused,
      documents: result.documents,
      contacts: result.contacts,
      kinds: result.kinds,
      roles: result.roles,
      bankAccountHolds: result.bankAccountHolds,
      autoMerges: result.autoMerges,
    },
    {
      rowsRead: 19,
      archived: 10,
      structureOnly: 4,
      partiesCreated: 12,
      partiesReused: 0,
      documents: 1,
      contacts: 8,
      kinds: 0,
      roles: 7,
      bankAccountHolds: 1,
      autoMerges: 0,
    },
  );
  assert.equal(actions.filter((action) => action === "checkpoint").length, 19);
  assert.ok(actions.includes("role"), "RECIPIENT deve ser projetado no processo");
});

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

test("T-I3 acervo vem antes da espera", async () => {
  const actions: string[] = [];
  const columns = csvColumns("veiculos");
  const row = syntheticRow("veiculos", columns);
  Object.assign(row, {
    ve_id: "1", ve_empresa: "EMP1", ve_data_entrada: "2024-03-10",
    ve_prop_nome: "Pessoa Sintética", ve_prop_cpfcnpj: "00000000000",
  });
  await applyLegacyM08People({
    sourceSystem: SOURCE_SYSTEM, importBatchId: "batch", inventory: inventoryRows(),
    sourceOrganizationMap: { EMP1: "branch-1" }, rows: { veiculos: [row] }, target: recordingTarget(actions),
  });
  assert.ok(actions.indexOf("archive") >= 0);
  assert.ok(actions.indexOf("hold") > actions.indexOf("archive"), actions.join(","));
  assert.ok(actions.indexOf("checkpoint") > actions.indexOf("hold"), actions.join(","));
});

test("T-I5 homonimos sem documento seguem separados", async () => {
  const actions: string[] = [];
  const columns = csvColumns("veiculos");
  const first = syntheticRow("veiculos", columns);
  const second = syntheticRow("veiculos", columns);
  const onlyOwner = { ve_pagador_nome: "", ve_condutor_nome: "", ve_tem_procurador: "N", ve_proc_nome: "" };
  Object.assign(first, onlyOwner, { ve_id: "1", ve_empresa: "EMP1", ve_data_entrada: "2024-03-10", ve_prop_nome: "Mesmo Nome", ve_prop_cpfcnpj: "" });
  Object.assign(second, onlyOwner, { ve_id: "2", ve_empresa: "EMP1", ve_data_entrada: "2024-03-11", ve_prop_nome: "Mesmo Nome", ve_prop_cpfcnpj: "" });
  const result = await applyLegacyM08People({
    sourceSystem: SOURCE_SYSTEM, importBatchId: "batch", inventory: inventoryRows(),
    sourceOrganizationMap: { EMP1: "branch-1" }, rows: { veiculos: [first, second] }, target: recordingTarget(actions),
  });
  assert.equal(actions.filter((action) => action === "party").length, 2);
  assert.equal(result.partiesCreated, 2);
  assert.equal(result.partiesReused, 0);
});
