// B-LEG-M10-06a (C3/C4/C5) — acervo de pagamentos + fiscais M10: credencial fora, identidade de
// liquidação estável, conflito de liquidação opaco e alvo de dinheiro não zerado fora do caminho
// E4(a). Em memória: a reconciliação roda na memória antes do `commitTable`, exatamente como arquivo
// fiscal; nada aqui toca banco nem compõe dinheiro real (mantra D-DONO-1412).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import type { HistoricalRecord, LegacyImportBatch, LegacyRecordMap } from "@prisma/client";

import { LegacyImportBatchRunner } from "../src/modules/legacy-import/import-batch.runner.js";
import { compileLegacyColumnPlan, type LegacyColumnInventoryRow } from "../src/modules/legacy-import/legacy-column-plan.js";
import {
  transformLegacyM10PaymentsFiscal,
  toLegacyM10ReconciliationSnapshot,
  type LegacyM10Source,
  type LegacyM10SourceRow,
} from "../src/modules/legacy-import/importers/m10.import.js";
import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";
import type {
  CommitLegacyImportTableInput,
  CreateLegacyImportBatchInput,
  LegacyImportRepository,
  ResumeLegacyImportBatchInput,
} from "../src/modules/legacy-import/legacy-import.types.js";

const tenantId = randomUUID();
const identity = {
  sourceSnapshot: "synthetic-sha256",
  extractorVersion: "v1",
  transformerVersion: "v1",
  dictionaryVersion: "v1",
  scope: "archive" as const,
};

// Mesmo manifesto fechado do M14 (27 tabelas) usado na fatia 04a; as linhas do M10 ficam fora do
// manifesto, dentro de `m10Projection`, como o projector M02.
const columns = compileLegacyColumnPlan(readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m14.csv", import.meta.url), "utf8")
  .replaceAll("\r\n", "\n").trimEnd().split("\n").slice(1).map((line): LegacyColumnInventoryRow => {
    const fields = line.split(";");
    return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
  }));
const byTable = new Map<string, typeof columns>();
for (const column of columns) byTable.set(column.table, [...(byTable.get(column.table) ?? []), column]);
const emptyTables = [...byTable.keys()].sort().map((name) => ({
  name,
  keyColumns: [byTable.get(name)!.find((column) => column.destination !== "structure_only" && column.destination !== "money_transport")?.column ?? byTable.get(name)![0]!.column],
  rows: [] as readonly Record<string, unknown>[],
}));
const manifest = Object.fromEntries(emptyTables.map((table) => [table.name, 0]));

function m10Input(source: LegacyM10Source) {
  return {
    ...identity,
    tenantId,
    sourceSystem: "patio_legacy",
    columns,
    tables: emptyTables,
    manifest,
    sourceOrganizationMapVersion: "synthetic-approved-map-v1",
    sourceOrganizationMap: {},
    m10Projection: source,
  };
}

function paymentRow(overrides: Readonly<Record<string, unknown>> = {}): LegacyM10SourceRow {
  return {
    pag_id: "1",
    pag_processo: "PRC-2026-0001",
    pag_conta: "conta-001",
    pag_mes: "2026-05",
    pag_beneficiario: "42392377800",
    pag_calculado: "150.00",
    pag_cobrado: "150.00",
    pag_pago: "150.00",
    pag_liquido: "150.00",
    pag_estornado: "0.00",
    pag_saldo: "0.00",
    pag_data: "2026-05-10",
    pag_gateway_token: "gw-token-secreto",
    ...overrides,
  };
}

function stornoRow(overrides: Readonly<Record<string, unknown>> = {}): LegacyM10SourceRow {
  return {
    est_id: "1",
    est_processo: "PRC-2026-0002",
    est_conta: "conta-002",
    est_mes: "2026-05",
    est_beneficiario: "reed-de-ogrz",
    est_valor: "25.00",
    est_data: "2026-05-11",
    est_pagamento: "1",
    est_credencial: "",
    ...overrides,
  };
}

function webhookRow(overrides: Readonly<Record<string, unknown>> = {}): LegacyM10SourceRow {
  return {
    wh_id: "1",
    wh_pagamento: "1",
    wh_evento: "payment.succeeded",
    wh_data: "2026-05-10",
    wh_secret: "wh-secret-sintetico",
    ...overrides,
  };
}

function notaFiscalRow(overrides: Readonly<Record<string, unknown>> = {}): LegacyM10SourceRow {
  return {
    nf_id: "1",
    nf_chave: "33260500000000000000000000000000000000000001",
    nf_tipo: "NFS-e",
    nf_serie: "1",
    nf_status: "AUTORIZADA",
    nf_processo: "PRC-2026-0001",
    nf_valor: "150.00",
    nf_data: "2026-05-10",
    nf_credencial: "",
    ...overrides,
  };
}

test("T-06A-01: pagamento vira registro do arquivo M10 com credencial fora e contador fechado", async () => {
  const repository = new MemoryRepository();
  const runner = new LegacyImportBatchRunner(repository);
  const batch = await runner.run(m10Input({ payments: [paymentRow()] }));

  assert.equal(batch.state, "done");
  const record = repository.records.get("m10_pagamentos:1")!;
  assert.ok(record, "o pagamento vira registro do arquivo");
  assert.equal(record.sourceTable, "m10_pagamentos");
  assert.equal(record.sourceKey, "1");
  assert.equal(record.recordClass, "historical");
  assert.equal(record.periodState, "historical");
  assert.equal(record.payloadSchemaVersion, "m10_pagamentos@1");
  assert.match(record.integritySha256, /^[0-9a-f]{64}$/);

  const text = JSON.stringify(record.payload);
  assert.equal(text.includes("gw-token-secreto"), false, "nenhum valor de credencial no payload");
  const issue = repository.issues.find((item) => item.issueCode === "CREDENTIAL_REMOVED")!;
  assert.equal(issue.severity, "info");
  assert.equal(issue.sourceTable, "m10_pagamentos");
  assert.match(issue.sourceKeyRef, /^[0-9a-f]{64}$/, "a pendência usa chave opaca, nunca a chave de origem");
  assert.equal(String(issue.reason).includes("gw-token-secreto"), false);

  const map = repository.recordMaps.get("m10_pagamentos|1")!;
  assert.equal(map.targetModel, "HistoricalRecord");
  assert.equal(map.relationType, "1:1");
  assert.equal(map.targetId, record.id);

  assert.equal(batch.rows_read, 1n);
  assert.equal(batch.rows_written, 1n);
  assert.equal(batch.rows_held, 0n);
  assert.deepEqual((batch.checkpoint as Record<string, unknown>).m10, { total: 1, written: 1, held: 0 });
});

test("T-06A-02: identidade de liquidação estável deduplica o mesmo assentamento sem travar", async () => {
  const repository = new MemoryRepository();
  const runner = new LegacyImportBatchRunner(repository);
  const batch = await runner.run(m10Input({ payments: [paymentRow(), paymentRow()] }));

  assert.equal(batch.state, "done");
  assert.equal(repository.records.size, 1, "mesma chave de liquidação só grava um registro");
  assert.equal(batch.rows_read, 2n);
  assert.equal(batch.rows_written, 2n);
  assert.equal(batch.rows_held, 0n);
  assert.deepEqual((batch.checkpoint as Record<string, unknown>).m10, { total: 2, written: 2, held: 0 });

  const result = transformLegacyM10PaymentsFiscal({ payments: [paymentRow(), paymentRow()] });
  const report = reconcileLegacySnapshot(toLegacyM10ReconciliationSnapshot(randomUUID(), result));
  assert.equal(report.status, "ready");
  assert.equal(report.money.uniqueSettlements, 1);
  assert.equal(report.money.duplicateSettlementsIgnored, 1);
});

test("T-06A-03: liquidação igual com valor divergente recusa com chave opaca antes de gravar", async () => {
  const repository = new MemoryRepository();
  const runner = new LegacyImportBatchRunner(repository);
  const source = {
    payments: [paymentRow({ pag_id: "1" }), paymentRow({ pag_id: "2", pag_pago: "140.00" })],
  };

  const error = await runner.run(m10Input(source)).then(() => null, (reason: Error) => reason);
  assert.ok(error instanceof Error, "o conflito de liquidação derruba a carga");
  assert.match(error!.message, /conflicting_duplicate_settlement: sha256:[0-9a-f]{24}/);
  assert.equal(error!.message.includes("42392377800"), false, "identidade opaca, nunca o beneficiário em claro");
  assert.equal(error!.message.includes("PRC-2026-0001"), false);
  assert.equal(error!.message.includes("conta-001"), false);

  assert.equal(repository.records.size, 0, "nada é gravado antes da reconciliação");
  assert.equal(repository.commits.some((commit) => commit.table === "m10_payments_fiscal"), false);
});

test("T-06A-04: pagamento + storno + nota fiscal reconciliam prontos com alvo igual à origem", () => {
  const result = transformLegacyM10PaymentsFiscal({
    payments: [paymentRow()],
    stornos: [stornoRow()],
    webhooks: [webhookRow()],
    notasFiscais: [notaFiscalRow()],
  });
  const report = reconcileLegacySnapshot(toLegacyM10ReconciliationSnapshot(randomUUID(), result));

  assert.equal(report.status, "ready");
  const payment = result.money.find((row) => row.group.process === "PRC-2026-0001")!;
  assert.equal(payment.recordClass, "legacy_payment", "fora da mutação E4(a) o dinheiro segue a origem");
  assert.equal(report.money.totals.paid.differenceCents, "0");
  assert.equal(report.money.totals.refunded.sourceCents, "2500", "estorno entra no campo de estorno");
  assert.equal(report.fiscal.differenceCount, 0);
  const group = report.fiscal.groups[0]!;
  assert.equal(group.type, "NFS-e");
  assert.equal(group.series, "1");
  assert.equal(group.status, "AUTORIZADA");
  assert.equal(group.sourceCount, 1);
  assert.equal(group.targetCount, 1);
  assert.equal(result.records.length, 4, "pagamento, estorno, webhook e nota viram registro");
});

// -----------------------------------------------------------------------------------------------
// Repositório em memória (modelo de tests/legacy-fiscal-archive-load.test.ts), com a coluna
// `payloadSchemaVersion` preservada para a suíte de arquivo M10.
// -----------------------------------------------------------------------------------------------

type StoredRecord = {
  readonly id: string;
  readonly sourceTable: string;
  readonly sourceKey: string;
  readonly recordClass: string;
  readonly periodState: string;
  readonly businessDate: Date | null;
  readonly branchId: string | null;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly payloadSchemaVersion: string;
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
          payloadSchemaVersion: record.payloadSchemaVersion,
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

  async listTenantBranches(_tenant: string, branchIds: readonly string[]) {
    return branchIds.map((id) => ({ id, kind: "FILIAL", status: "active" }));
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