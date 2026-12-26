// B-LEG-M07-08 — carga do arquivo fiscal antigo: partição exata, espera FIS_*, credencial fora, correspondência,
// filial da organização, replay idempotente e reconciliação fechada. Tudo em memória, sem banco e sem rede.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { HistoricalRecord, LegacyImportBatch, LegacyRecordMap } from "@prisma/client";

import { assertLegacyArchiveProjection } from "../src/modules/legacy-archive/legacy-archive.types.js";
import {
  compileLegacyFiscalColumnPlan,
  LEGACY_FISCAL_ARCHIVE_TABLES,
  LEGACY_FISCAL_BINARY_REMOVED,
  LEGACY_FISCAL_STATUS_MAP,
  LEGACY_FISCAL_STATUS_UNMAPPED,
  LegacyFiscalArchiveRunner,
  LegacyFiscalArchiveService,
  legacyFiscalTypeCode,
  mapLegacyFiscalStatus,
  sanitizeLegacyFiscalJson,
  toLegacyFiscalReconciliationSnapshot,
  type RunLegacyFiscalArchiveInput,
} from "../src/modules/legacy-import/importers/fiscal-documents.js";
import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";
import type {
  CommitLegacyImportTableInput,
  CreateLegacyImportBatchInput,
  LegacyImportRepository,
  ResumeLegacyImportBatchInput,
} from "../src/modules/legacy-import/legacy-import.types.js";
import type { LegacySourceRow } from "../src/modules/legacy-import/legacy-row.transformer.js";

const tenantId = randomUUID();
const branchId = randomUUID();
const identity = {
  sourceSnapshot: "synthetic-sha256",
  extractorVersion: "v1",
  transformerVersion: "v1",
  dictionaryVersion: "v1",
  scope: "fiscal" as const,
};

test("B-LEG-M07-08 A1: lidas = preservadas + em espera, e a reconciliação fecha por tipo/série/situação", async () => {
  const repository = new MemoryRepository();
  repository.addBranch(tenantId, branchId);
  const rows = [
    fiscalRow({ df_id: "1", df_status: "Confirmada" }),
    fiscalRow({ df_id: "2", df_status: "Em Processamento" }),
    fiscalRow({ df_id: "3", df_status: "Rejeitado" }),
    fiscalRow({ df_id: "4", df_status: "Em Cancelamento" }),
    fiscalRow({ df_id: "5", df_status: "Cancelada" }),
    fiscalRow({ df_id: "6", df_status: "Autorizada" }),
    fiscalRow({ df_id: "7", df_id_veic: "0" }),
    fiscalRow({ df_id: "8", df_id_veic: "" }),
    fiscalRow({ df_id: "9", df_tipo: "CT-e", df_modelo: "CT-e" }),
    fiscalRow({ df_id: "10", df_tipo: "" }),
  ];
  const result = await new LegacyFiscalArchiveRunner(repository).run(input({ documentos_fiscais: rows, unid_fed: [ufRow("SP"), ufRow("RJ")] }));

  assert.equal(result.counters.rowsRead, 12n);
  assert.equal(result.counters.rowsHeld, 3n, "situação fora do mapa + duas notas sem veículo");
  assert.equal(result.counters.rowsWritten, 9n);
  assert.equal(result.counters.rowsRead, result.counters.rowsWritten + result.counters.rowsHeld + result.counters.rowsSkippedStructureOnly);
  assert.equal(result.batch.state, "done");
  assert.equal(repository.records.size, 12, "nada é descartado: toda linha vira registro do arquivo");

  const report = reconcileLegacySnapshot(toLegacyFiscalReconciliationSnapshot(result));
  assert.equal(report.status, "ready");
  assert.equal(report.counts.closedTables, 3);
  assert.equal(report.counts.missingKeys, 0);
  assert.equal(report.counts.unexpectedKeys, 0);
  assert.equal(report.fiscal.differenceCount, 0, "31.618 do velho = arquivo + espera; nenhuma nota some");
  const documents = report.counts.tables.find((table) => table.sourceTable === "documentos_fiscais")!;
  assert.equal(documents.sourceCount, 10);
  assert.equal(documents.preservedCount + documents.heldCount, 10);
  assert.equal(report.fiscal.groups.reduce((total, group) => total + group.sourceCount, 0), 10);
  assert.equal(report.fiscal.groups.reduce((total, group) => total + group.targetCount, 0), 10);
});

test("B-LEG-M07-08 A2: situação fora do mapa vai à espera FIS_STATUS_UNKNOWN com o texto original preservado", async () => {
  const repository = new MemoryRepository();
  repository.addBranch(tenantId, branchId);
  const result = await new LegacyFiscalArchiveRunner(repository).run(input({ documentos_fiscais: [fiscalRow({ df_status: "Autorizada" })] }));
  const issue = repository.issues.find((item) => item.issueCode === "FIS_STATUS_UNKNOWN")!;
  assert.equal(issue.severity, "review");
  assert.equal(issue.sourceTable, "documentos_fiscais");
  assert.match(issue.sourceKeyRef, /^[0-9a-f]{64}$/, "a espera usa chave opaca, nunca a chave de origem");
  const saved = repository.records.get("documentos_fiscais:1")!;
  assert.equal(saved.payload.df_status, "Autorizada");
  assert.equal(result.fiscal[0]!.status, LEGACY_FISCAL_STATUS_UNMAPPED);
  assert.equal(result.counters.rowsHeld, 1n);
  assert.equal(result.counters.rowsWritten, 0n);
});

test("B-LEG-M07-08 A3: os cinco estados medidos do velho mapeiam; vazio e desconhecido não inventam tradução", () => {
  assert.deepEqual(
    ["Em Processamento", "Confirmada", "Rejeitado", "Em Cancelamento", "Cancelada"].map((value) => mapLegacyFiscalStatus(value)),
    ["PROCESSING", "CONFIRMED", "REJECTED", "CANCEL_REQUESTED", "CANCELLED"],
  );
  assert.equal(Object.keys(LEGACY_FISCAL_STATUS_MAP).length, 5);
  assert.equal(mapLegacyFiscalStatus(""), null);
  assert.equal(mapLegacyFiscalStatus("Confirmado"), null);
  assert.equal(mapLegacyFiscalStatus(null), null);
  assert.equal(legacyFiscalTypeCode("NFS-e"), "NFS-e");
  assert.equal(legacyFiscalTypeCode("CT-e"), "CT-e");
  assert.equal(legacyFiscalTypeCode(""), "SEM_TIPO");
  assert.equal(legacyFiscalTypeCode("Outro"), "OUTRO_TIPO");
});

test("B-LEG-M07-08 A4: nota sem veículo (vazio ou 0) vai à espera FIS_PROCESS_UNLINKED e continua no arquivo", async () => {
  const repository = new MemoryRepository();
  repository.addBranch(tenantId, branchId);
  await new LegacyFiscalArchiveRunner(repository).run(input({
    documentos_fiscais: [fiscalRow({ df_id: "1", df_id_veic: "0" }), fiscalRow({ df_id: "2", df_id_veic: "" })],
  }));
  assert.equal(repository.issues.filter((item) => item.issueCode === "FIS_PROCESS_UNLINKED").length, 2);
  assert.equal(repository.records.size, 2);
  assert.equal(repository.issues.filter((item) => item.issueCode === "FIS_STATUS_UNKNOWN").length, 0);
});

test("B-LEG-M07-08 A5: credencial do emissor dentro de df_json nunca é gravada; a nota é preservada", async () => {
  const repository = new MemoryRepository();
  repository.addBranch(tenantId, branchId);
  const secret = "segredo-sintetico-do-emissor";
  const result = await new LegacyFiscalArchiveRunner(repository).run(input({
    documentos_fiscais: [fiscalRow({ df_json: JSON.stringify({ numero: "100", token: secret, senha: secret, nested: { api_key: secret } }) })],
  }));
  const saved = repository.records.get("documentos_fiscais:1")!;
  const text = JSON.stringify(saved.payload);
  assert.equal(text.includes(secret), false, "nenhum valor de credencial no payload");
  assert.equal(/"(token|senha|api_key)"/.test(String(saved.payload.df_json)), false);
  assert.deepEqual(JSON.parse(String(saved.payload.df_json)), { numero: "100", nested: {} });
  const issue = repository.issues.find((item) => item.issueCode === "CREDENTIAL_REMOVED")!;
  assert.equal(issue.severity, "info");
  assert.equal(result.counters.rowsHeld, 0n, "sanitização esperada não é pendência");
  assert.equal(result.counters.rowsWritten, 1n);
  assert.doesNotThrow(() => assertLegacyArchiveProjection("documentos_fiscais", saved.payload));
});

test("B-LEG-M07-08 A6: df_json íntegro é preservado; binário vira marcador e texto continua texto", () => {
  const clean = JSON.stringify({ numero: "100", situacao: "CONCLUIDO", valor: 150.5 });
  assert.deepEqual(sanitizeLegacyFiscalJson(clean), { value: clean, credentialRemoved: false });
  assert.deepEqual(sanitizeLegacyFiscalJson(null), { value: null, credentialRemoved: false });
  assert.deepEqual(sanitizeLegacyFiscalJson(""), { value: null, credentialRemoved: false });
  assert.deepEqual(sanitizeLegacyFiscalJson("texto livre do emissor"), { value: "texto livre do emissor", credentialRemoved: false });
  const binary = "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo9QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo9";
  assert.equal(sanitizeLegacyFiscalJson(JSON.stringify({ pdf: binary })).value, JSON.stringify({ pdf: LEGACY_FISCAL_BINARY_REMOVED }));
  assert.equal(sanitizeLegacyFiscalJson(`data:application/pdf;base64,${binary}`).value, LEGACY_FISCAL_BINARY_REMOVED);
  assert.throws(() => sanitizeLegacyFiscalJson({ numero: 1 }), /legacy_fiscal_json_invalid/);
});

test("B-LEG-M07-08 A7: correspondência do velho vira LegacyRecordMap apontando para o registro do arquivo", async () => {
  const repository = new MemoryRepository();
  repository.addBranch(tenantId, branchId);
  await new LegacyFiscalArchiveRunner(repository).run(input({ documentos_fiscais: [fiscalRow()] }));
  const expected = new Set([
    "documentos_fiscais.df_id|1",
    "documentos_fiscais.df_id_veic|10",
    "documentos_fiscais.df_empresa|2",
    "documentos_fiscais.df_setor|3",
    "documentos_fiscais.df_patio|4",
    "documentos_fiscais.df_uop|5",
    "documentos_fiscais.df_nome|Tomador Sintetico",
  ]);
  const got = new Set([...repository.recordMaps.values()].map((map) => `${map.sourceTable}|${map.sourceKey}`));
  assert.deepEqual([...got].sort(), [...expected].sort());
  const recordIds = new Set([...repository.records.values()].map((record) => record.id));
  for (const map of repository.recordMaps.values()) {
    assert.equal(map.targetModel, "HistoricalRecord");
    assert.ok(recordIds.has(map.targetId));
  }
  assert.equal(repository.recordMaps.get("documentos_fiscais.df_id|1")!.relationType, "1:1");
  assert.equal(repository.recordMaps.get("documentos_fiscais.df_id_veic|10")!.relationType, "1:N");
});

test("B-LEG-M07-08 A8 (D-M02-7/D-M14-05): empresa antiga é filial da organização; sem de-para aprovado recusa", async () => {
  const repository = new MemoryRepository();
  repository.addBranch(tenantId, branchId);
  const runner = new LegacyFiscalArchiveRunner(repository);
  const base = input({ documentos_fiscais: [fiscalRow()] });
  await assert.rejects(runner.run({ ...base, sourceOrganizationMapVersion: undefined }), /legacy_import_decision_required:D-M14-05/);
  await assert.rejects(runner.run({ ...base, sourceOrganizationMap: {} }), /legacy_import_decision_required:D-M14-05:unmapped_empresa/);
  const foreign = randomUUID();
  repository.addBranch(randomUUID(), foreign);
  await assert.rejects(runner.run({ ...base, sourceOrganizationMap: { "2": foreign } }), /legacy_import_branch_outside_tenant:2$/);
  assert.equal(repository.commits.length, 0, "nada é escrito antes da decisão");

  const result = await runner.run({ ...base, sourceOrganizationMap: { "2": branchId } });
  assert.equal(result.batch.source_organization_map_version, "synthetic-approved-map-v1");
  assert.equal(repository.records.get("documentos_fiscais:1")!.branchId, branchId);
});

test("B-LEG-M07-08 A9: replay do lote não duplica registro, mapa nem pendência; retomada pula tabela commitada", async () => {
  const repository = new MemoryRepository();
  repository.addBranch(tenantId, branchId);
  const runner = new LegacyFiscalArchiveRunner(repository);
  const base = input({ documentos_fiscais: [fiscalRow({ df_id: "1" }), fiscalRow({ df_id: "2", df_status: "Autorizada" })], unid_fed: [ufRow("SP")] });
  repository.failOnTable = "unid_fed";
  await assert.rejects(runner.run(base), /synthetic_interruption/);
  assert.deepEqual(repository.batch!.checkpoint, { nextTableIndex: 2, lastTable: "tabela_servicos" });
  assert.equal(repository.records.size, 2);

  repository.failOnTable = undefined;
  const resumed = await runner.run({ ...base, existingBatchId: repository.batch!.id });
  assert.equal(resumed.batch.state, "done");
  assert.equal(resumed.counters.rowsRead, 3n);
  assert.equal(repository.records.size, 3);

  const before = { records: repository.records.size, maps: repository.recordMaps.size, issues: repository.issues.length };
  const replay = await runner.run({ ...base, existingBatchId: repository.batch!.id });
  assert.equal(replay.counters.rowsRead, 3n);
  assert.equal(replay.counters.rowsWritten, 2n);
  assert.equal(replay.counters.rowsHeld, 1n);
  assert.deepEqual({ records: repository.records.size, maps: repository.recordMaps.size, issues: repository.issues.length }, before);
});

test("B-LEG-M07-08 A10: data impossível não interrompe; fica nula, com original preservado e pendência contada", async () => {
  const repository = new MemoryRepository();
  repository.addBranch(tenantId, branchId);
  const result = await new LegacyFiscalArchiveRunner(repository).run(input({ documentos_fiscais: [fiscalRow({ df_emissao: "9930-01-01" })] }));
  const saved = repository.records.get("documentos_fiscais:1")!;
  assert.equal(saved.businessDate, null);
  assert.equal(saved.periodState, "undetermined");
  assert.equal(saved.payload.df_emissao, "9930-01-01");
  assert.equal(result.counters.rowsHeld, 1n);
  assert.ok(repository.issues.some((item) => item.issueCode === "DATE_IMPOSSIBLE"));
});

test("B-LEG-M07-08 A11: valor, delegacia zerada e marca de exclusão são preservados como no velho", async () => {
  const repository = new MemoryRepository();
  repository.addBranch(tenantId, branchId);
  await new LegacyFiscalArchiveRunner(repository).run(input({
    documentos_fiscais: [fiscalRow({ df_valor: "24568.2", df_apagado: "S" }), fiscalRow({ df_id: "2", df_valor: "" })],
  }));
  const first = repository.records.get("documentos_fiscais:1")!;
  assert.equal(first.payload.df_valor, "24568.2");
  assert.equal(first.payload.df_delegacia, "0");
  assert.equal(first.payload.df_apagado, "S");
  assert.equal(first.recordClass, "historical");
  assert.equal(repository.records.get("documentos_fiscais:2")!.payload.df_valor, "", "o vazio original é preservado como veio");
  assert.doesNotThrow(() => assertLegacyArchiveProjection("documentos_fiscais", first.payload));
});

test("B-LEG-M07-08 A12: tabela vazia é estrutura; alíquota da UF fica no histórico sem regra fiscal ativa", async () => {
  const repository = new MemoryRepository();
  repository.addBranch(tenantId, branchId);
  const result = await new LegacyFiscalArchiveRunner(repository).run(input({ unid_fed: [ufRow("SP")] }));
  const saved = repository.records.get("unid_fed:SP")!;
  assert.equal(saved.payload.uf_aliqinterna, "18");
  assert.equal(saved.sourceTable, "unid_fed");
  assert.equal(result.tables.find((table) => table.sourceTable === "tabela_servicos")!.sourceKeys.length, 0);
  assert.equal(repository.commits.some((commit) => commit.table === "tabela_servicos"), true, "a estrutura é commitada mesmo sem linhas");
  const plan = compileLegacyFiscalColumnPlan();
  assert.equal(plan.filter((column) => column.table === "tabela_servicos" && column.destination !== "structure_only").length, 0);
  assert.equal(plan.filter((column) => column.itemId === "unid_fed.uf_aliqinterna")[0]!.destination, "historical_record");
});

test("B-LEG-M07-08 A13: manifesto fecha; contagem divergente ou tabela fora do bloco recusa antes de escrever", async () => {
  const repository = new MemoryRepository();
  repository.addBranch(tenantId, branchId);
  const runner = new LegacyFiscalArchiveRunner(repository);
  const base = input({ documentos_fiscais: [fiscalRow()] });
  await assert.rejects(runner.run({ ...base, manifest: { ...base.manifest, documentos_fiscais: 31618 } }), /legacy_fiscal_table_count:documentos_fiscais:1:31618/);
  await assert.rejects(runner.run({ ...base, tables: base.tables.slice(0, 2) }), /legacy_fiscal_manifest_tables:missing=unid_fed/);
  await assert.rejects(
    runner.run({ ...base, tables: [...base.tables, { name: "documentos_fiscais", rows: [] }] as never }),
    /legacy_fiscal_manifest_duplicate_table/,
  );
  assert.equal(repository.commits.length, 0);
  assert.deepEqual([...LEGACY_FISCAL_ARCHIVE_TABLES], ["documentos_fiscais", "tabela_servicos", "unid_fed"]);
});

test("B-LEG-M07-08 A14: permissão de carga é da plataforma; papel de organização recebe 403", async () => {
  const service = new LegacyFiscalArchiveService(new LegacyFiscalArchiveRunner(new MemoryRepository()));
  const base = input({ documentos_fiscais: [fiscalRow()] });
  const forbidden = (error: unknown) => (error as { code?: string; statusCode?: number }).code === "platform_permission_required" && (error as { statusCode?: number }).statusCode === 403;
  assert.throws(() => service.run({ roles: ["tenant_admin"], permissions: ["platform:legacy-import:run"] }, base), forbidden);
  assert.throws(() => service.run({ roles: ["platform_admin"], permissions: [] }, base), forbidden);
  const repository = new MemoryRepository();
  repository.addBranch(tenantId, branchId);
  const allowed = new LegacyFiscalArchiveService(new LegacyFiscalArchiveRunner(repository));
  const result = await allowed.run({ roles: ["platform_admin"], permissions: ["platform:legacy-import:run"] }, base);
  assert.equal(result.batch.state, "done");
});

test("B-LEG-M07-08 A15: lote com bloqueio aberto preserva a carga mas não fecha", async () => {
  const repository = new MemoryRepository();
  repository.addBranch(tenantId, branchId);
  repository.openBlockingIssues = 1;
  await assert.rejects(new LegacyFiscalArchiveRunner(repository).run(input({ documentos_fiscais: [fiscalRow()] })), /legacy_import_blocking_issues_open/);
  assert.equal(repository.records.size, 1);
  assert.equal(repository.batch?.state, "running");
});

function input(rowsByTable: Partial<Record<(typeof LEGACY_FISCAL_ARCHIVE_TABLES)[number], readonly LegacySourceRow[]>>): RunLegacyFiscalArchiveInput {
  const tables = LEGACY_FISCAL_ARCHIVE_TABLES.map((name) => ({ name, rows: rowsByTable[name] ?? [] }));
  return {
    ...identity,
    tenantId,
    sourceSystem: "patio_legacy",
    tables,
    manifest: Object.fromEntries(tables.map((table) => [table.name, table.rows.length])),
    sourceOrganizationMapVersion: "synthetic-approved-map-v1",
    sourceOrganizationMap: { "2": branchId },
  };
}

function fiscalRow(overrides: Readonly<Record<string, unknown>> = {}): LegacySourceRow {
  return {
    df_id: "1",
    df_id_nota: "33250400000000000000000000000000000000000001",
    df_id_veic: "10",
    df_empresa: "2",
    df_setor: "3",
    df_patio: "4",
    df_uop: "5",
    df_delegacia: "0",
    df_placa: "AAA0000",
    df_modelo: "NFS-e",
    df_numero: "100",
    df_emissao: "2026-05-10",
    df_nome: "Tomador Sintetico",
    df_valor: "150.00",
    df_status: "Confirmada",
    df_apagado: "N",
    df_tipo: "NFS-e",
    df_serv: "1.01",
    df_json: JSON.stringify({ numero: "100", situacao: "CONCLUIDO" }),
    ...overrides,
  };
}

function ufRow(uf: string): LegacySourceRow {
  return { uf_uf: uf, uf_cod_ibge: "35", uf_aliqinterna: "18" };
}

type StoredRecord = {
  readonly id: string;
  readonly sourceTable: string;
  readonly sourceKey: string;
  readonly recordClass: string;
  readonly periodState: string;
  readonly businessDate: Date | null;
  readonly branchId: string | null;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly integritySha256: string;
};

class MemoryRepository implements LegacyImportRepository {
  batch?: LegacyImportBatch;
  readonly records = new Map<string, StoredRecord>();
  readonly recordMaps = new Map<string, { sourceTable: string; sourceKey: string; targetModel: string; targetId: string; relationType: string }>();
  readonly issues: { sourceTable: string; sourceKeyRef: string; issueCode: string; severity: string; reason: string }[] = [];
  readonly commits: { table: string; counters: CommitLegacyImportTableInput["counters"] }[] = [];
  failOnTable?: string;
  openBlockingIssues = 0;
  private readonly branches = new Map<string, Set<string>>();

  addBranch(tenant: string, branch: string): void {
    const set = this.branches.get(tenant) ?? new Set<string>();
    set.add(branch.toLowerCase());
    this.branches.set(tenant, set);
  }

  async createBatch(_tenantId: string, input: CreateLegacyImportBatchInput): Promise<LegacyImportBatch> {
    const now = new Date();
    this.batch = {
      id: randomUUID(), tenant_id: tenantId, source_snapshot: input.sourceSnapshot, extractor_version: input.extractorVersion,
      transformer_version: input.transformerVersion, dictionary_version: input.dictionaryVersion, scope: input.scope,
      source_organization_map_version: input.sourceOrganizationMapVersion ?? null, state: "planned", checkpoint: null,
      rows_read: 0n, rows_written: 0n, rows_held: 0n, rows_skipped_structure_only: 0n, started_at: null, finished_at: null,
      operator_id: null, created_by: null, updated_by: null, created_at: now, updated_at: now,
    };
    return this.batch;
  }

  async findBatch(): Promise<LegacyImportBatch | null> {
    return this.batch ?? null;
  }

  async resumeBatch(_tenantId: string, _batchId: string, input: ResumeLegacyImportBatchInput): Promise<LegacyImportBatch> {
    this.batch = {
      ...this.batch!,
      checkpoint: input.checkpoint,
      state: input.state,
      rows_read: input.counters.rowsRead,
      rows_written: input.counters.rowsWritten,
      rows_held: input.counters.rowsHeld,
      rows_skipped_structure_only: input.counters.rowsSkippedStructureOnly,
      finished_at: input.finishedAt ?? null,
    };
    return this.batch;
  }

  async commitTable(_tenantId: string, input: CommitLegacyImportTableInput) {
    if (this.failOnTable === input.table) throw new Error("synthetic_interruption");
    this.commits.push({ table: input.table, counters: input.counters });
    const saved: HistoricalRecord[] = [];
    for (const record of input.records) {
      const key = `${record.sourceTable}:${record.sourceKey}`;
      const existing = this.records.get(key);
      if (existing) {
        assert.equal(existing.integritySha256, record.integritySha256, "replay não muda o registro");
      } else {
        this.records.set(key, {
          id: randomUUID(),
          sourceTable: record.sourceTable,
          sourceKey: record.sourceKey,
          recordClass: record.recordClass,
          periodState: record.periodState,
          businessDate: record.businessDate,
          branchId: record.branchId ?? null,
          payload: record.payload,
          integritySha256: record.integritySha256,
        });
      }
      const stored = this.records.get(key)!;
      saved.push({ id: stored.id, source_key: stored.sourceKey } as HistoricalRecord);
      for (const map of record.recordMaps) {
        const mapKey = `${map.sourceTable}|${map.sourceKey}`;
        if (!this.recordMaps.has(mapKey)) {
          this.recordMaps.set(mapKey, { sourceTable: map.sourceTable, sourceKey: map.sourceKey, targetModel: "HistoricalRecord", targetId: stored.id, relationType: map.relationType });
        }
      }
    }
    for (const issue of input.issues) {
      if (!this.issues.some((item) => item.sourceTable === issue.sourceTable && item.sourceKeyRef === issue.sourceKeyRef && item.issueCode === issue.issueCode)) {
        this.issues.push({ ...issue });
      }
    }
    this.batch = {
      ...this.batch!,
      checkpoint: { nextTableIndex: input.nextTableIndex, lastTable: input.table },
      state: "running",
      rows_read: input.counters.rowsRead,
      rows_written: input.counters.rowsWritten,
      rows_held: input.counters.rowsHeld,
      rows_skipped_structure_only: input.counters.rowsSkippedStructureOnly,
    };
    return { batch: this.batch, records: saved };
  }

  async listTenantBranches(tenant: string, branchIds: readonly string[]) {
    const own = this.branches.get(tenant) ?? new Set<string>();
    return branchIds.filter((id) => own.has(id.toLowerCase())).map((id) => ({ id, kind: "FILIAL", status: "active" }));
  }
  async readLegacyImportBranchBinding(): Promise<string | null> { return null; }

  async countOpenBlockingIssues(): Promise<number> {
    return this.openBlockingIssues;
  }

  async putRecordMap(): Promise<LegacyRecordMap> {
    throw new Error("not_used");
  }

  async persistDictionaryEntry(): Promise<void> {
    throw new Error("not_used");
  }

  async listRecordMapsBySource(): Promise<readonly LegacyRecordMap[]> {
    return [];
  }

  async listRecordMapsByNormalizedSource(): Promise<readonly LegacyRecordMap[]> {
    return [];
  }
}
