import type { LegacyImportBatch, LegacyRecordMap, Prisma, PrismaClient } from "@prisma/client";
import { isDeepStrictEqual } from "node:util";

import { withTenantRls } from "../../database/rls.js";
import { normalizeLegacySourceKey, type PersistLegacyDictionaryEntry } from "./dictionaries/index.js";
import {
  LegacyImportError,
  LEGACY_HISTORICAL_RECORD_TARGET_MODEL,
  type CommitLegacyImportTableInput,
  type CreateLegacyImportBatchInput,
  type LegacyImportRepository,
  type PutLegacyRecordMapInput,
  type ProjectLegacyBranchesInput,
  type ProjectLegacyDepartmentTeamsInput,
  type ResumeLegacyImportBatchInput,
} from "./legacy-import.types.js";
import { applyLegacyDepartmentTeams } from "./importers/departments.import.js";
import type { LegacyDepartmentRow, LegacyDepartmentUserRow } from "./importers/departments.js";
import { planLegacyBranches, type LegacySectorRow, type LegacyUopRow } from "./importers/branches.js";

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
          dictionary_version: input.dictionaryVersion,
          scope: input.scope,
          source_organization_map_version: input.sourceOrganizationMapVersion ?? null,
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
        batch.dictionary_version !== input.dictionaryVersion ||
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
          source_key_normalized: normalizeLegacySourceKey(input.sourceKey),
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

  persistDictionaryEntry(
    tenantId: string,
    importBatchId: string,
    input: PersistLegacyDictionaryEntry,
  ): Promise<void> {
    assertNonBlank(input.dictionaryVersion, "dictionary_version_required", true);
    assertNonBlank(input.sourceCode, "dictionary_source_code_required", false);
    assertNonBlank(input.label, "dictionary_label_required", true);
    const normalizedSourceKey = normalizeLegacySourceKey(input.sourceCode);

    return withTenantRls(this.client, tenantId, async (tx) => {
      const batch = await tx.legacyImportBatch.findFirst({
        where: { tenant_id: tenantId, id: importBatchId },
        select: { dictionary_version: true },
      });
      if (!batch) throw new LegacyImportError("legacy_import_batch_not_found", "batch_not_found");
      if (batch.dictionary_version !== input.dictionaryVersion) {
        throw new LegacyImportError(
          "legacy_import_checkpoint_identity_mismatch",
          "dictionary_version_changed",
        );
      }

      const sourceTable = `legacy_dictionary:${input.dictionary}`;
      const historicalSourceKey = `${input.dictionaryVersion}\u001f${input.sourceCode}`;
      const payload = {
        dictionary: input.dictionary,
        dictionary_version: input.dictionaryVersion,
        source_code: input.sourceCode,
        source_key_normalized: normalizedSourceKey,
        label: input.label,
        target_id: input.targetId,
        inactive: input.inactive,
      } satisfies Prisma.InputJsonObject;
      const existing = await tx.historicalRecord.findUnique({
        where: {
          tenant_id_source_table_source_key: {
            tenant_id: tenantId,
            source_table: sourceTable,
            source_key: historicalSourceKey,
          },
        },
      });
      if (existing && !isDeepStrictEqual(existing.payload, payload)) {
        throw new LegacyImportError("invalid_legacy_import_input", "dictionary_version_is_immutable");
      }
      const historical =
        existing ??
        (await tx.historicalRecord.create({
          data: {
            tenant_id: tenantId,
            source_system: "legacy",
            source_table: sourceTable,
            source_key: historicalSourceKey,
            record_class: "historical",
            period_state: "closed",
            payload,
            payload_schema_version: "legacy_dictionary_entry@1",
            import_batch_id: importBatchId,
          },
        }));

      await tx.legacyRecordMap.upsert({
        where: {
          tenant_id_source_system_source_table_source_key_target_model_target_id: {
            tenant_id: tenantId,
            source_system: "legacy",
            source_table: input.dictionary,
            source_key: input.sourceCode,
            target_model: "HistoricalRecord",
            target_id: historical.id,
          },
        },
        create: {
          tenant_id: tenantId,
          source_system: "legacy",
          source_table: input.dictionary,
          source_key: input.sourceCode,
          source_key_normalized: normalizedSourceKey,
          target_model: "HistoricalRecord",
          target_id: historical.id,
          relation_type: "1:1",
          import_batch_id: importBatchId,
        },
        update: {},
      });
    });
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
            branch_id: record.branchId ?? null,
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
        for (const map of record.recordMaps) {
          assertNonBlank(map.sourceTable, "source_table_required", true);
          assertNonBlank(map.sourceKey, "source_key_required", false);
          await tx.legacyRecordMap.upsert({
            where: {
              tenant_id_source_system_source_table_source_key_target_model_target_id: {
                tenant_id: tenantId,
                source_system: record.sourceSystem,
                source_table: map.sourceTable,
                source_key: map.sourceKey,
                target_model: LEGACY_HISTORICAL_RECORD_TARGET_MODEL,
                target_id: saved.id,
              },
            },
            create: {
              tenant_id: tenantId,
              source_system: record.sourceSystem,
              source_table: map.sourceTable,
              source_key: map.sourceKey,
              source_key_normalized: normalizeLegacySourceKey(map.sourceKey),
              target_model: LEGACY_HISTORICAL_RECORD_TARGET_MODEL,
              target_id: saved.id,
              relation_type: map.relationType,
              import_batch_id: input.batchId,
              created_by: input.actorUserId ?? null,
              updated_by: input.actorUserId ?? null,
            },
            update: {},
          });
        }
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

  listTenantBranchIds(tenantId: string, branchIds: readonly string[]): Promise<readonly string[]> {
    if (branchIds.length === 0) return Promise.resolve([]);
    return withTenantRls(this.client, tenantId, async (tx) => {
      const rows = await tx.branch.findMany({
        where: { tenant_id: tenantId, id: { in: [...branchIds] } },
        select: { id: true },
      });
      return rows.map((row) => row.id);
    });
  }

  projectDepartmentTeams(tenantId: string, input: ProjectLegacyDepartmentTeamsInput): Promise<void> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      await applyLegacyDepartmentTeams({
        departmentRows: input.departmentRows as readonly LegacyDepartmentRow[],
        userRows: input.userRows as readonly LegacyDepartmentUserRow[],
        resolveUserId: async (legacyUserId) => {
          const mapping = await tx.legacyRecordMap.findFirst({
            where: {
              tenant_id: tenantId,
              source_system: input.sourceSystem,
              source_table: "usuarios",
              source_key: legacyUserId,
              target_model: "User",
            },
            orderBy: { created_at: "asc" },
          });
          return mapping?.target_id ?? null;
        },
        target: {
          ensureTeam: async (team) => {
            const mapping = await tx.legacyRecordMap.findFirst({
              where: {
                tenant_id: tenantId,
                source_system: input.sourceSystem,
                source_table: "departamentos",
                source_key: team.sourceKey,
                target_model: "Team",
              },
              orderBy: { created_at: "asc" },
            });
            let target = mapping
              ? await tx.team.findFirst({ where: { tenant_id: tenantId, id: mapping.target_id } })
              : null;
            if (target) {
              target = await tx.team.update({
                where: { tenant_id_id: { tenant_id: tenantId, id: target.id } },
                data: {
                  name: team.name,
                  type: team.type,
                  is_active: team.isActive,
                  updated_by: input.actorUserId ?? null,
                },
              });
            } else {
              target = await tx.team.findFirst({ where: { tenant_id: tenantId, name: team.name } });
              target ??= await tx.team.create({
                data: {
                  tenant_id: tenantId,
                  name: team.name,
                  type: team.type,
                  is_active: team.isActive,
                  created_by: input.actorUserId ?? null,
                  updated_by: input.actorUserId ?? null,
                },
              });
            }
            if (!mapping) {
              await tx.legacyRecordMap.create({
                data: {
                  tenant_id: tenantId,
                  source_system: input.sourceSystem,
                  source_table: "departamentos",
                  source_key: team.sourceKey,
                  source_key_normalized: normalizeLegacySourceKey(team.sourceKey),
                  target_model: "Team",
                  target_id: target.id,
                  relation_type: "1:1",
                  import_batch_id: input.importBatchId,
                  created_by: input.actorUserId ?? null,
                  updated_by: input.actorUserId ?? null,
                },
              });
            }
            return { id: target.id };
          },
          ensureMember: async ({ teamId, userId }) => {
            const existing = await tx.teamMember.findFirst({
              where: { tenant_id: tenantId, team_id: teamId, user_id: userId },
            });
            if (!existing) {
              await tx.teamMember.create({
                data: {
                  tenant_id: tenantId,
                  team_id: teamId,
                  user_id: userId,
                  created_by: input.actorUserId ?? null,
                },
              });
            }
          },
        },
      });
    });
  }

  projectBranches(tenantId: string, input: ProjectLegacyBranchesInput): Promise<void> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const plan = planLegacyBranches(
        input.sectorRows as readonly LegacySectorRow[],
        input.uopRows as readonly LegacyUopRow[],
      );
      const resolveTarget = async (sourceTable: string, sourceKey: string, targetModel: string) => {
        const mapping = await tx.legacyRecordMap.findFirst({
          where: {
            tenant_id: tenantId,
            source_system: input.sourceSystem,
            source_table: sourceTable,
            source_key: sourceKey,
            target_model: targetModel,
          },
          orderBy: { created_at: "asc" },
        });
        return mapping?.target_id ?? null;
      };

      for (const item of plan.branches) {
        const parentId = await resolveTarget(item.parentSourceTable, item.parentSourceKey, "Branch");
        if (!parentId) continue;
        const parent = await tx.branch.findFirst({ where: { tenant_id: tenantId, id: parentId } });
        if (!parent) continue;

        let yardId: string | null = null;
        if (item.kind === "UOP") {
          yardId = item.yardSourceKey
            ? await resolveTarget("patios", item.yardSourceKey, "Yard")
            : null;
          if (!yardId) continue;
          const yard = await tx.yard.findFirst({ where: { tenant_id: tenantId, id: yardId } });
          if (!yard || parent.kind !== "SETOR" || yard.branch_id !== parent.parent_branch_id) continue;
        } else if (parent.kind !== "FILIAL") {
          continue;
        }

        const mapping = await tx.legacyRecordMap.findFirst({
          where: {
            tenant_id: tenantId,
            source_system: input.sourceSystem,
            source_table: item.sourceTable,
            source_key: item.sourceKey,
            target_model: "Branch",
          },
          orderBy: { created_at: "asc" },
        });
        let target = mapping
          ? await tx.branch.findFirst({ where: { tenant_id: tenantId, id: mapping.target_id } })
          : null;
        const data = {
          name: item.name,
          code: item.code,
          kind: item.kind,
          status: item.status,
          parent_branch_id: parentId,
          yard_id: yardId,
        };
        if (target) {
          target = await tx.branch.update({
            where: { tenant_id_id: { tenant_id: tenantId, id: target.id } },
            data,
          });
        } else {
          target = await tx.branch.findFirst({ where: { tenant_id: tenantId, code: item.code } });
          target ??= await tx.branch.create({ data: { tenant_id: tenantId, ...data } });
        }
        if (!mapping) {
          await tx.legacyRecordMap.create({
            data: {
              tenant_id: tenantId,
              source_system: input.sourceSystem,
              source_table: item.sourceTable,
              source_key: item.sourceKey,
              source_key_normalized: normalizeLegacySourceKey(item.sourceKey),
              target_model: "Branch",
              target_id: target.id,
              relation_type: "1:1",
              import_batch_id: input.importBatchId,
              created_by: input.actorUserId ?? null,
              updated_by: input.actorUserId ?? null,
            },
          });
        }
      }
    });
  }

  listRecordMapsByNormalizedSource(
    tenantId: string,
    sourceSystem: string,
    sourceTable: string,
    searchKey: string,
  ): Promise<readonly LegacyRecordMap[]> {
    return withTenantRls(this.client, tenantId, (tx) =>
      tx.legacyRecordMap.findMany({
        where: {
          tenant_id: tenantId,
          source_system: sourceSystem,
          source_table: sourceTable,
          source_key_normalized: normalizeLegacySourceKey(searchKey),
        },
        orderBy: [{ source_key: "asc" }, { target_model: "asc" }, { target_id: "asc" }],
      }),
    );
  }
}
function assertIdentity(input: CreateLegacyImportBatchInput): void {
  assertNonBlank(input.sourceSnapshot, "source_snapshot_required", true);
  assertNonBlank(input.extractorVersion, "extractor_version_required", true);
  assertNonBlank(input.transformerVersion, "transformer_version_required", true);
  assertNonBlank(input.dictionaryVersion, "dictionary_version_required", true);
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
