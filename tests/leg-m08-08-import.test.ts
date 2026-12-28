import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  LEGACY_ARCHIVE_PAYLOAD_SCHEMAS,
  assertLegacyArchiveProjection,
} from "../src/modules/legacy-archive/legacy-archive.types.js";
import { transformLegacyRow } from "../src/modules/legacy-import/legacy-row.transformer.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import {
  compileLegacyM08ArchivePlan,
  LEGACY_M08_ARCHIVED_TABLES,
  LEGACY_M08_KEY_COLUMNS,
  LEGACY_M08_TABLES,
  planLegacyAuthorityContacts,
  planLegacyBuyers,
  planLegacyEntryParties,
  planLegacyDocumentParties,
  planLegacyPresentationOwners,
  planLegacyTransporters,
  type LegacyM08Table,
} from "../src/modules/legacy-import/importers/m08.js";
import {
  applyLegacyM08People,
  LEGACY_M08_SLICE_SIZE,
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
    else if (column === "ve_obs_entrada" || FOTO_NAMES.includes(column)) row[column] = "";
    else if (column === "ve_qnt_foto_reparo") row[column] = "7";
    else if (column === "ve_qnt_foto_docto") row[column] = "3";
    else if (column.endsWith("_cidade")) row[column] = "Cidade Sintética";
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

function recordingTarget(
  actions: string[],
  archivedRecords: Array<Parameters<M08ProjectionTargetTx["archive"]>[0]> = [],
): M08ProjectionTarget {
  let sequence = 0;
  const tx: M08ProjectionTargetTx = {
    async resolveMap() { return null; },
    async putMap(input) { actions.push(`map:${input.targetModel}`); },
    async archive(record) { archivedRecords.push(record); actions.push("archive"); },
    async hold() { actions.push("hold"); },
    async recordCounterHold() { actions.push("counter-hold"); },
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

async function importEntryHolds(actions: string[], row: Record<string, unknown>, target = recordingTarget(actions)) {
  const issues: Array<Parameters<M08ProjectionTargetTx["hold"]>[0]> = [];
  await applyLegacyM08People({
    sourceSystem: SOURCE_SYSTEM,
    importBatchId: "batch-classes",
    inventory: inventoryRows(),
    sourceOrganizationMap: { EMP1: "branch-1" },
    rows: { veiculos: [{ ...syntheticRow("veiculos", csvColumns("veiculos")), ve_empresa: "EMP1",
      ve_data_saida: "", ve_prop_nome: "", ve_prop_cpfcnpj: "52998224725", ve_pagador_nome: "", ve_prop_fone: "", ve_prop_email: "",
      ve_condutor_nome: "", ve_tem_procurador: "S", ve_proc_nome: "", ve_proc_cpfcnpj: "", ve_proc_fone: "", ...row }] },
    target: {
      ...target,
      runTable: (table, context, work) => target.runTable(table, context, (tx) => work({
        ...tx,
        async hold(issue) { issues.push(issue); await tx.hold(issue); },
      })),
    },
  });
  return issues;
}

test("T-48 M08 preserva duas revisoes da mesma ficha com as colunas", async () => {
  const issues = await importEntryHolds([], { ve_obs_entrada: "observacao" });
  assert.deepEqual(issues.map(({ issueCode, severity, reason }) => [issueCode, severity, reason]), [
    ["PROCURADOR_SEM_DADOS", "review", "procurador_sem_dados_no_legado (ve_proc_nome)"],
    ["PESSOA_SEM_NOME", "review", "pessoa_sem_nome_no_legado (ve_prop_nome)"],
  ]);
  assert.equal(issues[0]!.sourceKeyRef, issues[1]!.sourceKeyRef);
});

test("T-48 M08 recusa motivo sem classe antes do primeiro hold", async () => {
  const actions: string[] = [];
  const { LEGACY_ISSUE_POLICY } = await import("../src/modules/legacy-import/contracts/legacy-issue-policy.js");
  const reasons = LEGACY_ISSUE_POLICY.m08!;
  const key = "pessoa_sem_nome_no_legado";
  const descriptor = Object.getOwnPropertyDescriptor(reasons, key);
  assert.ok(descriptor);
  try {
    assert.ok(Reflect.deleteProperty(reasons, key));
    await assert.rejects(importEntryHolds(actions, {}), { message: "legacy_issue_unclassified" });
  } finally {
    Object.defineProperty(reasons, key, descriptor);
  }
  assert.equal(actions.includes("hold"), false);
});

test("T-48 M08 confirma pendencias na fatia da ficha e retoma apos interrupcao", async () => {
  const size = LEGACY_M08_SLICE_SIZE;
  const blank = Object.fromEntries(csvColumns("veiculos").map((column) => [column, ""]));
  const rows = Array.from({ length: size + 1 }, (_, index) => ({
    ...blank, ve_id: String(index + 1), ve_empresa: "EMP1", ve_data_saida: index < size - 1 ? "2020-01-02" : "",
    ve_prop_nome: "", ve_prop_cpfcnpj: "52998224725", ve_tem_procurador: index < size - 1 ? "N" : "S",
  }));
  const edgeKey = String(size);
  const nextKey = String(size + 1);
  const issueKey = (key: string) => legacyIssueKeyRef(SOURCE_SYSTEM, "veiculos", key);
  type Issue = Parameters<M08ProjectionTargetTx["hold"]>[0];
  const archives = new Set<string>();
  const issues = new Map<string, Issue>();
  const committed: { archives: string[]; issues: Issue[] }[] = [];
  let interrupted = false;
  const actions: string[] = [];
  const base = recordingTarget(actions);
  const target: M08ProjectionTarget = {
    ...base,
    checkpointManagedByRunner: true,
    runTable: (table, context, work) => base.runTable(table, context, async (tx) => {
      const slice: (typeof committed)[number] = { archives: [], issues: [] };
      const value = await work({
        ...tx,
        async archive(record) { slice.archives.push(record.sourceKey); },
        async hold(issue) {
          slice.issues.push(issue);
          if (!interrupted && issue.sourceKeyRef === issueKey(nextKey)) {
            interrupted = true;
            throw new Error("interrupcao_na_segunda_fatia");
          }
        },
      });
      for (const key of slice.archives) archives.add(key);
      for (const issue of slice.issues) issues.set(issue.sourceKeyRef + ":" + issue.issueCode, issue);
      committed.push(slice);
      return value;
    }),
  };
  const input = {
    sourceSystem: SOURCE_SYSTEM, importBatchId: "batch-fatias", inventory: inventoryRows(),
    sourceOrganizationMap: { EMP1: "branch-1" }, rows: { veiculos: rows }, target, mode: "primary-pass",
  } as const;
  const reasonsFor = (key: string) => [
    { sourceKeyRef: issueKey(key), issueCode: "PROCURADOR_SEM_DADOS", severity: "review", reason: "procurador_sem_dados_no_legado (ve_proc_nome)" },
    { sourceKeyRef: issueKey(key), issueCode: "PESSOA_SEM_NOME", severity: "review", reason: "pessoa_sem_nome_no_legado (ve_prop_nome)" },
  ].map((issue) => ({ sourceTable: "veiculos", ...issue }));

  await assert.rejects(applyLegacyM08People(input), { message: "interrupcao_na_segunda_fatia" });
  const firstSliceKeys = rows.slice(0, size).map(({ ve_id }) => ve_id);
  assert.deepEqual(committed, [{ archives: firstSliceKeys, issues: reasonsFor(edgeKey) }]);
  assert.deepEqual([...archives], firstSliceKeys);
  assert.deepEqual([...issues.values()], reasonsFor(edgeKey));

  const result = await applyLegacyM08People(input);
  assert.deepEqual([...archives], [...firstSliceKeys, nextKey]);
  assert.deepEqual([...issues.values()], [...reasonsFor(edgeKey), ...reasonsFor(nextKey)]);
  assert.deepEqual(committed.at(-1), { archives: [nextKey], issues: reasonsFor(nextKey) });
  assert.deepEqual(result.counters, { total: size + 1, written: size + 1, held: 0, skipped: 0 });
  assert.deepEqual(result.reconciliation, { rowsRead: size + 1, accounted: size + 1, closed: true });
  assert.equal(result.held, 4);
  assert.equal(actions.includes("checkpoint"), false);
});

test("T-46 M08 recusa de-para que aponta para filial inexistente antes de escrever", async () => {
  const actions: string[] = [];
  const target: M08ProjectionTarget = {
    ...recordingTarget(actions),
    async resolveBranchId() { return null; },
  };
  await assert.rejects(importEntryHolds(actions, {}, target), { message: "legacy_issue_rejected" });
  assert.deepEqual(actions, []);
});

test("T-46 M08 grava empresa zero para conferencia sem projetar pessoa", async () => {
  const actions: string[] = [];
  const issues = await importEntryHolds(actions, {
    ve_empresa: 0, ve_prop_nome: "Proprietário Sintético", ve_tem_procurador: "N",
  });
  assert.deepEqual(issues.map(({ issueCode, severity, reason }) => [issueCode, severity, reason]), [
    ["ORPHAN_PARENT", "review", "organizacao_codigo_zero"],
  ]);
  assert.ok(actions.includes("archive"));
  assert.ok(actions.includes("checkpoint"));
  assert.ok(!actions.includes("party"));
});

test("T-I1 dezenove tabelas geram contagens fixas", async () => {
  const actions: string[] = [];
  const rows = Object.fromEntries(
    LEGACY_M08_TABLES.map((table) => {
      const row = syntheticRow(table, csvColumns(table));
      for (const organizationColumn of ["cc_empresa", "ips_empresa", "ps_empresa", "at_empresa", "au_empresa", "mt_empresa", "pa_empresa", "pe_empresa", "ve_empresa", "vea_empresa", "va_empresa", "vd_empresa"]) {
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
  Object.assign(rows.veiculos![0], { ve_data_saida: "" });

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
      roles: 5,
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
  const executor = readFileSync(new URL("../src/modules/legacy-import/importers/m08.import.ts", import.meta.url), "utf8");
  assert.match(executor, /const archivePlan = ARCHIVED\.has\(table\) && !STRUCTURE_ONLY\.has\(table\)\s+\? compileLegacyM08ArchivePlan\(table as/);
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
    ve_id: "1", ve_empresa: "EMP1", ve_data_entrada: "2024-03-10", ve_data_saida: "",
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
  Object.assign(first, onlyOwner, { ve_id: "1", ve_empresa: "EMP1", ve_data_entrada: "2024-03-10", ve_data_saida: "", ve_prop_nome: "Mesmo Nome", ve_prop_cpfcnpj: "" });
  Object.assign(second, onlyOwner, { ve_id: "2", ve_empresa: "EMP1", ve_data_entrada: "2024-03-11", ve_data_saida: "", ve_prop_nome: "Mesmo Nome", ve_prop_cpfcnpj: "" });
  const result = await applyLegacyM08People({
    sourceSystem: SOURCE_SYSTEM, importBatchId: "batch", inventory: inventoryRows(),
    sourceOrganizationMap: { EMP1: "branch-1" }, rows: { veiculos: [first, second] }, target: recordingTarget(actions),
  });
  assert.equal(actions.filter((action) => action === "party").length, 2);
  assert.equal(result.partiesCreated, 2);
  assert.equal(result.partiesReused, 0);
});

test("T-I7 segunda carga nao duplica nenhum destino", async () => {
  const maps = new Map<string, string>();
  const archives = new Set<string>();
  const holds = new Set<string>();
  const parties = new Set<string>();
  const documents = new Set<string>();
  const contacts = new Set<string>();
  const kinds = new Set<string>();
  const roles = new Set<string>();
  const processKeys: string[] = [];
  let sequence = 0;
  const composite = (sourceTable: string, sourceKey: string, targetModel: string) => `${sourceTable}\u0000${sourceKey}\u0000${targetModel}`;
  const tx: M08ProjectionTargetTx = {
    async resolveMap(sourceTable, sourceKey, targetModel) { return maps.get(composite(sourceTable, sourceKey, targetModel)) ?? null; },
    async putMap(input) { maps.set(composite(input.sourceTable, input.sourceKey, input.targetModel), input.targetId); },
    async archive(record) { archives.add(`${record.sourceTable}\u0000${record.sourceKey}`); },
    async hold(issue) { holds.add(`${issue.sourceTable}\u0000${issue.sourceKeyRef}\u0000${issue.issueCode}`); },
    async recordCounterHold(issue) { holds.add(`${issue.sourceTable}\u0000${issue.sourceKeyRef}\u0000${issue.issueCode}`); },
    async resolveProcessId(key) { processKeys.push(key); return key; },
    async ensureParty() { sequence += 1; const id = `party-${sequence}`; parties.add(id); return { id, created: true }; },
    async ensurePartyDocument(input) { const id = `${input.partyId}:${input.type}:${input.value}`; const created = !documents.has(id); documents.add(id); return { id, created }; },
    async ensurePartyContact(input) { const id = `${input.partyId}:${input.kind}:${input.normalizedKey}`; const created = !contacts.has(id); contacts.add(id); return { id, created }; },
    async ensurePartyKind(input) { const id = `${input.partyId}:${input.kind}`; const created = !kinds.has(id); kinds.add(id); return { id, created }; },
    async ensureProcessPartyRole(input) { const id = `${input.processId}:${input.partyId}:${input.role}`; const created = !roles.has(id); roles.add(id); return { id, created }; },
    async checkpoint() {},
  };
  const target: M08ProjectionTarget = {
    async resolveBranchId(id) { return id; },
    async resolveYardId() { return null; },
    async resolveAuthorityUnitId() { return null; },
    async runTable(_table, _context, work) { return work(tx); },
  };
  const vehicle = syntheticRow("veiculos", csvColumns("veiculos"));
  Object.assign(vehicle, {
    ve_id: "1", ve_empresa: "EMP1", ve_data_entrada: "2024-03-10", ve_data_saida: "",
    ve_prop_nome: "Pessoa Proprietaria Sintetica", ve_prop_cpfcnpj: "52998224725",
    ve_pagador_nome: "", ve_condutor_nome: "", ve_tem_procurador: "N", ve_proc_nome: "",
  });
  const document = syntheticRow("veiculos_documentos", csvColumns("veiculos_documentos"));
  Object.assign(document, {
    vd_id: "1", vd_id_veiculo: "2", vd_empresa: "EMP1", vd_data: "2024-03-10", vd_tipo_documento: "Liberacao",
    vd_lib_nome: "Pessoa Destinataria Sintetica", vd_lib_cpfcnpj: "11144477735",
  });
  const input = {
    sourceSystem: SOURCE_SYSTEM,
    importBatchId: "batch-t-i7",
    inventory: inventoryRows(),
    sourceOrganizationMap: { EMP1: "branch-1" },
    rows: { veiculos: [vehicle], veiculos_documentos: [document] },
    target,
  } as const;

  await applyLegacyM08People(input);
  const first = [maps.size, archives.size, holds.size, parties.size, documents.size, contacts.size, kinds.size, roles.size];
  await applyLegacyM08People(input);
  const second = [maps.size, archives.size, holds.size, parties.size, documents.size, contacts.size, kinds.size, roles.size];

  assert.deepEqual(second, first);
  assert.deepEqual(processKeys, ["1", "2", "1", "2"]);
  assert.deepEqual([...roles].sort(), ["1:party-1:OWNER", "2:party-2:RECIPIENT"]);
  assert.equal(parties.size, 2, "mesmo sourceKey em tabelas diferentes nao pode colidir");
});

test("T-I10 entrada encerrada nao cria Party viva", async () => {
  const actions: string[] = [];
  const archivedRecords: Array<Parameters<M08ProjectionTargetTx["archive"]>[0]> = [];
  const row = syntheticRow("veiculos", csvColumns("veiculos"));
  Object.assign(row, {
    ve_id: "encerrada-1",
    ve_empresa: "EMP1",
    ve_data_entrada: "2024-03-10",
    ve_data_saida: "2024-03-11",
    ve_prop_nome: "Pessoa Encerrada Sintetica",
    ve_prop_cpfcnpj: "52998224725",
  });

  await applyLegacyM08People({
    sourceSystem: SOURCE_SYSTEM,
    importBatchId: "batch-t-i10",
    inventory: inventoryRows(),
    sourceOrganizationMap: { EMP1: "branch-1" },
    rows: { veiculos: [row] },
    target: recordingTarget(actions, archivedRecords),
  });

  assert.equal(archivedRecords.length, 1);
  assert.equal(archivedRecords[0]!.periodState, "closed");
  assert.equal(actions.filter((action) => action === "party").length, 0);
});

test("T-I9 documento aponta mapa para acervo", async () => {
  const actions: string[] = [];
  const archivedRecords: Array<Parameters<M08ProjectionTargetTx["archive"]>[0]> = [];
  const row = syntheticRow("veiculos", csvColumns("veiculos"));
  Object.assign(row, {
    ve_id: "encerrada-mapa-1",
    ve_empresa: "EMP1",
    ve_data_entrada: "2024-03-10",
    ve_data_saida: "2024-03-11",
    ve_prop_nome: "Pessoa Mapeada Sintetica",
    ve_prop_cpfcnpj: "529.982.247-25",
  });

  await applyLegacyM08People({
    sourceSystem: SOURCE_SYSTEM,
    importBatchId: "batch-t-i9",
    inventory: inventoryRows(),
    sourceOrganizationMap: { EMP1: "branch-1" },
    rows: { veiculos: [row] },
    target: recordingTarget(actions, archivedRecords),
  });

  assert.deepEqual(archivedRecords[0]!.recordMaps, [{
    sourceTable: "veiculos.ve_prop_cpfcnpj",
    sourceKey: "529.982.247-25",
    relationType: "1:N",
  }]);
});

test("T-I16 tabela sem linhas conta so estrutura", async () => {
  const actions: string[] = [];
  const result = await applyLegacyM08People({
    sourceSystem: SOURCE_SYSTEM,
    importBatchId: "batch-t-i16",
    inventory: inventoryRows(),
    rows: {},
    target: recordingTarget(actions),
  });

  assert.equal(result.rowsRead, 0);
  assert.equal(result.structureOnly, 4);
  assert.equal(result.archived, 0);
  assert.equal(result.held, 0);
  assert.deepEqual(actions, []);
  const source = readFileSync(new URL("../src/modules/legacy-import/importers/m08.import.ts", import.meta.url), "utf8");
  assert.equal(source.match(/const archivePlan = ARCHIVED\.has\(table\) && !STRUCTURE_ONLY\.has\(table\)\s+\? compileLegacyM08ArchivePlan\(table as/g)?.length, 1, "M31: plano do acervo completo obrigatorio");
});

test("T-I15 catorze contas ficam em espera sem banco", async () => {
  const actions: string[] = [];
  const rows = Array.from({ length: 14 }, (_, index) => {
    const row = syntheticRow("patios", csvColumns("patios"));
    Object.assign(row, {
      pa_id: String(index + 1),
      pa_empresa: "EMP1",
      pa_razao: `Patio Sintetico ${index + 1}`,
      pa_cpfcnpj: "11222333000181",
      pa_conta_num: `100${index}`,
      pa_conta_num_dig: "1",
      pa_conta_agencia: `200${index}`,
      pa_conta_agengia_dig: "2",
      pa_conta_cod_banco: "001",
      pa_conta_tipo: "CC",
    });
    return row;
  });

  const result = await applyLegacyM08People({
    sourceSystem: SOURCE_SYSTEM,
    importBatchId: "batch-t-i15",
    inventory: inventoryRows(),
    sourceOrganizationMap: { EMP1: "branch-1" },
    rows: { patios: rows },
    target: recordingTarget(actions),
  });

  assert.equal(result.bankAccountHolds, 14);
  assert.ok(actions.filter((action) => action === "hold").length >= 14);
  assert.equal(actions.some((action) => action.includes("bank")), false);
});

test("T-I4 documento valido reaproveita Party", async () => {
  const actions: string[] = [];
  const first = syntheticRow("veiculos", csvColumns("veiculos"));
  const second = syntheticRow("veiculos", csvColumns("veiculos"));
  const common = {
    ve_empresa: "EMP1",
    ve_data_saida: "",
    ve_prop_cpfcnpj: "52998224725",
    ve_pagador_nome: "",
    ve_condutor_nome: "",
    ve_tem_procurador: "N",
    ve_proc_nome: "",
  };
  Object.assign(first, common, { ve_id: "1", ve_data_entrada: "2024-03-10", ve_prop_nome: "Nome Um" });
  Object.assign(second, common, { ve_id: "2", ve_data_entrada: "2024-03-11", ve_prop_nome: "Nome Dois" });

  const result = await applyLegacyM08People({
    sourceSystem: SOURCE_SYSTEM,
    importBatchId: "batch-t-i4",
    inventory: inventoryRows(),
    sourceOrganizationMap: { EMP1: "branch-1" },
    rows: { veiculos: [first, second] },
    target: recordingTarget(actions),
  });

  assert.equal(result.partiesCreated, 1);
  assert.equal(actions.filter((action) => action === "party").length, 1);
  assert.equal(result.archived, 2);
});

test("T-I12 metadados nao vazam dado sensivel", () => {
  const source = readFileSync(new URL("../src/modules/legacy-import/importers/m08-prisma.target.ts", import.meta.url), "utf8");
  assert.match(source, /reason: issue\.reason, created_by:/);
  const reasonWrite = source.match(/reason: issue\.reason[^\n]*/)?.[0] ?? "";
  assert.doesNotMatch(reasonWrite, /conta|agencia|banco|token|path|bucket|base64/i);
});

test("T-F2-Q21 transportador sem email entra ativo com espera", () => {
  const plan = planLegacyTransporters([{
    va_id: "21", va_empresa: "EMP1", va_prop_nome: "Transportadora Exemplo",
    va_prop_cpfcnpj: "11222333000181", va_data: "2024-03-10",
  }]);
  assert.equal(plan.parties.length, 1);
  assert.equal(plan.parties[0]!.roles[0]!.role, "TRANSPORTER");
  assert.ok(plan.holds.some((hold) => hold.reason === "transportador_sem_email_no_legado"));
});

test("T-F2-Q22 autoridade permanece separada por unidade", () => {
  const plan = planLegacyAuthorityContacts([
    { au_id: "31", au_empresa: "EMP1", au_descricao: "Autoridade Comum" },
    { au_id: "32", au_empresa: "EMP1", au_descricao: "Autoridade Comum" },
  ]);
  assert.equal(plan.parties.length, 2);
  assert.deepEqual(plan.parties.map((party) => party.sourceKey), ["31", "32"]);
});

test("T-F2-CONTADOR-SUJO contador sem explicacao para a tabela", async () => {
  const columns = csvColumns("veiculos");
  const rows = ["41", "42", "43"].map((id) => {
    const row = syntheticRow("veiculos", columns);
    Object.assign(row, { ve_id: id, ve_empresa: "", ve_data_saida: "", ve_prop_nome: `Pessoa ${id}` });
    return row;
  });
  rows[1]!.ve_qnt_foto_reparo = "7,5";
  const actions: string[] = [];
  await assert.rejects(
    applyLegacyM08People({ sourceSystem: SOURCE_SYSTEM, importBatchId: "batch-dirty", inventory: inventoryRows(), rows: { veiculos: rows }, target: recordingTarget(actions) }),
    /legacy_counter_dirty_unexplained/,
  );
  assert.equal(actions.includes("checkpoint"), false);

  const explainedActions: string[] = [];
  const result = await applyLegacyM08People({
    sourceSystem: SOURCE_SYSTEM,
    importBatchId: "batch-dirty-explained",
    inventory: inventoryRows(),
    rows: { veiculos: rows },
    target: recordingTarget(explainedActions),
    counterDirtyExplained: [{ sourceKey: "42", reason: "contador_sujo_aprovado" }],
  });
  assert.equal(result.archived, 3);
  assert.equal(explainedActions.filter((action) => action === "counter-hold").length, 1);
});

test("T-46-COMPRADOR classifica pelo veículo da mesma empresa e preserva as fichas", async () => {
  // Resposta do orquestrador (27/12 15:31): ve_id é único no banco antigo inteiro; duas empresas nunca
  // têm o mesmo ve_id. O vínculo entre empresas NÃO resolve e vira evidência de vínculo não resolvido.
  const archived: Array<Parameters<M08ProjectionTargetTx["archive"]>[0]> = [];
  const issues: Array<Parameters<M08ProjectionTargetTx["hold"]>[0]> = [];
  let sequence = 0;
  const tx: M08ProjectionTargetTx = {
    async resolveMap() { return null; },
    async putMap() {},
    async archive(record) { archived.push(record); },
    async hold(issue) { issues.push(issue); },
    async recordCounterHold(issue) { issues.push(issue); },
    async resolveProcessId() { return null; },
    async ensureParty() { sequence += 1; return { id: `party-${sequence}`, created: true }; },
    async ensurePartyDocument() { return { id: "document", created: true }; },
    async ensurePartyContact() { return { id: "contact", created: true }; },
    async ensurePartyKind() { return { id: "kind", created: true }; },
    async ensureProcessPartyRole() { return { id: "role", created: true }; },
    async checkpoint() {},
  };
  const target: M08ProjectionTarget = {
    async resolveBranchId(id) { return id; },
    async resolveYardId() { return null; },
    async resolveAuthorityUnitId() { return null; },
    async runTable(_table, _context, work) { return work(tx); },
  };
  const blank = (table: string) => Object.fromEntries(csvColumns(table).map((column) => [column, ""]));
  const vehicles = [
    // A: nunca foi a leilão (situação 1, sem número de leilão, sem saída).
    { ...blank("veiculos"), ve_id: "1", ve_empresa: "A", ve_status: "1", ve_prop_nome: "Proprietaria Um", ve_prop_cpfcnpj: "52998224725" },
    // B: foi a leilão (situação 7) e já saiu.
    { ...blank("veiculos"), ve_id: "2", ve_empresa: "B", ve_status: "7", ve_data_saida: "2024-01-01", ve_prop_nome: "Proprietaria Dois", ve_prop_cpfcnpj: "11144477735" },
    // A: foi a leilão pelo número, sem saída.
    { ...blank("veiculos"), ve_id: "3", ve_empresa: "A", ve_status: "1", ve_leilao_num: "12", ve_prop_nome: "Proprietaria Tres", ve_prop_cpfcnpj: "52998224725" },
    // A: veículo da ficha parcialmente preenchida.
    { ...blank("veiculos"), ve_id: "4", ve_empresa: "A", ve_status: "1", ve_prop_nome: "Proprietaria Quatro", ve_prop_cpfcnpj: "11144477735" },
  ];
  const additional = [
    { ...blank("veiculos_adicional"), vea_id: "11", vea_empresa: "A", vea_id_veic: "1" },
    { ...blank("veiculos_adicional"), vea_id: "12", vea_empresa: "B", vea_id_veic: "2" },
    { ...blank("veiculos_adicional"), vea_id: "13", vea_empresa: "A", vea_id_veic: "3" },
    // Ficha da empresa B apontando para o ve_id 1 da empresa A: não pode resolver.
    { ...blank("veiculos_adicional"), vea_id: "14", vea_empresa: "B", vea_id_veic: "1" },
    // Dado preenchido sem nome: caso preservado.
    { ...blank("veiculos_adicional"), vea_id: "15", vea_empresa: "A", vea_id_veic: "4", vea_comprador_cpfcnpj: "52998224725" },
  ];
  const result = await applyLegacyM08People({
    sourceSystem: SOURCE_SYSTEM, importBatchId: "batch-t-46-comprador", inventory: inventoryRows(),
    sourceOrganizationMap: { A: "branch-a", B: "branch-b" },
    rows: { veiculos: vehicles, veiculos_adicional: additional },
    target,
  });
  const ref = (key: string) => legacyIssueKeyRef(SOURCE_SYSTEM, "veiculos_adicional", key);
  // Fichas originais preservadas no acervo: todas, inclusive a sem nenhuma pendência.
  assert.equal(archived.filter((record) => record.sourceTable === "veiculos_adicional").length, 5);
  assert.equal(archived.filter((record) => record.sourceTable === "veiculos").length, 4);
  // Comprador em branco em carro que nunca foi a leilão: nenhuma pendência.
  assert.deepEqual(issues.filter((issue) => issue.sourceKeyRef === ref("11")), []);
  // Foi a leilão e está sem saída: exatamente uma espera, a conferir.
  const semSaida = issues.filter((issue) => issue.sourceKeyRef === ref("13"));
  assert.equal(semSaida.length, 1);
  assert.equal(semSaida[0]!.issueCode, "NO_EXIT_DATE");
  assert.equal(semSaida[0]!.severity, "review");
  // Foi a leilão e já saiu: só contado no relatório por organização, sem espera.
  assert.deepEqual(issues.filter((issue) => issue.sourceKeyRef === ref("12")), []);
  assert.equal(result.byOrganization.B?.byReason.COMPRADOR_LEILAO_COM_SAIDA, 1);
  // Vínculo entre empresas não resolvido: a conferir, com a evidência.
  const semVeiculo = issues.filter((issue) => issue.sourceKeyRef === ref("14"));
  assert.equal(semVeiculo.length, 1);
  assert.equal(semVeiculo[0]!.issueCode, "ORPHAN_PARENT");
  assert.equal(semVeiculo[0]!.severity, "review");
  // Dado preenchido sem nome: PESSOA_SEM_NOME preservado.
  const semNome = issues.filter((issue) => issue.sourceKeyRef === ref("15"));
  assert.equal(semNome.length, 1);
  assert.equal(semNome[0]!.issueCode, "PESSOA_SEM_NOME");
  assert.equal(semNome[0]!.severity, "review");
  // Contagem por classe: relatório não conta como espera.
  assert.equal(issues.length, 3);
  assert.deepEqual(result.byOrganization.A?.byReason, { NO_EXIT_DATE: 1, PESSOA_SEM_NOME: 1 });
  assert.equal(result.byOrganization.A?.held, 2);
  assert.equal(result.byOrganization.B?.held, 1);
  // Comprador em branco não cria pessoa; os donos projetam normalmente (mesmo documento funde).
  assert.equal(result.partiesCreated, 2);
  assert.deepEqual(result.reconciliation, { rowsRead: 9, accounted: 9, closed: true });
});

test("T-49 vínculos preservam veículo e retrato de cada ficha", () => {
  const plan = planLegacyBuyers([
    { vea_id: "10", vea_id_veic: "20", vea_empresa: "E", vea_comprador_nome: "Pessoa Um", vea_comprador_cpfcnpj: "52998224725" },
    { vea_id: "20", vea_id_veic: "30", vea_empresa: "E", vea_comprador_nome: "Pessoa Dois", vea_comprador_cpfcnpj: "52998224725" },
  ]);
  const party = plan.parties[0] as typeof plan.parties[number] & { links: Array<{ vehicleKey: string; snapshot: { displayName: string } }> };
  assert.equal(plan.parties.length, 1);
  assert.deepEqual(party.links.map((link) => [link.vehicleKey, link.snapshot.displayName]), [["20", "Pessoa Um"], ["30", "Pessoa Dois"]]);
});

test("T-49 tabelas sem coluna de veículo não criam vínculo", () => {
  for (const party of [
    ...planLegacyPresentationOwners([{ ve_id: "20", ve_empresa: "E", ve_prop_nome: "Pessoa A", ve_prop_cpfcnpj: "52998224725" }]).parties,
    ...planLegacyTransporters([{ va_id: "20", va_empresa: "E", va_prop_nome: "Pessoa A", va_prop_cpfcnpj: "52998224725" }]).parties,
  ]) {
    assert.deepEqual((party as typeof party & { links: unknown[] }).links, []);
  }
});

test("T-49 vínculos de entrada e documento usam a coluna da ficha", () => {
  const entry = planLegacyEntryParties([
    { ve_id: "10", ve_empresa: "E", ve_prop_nome: "Proprietario Um", ve_prop_cpfcnpj: "52998224725" },
    { ve_id: "20", ve_empresa: "E", ve_prop_nome: "Proprietario Dois", ve_prop_cpfcnpj: "52998224725" },
    { ve_id: "30", ve_empresa: "E", ve_prop_nome: "Outra Pessoa", ve_condutor_nome: "Condutor Tres", ve_condutor_cpf: "52998224725" },
  ]).parties.find((party) => party.document.documentKey === "52998224725")!;
  const document = planLegacyDocumentParties([{ vd_id: "10", vd_id_veiculo: "20", vd_empresa: "E", vd_lib_nome: "Recebedor", vd_lib_cpfcnpj: "52998224725" }]).parties[0]!;
  const links = (party: typeof entry) => (party as typeof party & { links: Array<{ vehicleKey: string; role: string; snapshot: { displayName: string } }> }).links.map((link) => [link.vehicleKey, link.role, link.snapshot.displayName]);
  assert.deepEqual(links(entry), [["10", "OWNER", "Proprietario Um"], ["20", "OWNER", "Proprietario Dois"], ["30", "DRIVER", "Condutor Tres"]]);
  assert.deepEqual(links(document), [["20", "RECIPIENT", "Recebedor"]]);
});

// T-49: cobertura de vínculos por ficha e repetição da carga.
