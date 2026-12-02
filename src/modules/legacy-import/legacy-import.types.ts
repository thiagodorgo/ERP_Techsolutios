import type { HistoricalRecord, LegacyImportBatch, LegacyRecordMap } from "@prisma/client";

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
  readonly scope: LegacyImportScope;
};

export type CreateLegacyImportBatchInput = LegacyImportBatchIdentity & {
  readonly operatorId?: string | null;
  readonly actorUserId?: string | null;
  /** Versão aprovada do de-para empresa antiga → filial (D-M02-7). */
  readonly sourceOrganizationMapVersion?: string | null;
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
  /** Preservada como recebida neste bloco; eventual normalização depende de decisão explícita. */
  readonly sourceKey: string;
  readonly targetModel: string;
  readonly targetId: string;
  readonly relationType: LegacyMapRelation;
  readonly importBatchId: string;
  readonly actorUserId?: string | null;
};

export type LegacyHistoricalRecordInput = {
  readonly sourceSystem: string;
  readonly sourceTable: string;
  readonly sourceKey: string;
  readonly recordClass: "historical" | "structure_only";
  readonly periodState: "historical";
  readonly branchId?: string | null;
  readonly businessDate: Date | null;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly payloadSchemaVersion: string;
  readonly integritySha256: string;
  readonly attachments: readonly {
    readonly sourceColumn: string;
    readonly kind: "legacy_base64";
    readonly status: "pending_ingestion";
  }[];
};

export type CommitLegacyImportTableInput = LegacyImportBatchIdentity & {
  readonly batchId: string;
  readonly table: string;
  readonly nextTableIndex: number;
  readonly records: readonly LegacyHistoricalRecordInput[];
  readonly counters: LegacyImportCounters;
  readonly actorUserId?: string | null;
};

export type ProjectLegacyDepartmentTeamsInput = {
  readonly sourceSystem: string;
  readonly importBatchId: string;
  readonly actorUserId?: string | null;
  readonly departmentRows: readonly Readonly<Record<string, unknown>>[];
  readonly userRows: readonly Readonly<Record<string, unknown>>[];
};

export interface LegacyImportRepository {
  createBatch(tenantId: string, input: CreateLegacyImportBatchInput): Promise<LegacyImportBatch>;
  findBatch(tenantId: string, batchId: string): Promise<LegacyImportBatch | null>;
  resumeBatch(tenantId: string, batchId: string, input: ResumeLegacyImportBatchInput): Promise<LegacyImportBatch>;
  putRecordMap(tenantId: string, input: PutLegacyRecordMapInput): Promise<LegacyRecordMap>;
  listRecordMapsBySource(
    tenantId: string,
    sourceSystem: string,
    sourceTable: string,
    sourceKey: string,
  ): Promise<readonly LegacyRecordMap[]>;
  commitTable(
    tenantId: string,
    input: CommitLegacyImportTableInput,
  ): Promise<{ readonly batch: LegacyImportBatch; readonly records: readonly HistoricalRecord[] }>;
  /** Projeção vertical opcional; o repositório Prisma a implementa no caminho real. */
  projectDepartmentTeams?(tenantId: string, input: ProjectLegacyDepartmentTeamsInput): Promise<void>;
}
export class LegacyImportError extends Error {
  constructor(
    readonly code:
      | "invalid_legacy_import_input"
      | "legacy_import_batch_not_found"
      | "legacy_import_checkpoint_identity_mismatch"
      | "legacy_import_decision_required",
    readonly reason: string,
  ) {
    super(`${code}: ${reason}`);
    this.name = "LegacyImportError";
  }
}
