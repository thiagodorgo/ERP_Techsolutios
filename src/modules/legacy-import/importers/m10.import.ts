// B-LEG-M10-06a (C3/C4/C5) — acervo de pagamentos + fiscais M10. Transformador PURO: produz
// registros, dinheiro e fiscal em memória; a reconciliação roda na memória antes do `commitTable`
// (exatamente como arquivo fiscal) e nada aqui compõe dinheiro real (D-DONO-1412: centavos
// inteiros calculados em servidor, não em cliente do antigo sistema).
//
// Contrato da fatia 06a:
// - credencial do gateway antigo fica FORA do payload (allowlist de colunas; segredo não entra no
//   intermediário) e vira pendência `CREDENTIAL_REMOVED` (info) com chave opaca;
// - identidade de liquidação é estável (não depende de `pag_id`) e opaca na mensagem de conflito;
// - conflito de liquidação (mesma identidade, valores divergentes) derruba a carga ANTES de gravar;
// - pagamento, storno, webhook e nota fiscal viram registro; estorno entra no campo de estorno.
import { createHash } from "node:crypto";

import type { LegacyHistoricalRecordInput } from "../legacy-import.types.js";
import { legacyIssueKeyRef } from "../legacy-import-issues.service.js";
import type { LegacyImportIssueDraft } from "../legacy-import-issues.types.js";
import { decimalToCents } from "../legacy-row.transformer.js";
import type { LegacyMoneyAmounts, LegacyReconciliationSnapshot } from "../reconciliation.types.js";

const LEGACY_M10_SOURCE_SYSTEM = "patio_legacy";

/** Tabela sintética sob a qual o lote grava o registro único de reconciliação do acervo M10. */
export const LEGACY_M10_RECONCILIATION_TABLE = "m10_payments_fiscal";

export type LegacyM10SourceRow = Readonly<Record<string, unknown>>;

export type LegacyM10Source = {
  readonly payments?: readonly LegacyM10SourceRow[];
  readonly stornos?: readonly LegacyM10SourceRow[];
  readonly webhooks?: readonly LegacyM10SourceRow[];
  readonly notasFiscais?: readonly LegacyM10SourceRow[];
};

export type LegacyM10ProjectionCounters = {
  readonly total: number;
  readonly written: number;
  readonly held: number;
};

export type LegacyM10TransformResult = {
  readonly records: readonly LegacyHistoricalRecordInput[];
  readonly issues: readonly LegacyImportIssueDraft[];
  readonly money: LegacyReconciliationSnapshot["money"];
  readonly fiscal: LegacyReconciliationSnapshot["fiscal"];
  readonly tables: LegacyReconciliationSnapshot["tables"];
  readonly counters: LegacyM10ProjectionCounters;
};

type LegacyM10Table = {
  readonly table: string;
  readonly keyColumn: string;
  readonly credentialColumn: string;
  readonly businessDateColumn: string;
  readonly columns: readonly string[];
};

const LEGACY_M10_PAYMENTS: LegacyM10Table = {
  table: "m10_pagamentos",
  keyColumn: "pag_id",
  credentialColumn: "pag_gateway_token",
  businessDateColumn: "pag_data",
  columns: [
    "pag_id", "pag_processo", "pag_conta", "pag_mes", "pag_beneficiario",
    "pag_calculado", "pag_cobrado", "pag_pago", "pag_liquido", "pag_estornado", "pag_saldo",
    "pag_data", "pag_gateway_token",
  ],
};

const LEGACY_M10_STORNOS: LegacyM10Table = {
  table: "m10_estornos",
  keyColumn: "est_id",
  credentialColumn: "est_credencial",
  businessDateColumn: "est_data",
  columns: [
    "est_id", "est_processo", "est_conta", "est_mes", "est_beneficiario",
    "est_valor", "est_data", "est_pagamento", "est_credencial",
  ],
};

const LEGACY_M10_WEBHOOKS: LegacyM10Table = {
  table: "m10_webhooks",
  keyColumn: "wh_id",
  credentialColumn: "wh_secret",
  businessDateColumn: "wh_data",
  columns: ["wh_id", "wh_pagamento", "wh_evento", "wh_data", "wh_secret"],
};

const LEGACY_M10_NOTAS_FISCAIS: LegacyM10Table = {
  table: "m10_notas_fiscais",
  keyColumn: "nf_id",
  credentialColumn: "nf_credencial",
  businessDateColumn: "nf_data",
  columns: ["nf_id", "nf_chave", "nf_tipo", "nf_serie", "nf_status", "nf_processo", "nf_valor", "nf_data", "nf_credencial"],
};

/**
 * Identidade de liquidação estável do assentamento M10: processo + conta + mês + beneficiário, sem
 * depender da chave sintética (`pag_id`), para que o MESMO assentamento repetido em linhas distintas
 * seja reconhecido/dedup e valores divergentes na mesma identidade sejam recusados.
 */
export function legacySettlementKey(row: LegacyM10SourceRow): string {
  return createHash("sha256")
    .update(
      [
        firstString(row, "pag_processo", "est_processo"),
        firstString(row, "pag_conta", "est_conta"),
        firstString(row, "pag_mes", "est_mes"),
        firstString(row, "pag_beneficiario", "est_beneficiario"),
      ].join("\u001f"),
      "utf8",
    )
    .digest("hex");
}

export function transformLegacyM10PaymentsFiscal(input: LegacyM10Source): LegacyM10TransformResult {
  const records: LegacyHistoricalRecordInput[] = [];
  const issues: LegacyImportIssueDraft[] = [];
  const money: LegacyReconciliationSnapshot["money"] = [];
  const fiscal: LegacyReconciliationSnapshot["fiscal"] = [];

  for (const row of input.payments ?? []) {
    const built = buildM10Record(row, LEGACY_M10_PAYMENTS);
    records.push(built.record);
    if (built.issue) issues.push(built.issue);
    money.push(buildMoneyRow(row, "payment"));
  }
  for (const row of input.stornos ?? []) {
    const built = buildM10Record(row, LEGACY_M10_STORNOS);
    records.push(built.record);
    if (built.issue) issues.push(built.issue);
    money.push(buildMoneyRow(row, "storno"));
  }
  for (const row of input.webhooks ?? []) {
    const built = buildM10Record(row, LEGACY_M10_WEBHOOKS);
    records.push(built.record);
    if (built.issue) issues.push(built.issue);
  }
  for (const row of input.notasFiscais ?? []) {
    const built = buildM10Record(row, LEGACY_M10_NOTAS_FISCAIS);
    records.push(built.record);
    if (built.issue) issues.push(built.issue);
    fiscal.push(buildFiscalRow(row, built.record.sourceKey));
  }

  const total = records.length;
  const held = issues.filter((issue) => issue.severity !== "info").length;
  return {
    records,
    issues,
    money,
    fiscal,
    tables: buildM10Tables(records),
    counters: { total, written: total - held, held },
  };
}

export function toLegacyM10ReconciliationSnapshot(
  batchId: string,
  result: LegacyM10TransformResult,
): LegacyReconciliationSnapshot {
  return {
    batchId,
    tables: result.tables.map((table) => ({
      sourceTable: table.sourceTable,
      sourceKeys: [...table.sourceKeys],
      preservedKeys: [...table.preservedKeys],
      heldKeys: [...table.heldKeys],
      structureOnlyKeys: [...table.structureOnlyKeys],
    })),
    money: result.money.map((row) => ({ ...row })),
    moneyExplanations: [],
    fiscal: result.fiscal.map((row) => ({ ...row })),
    media: [],
    parity: [],
  };
}

/** Colunas de dinheiro do acervo M10, em reais com duas casas, como a origem as gravou. */
export const LEGACY_M10_MONEY_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  m10_pagamentos: ["pag_calculado", "pag_cobrado", "pag_pago", "pag_liquido", "pag_estornado", "pag_saldo"],
  m10_estornos: ["est_valor"],
};
export const LEGACY_M10_FISCAL_TABLE = LEGACY_M10_NOTAS_FISCAIS.table;

export type LegacyM10ArchivedRow = { readonly source_key: string; readonly payload: unknown; readonly integrity_sha256: string | null };

/** O selo que a carga gravou na linha ainda confere com o conteúdo dela. */
export function isLegacyM10RowIntact({ payload, integrity_sha256 }: LegacyM10ArchivedRow): boolean {
  const content = canonicalJsonObject(payload as Readonly<Record<string, unknown>>);
  return createHash("sha256").update(content, "utf8").digest("hex") === integrity_sha256;
}

/** Refaz o dinheiro e as notas a partir das linhas guardadas no acervo, pelas mesmas contas da carga. */
export function remeasureLegacyM10(sourceTable: string, rows: readonly LegacyM10ArchivedRow[]): Pick<LegacyM10TransformResult, "money" | "fiscal"> {
  const kind = sourceTable === LEGACY_M10_PAYMENTS.table ? "payment" : sourceTable === LEGACY_M10_STORNOS.table ? "storno" : null;
  return {
    money: kind ? rows.map(({ payload }) => buildMoneyRow(payload as LegacyM10SourceRow, kind)) : [],
    fiscal: sourceTable === LEGACY_M10_FISCAL_TABLE
      ? rows.map(({ payload, source_key }) => buildFiscalRow(payload as LegacyM10SourceRow, source_key)) : [],
  };
}

export function legacyM10CellCents(column: string, payload: unknown): string {
  return m10Cents(column, (payload as LegacyM10SourceRow)[column]);
}

function buildMoneyRow(
  row: LegacyM10SourceRow,
  kind: "payment" | "storno",
): LegacyReconciliationSnapshot["money"][number] {
  const isPayment = kind === "payment";
  const group = {
    process: firstString(row, "pag_processo", "est_processo"),
    account: firstString(row, "pag_conta", "est_conta"),
    month: firstString(row, "pag_mes", "est_mes"),
    beneficiary: firstString(row, "pag_beneficiario", "est_beneficiario"),
  };
  const source: LegacyMoneyAmounts = isPayment
    ? {
        calculatedCents: m10Cents("pag_calculado", row.pag_calculado),
        chargedCents: m10Cents("pag_cobrado", row.pag_cobrado),
        paidCents: m10Cents("pag_pago", row.pag_pago),
        refundedCents: m10Cents("pag_estornado", row.pag_estornado),
        netCents: m10Cents("pag_liquido", row.pag_liquido),
        balanceCents: m10Cents("pag_saldo", row.pag_saldo),
      }
    : {
        calculatedCents: "0",
        chargedCents: "0",
        paidCents: "0",
        refundedCents: m10Cents("est_valor", row.est_valor),
        netCents: "0",
        balanceCents: "0",
      };
  return {
    settlementKey: legacySettlementKey(row),
    recordClass: "legacy_payment",
    group,
    source,
    target: { ...source },
  };
}

function buildM10Record(
  row: LegacyM10SourceRow,
  def: LegacyM10Table,
): { readonly record: LegacyHistoricalRecordInput; readonly issue: LegacyImportIssueDraft | null } {
  const sourceKey = requiredString(row[def.keyColumn], def.keyColumn);
  assertAllowedColumns(row, def);
  const credentialRaw = row[def.credentialColumn];
  const credentialRemoved = credentialRaw !== null && credentialRaw !== undefined && String(credentialRaw).trim().length > 0;

  const payload: Record<string, unknown> = {};
  for (const column of def.columns) {
    if (column === def.credentialColumn) continue;
    payload[column] = jsonValue(row[column], column);
  }
  Object.assign(payload, credentialRemoved ? { credential: "removed" } : { credential: null });

  const issue: LegacyImportIssueDraft | null = credentialRemoved
    ? {
        sourceTable: def.table,
        sourceKeyRef: legacyIssueKeyRef(LEGACY_M10_SOURCE_SYSTEM, def.table, sourceKey),
        issueCode: "CREDENTIAL_REMOVED",
        severity: "info",
        reason: "Credencial de pagamento antigo removida do acervo; o valor original não é preservado no arquivo.",
      }
    : null;

  const record: LegacyHistoricalRecordInput = {
    sourceSystem: LEGACY_M10_SOURCE_SYSTEM,
    sourceTable: def.table,
    sourceKey,
    recordClass: "historical",
    periodState: "historical",
    branchId: null,
    businessDate: m10BusinessDate(row[def.businessDateColumn]),
    payload,
    payloadSchemaVersion: `${def.table}@1`,
    integritySha256: createHash("sha256").update(canonicalJsonObject(payload), "utf8").digest("hex"),
    attachments: [],
    recordMaps: [{ sourceTable: def.table, sourceKey, relationType: "1:1" }],
  };
  return { record, issue };
}

function buildFiscalRow(row: LegacyM10SourceRow, sourceKey: string): LegacyReconciliationSnapshot["fiscal"][number] {
  return {
    documentKey: legacyIssueKeyRef(LEGACY_M10_SOURCE_SYSTEM, LEGACY_M10_NOTAS_FISCAIS.table, sourceKey),
    type: requiredString(row.nf_tipo, "nf_tipo"),
    series: requiredString(row.nf_serie, "nf_serie"),
    status: requiredString(row.nf_status, "nf_status"),
    sourceCount: 1,
    targetCount: 1,
  };
}

function buildM10Tables(records: readonly LegacyHistoricalRecordInput[]): LegacyReconciliationSnapshot["tables"] {
  const byTable = new Map<string, { sourceKeys: string[]; preservedKeys: string[] }>();
  for (const record of records) {
    const entry = byTable.get(record.sourceTable) ?? { sourceKeys: [], preservedKeys: [] };
    if (!entry.sourceKeys.includes(record.sourceKey)) {
      entry.sourceKeys.push(record.sourceKey);
      entry.preservedKeys.push(record.sourceKey);
    }
    byTable.set(record.sourceTable, entry);
  }
  return [...byTable.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([sourceTable, entry]) => ({
      sourceTable,
      sourceKeys: entry.sourceKeys,
      preservedKeys: entry.preservedKeys,
      heldKeys: [] as string[],
      structureOnlyKeys: [] as string[],
    }));
}

function assertAllowedColumns(row: LegacyM10SourceRow, def: LegacyM10Table): void {
  const allowed = new Set(def.columns);
  const unexpected = Object.keys(row).filter((column) => !allowed.has(column)).sort();
  if (unexpected.length > 0) {
    throw new Error(`legacy_m10_row_unexpected_columns:${def.table}:${unexpected.join(",")}`);
  }
}

function requiredString(value: unknown, column: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`legacy_m10_source_key_missing:${column}`);
  }
  return value.trim();
}

function firstString(row: LegacyM10SourceRow, ...columns: readonly string[]): string {
  for (const column of columns) {
    const value = row[column];
    if (value !== null && value !== undefined && String(value).trim().length > 0) return String(value);
  }
  return "";
}

function m10Cents(itemId: string, value: unknown): string {
  if (value === undefined) return "0";
  const cents = decimalToCents(value, itemId);
  return cents === null ? "0" : cents;
}

function jsonValue(value: unknown, column: string): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "bigint") return value.toString();
  throw new Error(`legacy_m10_value_invalid:${column}`);
}

function canonicalJsonObject(value: Readonly<Record<string, unknown>>): string {
  const ordered: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) ordered[key] = value[key];
  return JSON.stringify(ordered);
}

function m10BusinessDate(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return Number.isNaN(date.getTime()) ? null : date;
}