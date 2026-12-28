import { createHash } from "node:crypto";

import { legacyCardDerivative, legacyCardOccurrences, LEGACY_CARD_POLICY } from "../card-sanitizer.js";
import { legacyIssueKeyRef } from "../legacy-import-issues.service.js";
import type { LegacyImportIssueDraft } from "../legacy-import-issues.types.js";
import type { LegacyColumnInventoryRow, LegacyColumnPlan } from "../legacy-column-plan.js";
import type { LegacyHistoricalRecordInput, LegacyImportBatchIdentity } from "../legacy-import.types.js";
import type { ServiceCatalog } from "../../service-catalog/service-catalog.types.js";
import { canonicalJson, decimalToCents, transformLegacyRow, type LegacySourceRow, type LegacyTransformedRow } from "../legacy-row.transformer.js";
import {
  classifyM03Row, classifyM03WorkRow, compileM03ColumnPlan, composePhysicalPayload, M03_ARCHIVE_FINANCIAL_SOURCES, M03_KEY_COLUMNS,
  M03_YARD_CARRIERS, type M03Destination, type M03SourceTable,
} from "./m03.js";

export type M03ArchiveSource = {
  readonly inventory: readonly LegacyColumnInventoryRow[];
  readonly manifest: Readonly<Record<M03SourceTable, number>>;
  readonly rows: Readonly<Partial<Record<M03SourceTable, readonly LegacySourceRow[]>>>;
};

export type M03ArchiveCounters = {
  readonly read: number;
  readonly written: number;
  readonly held: number;
  readonly structureOnly: number;
  readonly work: number;
};

export type M03ArchiveRow = {
  readonly record: LegacyHistoricalRecordInput;
  readonly issues: readonly LegacyImportIssueDraft[];
  readonly destination: M03Destination;
  readonly yardSourceKey: string | null;
  readonly expectsYard: boolean;
};

export type M03ArchiveCheckpoint = {
  readonly identity: string;
  readonly table: M03SourceTable | null;
  readonly lastKey: string | null;
  readonly totals: M03ArchiveCounters;
  readonly byTable: Readonly<Partial<Record<M03SourceTable, M03ArchiveCounters>>>;
  readonly complete: boolean;
};

export type M03ArchiveInput = LegacyImportBatchIdentity & {
  readonly importBatchId: string;
  readonly sourceSystem: string;
  readonly actorUserId?: string | null;
  readonly expected: M03ArchiveCheckpoint | null;
  readonly page: readonly M03ArchiveRow[];
  readonly identity: string;
  readonly complete: boolean;
};

export type M03CatalogCriteria = Readonly<Pick<ServiceCatalog,
  "category" | "serviceType" | "pricingMode" | "basePrice" | "isVehicleService"
>>;

type M03CatalogWorkRow = {
  readonly record: LegacyHistoricalRecordInput;
  readonly sourceKey: string;
  readonly name: string;
  readonly duplicateName: boolean;
  readonly criteria: M03CatalogCriteria | undefined;
};

export type M03WorkCheckpoint = {
  readonly identity: string;
  readonly lastKey: string;
  readonly created: number;
  readonly reused: number;
  readonly held: number;
  readonly complete: boolean;
};

export type M03WorkInput = Omit<M03ArchiveInput, "page" | "expected"> & {
  readonly archiveIdentity: string;
  readonly expected: M03WorkCheckpoint | null;
  readonly row: M03CatalogWorkRow;
};

export function composeM03CatalogWork(
  rows: readonly M03ArchiveRow[],
  catalogCriteria?: ReadonlyMap<string, M03CatalogCriteria>,
): readonly M03CatalogWorkRow[] {
  const names = new Map<string, number>();
  const candidates = rows.flatMap(({ record, issues }) => {
    if (record.sourceTable !== "itens_planilha"
      || classifyM03WorkRow({ ...record, sourceTable: record.sourceTable, issues }) !== "catalog") return [];
    const sourceKey = decodeURIComponent(record.sourceKey);
    const name = typeof record.payload.it_descricao === "string" ? record.payload.it_descricao.trim() : "";
    if (name) names.set(name, (names.get(name) ?? 0) + 1);
    const approved = catalogCriteria?.get(sourceKey);
    const criteria = approved && {
      category: approved.category,
      serviceType: approved.serviceType,
      pricingMode: approved.pricingMode,
      basePrice: approved.basePrice,
      isVehicleService: approved.isVehicleService,
    };
    return [{ record, sourceKey, name, criteria }];
  });
  return candidates.map((row) => ({ ...row, duplicateName: (names.get(row.name) ?? 0) > 1 }));
}

export function m03SourceKey(row: LegacySourceRow, table: M03SourceTable): string {
  const value = row[M03_KEY_COLUMNS[table]];
  if (!["number", "bigint", "string"].includes(typeof value)
    || typeof value === "number" && !Number.isSafeInteger(value)
    || !String(value).trim() || String(value).length > 512) {
    throw new Error("legacy_m03_source_key_invalid");
  }
  return String(value);
}

export const m03Cursor = (table: string, key: string) => JSON.stringify([table, key]);

function isM03JsonMoneyNumber(value: unknown): boolean {
  return typeof value === "number";
}

/** Medição do ensaio sobre as linhas extraídas, antes da composição. */
export function diagnoseM03JsonMoneyNumbers(source: Pick<M03ArchiveSource, "inventory" | "rows">): {
  readonly blocksExtractionAcceptance: boolean;
  readonly counts: readonly { readonly table: M03SourceTable; readonly column: string; readonly count: number }[];
} {
  const moneyColumns = compileM03ColumnPlan(source.inventory)
    .filter(({ destination }) => destination === "money_transport")
    .sort((left, right) => left.itemId < right.itemId ? -1 : left.itemId > right.itemId ? 1 : 0);
  const counts: { table: M03SourceTable; column: string; count: number }[] = [];

  for (const { table, column } of moneyColumns) {
    const sourceTable = table as M03SourceTable;
    let count = 0;
    for (const row of source.rows[sourceTable] ?? []) {
      if (Object.hasOwn(row, column) && isM03JsonMoneyNumber(row[column])) count++;
    }
    if (count > 0) counts.push({ table: sourceTable, column, count });
  }

  return { blocksExtractionAcceptance: counts.length > 0, counts };
}

export function composeM03Archive(
  sourceSystem: string,
  source: M03ArchiveSource,
  core: ReadonlyMap<string, LegacyTransformedRow>,
  vehicleYards: ReadonlyMap<string, string>,
  sourceOrganizationMap: Readonly<Record<string, string>>,
): readonly M03ArchiveRow[] {
  const plan = compileM03ColumnPlan(source.inventory);
  if (Object.keys(source.rows).some((table) => !Object.hasOwn(M03_KEY_COLUMNS, table))) {
    throw new Error("legacy_m03_table_unknown");
  }
  if (Object.keys(source.manifest).length !== M03_ARCHIVE_FINANCIAL_SOURCES.length
    || M03_ARCHIVE_FINANCIAL_SOURCES.some((table) => !Object.hasOwn(source.manifest, table) || source.manifest[table] !== (source.rows[table]?.length ?? 0))) {
    throw new Error("legacy_m03_manifest_mismatch");
  }
  const result: M03ArchiveRow[] = [];
  const seen = new Set<string>();
  for (const table of M03_ARCHIVE_FINANCIAL_SOURCES) {
    const columns = plan.filter((column) => column.table === table);
    for (const row of source.rows[table] ?? []) {
      const key = m03SourceKey(row, table);
      const identity = m03Cursor(table, encodeURIComponent(key));
      if (seen.has(identity)) throw new Error("legacy_m03_duplicate_source_key");
      seen.add(identity);
      const original = core.get(identity);
      result.push(transformM03Row(sourceSystem, table, row, columns, original?.record, original?.issues ?? [], vehicleYards, sourceOrganizationMap));
    }
  }
  return result.sort((left, right) => {
    const a = m03Cursor(left.record.sourceTable, left.record.sourceKey);
    const b = m03Cursor(right.record.sourceTable, right.record.sourceKey);
    return a < b ? -1 : a > b ? 1 : 0;
  });
}

function transformM03Row(
  sourceSystem: string, table: M03SourceTable, raw: LegacySourceRow,
  columns: readonly LegacyColumnPlan[], core: LegacyHistoricalRecordInput | undefined,
  coreIssues: readonly LegacyImportIssueDraft[],
  vehicleYards: ReadonlyMap<string, string>, sourceOrganizationMap: Readonly<Record<string, string>>,
): M03ArchiveRow {
  const matches = [...legacyCardOccurrences(raw)];
  const row = LEGACY_CARD_POLICY.screenRow(raw, table, matches);
  const key = m03SourceKey(row, table);
  if (key !== m03SourceKey(raw, table)) throw new Error("legacy_import_sensitive_source_key");
  const carrier = M03_YARD_CARRIERS[table];
  const keyColumn = M03_KEY_COLUMNS[table];
  const allowed = new Set([keyColumn, ...columns.map(({ column }) => column)]);
  if (carrier.kind !== "organization") allowed.add(carrier.column);
  if (table === "itens_planilha" && Object.hasOwn(raw, "it_empresa")) allowed.add("it_empresa");
  if (Object.keys(raw).some((name) => !allowed.has(name)) || columns.some(({ column }) => !Object.hasOwn(raw, column))) {
    throw new Error("legacy_m03_row_columns_mismatch");
  }
  const issues: LegacyImportIssueDraft[] = [...coreIssues];
  const ref = legacyIssueKeyRef(sourceSystem, table, key);
  const issue = (issueCode: LegacyImportIssueDraft["issueCode"], severity: LegacyImportIssueDraft["severity"], reason: string) => {
    issues.push({ sourceTable: table, sourceKeyRef: ref, issueCode, severity, reason });
  };
  const image = Object.fromEntries([...allowed].map((column) => [
    column, Object.hasOwn(row, column) ? row[column] ?? null : core?.payload[column] ?? null,
  ]));
  const effective = columns.map((column): LegacyColumnPlan => {
    const name = column.column;
    const value = image[name];
    if (column.destination === "credential_removed" && value !== null && value !== "") {
      issue("CREDENTIAL_REMOVED", "info", name);
    }
    if (column.destination === "record_map" && matches.some((match) => match.column === name)) {
      return { ...column, destination: "historical_record" };
    }
    if (column.destination === "structure_only" && value !== null && value !== "") {
      issue("UNKNOWN_CODE", "blocking", name);
      return { ...column, destination: "historical_record" };
    }
    if (column.destination === "money_transport" && value !== null && value !== "") {
      try {
        decimalToCents(typeof value === "string" ? value : undefined, column.itemId);
      } catch (error) {
        if (!(error instanceof Error) || !error.message.startsWith("legacy_money_")) throw error;
        issue("MONEY_UNEXPLAINED", "blocking", isM03JsonMoneyNumber(value) ? name + ":json_number" : name);
        return { ...column, destination: "historical_record" };
      }
    }
    return column;
  });
  for (const name of allowed) {
    if (!effective.some(({ column }) => column === name)) {
      effective.push({ itemId: table + "." + name, description: "", usage: "", table, column: name, destination: "historical_record" });
    }
  }
  for (const column of new Set(matches.map((match) => match.column))) {
    issue("DOCUMENTO_COM_FORMATO_DE_OUTRO_CAMPO", "review", allowed.has(column) ? column : "campo_desconhecido");
  }
  if (matches.length > 0) {
    issue("UNKNOWN_CODE", "blocking", "Conteúdo retido para conferência.");
  }
  const item = transformLegacyRow({ sourceSystem, table, keyColumns: [keyColumn], columns: effective }, image);
  const derived = table === "conta_corrente" ? legacyCardDerivative(image) : {};
  const payload = composePhysicalPayload([core?.payload ?? {}, item.record.payload, derived]);
  const periodState = m03PeriodState(table, row, core?.periodState);
  if (table === "conta_corrente" && row.cc_status_nome && periodState === "undetermined") {
    issue("AMBIGUOUS_OPEN_STATE", "blocking", "cc_status_nome");
  }
  const record = {
    ...item.record,
    businessDate: core?.businessDate ?? item.record.businessDate,
    periodState: periodState ?? item.record.periodState,
    branchId: core?.branchId ?? resolveSourceBranch(table, image, sourceOrganizationMap),
    payload,
    integritySha256: createHash("sha256").update(canonicalJson(payload), "utf8").digest("hex"),
    attachments: [...(core?.attachments ?? []), ...item.record.attachments],
    recordMaps: [
      ...(core?.recordMaps ?? []), ...item.record.recordMaps,
      { sourceTable: table, sourceKey: key, relationType: "1:1" as const },
    ],
  };
  const yardValue = carrier.kind === "organization" ? null : image[carrier.column] ?? core?.payload[carrier.column] ?? null;
  const yardKey = typeof yardValue === "string" || typeof yardValue === "number" ? String(yardValue) : null;
  const yardSourceKey = carrier.kind === "vehicle" && yardKey ? vehicleYards.get(yardKey) ?? null : yardKey;
  return {
    record,
    issues: [...item.issues, ...issues],
    destination: classifyM03Row({ ...record, issues: [...item.issues, ...issues] }),
    yardSourceKey,
    expectsYard: carrier.kind !== "organization",
  };
}

function resolveSourceBranch(table: string, row: LegacySourceRow, map: Readonly<Record<string, string>>): string | null {
  // A empresa do catálogo é evidência nominal do acervo. A filial mantém a regra anterior.
  if (table === "itens_planilha") return null;
  const column = Object.keys(row).find((key) => key.endsWith("_empresa"));
  if (!column || row[column] == null || row[column] === "") return null;
  const key = String(row[column]).trim();
  if (!Object.hasOwn(map, key)) throw new Error("legacy_m03_branch_mapping_missing:" + table);
  return map[key];
}

function m03PeriodState(
  table: M03SourceTable, row: LegacySourceRow, inherited?: LegacyHistoricalRecordInput["periodState"],
): LegacyHistoricalRecordInput["periodState"] | undefined {
  if (table === "veiculos_custo") return "historical";
  if (table !== "conta_corrente" || typeof row.cc_status_nome !== "string" || row.cc_status_nome === "") return inherited;
  const status = row.cc_status_nome.trim().toLowerCase();
  if (["autorizado", "pagamento autorizado", "cancelado", "pagamento cancelado", "estornado", "pagamento estornado"].includes(status)) {
    return "closed";
  }
  if (["pendente", "pagamento pendente"].includes(status)) return "open";
  return "undetermined";
}
