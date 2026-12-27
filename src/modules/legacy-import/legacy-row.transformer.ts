import { createHash } from "node:crypto";

import type { LegacyHistoricalRecordInput, LegacyHistoricalRecordMapInput } from "./legacy-import.types.js";
import { isLegacyCardRedaction, legacyCardOccurrences } from "./card-sanitizer.js";
import type { LegacyColumnPlan } from "./legacy-column-plan.js";
import {
  isLegacyArchiveSourceTable,
  payloadSchemaVersion as archivePayloadSchemaVersion,
  preserveLegacyVehicleAttachmentValue,
  LEGACY_M08_VEICULOS_ATTACHMENT_COLUMNS,
} from "../legacy-archive/legacy-archive.types.js";
import {
  classifyLegacyImportRow,
  legacyIssueKeyRef,
} from "./legacy-import-issues.service.js";
import type { LegacyImportIssueDraft } from "./legacy-import-issues.types.js";

// B-LEG-M08-08 F2 (EMENDA-ANEXO G1): as 13 colunas de anexo de veiculos preservam o valor original
// no payload privado veiculos@2, sem virar anexo físico nem placeholder de ingestão.
const LEGACY_M08_VEICULOS_ATTACHMENT_COLUMN_SET: ReadonlySet<string> = new Set(LEGACY_M08_VEICULOS_ATTACHMENT_COLUMNS);

export type LegacySourceRow = Readonly<Record<string, unknown>>;

export type LegacyTableTransform = {
  readonly sourceSystem: string;
  readonly table: string;
  readonly keyColumns: readonly string[];
  readonly businessDateColumn?: string;
  readonly cleanup?: {
    readonly testStatusColumn?: string;
    readonly testStatusValues?: readonly string[];
    readonly exitDateColumn?: string;
    readonly stateColumn?: string;
    readonly openStates?: readonly string[];
    readonly closedStates?: readonly string[];
    readonly ambiguousStates?: readonly string[];
  };
  readonly columns: readonly LegacyColumnPlan[];
};

export type LegacyTransformedRow = {
  readonly record: LegacyHistoricalRecordInput;
  readonly moneyTransfers: Readonly<Record<string, string | null>>;
  readonly issues: readonly LegacyImportIssueDraft[];
};

export function transformLegacyRow(plan: LegacyTableTransform, row: LegacySourceRow): LegacyTransformedRow {
  const allowed = new Set([...plan.columns.map((column) => column.column), ...plan.keyColumns]);
  const received = Object.keys(row).sort();
  const unexpected = received.filter((column) => !allowed.has(column));
  if (unexpected.length > 0) throw new Error(`legacy_row_unexpected_columns:${plan.table}:${unexpected.join(",")}`);
  const missing = [...allowed].filter((column) => !(column in row));
  if (missing.length > 0) throw new Error(`legacy_row_missing_columns:${plan.table}:${missing.join(",")}`);

  const cardColumns = new Set(legacyCardOccurrences(row).map(({ column }) => column));
  const payload: Record<string, unknown> = {};
  const moneyTransfers: Record<string, string | null> = {};
  const attachments: LegacyHistoricalRecordInput["attachments"][number][] = [];
  const recordMaps: LegacyHistoricalRecordMapInput[] = [];
  const singleKeyColumn = plan.keyColumns.length === 1 ? plan.keyColumns[0] : undefined;
  for (const column of plan.columns) {
    const value = row[column.column];
    switch (column.destination) {
      case "structure_only":
        if (value !== null && value !== "") throw new Error(`legacy_structure_only_has_value:${column.itemId}`);
        break;
      case "credential_removed":
        break;
      case "historical_attachment":
        if (plan.table === "veiculos" && LEGACY_M08_VEICULOS_ATTACHMENT_COLUMN_SET.has(column.column)) {
          payload[column.column] = preserveLegacyVehicleAttachmentValue(column.column, value);
          break;
        }
        if (value !== null && value !== "") {
          attachments.push({ sourceColumn: column.column, kind: "legacy_base64", status: "pending_ingestion" });
        }
        payload[column.column] = value === null || value === "" ? null : { availability: "pending_ingestion" };
        break;
      case "money_transport":
        moneyTransfers[column.itemId] = decimalToCents(value, column.itemId);
        payload[column.column] = moneyTransfers[column.itemId];
        break;
      case "record_map":
        // Correspondência velho → novo: o valor exato (sem normalizar) vira origem do LegacyRecordMap;
        // o payload também o preserva, para o arquivo continuar íntegro sem o mapa.
        payload[column.column] = jsonValue(value, column.itemId);
        if (value !== null && value !== undefined && String(value).length > 0 && !cardColumns.has(column.column) && !isLegacyCardRedaction(value)) {
          const sourceKey = String(jsonValue(value, column.itemId));
          if (sourceKey.length > LEGACY_RECORD_MAP_KEY_MAX) throw new Error(`legacy_record_map_key_too_long:${column.itemId}`);
          if (sourceKey.trim().length === 0) throw new Error(`legacy_record_map_key_blank:${column.itemId}`);
          recordMaps.push({
            sourceTable: column.itemId,
            sourceKey,
            relationType: column.column === singleKeyColumn ? "1:1" : "1:N",
          });
        }
        break;
      default:
        payload[column.column] = jsonValue(value, column.itemId);
    }
  }

  const sourceKey = plan.keyColumns.map((column) => keyPart(row[column], column)).join("|");
  const status = plan.cleanup?.testStatusColumn ? row[plan.cleanup.testStatusColumn] : undefined;
  const state = plan.cleanup?.stateColumn ? row[plan.cleanup.stateColumn] : undefined;
  const exitDate = plan.cleanup?.exitDateColumn ? row[plan.cleanup.exitDateColumn] : undefined;
  const classification = classifyLegacyImportRow({
    sourceTable: plan.table,
    sourceKeyRef: legacyIssueKeyRef(plan.sourceSystem, plan.table, sourceKey),
    businessDateValue: plan.businessDateColumn ? row[plan.businessDateColumn] : null,
    isTestRow: plan.table.toLocaleLowerCase("pt-BR") === "teste"
      || (typeof status === "string" && (plan.cleanup?.testStatusValues ?? []).includes(status)),
    isClosedWithoutExit: typeof state === "string"
      && (plan.cleanup?.closedStates ?? []).includes(state)
      && (exitDate === null || exitDate === "" || exitDate === undefined),
    isAmbiguousOpenState: typeof state === "string"
      && (plan.cleanup?.ambiguousStates ?? []).includes(state),
  });
  const canonical = canonicalJson(payload);
  return {
    record: {
      sourceSystem: plan.sourceSystem,
      sourceTable: plan.table,
      sourceKey,
      recordClass: classification.recordClass,
      periodState: typeof state === "string" && (plan.cleanup?.openStates ?? []).includes(state)
        ? "open"
        : typeof state === "string" && (plan.cleanup?.closedStates ?? []).includes(state)
          ? "closed"
          : classification.businessDate === null ? "undetermined" : "historical",
      businessDate: classification.businessDate,
      payload,
      payloadSchemaVersion: schemaVersionFor(plan.table),
      integritySha256: createHash("sha256").update(canonical, "utf8").digest("hex"),
      attachments,
      recordMaps,
    },
    moneyTransfers,
    issues: [
      ...classification.issues,
      ...[...cardColumns].filter((column) => allowed.has(column)).map((column): LegacyImportIssueDraft => ({
        sourceTable: plan.table,
        sourceKeyRef: legacyIssueKeyRef(plan.sourceSystem, plan.table, sourceKey),
        issueCode: "DOCUMENTO_COM_FORMATO_DE_OUTRO_CAMPO",
        severity: "review",
        reason: column,
      })),
    ],
  };
}

/** Teto de `legacy_record_maps.source_key` (CHECK 1..512). */
const LEGACY_RECORD_MAP_KEY_MAX = 512;

function schemaVersionFor(table: string): string {
  if (!isLegacyArchiveSourceTable(table)) throw new Error(`legacy_table_unknown:${table}`);
  return archivePayloadSchemaVersion(table);
}

export function decimalToCents(value: unknown, itemId: string): string | null {
  if (value === null || value === "") return null;
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "bigint") {
    throw new Error(`legacy_money_invalid:${itemId}`);
  }
  if (typeof value === "number" && !isExactLegacyMoneyNumber(value)) throw new Error(`legacy_money_invalid:${itemId}`);
  const normalized = String(value).trim().replace(",", ".");
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(normalized);
  if (!match) throw new Error(`legacy_money_invalid:${itemId}`);
  const cents = BigInt(match[2]!) * 100n + BigInt((match[3] ?? "").padEnd(2, "0"));
  return `${match[1] === "-" ? "-" : ""}${cents}`;
}

function isExactLegacyMoneyNumber(value: number): boolean {
  return Number.isFinite(value) && Math.abs(value) < 1e13 && /^-?\d+(\.\d{1,2})?$/.test(String(value));
}

function keyPart(value: unknown, column: string): string {
  if (isLegacyCardRedaction(value)) throw new Error("legacy_import_sensitive_source_key");
  if (value === null || value === undefined || String(value).length === 0) throw new Error(`legacy_source_key_missing:${column}`);
  return encodeURIComponent(String(value));
}

function jsonValue(value: unknown, itemId: string): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "bigint") return value.toString();
  throw new Error(`legacy_value_invalid:${itemId}`);
}

export function canonicalJson(value: Readonly<Record<string, unknown>>): string {
  return JSON.stringify(Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right))));
}
