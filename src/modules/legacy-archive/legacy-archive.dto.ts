import type { HistoricalAttachment } from "@prisma/client";

import {
  assertLegacyArchiveProjection,
  isLegacyArchiveSourceTable,
  LEGACY_ARCHIVE_PAYLOAD_SCHEMAS,
  LegacyArchiveProjectionError,
  type LegacyArchiveJsonValue,
  type LegacyArchiveSourceTable,
  payloadSchemaVersion,
} from "./legacy-archive.types.js";
import type { LegacyM02CounterRow, LegacyM02MediaCounterRow, LegacyM02ProcessInspectionRow } from "./legacy-archive-prisma.repository.js";

export const LEGACY_CREDENTIAL_REMOVED = "credencial removida" as const;

export type LegacyArchiveRecordDto = {
  readonly id: string;
  readonly deletedInSource: boolean;
  readonly sourceTable: LegacyArchiveSourceTable;
  readonly recordClass: string;
  readonly periodState: string;
  readonly businessDate: string | null;
  readonly payloadSchemaVersion: string;
  readonly payload: Readonly<Record<string, LegacyArchiveJsonValue | typeof LEGACY_CREDENTIAL_REMOVED>>;
  readonly importedAt: string;
};

export type LegacyArchiveDetailDto = LegacyArchiveRecordDto & {
  readonly media_counters?: readonly ReturnType<typeof toLegacyM02CounterDto>[];
};

export type LegacyArchiveRecordDtoSource = {
  readonly id: unknown;
  readonly source_table: unknown;
  readonly record_class: unknown;
  readonly period_state: unknown;
  readonly business_date: unknown;
  readonly payload: unknown;
  readonly payload_schema_version: unknown;
  readonly imported_at: unknown;
};

export function toLegacyArchiveRecordDto(source: LegacyArchiveRecordDtoSource): LegacyArchiveRecordDto {
  const id = requireNonBlankString(source.id, "id_invalid");
  const sourceTable = requireSourceTable(source.source_table);
  const recordClass = requireNonBlankString(source.record_class, "record_class_invalid");
  const periodState = requireNonBlankString(source.period_state, "period_state_invalid");
  const expectedVersion = payloadSchemaVersion(sourceTable);
  const version = requireNonBlankString(source.payload_schema_version, "payload_schema_version_mismatch");
  const prior = sourceTable === "conta_corrente" && version === "conta_corrente@1"
    || sourceTable === "itens_planilha" && (version === "itens_planilha@1" || version === "itens_planilha@2");
  if (version !== expectedVersion && !prior) {
    throw new LegacyArchiveDtoError("payload_schema_version_mismatch");
  }

  try {
    assertLegacyArchiveProjection(sourceTable, source.payload, version);
  } catch (error) {
    if (error instanceof LegacyArchiveProjectionError) {
      throw new LegacyArchiveDtoError(`unsafe_payload:${error.reason}`);
    }
    throw error;
  }

  const payload: Record<string, LegacyArchiveJsonValue | typeof LEGACY_CREDENTIAL_REMOVED> = {
    ...source.payload,
  };
  for (const field of LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[sourceTable].structureFields) delete payload[field];
  for (const field of prior ? [] : LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[sourceTable].redactedFields) {
    payload[field] = LEGACY_CREDENTIAL_REMOVED;
  }

  return {
    id,
    deletedInSource: sourceTable === "veiculos" && typeof source.payload.ve_apagado === "string" && source.payload.ve_apagado.trim().toUpperCase() === "S",
    sourceTable,
    recordClass,
    periodState,
    businessDate: requireNullableDate(source.business_date, "business_date_invalid"),
    payloadSchemaVersion: version,
    payload,
    importedAt: requireDate(source.imported_at, "imported_at_invalid").toISOString(),
  };
}

// B-LEG-M02-15b-fix (PR-2) — allowlist da 13ª rota: o par declarado × achado e a diferença. Sem tenant,
// vínculo de armazenamento, chave interna ou binário.
export type LegacyM02MediaCounterDto = {
  readonly source_system: string;
  readonly source_table: string;
  readonly source_key: string;
  readonly counter_column: string;
  readonly declared: number;
  readonly found: number;
  readonly difference: number;
};

export function toLegacyM02MediaCounterDto(source: LegacyM02MediaCounterRow): LegacyM02MediaCounterDto {
  return {
    source_system: source.source_system,
    source_table: source.source_table,
    source_key: source.source_key,
    ...toLegacyM02CounterDto(source),
  };
}

export function toLegacyM02CounterDto(counter: LegacyM02CounterRow) {
  return {
    counter_column: counter.counter_column,
    declared: counter.declared_count,
    found: counter.found_count,
    difference: counter.declared_count - counter.found_count,
  };
}

function legacyM02Availability(attachment: HistoricalAttachment, verified: boolean): "disponivel" | "indisponivel" | "ausente" {
  if (attachment.status === "missing") return "ausente";
  return verified ? "disponivel" : "indisponivel";
}

export function toLegacyM02PieceDto(attachment: HistoricalAttachment, verified: boolean) {
  return {
    id: attachment.id,
    kind: attachment.kind,
    source_column: attachment.source_column,
    stage: attachment.stage,
    position: attachment.position,
    availability: legacyM02Availability(attachment, verified),
    size_bytes: verified && attachment.size_bytes !== null ? Number(attachment.size_bytes) : null,
    ...(attachment.status === "pending_ingestion" ? { safe_message: "Arquivo indisponível." } : {}),
  };
}

// B-LEG-M02-15c — allowlist da rota de vistorias antigas do processo (plano :1429): época, tipo, sentido,
// papel, instante de conclusão e itens do modelo (rótulo + valor gravado, S/N/A ou texto), na ordem do
// modelo. Nunca payload bruto, `manifest_ref`, `source_key`, hash, `storage_key`, provedor, caminho, URL
// antiga ou tenant.
export type LegacyM02InspectionItemDto = {
  readonly label: string;
  readonly value: string | null;
};

export type LegacyM02InspectionDto = {
  readonly id: string;
  readonly run_id: string;
  readonly epoch: string;
  readonly vehicle_kind: string;
  readonly direction: string | null;
  readonly role: string | null;
  readonly completed_at: string | null;
  readonly items: readonly LegacyM02InspectionItemDto[];
};

// P-M02-15A-EPOCA-2026 — o CHECK do mapa vai até `y2025`: vistoria de 2026 em diante fica `undetermined` com
// a data válida gravada. A leitura deriva a época do ano da data civil armazenada em UTC,
// sem perder nada: a data segue no acervo.
export function legacyM02Epoch(epoch: string, businessDate: Date | null): string {
  const businessYear = businessDate === null
    ? null
    : businessDate.getUTCFullYear();
  if (epoch === "undetermined" && businessYear !== null && businessYear >= 2026) return "y" + String(businessYear);
  return epoch;
}

export function toLegacyM02InspectionDto(source: LegacyM02ProcessInspectionRow): LegacyM02InspectionDto {
  return {
    id: source.id,
    run_id: source.run_id,
    epoch: legacyM02Epoch(source.epoch, source.business_date),
    vehicle_kind: source.vehicle_kind,
    direction: source.direction,
    role: source.role,
    completed_at: source.completed_at === null ? null : source.completed_at.toISOString(),
    items: source.items.map((item) => ({ label: item.label, value: item.value })),
  };
}

export class LegacyArchiveDtoError extends Error {
  readonly code = "invalid_legacy_archive_dto";

  constructor(readonly reason: string) {
    super(`invalid_legacy_archive_dto: ${reason}`);
    this.name = "LegacyArchiveDtoError";
  }
}

function requireSourceTable(value: unknown): LegacyArchiveSourceTable {
  if (typeof value !== "string" || !isLegacyArchiveSourceTable(value)) {
    throw new LegacyArchiveDtoError("source_table_invalid");
  }
  return value;
}

function requireNonBlankString(value: unknown, reason: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new LegacyArchiveDtoError(reason);
  }
  return value;
}

function requireDate(value: unknown, reason: string): Date {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw new LegacyArchiveDtoError(reason);
  }
  return value;
}

function requireNullableDate(value: unknown, reason: string): string | null {
  if (value === null) return null;
  return requireDate(value, reason).toISOString();
}
