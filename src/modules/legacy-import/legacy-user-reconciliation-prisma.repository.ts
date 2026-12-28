import type { LegacyUserReconciliation, Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { assertLegacyArchiveProjection, LEGACY_ARCHIVE_SOURCE_SYSTEM, payloadSchemaVersion } from "../legacy-archive/legacy-archive.types.js";
import { normalizeLegacySourceKey } from "./dictionaries/index.js";
import { legacyIssueKeyRef, upsertLegacyImportIssuePreservingReasons } from "./legacy-import-issues.service.js";
import { decideCutoverUser, deterministicLegacyUserId, type LegacyUserDecision } from "./legacy-user-reconciliation.js";

export type PersistLegacyUserDecisionInput = {
  readonly importBatchId: string;
  readonly businessTimeZone: string;
  readonly decision: LegacyUserDecision;
  readonly actorUserId?: string | null;
};

type CutoverUserResult = Pick<LegacyUserReconciliation, "import_batch_id" | "status" | "reason" | "next_action" | "user_id"> & {
  readonly id?: never;
};

export function legacyUserReconciliationListQuery(tenantId: string) {
  return {
    where: {
      tenant_id: tenantId,
      OR: [{ user_id: { not: null } }, { import_batch: { target_yard_legacy_id: null } }, { import_batch: { dry_run: true } }],
    },
    orderBy: [{ created_at: "asc" }, { id: "asc" }],
  } satisfies Prisma.LegacyUserReconciliationFindManyArgs;
}

export class PrismaLegacyUserReconciliationRepository {
  constructor(private readonly client: PrismaClient) {}

  persist(tenantId: string, input: PersistLegacyUserDecisionInput): Promise<LegacyUserReconciliation | CutoverUserResult | null> {
    assertLegacyArchiveProjection("usuarios", input.decision.historicalPayload);
    return withTenantRls(this.client, tenantId, async (tx) => {
      const cutover = await isCutoverBatch(tx, tenantId, input.importBatchId);
      const existing = await tx.legacyUserReconciliation.findFirst({
        where: { tenant_id: tenantId, source_system: LEGACY_ARCHIVE_SOURCE_SYSTEM, source_table: "usuarios", source_key: input.decision.sourceKey },
      });
      if (cutover) return persistCutoverUser(tx, tenantId, input, existing?.user_id ?? null);
      // O M11 reaproveita apenas a chave de uma virada antiga sem usuário vinculado.
      if (existing && (existing.user_id !== null || !(await isCutoverBatch(tx, tenantId, existing.import_batch_id)))) return existing;

      const { status, reason, nextAction, targetUserId } = await evaluateEmailOwnership(tx, tenantId, input.decision);
      const historicalId = await preserveHistoricalUser(tx, tenantId, input, targetUserId !== null);
      const userId = targetUserId ? await createLegacyUser(tx, tenantId, input, targetUserId) : null;

      const data = {
        status,
        reason,
        next_action: nextAction,
        normalized_email: input.decision.normalizedEmail,
        last_activity_at: input.decision.lastActivityAt,
        activity_source_ref: input.decision.activitySourceRef,
        cutoff_at: input.decision.cutoffAt,
        business_timezone: input.businessTimeZone,
        organization_mapping_version: input.decision.organizationMappingVersion,
        historical_record_id: historicalId,
        user_id: userId,
        import_batch_id: input.importBatchId,
        created_by: input.actorUserId ?? null,
        updated_by: input.actorUserId ?? null,
      };
      if (existing) {
        return tx.legacyUserReconciliation.update({
          where: { tenant_id_id: { tenant_id: tenantId, id: existing.id } },
          data,
        });
      }
      return tx.legacyUserReconciliation.create({
        data: {
          tenant_id: tenantId,
          source_system: LEGACY_ARCHIVE_SOURCE_SYSTEM,
          source_table: "usuarios",
          source_key: input.decision.sourceKey,
          ...data,
        },
      });
    });
  }

  listByTenant(tenantId: string): Promise<readonly LegacyUserReconciliation[]> {
    return withTenantRls(this.client, tenantId, (tx) =>
      tx.legacyUserReconciliation.findMany(legacyUserReconciliationListQuery(tenantId)));
  }
}

async function persistCutoverUser(
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: PersistLegacyUserDecisionInput,
  reconciledUserId: string | null,
): Promise<CutoverUserResult | null> {
  const origin = input.decision;
  const targetUserId = deterministicLegacyUserId(tenantId, origin.sourceKey);
  const key = cutoverHoldKey(tenantId, input);
  const mapping = reconciledUserId === null ? await tx.legacyRecordMap.findFirst({
    where: {
      tenant_id: tenantId,
      source_system: LEGACY_ARCHIVE_SOURCE_SYSTEM,
      source_table: "usuarios",
      source_key: origin.sourceKey,
      target_model: "User",
    },
    orderBy: [{ created_at: "asc" }, { id: "asc" }],
    select: { target_id: true },
  }) : null;
  const existingUserId = reconciledUserId ?? mapping?.target_id ?? (await tx.user.findUnique({
    where: { tenant_id_id: { tenant_id: tenantId, id: targetUserId } },
    select: { id: true },
  }))?.id ?? null;
  const previousHold = existingUserId === null ? await tx.legacyImportIssue.findFirst({
    where: key,
    select: { reason: true },
  }) : null;
  const emailOwner = existingUserId === null && previousHold === null && !origin.isAuthority &&
    origin.status === "awaiting_invitation" ? await findEmailOwner(tx, tenantId, origin.normalizedEmail!) : null;

  const outcome = decideCutoverUser({
    origin, targetUserId, existingUserId, emailOwnerId: emailOwner?.id ?? null,
    previousHoldReason: previousHold?.reason ?? null,
  });

  if (outcome.kind === "replay") return null;
  if (outcome.kind === "authority_review" && !outcome.writeHold) {
    return authorityReviewResult(input.importBatchId, outcome.reason);
  }
  const linked = outcome.kind === "existing_user" || outcome.kind === "create_user";
  await preserveHistoricalUser(tx, tenantId, input, linked);
  if (outcome.kind === "existing_user" || outcome.kind === "create_user") {
    const userId = outcome.kind === "create_user" ? await createLegacyUser(tx, tenantId, input, outcome.userId) : outcome.userId;
    await closeCutoverHolds(tx, tenantId, input, userId);
    return {
      import_batch_id: input.importBatchId,
      status: "awaiting_invitation",
      reason: "legacy_user_linked",
      next_action: "invite_in_m11_05",
      user_id: userId,
    };
  }
  if (outcome.kind === "hold" || outcome.kind === "authority_review") {
    await upsertLegacyImportIssuePreservingReasons(tx, {
      tenantId,
      importBatchId: input.importBatchId,
      actorUserId: input.actorUserId,
      issue: { sourceTable: key.source_table, sourceKeyRef: key.source_key_ref, issueCode: key.issue_code, severity: "review", reason: outcome.reason },
    });
  }
  return outcome.kind === "authority_review" ? authorityReviewResult(input.importBatchId, outcome.reason) : null;
}

function authorityReviewResult(importBatchId: string, reason: string): CutoverUserResult {
  return {
    import_batch_id: importBatchId,
    status: "authority_review",
    reason,
    next_action: "review_authority_individually",
    user_id: null,
  };
}

async function createLegacyUser(tx: Prisma.TransactionClient, tenantId: string, input: PersistLegacyUserDecisionInput, targetUserId: string) {
  const user = await tx.user.upsert({
    where: { tenant_id_id: { tenant_id: tenantId, id: targetUserId } },
    create: { id: targetUserId, tenant_id: tenantId, branch_id: null, name: input.decision.name!, email: input.decision.normalizedEmail!, status: "inactive" },
    update: {},
  });
  await putMap(tx, tenantId, input, "User", user.id);
  return user.id;
}

async function preserveHistoricalUser(
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: PersistLegacyUserDecisionInput,
  linked: boolean,
): Promise<string> {
  const historical = await tx.historicalRecord.upsert({
    where: { tenant_id_source_table_source_key: { tenant_id: tenantId, source_table: "usuarios", source_key: input.decision.sourceKey } },
    create: {
      tenant_id: tenantId,
      source_system: LEGACY_ARCHIVE_SOURCE_SYSTEM,
      source_table: "usuarios",
      source_key: input.decision.sourceKey,
      record_class: linked ? "both" : "historical",
      period_state: linked ? "open" : "closed",
      business_date: input.decision.lastActivityAt,
      payload: input.decision.historicalPayload as Prisma.InputJsonValue,
      payload_schema_version: payloadSchemaVersion("usuarios"),
      import_batch_id: input.importBatchId,
      created_by: input.actorUserId ?? null,
      updated_by: input.actorUserId ?? null,
    },
    update: {},
  });
  await putMap(tx, tenantId, input, "HistoricalRecord", historical.id);
  return historical.id;
}

async function evaluateEmailOwnership(tx: Prisma.TransactionClient, tenantId: string, decision: LegacyUserDecision) {
  const { status, reason, nextAction } = decision;
  if (status !== "awaiting_invitation") return { status, reason, nextAction, targetUserId: null };

  const targetUserId = deterministicLegacyUserId(tenantId, decision.sourceKey);
  const emailOwner = await findEmailOwner(tx, tenantId, decision.normalizedEmail!);
  if (emailOwner && emailOwner.id !== targetUserId) {
    const reason = "email_conflicts_with_current_user";
    return {
      status: "identity_pending" as const,
      reason,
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

function findEmailOwner(tx: Prisma.TransactionClient, tenantId: string, email: string) {
  return tx.user.findFirst({ where: { tenant_id: tenantId, email }, select: { id: true } });
}

function cutoverHoldKey(tenantId: string, input: PersistLegacyUserDecisionInput) {
  return {
    tenant_id: tenantId,
    import_batch_id: input.importBatchId,
    source_table: "usuarios",
    source_key_ref: legacyIssueKeyRef(LEGACY_ARCHIVE_SOURCE_SYSTEM, "usuarios", input.decision.sourceKey),
    issue_code: "hold_missing_criteria",
  } as const;
}

async function closeCutoverHolds(
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: PersistLegacyUserDecisionInput,
  userId: string,
): Promise<void> {
  const key = cutoverHoldKey(tenantId, input);
  const resolverId = input.actorUserId ?? userId;
  await tx.legacyImportIssue.updateMany({
    where: {
      tenant_id: tenantId,
      source_table: key.source_table,
      source_key_ref: key.source_key_ref,
      issue_code: key.issue_code,
      state: "open",
    },
    data: {
      state: "resolved",
      resolution_note: "Encerramento automático: a origem já está vinculada a um usuário.",
      resolved_by: resolverId,
      resolved_at: new Date(),
      updated_by: resolverId,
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
