import { createHash } from "node:crypto";

import type { LegacyHistoricalRecordInput, LegacyHistoricalRecordMapInput } from "./legacy-import.types.js";
import type { LegacyColumnPlan } from "./legacy-column-plan.js";
import { isLegacyArchiveSourceTable, payloadSchemaVersion as archivePayloadSchemaVersion } from "../legacy-archive/legacy-archive.types.js";
import {
  classifyLegacyImportRow,
  legacyIssueKeyRef,
} from "./legacy-import-issues.service.js";
import type { LegacyImportIssueDraft } from "./legacy-import-issues.types.js";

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
  const allowed = new Set(plan.columns.map((column) => column.column));
  const received = Object.keys(row).sort();
  const unexpected = received.filter((column) => !allowed.has(column));
  if (unexpected.length > 0) throw new Error(`legacy_row_unexpected_columns:${plan.table}:${unexpected.join(",")}`);
  const missing = [...allowed].filter((column) => !(column in row));
  if (missing.length > 0) throw new Error(`legacy_row_missing_columns:${plan.table}:${missing.join(",")}`);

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
        if (plan.table === "veiculos" && LEGACY_VEHICLE_ATTACHMENT_METADATA.has(column.column)) {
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
        if (value !== null && value !== undefined && String(value).length > 0) {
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
    issues: classification.issues,
  };
}

const LEGACY_VEHICLE_ATTACHMENT_METADATA = new Set<string>([
  ...Array.from({ length: 11 }, (_, index) => `ve_nome_foto_adicional${index + 1}`),
  "ve_qnt_foto_reparo", "ve_qnt_foto_docto",
]);

export function preserveLegacyVehicleAttachmentValue(column: string, value: unknown): unknown {
  if (value === null || value === "") return value;
  if (column.startsWith("ve_nome_foto_adicional")) {
    if (typeof value !== "string" || /[\\/:\x00-\x1f]/.test(value) || value.includes("..") ||
        /^(?:data:|https?:|s3:|gs:|[a-z]+:)/i.test(value)) {
      throw new Error("legacy_vehicle_photo_name_invalid");
    }
    return value;
  }
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return value;
  if (typeof value === "string") {
    if (/^(0|[1-9][0-9]*)$/.test(value)) {
      const parsed = Number(value);
      if (Number.isSafeInteger(parsed)) return parsed;
    }
    if (/[\\/:\x00-\x1f]/.test(value) || value.includes("..")) throw new Error("legacy_counter_dirty_unexplained");
    return value;
  }
  throw new Error("legacy_counter_dirty_unexplained");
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
  const normalized = String(value).trim().replace(",", ".");
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(normalized);
  if (!match) throw new Error(`legacy_money_invalid:${itemId}`);
  const cents = BigInt(match[2]!) * 100n + BigInt((match[3] ?? "").padEnd(2, "0"));
  return `${match[1] === "-" ? "-" : ""}${cents}`;
}

function keyPart(value: unknown, column: string): string {
  if (value === null || value === undefined || String(value).length === 0) throw new Error(`legacy_source_key_missing:${column}`);
  return encodeURIComponent(String(value));
}

function jsonValue(value: unknown, itemId: string): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "bigint") return value.toString();
  throw new Error(`legacy_value_invalid:${itemId}`);
}

function canonicalJson(value: Readonly<Record<string, unknown>>): string {
  return JSON.stringify(Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right))));
}
