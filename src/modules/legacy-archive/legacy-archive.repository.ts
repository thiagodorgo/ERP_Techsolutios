import type { HistoricalAttachment, HistoricalLink, HistoricalRecord, Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import {
  lockHistoricalAttachmentByOrigin,
  markHistoricalAttachmentStored,
  resolveHistoricalAttachmentOrigin,
} from "./historical-attachment-origin.js";
import {
  assertLegacyArchiveProjection,
  type HistoricalAttachmentKind,
  type HistoricalAttachmentStatus,
  type HistoricalLinkConfidence,
  LEGACY_ARCHIVE_SOURCE_SYSTEM,
  type LegacyArchivePayloadFor,
  type LegacyArchiveSourceTable,
  type LegacyPeriodState,
  type LegacyRecordClass,
  payloadSchemaVersion,
} from "./legacy-archive.types.js";

export type CreateHistoricalRecordInput<T extends LegacyArchiveSourceTable> = {
  readonly sourceTable: T;
  readonly sourceKey: string;
  readonly recordClass: LegacyRecordClass;
  readonly periodState: LegacyPeriodState;
  readonly businessDate?: Date | null;
  readonly payload: LegacyArchivePayloadFor<T>;
  readonly contentRef?: string | null;
  readonly integritySha256?: string | null;
  readonly importBatchId?: string | null;
  readonly actorUserId?: string | null;
};

export type CreateHistoricalAttachmentInput = {
  readonly historicalRecordId?: string | null;
  readonly sourceTable: LegacyArchiveSourceTable;
  readonly sourceColumn: string;
  readonly kind: HistoricalAttachmentKind;
  readonly storageProvider?: "local" | "s3" | null;
  readonly storageKey?: string | null;
  readonly checksumSha256?: string | null;
  readonly sizeBytes?: bigint | null;
  readonly status: HistoricalAttachmentStatus;
  readonly manifestRef?: string | null;
  readonly importBatchId?: string | null;
  readonly actorUserId?: string | null;
};

export type CreateHistoricalLinkInput = {
  readonly historicalRecordId: string;
  readonly targetEntityType: string;
  readonly targetEntityId: string;
  readonly relation: string;
  readonly matchConfidence: HistoricalLinkConfidence;
  readonly importBatchId?: string | null;
  readonly actorUserId?: string | null;
};

export interface LegacyArchiveRepository {
  createRecord<T extends LegacyArchiveSourceTable>(
    tenantId: string,
    input: CreateHistoricalRecordInput<T>,
  ): Promise<HistoricalRecord>;
  findRecordByOrigin(
    tenantId: string,
    sourceTable: LegacyArchiveSourceTable,
    sourceKey: string,
  ): Promise<HistoricalRecord | null>;
  createAttachment(tenantId: string, input: CreateHistoricalAttachmentInput): Promise<HistoricalAttachment>;
  createLink(tenantId: string, input: CreateHistoricalLinkInput): Promise<HistoricalLink>;
}

export class PrismaLegacyArchiveRepository implements LegacyArchiveRepository {
  constructor(private readonly client: PrismaClient) {}

  async createRecord<T extends LegacyArchiveSourceTable>(
    tenantId: string,
    input: CreateHistoricalRecordInput<T>,
  ): Promise<HistoricalRecord> {
    assertNonBlank(input.sourceKey, "source_key_required");
    assertLegacyArchiveProjection(input.sourceTable, input.payload);
    assertSha256(input.integritySha256, "integrity_sha256_invalid");

    return withTenantRls(this.client, tenantId, (tx) =>
      tx.historicalRecord.create({
        data: {
          tenant_id: tenantId,
          source_system: LEGACY_ARCHIVE_SOURCE_SYSTEM,
          source_table: input.sourceTable,
          source_key: input.sourceKey,
          record_class: input.recordClass,
          period_state: input.periodState,
          business_date: input.businessDate ?? null,
          payload: input.payload as unknown as Prisma.InputJsonValue,
          payload_schema_version: payloadSchemaVersion(input.sourceTable),
          content_ref: input.contentRef ?? null,
          integrity_sha256: input.integritySha256 ?? null,
          import_batch_id: input.importBatchId ?? null,
          created_by: input.actorUserId ?? null,
          updated_by: input.actorUserId ?? null,
        },
      }),
    );
  }

  async findRecordByOrigin(
    tenantId: string,
    sourceTable: LegacyArchiveSourceTable,
    sourceKey: string,
  ): Promise<HistoricalRecord | null> {
    assertNonBlank(sourceKey, "source_key_required");
    return withTenantRls(this.client, tenantId, (tx) =>
      tx.historicalRecord.findFirst({
        where: { tenant_id: tenantId, source_table: sourceTable, source_key: sourceKey },
      }),
    );
  }

  async createAttachment(tenantId: string, input: CreateHistoricalAttachmentInput): Promise<HistoricalAttachment> {
    assertNonBlank(input.sourceColumn, "source_column_required");
    assertSha256(input.checksumSha256, "checksum_sha256_invalid");
    if (input.status === "stored") {
      if (!input.storageProvider || !input.storageKey || !input.checksumSha256 || input.sizeBytes == null) {
        throw new LegacyArchiveWriteError("stored_attachment_incomplete");
      }
    }

    if (!input.historicalRecordId) throw new LegacyArchiveWriteError("historical_record_required");
    const historicalRecordId = input.historicalRecordId;

    // Porta única (R5): uma linha por origem; a peça nunca nasce duplicada nem fora do registro.
    return withTenantRls(this.client, tenantId, async (tx) => {
      const origin = await resolveHistoricalAttachmentOrigin(tx, tenantId, {
        historicalRecordId,
        sourceTable: input.sourceTable,
        sourceColumn: input.sourceColumn,
        kind: input.kind,
      });
      const locked = await lockHistoricalAttachmentByOrigin(tx, origin, {
        historicalRecordId,
        stage: null,
        position: null,
        status: input.status === "stored" ? "pending_ingestion" : input.status,
        kind: input.kind,
        manifestRef: input.manifestRef ?? null,
        importBatchId: input.importBatchId ?? null,
        actorUserId: input.actorUserId ?? null,
        contentType: null,
      });
      if (input.status === "stored" && locked.status !== "stored") {
        await markHistoricalAttachmentStored(tx, tenantId, locked.id, {
          kind: input.kind,
          storageProvider: input.storageProvider as "local" | "s3",
          storageKey: input.storageKey as string,
          checksumSha256: input.checksumSha256 as string,
          sizeBytes: input.sizeBytes as bigint,
          contentType: null,
          integrityVerifiedAt: new Date(),
          contentCheckApprovedAt: new Date(),
          manifestRef: input.manifestRef ?? null,
          importBatchId: input.importBatchId ?? null,
          actorUserId: input.actorUserId ?? null,
        });
      }
      return tx.historicalAttachment.findFirstOrThrow({ where: { tenant_id: tenantId, id: locked.id } });
    });
  }

  async createLink(tenantId: string, input: CreateHistoricalLinkInput): Promise<HistoricalLink> {
    assertNonBlank(input.targetEntityType, "target_entity_type_required");
    assertNonBlank(input.relation, "relation_required");
    return withTenantRls(this.client, tenantId, (tx) =>
      tx.historicalLink.create({
        data: {
          tenant_id: tenantId,
          historical_record_id: input.historicalRecordId,
          target_entity_type: input.targetEntityType,
          target_entity_id: input.targetEntityId,
          relation: input.relation,
          match_confidence: input.matchConfidence,
          import_batch_id: input.importBatchId ?? null,
          created_by: input.actorUserId ?? null,
          updated_by: input.actorUserId ?? null,
        },
      }),
    );
  }
}

export class LegacyArchiveWriteError extends Error {
  readonly code = "invalid_legacy_archive_write";

  constructor(readonly reason: string) {
    super(`invalid_legacy_archive_write: ${reason}`);
    this.name = "LegacyArchiveWriteError";
  }
}

function assertNonBlank(value: string, reason: string): void {
  if (!value.trim()) throw new LegacyArchiveWriteError(reason);
}

function assertSha256(value: string | null | undefined, reason: string): void {
  if (value != null && !/^[a-f0-9]{64}$/.test(value)) {
    throw new LegacyArchiveWriteError(reason);
  }
}
