import {
  assertLegacyArchiveProjection,
  isLegacyArchiveSourceTable,
  LEGACY_ARCHIVE_PAYLOAD_SCHEMAS,
  LegacyArchiveProjectionError,
  type LegacyArchiveJsonValue,
  type LegacyArchiveSourceTable,
  payloadSchemaVersion,
} from "./legacy-archive.types.js";
import type { LegacyM02MediaCounterRow } from "./legacy-archive-prisma.repository.js";

export const LEGACY_CREDENTIAL_REMOVED = "credencial removida" as const;

export type LegacyArchiveRecordDto = {
  readonly id: string;
  readonly sourceTable: LegacyArchiveSourceTable;
  readonly recordClass: string;
  readonly periodState: string;
  readonly businessDate: string | null;
  readonly payloadSchemaVersion: string;
  readonly payload: Readonly<Record<string, LegacyArchiveJsonValue | typeof LEGACY_CREDENTIAL_REMOVED>>;
  readonly importedAt: string;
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
    || sourceTable === "itens_planilha" && version === "itens_planilha@1";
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
    counter_column: source.counter_column,
    declared: source.declared_count,
    found: source.found_count,
    difference: source.declared_count - source.found_count,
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
