import type { LegacyUserReconciliation, Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { assertLegacyArchiveProjection, LEGACY_ARCHIVE_SOURCE_SYSTEM, payloadSchemaVersion } from "../legacy-archive/legacy-archive.types.js";
import { normalizeLegacySourceKey } from "./dictionaries/index.js";
import { legacyIssueKeyRef, upsertLegacyImportIssuePreservingReasons } from "./legacy-import-issues.service.js";
import { deterministicLegacyUserId, type LegacyUserDecision } from "./legacy-user-reconciliation.js";

export type PersistLegacyUserDecisionInput = {
  readonly importBatchId: string;
  readonly businessTimeZone: string;
  readonly decision: LegacyUserDecision;
  readonly actorUserId?: string | null;
};

export class PrismaLegacyUserReconciliationRepository {
  constructor(private readonly client: PrismaClient) {}

  persist(tenantId: string, input: PersistLegacyUserDecisionInput): Promise<LegacyUserReconciliation> {
    assertLegacyArchiveProjection("usuarios", input.decision.historicalPayload);
    return withTenantRls(this.client, tenantId, async (tx) => {
      const existing = await tx.legacyUserReconciliation.findFirst({
        where: { tenant_id: tenantId, source_system: LEGACY_ARCHIVE_SOURCE_SYSTEM, source_table: "usuarios", source_key: input.decision.sourceKey },
      });
      if (existing) {
        if (await isCutoverBatch(tx, tenantId, input.importBatchId)) {
          // A primeira decisão só representa os critérios do lote que a gravou.
          const batchDecision = existing.import_batch_id === input.importBatchId
            ? existing
            : await evaluateEmailOwnership(tx, tenantId, input.decision);
          await putCutoverHold(tx, tenantId, input, batchDecision);
        }
        return existing;
      }

      const { status, reason, nextAction, targetUserId } = await evaluateEmailOwnership(tx, tenantId, input.decision);

      const historical = await tx.historicalRecord.upsert({
        where: { tenant_id_source_table_source_key: { tenant_id: tenantId, source_table: "usuarios", source_key: input.decision.sourceKey } },
        create: {
          tenant_id: tenantId,
          source_system: LEGACY_ARCHIVE_SOURCE_SYSTEM,
          source_table: "usuarios",
          source_key: input.decision.sourceKey,
          record_class: status === "awaiting_invitation" ? "both" : "historical",
          period_state: status === "awaiting_invitation" ? "open" : "closed",
          business_date: input.decision.lastActivityAt,
          payload: input.decision.historicalPayload as Prisma.InputJsonValue,
          payload_schema_version: payloadSchemaVersion("usuarios"),
          import_batch_id: input.importBatchId,
          created_by: input.actorUserId ?? null,
          updated_by: input.actorUserId ?? null,
        },
        update: {},
      });

      let userId: string | null = null;
      if (targetUserId) {
        const user = await tx.user.upsert({
          where: { tenant_id_id: { tenant_id: tenantId, id: targetUserId } },
          create: { id: targetUserId, tenant_id: tenantId, branch_id: null, name: input.decision.name!, email: input.decision.normalizedEmail!, status: "inactive" },
          update: {},
        });
        userId = user.id;
      }

      const reconciliation = await tx.legacyUserReconciliation.create({
        data: {
          tenant_id: tenantId,
          source_system: LEGACY_ARCHIVE_SOURCE_SYSTEM,
          source_table: "usuarios",
          source_key: input.decision.sourceKey,
          status,
          reason,
          next_action: nextAction,
          normalized_email: input.decision.normalizedEmail,
          last_activity_at: input.decision.lastActivityAt,
          activity_source_ref: input.decision.activitySourceRef,
          cutoff_at: input.decision.cutoffAt,
          business_timezone: input.businessTimeZone,
          organization_mapping_version: input.decision.organizationMappingVersion,
          historical_record_id: historical.id,
          user_id: userId,
          import_batch_id: input.importBatchId,
          created_by: input.actorUserId ?? null,
          updated_by: input.actorUserId ?? null,
        },
      });

      await putMap(tx, tenantId, input, "HistoricalRecord", historical.id);
      if (userId) await putMap(tx, tenantId, input, "User", userId);

      if (needsCutoverHold(status) && await isCutoverBatch(tx, tenantId, input.importBatchId)) {
        await putCutoverHold(tx, tenantId, input, reconciliation);
      }
      return reconciliation;
    });
  }

  listByTenant(tenantId: string): Promise<readonly LegacyUserReconciliation[]> {
    return withTenantRls(this.client, tenantId, (tx) => tx.legacyUserReconciliation.findMany({ where: { tenant_id: tenantId }, orderBy: [{ created_at: "asc" }, { id: "asc" }] }));
  }
}

async function evaluateEmailOwnership(tx: Prisma.TransactionClient, tenantId: string, decision: LegacyUserDecision) {
  const { status, reason, nextAction } = decision;
  if (status !== "awaiting_invitation") return { status, reason, nextAction, targetUserId: null };

  const targetUserId = deterministicLegacyUserId(tenantId, decision.sourceKey);
  const emailOwner = await tx.user.findFirst({
    where: { tenant_id: tenantId, email: decision.normalizedEmail! },
    select: { id: true },
  });
  if (emailOwner && emailOwner.id !== targetUserId) {
    return {
      status: "identity_pending" as const,
      reason: "email_conflicts_with_current_user",
      nextAction: "review_identity",
      targetUserId: null,
    };
  }
  return { status, reason, nextAction, targetUserId };
}

async function isCutoverBatch(tx: Prisma.TransactionClient, tenantId: string, importBatchId: string): Promise<boolean> {
  const batch = await tx.legacyImportBatch.findUnique({
    where: { tenant_id_id: { tenant_id: tenantId, id: importBatchId } },
    select: { target_yard_legacy_id: true, dry_run: true },
  });
  return batch !== null && batch.target_yard_legacy_id !== null && !batch.dry_run;
}

function needsCutoverHold(status: string): boolean {
  return status === "identity_pending" || status === "scope_pending" || status === "permission_pending";
}

async function putCutoverHold(
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: PersistLegacyUserDecisionInput,
  decision: Pick<LegacyUserReconciliation, "status" | "reason">,
): Promise<void> {
  const { status, reason } = decision;
  if (!needsCutoverHold(status)) return;

  await upsertLegacyImportIssuePreservingReasons(tx, {
    tenantId,
    importBatchId: input.importBatchId,
    actorUserId: input.actorUserId,
    issue: {
      sourceTable: "usuarios",
      sourceKeyRef: legacyIssueKeyRef(LEGACY_ARCHIVE_SOURCE_SYSTEM, "usuarios", input.decision.sourceKey),
      issueCode: "hold_missing_criteria",
      severity: "review",
      reason,
    },
  });
}

async function putMap(
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: PersistLegacyUserDecisionInput,
  targetModel: string,
  targetId: string,
): Promise<void> {
  await tx.legacyRecordMap.upsert({
    where: { tenant_id_source_system_source_table_source_key_target_model_target_id: { tenant_id: tenantId, source_system: LEGACY_ARCHIVE_SOURCE_SYSTEM, source_table: "usuarios", source_key: input.decision.sourceKey, target_model: targetModel, target_id: targetId } },
    create: {
      tenant_id: tenantId,
      source_system: LEGACY_ARCHIVE_SOURCE_SYSTEM,
      source_table: "usuarios",
      source_key: input.decision.sourceKey,
      source_key_normalized: normalizeLegacySourceKey(input.decision.sourceKey),
      target_model: targetModel,
      target_id: targetId,
      relation_type: "1:N",
      import_batch_id: input.importBatchId,
      created_by: input.actorUserId ?? null,
      updated_by: input.actorUserId ?? null,
    },
    update: {},
  });
}
