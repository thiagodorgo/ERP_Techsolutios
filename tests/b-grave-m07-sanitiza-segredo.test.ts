// B-GRAVE-M07-SANITIZA-SEGREDO — segredo composto do emissor removido antes de ir para o arquivo
// T-01 a T-04, em memória, sem banco e sem rede. Espelha os helpers de tests/legacy-fiscal-archive-load.test.ts.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { HistoricalRecord, LegacyImportBatch, LegacyRecordMap } from "@prisma/client";

import { assertLegacyArchiveProjection } from "../src/modules/legacy-archive/legacy-archive.types.js";
import {
  LEGACY_FISCAL_ARCHIVE_TABLES,
  LegacyFiscalArchiveRunner,
  sanitizeLegacyFiscalJson,
  type RunLegacyFiscalArchiveInput,
} from "../src/modules/legacy-import/importers/fiscal-documents.js";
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

const SECRET = "segredo-composto-sintetico";

test("B-GRAVE-M07-SANITIZA-SEGREDO T1: os quatro nomes compostos de segredo saem do df_json em toda variante de caixa e separador", () => {
  const json = JSON.stringify({
    numero: "100",
    client_secret: SECRET,
    clientSecret: SECRET,
    "client-secret": SECRET,
    senhaCertificado: SECRET,
    senha_certificado: SECRET,
    "x-api-key": SECRET,
    "X-Api-Key": SECRET,
    x_api_key: SECRET,
    chave_privada: SECRET,
    chavePrivada: SECRET,
    "chave-privada": SECRET,
    nested: {
      client_secret: SECRET,
      numero: "100",
    },
  });
  const result = sanitizeLegacyFiscalJson(json);
  const parsed = JSON.parse(result.value!);
  assert.equal(parsed.numero, "100");
  assert.equal("client_secret" in parsed, false);
  assert.equal("clientSecret" in parsed, false);
  assert.equal("client-secret" in parsed, false);
  assert.equal("senhaCertificado" in parsed, false);
  assert.equal("senha_certificado" in parsed, false);
  assert.equal("x-api-key" in parsed, false);
  assert.equal("X-Api-Key" in parsed, false);
  assert.equal("x_api_key" in parsed, false);
  assert.equal("chave_privada" in parsed, false);
  assert.equal("chavePrivada" in parsed, false);
  assert.equal("chave-privada" in parsed, false);
  assert.equal(typeof parsed.nested, "object");
  assert.equal("client_secret" in parsed.nested, false);
  assert.equal(parsed.nested.numero, "100");
  assert.equal(result.credentialRemoved, true);
  const text = JSON.stringify(parsed);
  assert.equal(text.includes(SECRET), false, "nenhum valor sintetico de segredo no resultado");
});

test("B-GRAVE-M07-SANITIZA-SEGREDO T2: chave de acesso da nota e campos de negocio ficam intactos, sem falso positivo", () => {
  const chaveAcesso = "33250400000000000000000000000000000000000001";
  const json = JSON.stringify({
    chave_acesso: chaveAcesso,
    client_id: "cliente-123",
    numero: "100",
    valor: "150.00",
    situacao: "CONCLUIDO",
  });
  const result = sanitizeLegacyFiscalJson(json);
  assert.equal(result.credentialRemoved, false);
  const parsed = JSON.parse(result.value!);
  assert.equal(parsed.chave_acesso, chaveAcesso);
  assert.equal(parsed.client_id, "cliente-123");
  assert.equal(parsed.numero, "100");
  assert.equal(parsed.valor, "150.00");
  assert.equal(parsed.situacao, "CONCLUIDO");
});

test("B-GRAVE-M07-SANITIZA-SEGREDO T3: pela carga real, segredo composto nunca chega ao registro e CREDENTIAL_REMOVED sai info sem segurar a nota", async () => {
  const repository = new MemoryRepository();
  repository.addBranch(tenantId, branchId);
  const result = await new LegacyFiscalArchiveRunner(repository).run(input({
    documentos_fiscais: [fiscalRow({
      df_json: JSON.stringify({
        numero: "100",
        client_secret: SECRET,
        nested: { senhaCertificado: SECRET },
        chave_acesso: "33250400000000000000000000000000000000000001",
      }),
    })],
  }));
  const saved = repository.records.get("documentos_fiscais:1")!;
  const text = JSON.stringify(saved.payload);
  assert.equal(text.includes(SECRET), false, "nenhum valor de segredo no payload");
  const parsedDfJson = JSON.parse(String(saved.payload.df_json));
  assert.equal("client_secret" in parsedDfJson, false);
  assert.equal(typeof parsedDfJson.nested, "object");
  assert.equal("senhaCertificado" in parsedDfJson.nested, false);
  assert.equal(parsedDfJson.chave_acesso, "33250400000000000000000000000000000000000001");
  const issue = repository.issues.find((item) => item.issueCode === "CREDENTIAL_REMOVED")!;
  assert.equal(issue.severity, "info");
  assert.equal(result.counters.rowsHeld, 0n, "sanitizacao esperada nao e pendencia");
  assert.equal(result.counters.rowsWritten, 1n);
  assert.doesNotThrow(() => assertLegacyArchiveProjection("documentos_fiscais", saved.payload));
});

test("B-GRAVE-M07-SANITIZA-SEGREDO T4: segredo composto dentro de JSON embutido em texto tambem sai", () => {
  const innerJson = JSON.stringify({ client_secret: SECRET, numero: "100" });
  const outer = JSON.stringify({ payload: innerJson, situacao: "CONCLUIDO" });
  const result = sanitizeLegacyFiscalJson(outer);
  assert.equal(result.credentialRemoved, true);
  const parsed = JSON.parse(result.value!);
  const innerParsed = JSON.parse(parsed.payload);
  assert.equal("client_secret" in innerParsed, false);
  assert.equal(innerParsed.numero, "100");
  const text = JSON.stringify(parsed);
  assert.equal(text.includes(SECRET), false);
});

// --- helpers (espelho de tests/legacy-fiscal-archive-load.test.ts) ---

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
    actorUserId: null,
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
    } as LegacyImportBatch;
    return this.batch!;
  }

  async commitTable(_tenantId: string, input: CommitLegacyImportTableInput): Promise<{ readonly batch: LegacyImportBatch; readonly records: readonly HistoricalRecord[] }> {
    if (this.failOnTable === input.table) throw new Error("synthetic_interruption");
    this.commits.push({ table: input.table, counters: input.counters });
    const saved: HistoricalRecord[] = [];
    for (const record of input.records) {
      const key = record.sourceTable + ":" + record.sourceKey;
      const existing = this.records.get(key);
      if (existing) {
        assert.equal(existing.integritySha256, record.integritySha256, "replay nao muda o registro");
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
        const mapKey = map.sourceTable + "|" + map.sourceKey;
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

  async assertBranchInsideTenant(_tenantId: string, _branchId: string): Promise<void> {
    const set = this.branches.get(_tenantId);
    if (!set?.has(_branchId.toLowerCase())) throw new Error("legacy_import_branch_outside_tenant:" + _branchId);
  }

  async listTenantBranchIds(tenant: string, branchIds: readonly string[]): Promise<readonly string[]> {
    const own = this.branches.get(tenant) ?? new Set<string>();
    return branchIds.filter((id) => own.has(id.toLowerCase()));
  }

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
