import type { LegacyImportBatch, LegacyRecordMap } from "@prisma/client";

import type { PersistLegacyDictionaryEntry } from "./dictionaries/index.js";

export const LEGACY_IMPORT_SCOPES = [
  "organization",
  "people",
  "yard",
  "billing",
  "finance",
  "fiscal",
  "inspection",
  "media",
  "archive",
] as const;
export type LegacyImportScope = (typeof LEGACY_IMPORT_SCOPES)[number];

export const LEGACY_IMPORT_STATES = ["planned", "running", "paused", "done", "failed", "rolled_back"] as const;
export type LegacyImportState = (typeof LEGACY_IMPORT_STATES)[number];

export const LEGACY_MAP_RELATIONS = ["1:1", "1:N"] as const;
export type LegacyMapRelation = (typeof LEGACY_MAP_RELATIONS)[number];

export type LegacyImportBatchIdentity = {
  readonly sourceSnapshot: string;
  readonly extractorVersion: string;
  readonly transformerVersion: string;
  readonly dictionaryVersion: string;
  readonly scope: LegacyImportScope;
};

export type CreateLegacyImportBatchInput = LegacyImportBatchIdentity & {
  readonly operatorId?: string | null;
  readonly actorUserId?: string | null;
};

export type LegacyImportCounters = {
  readonly rowsRead: bigint;
  readonly rowsWritten: bigint;
  readonly rowsHeld: bigint;
  readonly rowsSkippedStructureOnly: bigint;
};

export type ResumeLegacyImportBatchInput = LegacyImportBatchIdentity & {
  readonly checkpoint: Readonly<Record<string, unknown>>;
  readonly counters: LegacyImportCounters;
  readonly state: Extract<LegacyImportState, "running" | "paused" | "done" | "failed">;
  readonly actorUserId?: string | null;
  readonly finishedAt?: Date | null;
};

export type PutLegacyRecordMapInput = {
  readonly sourceSystem: string;
  readonly sourceTable: string;
  /** Preservada exatamente como recebida; a busca usa a coluna auxiliar normalizada, nunca a identidade. */
  readonly sourceKey: string;
  readonly targetModel: string;
  readonly targetId: string;
  readonly relationType: LegacyMapRelation;
  readonly importBatchId: string;
  readonly actorUserId?: string | null;
};

export interface LegacyImportRepository {
  createBatch(tenantId: string, input: CreateLegacyImportBatchInput): Promise<LegacyImportBatch>;
  findBatch(tenantId: string, batchId: string): Promise<LegacyImportBatch | null>;
  resumeBatch(tenantId: string, batchId: string, input: ResumeLegacyImportBatchInput): Promise<LegacyImportBatch>;
  putRecordMap(tenantId: string, input: PutLegacyRecordMapInput): Promise<LegacyRecordMap>;
  persistDictionaryEntry(
    tenantId: string,
    importBatchId: string,
    input: PersistLegacyDictionaryEntry,
  ): Promise<void>;
  listRecordMapsBySource(
    tenantId: string,
    sourceSystem: string,
    sourceTable: string,
    sourceKey: string,
  ): Promise<readonly LegacyRecordMap[]>;
  listRecordMapsByNormalizedSource(
    tenantId: string,
    sourceSystem: string,
    sourceTable: string,
    searchKey: string,
  ): Promise<readonly LegacyRecordMap[]>;
}
export class LegacyImportError extends Error {
  constructor(
    readonly code:
      | "invalid_legacy_import_input"
      | "legacy_import_batch_not_found"
      | "legacy_import_checkpoint_identity_mismatch",
    readonly reason: string,
  ) {
    super(`${code}: ${reason}`);
    this.name = "LegacyImportError";
  }
}
