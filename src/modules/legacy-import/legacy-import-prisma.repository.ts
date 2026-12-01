import type { LegacyImportBatch, LegacyRecordMap, Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import {
  LegacyImportError,
  type CommitLegacyImportTableInput,
  type CreateLegacyImportBatchInput,
  type LegacyImportRepository,
  type PutLegacyRecordMapInput,
  type ResumeLegacyImportBatchInput,
} from "./legacy-import.types.js";

export class PrismaLegacyImportRepository implements LegacyImportRepository {
  constructor(private readonly client: PrismaClient) {}

  createBatch(tenantId: string, input: CreateLegacyImportBatchInput): Promise<LegacyImportBatch> {
    assertIdentity(input);
    return withTenantRls(this.client, tenantId, (tx) =>
      tx.legacyImportBatch.create({
        data: {
          tenant_id: tenantId,
          source_snapshot: input.sourceSnapshot,
          extractor_version: input.extractorVersion,
          transformer_version: input.transformerVersion,
          scope: input.scope,
          operator_id: input.operatorId ?? null,
          created_by: input.actorUserId ?? null,
          updated_by: input.actorUserId ?? null,
        },
      }),
    );
  }

  findBatch(tenantId: string, batchId: string): Promise<LegacyImportBatch | null> {
    return withTenantRls(this.client, tenantId, (tx) =>
      tx.legacyImportBatch.findFirst({ where: { tenant_id: tenantId, id: batchId } }),
    );
  }

  resumeBatch(
    tenantId: string,
    batchId: string,
    input: ResumeLegacyImportBatchInput,
  ): Promise<LegacyImportBatch> {
    assertIdentity(input);
    assertCounters(input);
    return withTenantRls(this.client, tenantId, async (tx) => {
      const batch = await tx.legacyImportBatch.findFirst({ where: { tenant_id: tenantId, id: batchId } });
      if (!batch) {
        throw new LegacyImportError("legacy_import_batch_not_found", "batch_not_found");
      }
      if (
        batch.source_snapshot !== input.sourceSnapshot ||
        batch.extractor_version !== input.extractorVersion ||
        batch.transformer_version !== input.transformerVersion ||
        batch.scope !== input.scope
      ) {
        throw new LegacyImportError(
          "legacy_import_checkpoint_identity_mismatch",
          "snapshot_or_version_or_scope_changed",
        );
      }

      return tx.legacyImportBatch.update({
        where: { tenant_id_id: { tenant_id: tenantId, id: batchId } },
        data: {
          checkpoint: input.checkpoint as Prisma.InputJsonValue,
          rows_read: input.counters.rowsRead,
          rows_written: input.counters.rowsWritten,
          rows_held: input.counters.rowsHeld,
          rows_skipped_structure_only: input.counters.rowsSkippedStructureOnly,
          state: input.state,
          started_at: batch.started_at ?? new Date(),
          finished_at: input.finishedAt ?? null,
          updated_by: input.actorUserId ?? null,
        },
      });
    });
  }

  putRecordMap(tenantId: string, input: PutLegacyRecordMapInput): Promise<LegacyRecordMap> {
    assertNonBlank(input.sourceSystem, "source_system_required", true);
    assertNonBlank(input.sourceTable, "source_table_required", true);
    assertNonBlank(input.sourceKey, "source_key_required", false);
    assertNonBlank(input.targetModel, "target_model_required", true);

    return withTenantRls(this.client, tenantId, (tx) =>
      tx.legacyRecordMap.upsert({
        where: {
          tenant_id_source_system_source_table_source_key_target_model_target_id: {
            tenant_id: tenantId,
            source_system: input.sourceSystem,
            source_table: input.sourceTable,
            source_key: input.sourceKey,
            target_model: input.targetModel,
            target_id: input.targetId,
          },
        },
        create: {
          tenant_id: tenantId,
          source_system: input.sourceSystem,
          source_table: input.sourceTable,
          source_key: input.sourceKey,
          target_model: input.targetModel,
          target_id: input.targetId,
          relation_type: input.relationType,
          import_batch_id: input.importBatchId,
          created_by: input.actorUserId ?? null,
          updated_by: input.actorUserId ?? null,
        },
        update: {},
      }),
    );
  }

  listRecordMapsBySource(
    tenantId: string,
    sourceSystem: string,
    sourceTable: string,
    sourceKey: string,
  ): Promise<readonly LegacyRecordMap[]> {
    return withTenantRls(this.client, tenantId, (tx) =>
      tx.legacyRecordMap.findMany({
        where: {
          tenant_id: tenantId,
          source_system: sourceSystem,
          source_table: sourceTable,
          source_key: sourceKey,
        },
        orderBy: [{ target_model: "asc" }, { target_id: "asc" }],
      }),
    );
  }

  countOpenBlockingIssues(tenantId: string, batchId: string): Promise<number> {
    return withTenantRls(this.client, tenantId, (tx) => tx.legacyImportIssue.count({
      where: { tenant_id: tenantId, import_batch_id: batchId, severity: "blocking", state: "open" },
    }));
  }

  commitTable(
    tenantId: string,
    input: CommitLegacyImportTableInput,
  ): Promise<{ readonly batch: LegacyImportBatch; readonly records: readonly import("@prisma/client").HistoricalRecord[] }> {
    assertIdentity(input);
    assertCounters(input);
    return withTenantRls(this.client, tenantId, async (tx) => {
      const batch = await tx.legacyImportBatch.findFirst({
        where: { tenant_id: tenantId, id: input.batchId },
      });
      if (!batch) throw new LegacyImportError("legacy_import_batch_not_found", "batch_not_found");
      assertBatchIdentity(batch, input);

      const records = [];
      for (const record of input.records) {
        const saved = await tx.historicalRecord.upsert({
          where: {
            tenant_id_source_table_source_key: {
              tenant_id: tenantId,
              source_table: record.sourceTable,
              source_key: record.sourceKey,
            },
          },
          create: {
            tenant_id: tenantId,
            source_system: record.sourceSystem,
            source_table: record.sourceTable,
            source_key: record.sourceKey,
            record_class: record.recordClass,
            period_state: record.periodState,
            business_date: record.businessDate,
            payload: record.payload as Prisma.InputJsonObject,
            payload_schema_version: record.payloadSchemaVersion,
            integrity_sha256: record.integritySha256,
            import_batch_id: input.batchId,
            created_by: input.actorUserId ?? null,
            updated_by: input.actorUserId ?? null,
          },
          update: {},
        });
        if (saved.integrity_sha256 !== record.integritySha256) {
          throw new LegacyImportError(
            "legacy_import_checkpoint_identity_mismatch",
            `source_record_changed:${record.sourceTable}:${record.sourceKey}`,
          );
        }
        records.push(saved);
        for (const attachment of record.attachments) {
          const existing = await tx.historicalAttachment.findFirst({
            where: {
              tenant_id: tenantId,
              historical_record_id: saved.id,
              source_column: attachment.sourceColumn,
              kind: attachment.kind,
            },
          });
          if (!existing) {
            await tx.historicalAttachment.create({
              data: {
                tenant_id: tenantId,
                historical_record_id: saved.id,
                source_table: record.sourceTable,
                source_column: attachment.sourceColumn,
                kind: attachment.kind,
                status: attachment.status,
                import_batch_id: input.batchId,
                created_by: input.actorUserId ?? null,
                updated_by: input.actorUserId ?? null,
              },
            });
          }
        }
      }

      for (const issue of input.issues) {
        await tx.legacyImportIssue.upsert({
          where: {
            tenant_id_import_batch_id_source_table_source_key_ref_issue_code: {
              tenant_id: tenantId,
              import_batch_id: input.batchId,
              source_table: issue.sourceTable,
              source_key_ref: issue.sourceKeyRef,
              issue_code: issue.issueCode,
            },
          },
          create: {
            tenant_id: tenantId,
            import_batch_id: input.batchId,
            source_table: issue.sourceTable,
            source_key_ref: issue.sourceKeyRef,
            issue_code: issue.issueCode,
            severity: issue.severity,
            reason: issue.reason,
            created_by: input.actorUserId ?? null,
            updated_by: input.actorUserId ?? null,
          },
          update: {},
        });
      }

      const updated = await tx.legacyImportBatch.update({
        where: { tenant_id_id: { tenant_id: tenantId, id: input.batchId } },
        data: {
          checkpoint: { nextTableIndex: input.nextTableIndex, lastTable: input.table },
          rows_read: input.counters.rowsRead,
          rows_written: input.counters.rowsWritten,
          rows_held: input.counters.rowsHeld,
          rows_skipped_structure_only: input.counters.rowsSkippedStructureOnly,
          state: "running",
          started_at: batch.started_at ?? new Date(),
          updated_by: input.actorUserId ?? null,
        },
      });
      return { batch: updated, records };
    });
  }
}
function assertIdentity(input: CreateLegacyImportBatchInput): void {
  assertNonBlank(input.sourceSnapshot, "source_snapshot_required", true);
  assertNonBlank(input.extractorVersion, "extractor_version_required", true);
  assertNonBlank(input.transformerVersion, "transformer_version_required", true);
}

function assertBatchIdentity(
  batch: LegacyImportBatch,
  input: Pick<CreateLegacyImportBatchInput, "sourceSnapshot" | "extractorVersion" | "transformerVersion" | "scope">,
): void {
  if (
    batch.source_snapshot !== input.sourceSnapshot ||
    batch.extractor_version !== input.extractorVersion ||
    batch.transformer_version !== input.transformerVersion ||
    batch.scope !== input.scope
  ) {
    throw new LegacyImportError(
      "legacy_import_checkpoint_identity_mismatch",
      "snapshot_or_version_or_scope_changed",
    );
  }
}

function assertCounters(input: Pick<ResumeLegacyImportBatchInput, "counters">): void {
  const counters = Object.values(input.counters);
  if (counters.some((value) => value < 0n)) {
    throw new LegacyImportError("invalid_legacy_import_input", "negative_counter");
  }
}

function assertNonBlank(value: string, reason: string, trim: boolean): void {
  if ((trim ? value.trim() : value).length === 0) {
    throw new LegacyImportError("invalid_legacy_import_input", reason);
  }
}
