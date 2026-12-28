import type { LegacyUserReconciliation, Prisma, PrismaClient } from "@prisma/client";
import { z } from "zod";

import { withTenantRls } from "../../database/rls.js";
import { assertLegacyArchiveProjection, LEGACY_ARCHIVE_SOURCE_SYSTEM, payloadSchemaVersion } from "../legacy-archive/legacy-archive.types.js";
import { normalizeLegacySourceKey } from "./dictionaries/index.js";
import { legacyIssueKeyRef, upsertLegacyImportIssuePreservingReasons } from "./legacy-import-issues.service.js";
import {
  decideCutoverUser,
  deterministicLegacyUserId,
  legacyUserPermissionReview,
  legacyUserPermissionSheet,
  type LegacyUserDecision,
} from "./legacy-user-reconciliation.js";

export type PersistLegacyUserDecisionInput = {
  readonly importBatchId: string;
  readonly businessTimeZone: string;
  readonly decision: LegacyUserDecision;
  readonly actorUserId?: string | null;
};

type CutoverUserResult = Pick<LegacyUserReconciliation, "import_batch_id" | "status" | "reason" | "next_action" | "user_id"> & {
  readonly id?: never;
};

const CUTOVER_DECISION_ACTION = "legacy_import.user_cutover_decided";
const cutoverReceipt = z.object({
  fingerprint: z.string(),
  result: z.object({
    import_batch_id: z.string(),
    status: z.enum(["awaiting_invitation", "authority_review"]),
    reason: z.string(),
    next_action: z.string(),
    user_id: z.string().nullable(),
  }).nullable(),
});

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
      // Serializa origens e aliases da mesma organização, inclusive quando ainda não há linha para travar.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`legacy_user_review:${tenantId}`}, 0))`;
      const cutover = await isCutoverBatch(tx, tenantId, input.importBatchId);
      const existing = await tx.legacyUserReconciliation.findFirst({
        where: { tenant_id: tenantId, source_system: LEGACY_ARCHIVE_SOURCE_SYSTEM, source_table: "usuarios", source_key: input.decision.sourceKey },
      });
      if (cutover) return persistCutoverUser(tx, tenantId, input, existing);
      const review = await findBlockingUserReview(tx, tenantId, input, existing);
      if (review) {
        if (existing?.status === "authority_review" && existing.import_batch_id === review.import_batch_id) return existing;
        return review;
      }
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
      if (status === "authority_review") await ensureAuthorityIssue(tx, tenantId, input, input.importBatchId, reason);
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
  reconciliation: LegacyUserReconciliation | null,
): Promise<CutoverUserResult | null> {
  const origin = input.decision;
  const key = cutoverHoldKey(tenantId, input);
  const fingerprint = cutoverDecisionFingerprint(input);
  const receiptHash = legacyIssueKeyRef(tenantId, input.importBatchId, key.source_key_ref);
  // UUID determinístico da decisão por organização, lote e origem. A PK impede duas gravações
  // concorrentes de confirmar desfechos diferentes para a mesma linha.
  const receiptId = `${receiptHash.slice(0, 8)}-${receiptHash.slice(8, 12)}-8${receiptHash.slice(13, 16)}-8${receiptHash.slice(17, 20)}-${receiptHash.slice(20, 32)}`;
  const receipt = await tx.auditLog.findFirst({
    where: { tenant_id: tenantId, id: receiptId, action: CUTOVER_DECISION_ACTION },
    select: { metadata: true },
  });
  const saved = receipt ? cutoverReceipt.parse(receipt.metadata) : null;
  if (saved && saved.fingerprint !== fingerprint) throw new Error("legacy_user_cutover_replay_divergence");

  const review = await findBlockingUserReview(tx, tenantId, input, reconciliation);
  if (review) return review;
  if (saved) return saved.result;

  const mapOrigin = {
    tenant_id: tenantId,
    source_system: LEGACY_ARCHIVE_SOURCE_SYSTEM,
    source_table: "usuarios",
    source_key: origin.sourceKey,
  };
  // Registros anteriores ao recibo não têm evidência suficiente para confirmar um replay.
  // Acervo e mapas são partilhados entre lotes, portanto só o lote gravado é considerado aqui.
  const previousHold = await tx.legacyImportIssue.findFirst({ where: key, select: { id: true } });
  const previousMap = await tx.legacyRecordMap.findFirst({
    where: { ...mapOrigin, import_batch_id: input.importBatchId },
    select: { target_id: true },
  });
  if (reconciliation?.import_batch_id === input.importBatchId || previousHold || previousMap) {
    throw new Error("legacy_user_cutover_replay_unverifiable");
  }

  const targetUserId = deterministicLegacyUserId(tenantId, origin.sourceKey);
  const reconciledUserId = reconciliation?.user_id ?? null;
  const mapping = reconciledUserId === null ? await tx.legacyRecordMap.findFirst({
    where: { ...mapOrigin, target_model: "User" },
    orderBy: [{ created_at: "asc" }, { id: "asc" }],
    select: { target_id: true },
  }) : null;
  const existingUserId = reconciledUserId ?? mapping?.target_id ?? (await tx.user.findUnique({
    where: { tenant_id_id: { tenant_id: tenantId, id: targetUserId } },
    select: { id: true },
  }))?.id ?? null;
  const emailOwner = existingUserId === null && !origin.isAuthority &&
    origin.status === "awaiting_invitation" ? await findEmailOwner(tx, tenantId, origin.normalizedEmail!) : null;

  const outcome = decideCutoverUser({
    origin, targetUserId, existingUserId, emailOwnerId: emailOwner?.id ?? null,
    previousHoldReason: null,
  });

  let result: CutoverUserResult | null = null;
  const linked = outcome.kind === "existing_user" || outcome.kind === "create_user";
  await preserveHistoricalUser(tx, tenantId, input, linked);
  if (outcome.kind === "existing_user" || outcome.kind === "create_user") {
    const userId = outcome.kind === "create_user" ? await createLegacyUser(tx, tenantId, input, outcome.userId) : outcome.userId;
    await closeCutoverHolds(tx, tenantId, input, userId);
    result = {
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
  if (outcome.kind === "authority_review") result = authorityReviewResult(input.importBatchId, outcome.reason);

  await tx.auditLog.create({
    data: {
      id: receiptId,
      tenant_id: tenantId,
      actor_user_id: input.actorUserId ?? null,
      action: CUTOVER_DECISION_ACTION,
      entity: "legacy_import_batch",
      entity_id: input.importBatchId,
      metadata: { fingerprint, outcome, result },
    },
  });
  return result;
}

function cutoverDecisionFingerprint(input: PersistLegacyUserDecisionInput): string {
  const { decision: origin } = input;
  return legacyIssueKeyRef("user_cutover_decision_v1", origin.sourceKey, JSON.stringify({
    status: origin.status,
    reason: origin.reason,
    nextAction: origin.nextAction,
    name: origin.name,
    email: origin.normalizedEmail,
    isAuthority: origin.isAuthority,
    lastActivityAt: origin.lastActivityAt,
    activitySourceRef: origin.activitySourceRef,
    cutoffAt: origin.cutoffAt,
    businessTimeZone: input.businessTimeZone,
    organizationMappingVersion: origin.organizationMappingVersion,
    legacyProfileKey: origin.legacyProfileKey,
    permissionMappingVersion: origin.permissionMappingVersion,
    permissionMappingIssue: origin.permissionMappingIssue,
    withheldCapabilities: [...origin.withheldCapabilities].sort(),
    roleKeys: [...origin.mappedRoleKeys].sort(),
    permissionKeys: [...origin.mappedPermissionKeys].sort(),
  }));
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

async function ensureAuthorityIssue(
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: PersistLegacyUserDecisionInput,
  importBatchId: string,
  reason: string,
) {
  const key = cutoverHoldKey(tenantId, input);
  await upsertLegacyImportIssuePreservingReasons(tx, {
    tenantId, importBatchId, actorUserId: input.actorUserId,
    issue: {
      sourceTable: key.source_table, sourceKeyRef: key.source_key_ref,
      issueCode: key.issue_code, severity: "review", reason,
    },
  });
}

async function findBlockingUserReview(
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: PersistLegacyUserDecisionInput,
  existing: LegacyUserReconciliation | null,
): Promise<CutoverUserResult | null> {
  const { sourceKey, normalizedEmail, historicalPayload } = input.decision;
  const sourceRef = cutoverHoldKey(tenantId, input).source_key_ref;
  const userCode = String(historicalPayload.us_cod ?? "").trim() || null;
  const reviews = await tx.$queryRaw<Array<{
    import_batch_id: string;
    reason: string;
    source_key_ref: string;
    state: string;
    resolved_by: string | null;
    resolved_at: Date | null;
    permission_review: unknown;
  }>>`
    WITH origin_maps AS (
      SELECT m.source_key, m.target_id, u.document_key
      FROM legacy_record_maps m
      LEFT JOIN users u ON u.tenant_id = m.tenant_id AND u.id = m.target_id
      WHERE m.tenant_id = ${tenantId}::uuid AND m.source_system = ${LEGACY_ARCHIVE_SOURCE_SYSTEM}
        AND m.source_table = 'usuarios' AND m.target_model = 'User'
    ), related_origins AS (
      SELECT h.source_key FROM historical_records h
      WHERE h.tenant_id = ${tenantId}::uuid AND h.source_system = ${LEGACY_ARCHIVE_SOURCE_SYSTEM}
        AND h.source_table = 'usuarios'
        AND (lower(btrim(h.payload->>'us_email')) = ${normalizedEmail}
          OR btrim(h.payload->>'us_cod') = ${userCode})
      UNION
      SELECT related.source_key
      FROM origin_maps current_map
      JOIN origin_maps related ON related.target_id = current_map.target_id
        OR related.document_key = current_map.document_key
      WHERE current_map.source_key = ${sourceKey}
    )
    SELECT i.import_batch_id, i.reason, i.source_key_ref, i.state, i.resolved_by, i.resolved_at,
      (
        SELECT a.metadata->'permission_review' FROM audit_logs a
        WHERE a.tenant_id = i.tenant_id AND a.entity = 'legacy_import_issue' AND a.entity_id = i.id::text
          AND a.action = 'legacy_import.issue.decided' AND a.actor_user_id = i.resolved_by
          AND a.metadata->>'next_state' = 'resolved'
        ORDER BY a.created_at DESC, a.id DESC
        LIMIT 1
      ) AS permission_review
    FROM legacy_import_issues i
    WHERE i.tenant_id = ${tenantId}::uuid AND i.source_table = 'usuarios'
      AND i.issue_code = 'hold_missing_criteria' AND i.severity = 'review'
      AND string_to_array(i.reason, ';') && ARRAY['authority_without_recent_proof', 'authority_requires_individual_review']
      AND (i.source_key_ref = ${sourceRef} OR i.source_key_ref IN (
        SELECT encode(sha256(convert_to(${LEGACY_ARCHIVE_SOURCE_SYSTEM}::text || chr(10) || 'usuarios' || chr(10) || source_key, 'UTF8')), 'hex')
        FROM related_origins
      ))
    ORDER BY i.created_at, i.id
    FOR UPDATE OF i
  `;
  // Uma reconciliação M11 antiga pode anteceder a criação da fila de decisão.
  // Uma ficha já decidida também é evidência: valide-a antes de pedir outra revisão.
  if (existing?.status === "authority_review" && !reviews.some((row) => row.source_key_ref === sourceRef)) {
    await ensureAuthorityIssue(tx, tenantId, input, existing.import_batch_id, existing.reason);
    return authorityReviewResult(existing.import_batch_id, existing.reason);
  }
  const recordedReview = z.intersection(legacyUserPermissionReview, z.object({
    source_key_ref: z.string(),
    decided_at: z.string(),
  }));
  const sheet = legacyUserPermissionSheet(input.decision);
  const currentPermissions = new Set(sheet.permissions);
  const blockingReview = reviews.find((review) => {
    if (review.state !== "resolved" || !review.resolved_by || !review.resolved_at) return true;
    const recorded = recordedReview.safeParse(review.permission_review);
    if (!recorded.success) return true;
    const { source_key_ref, decided_at, sheet_version, permissions } = recorded.data;
    return review.source_key_ref !== sourceRef || source_key_ref !== sourceRef ||
      decided_at !== review.resolved_at.toISOString() || sheet_version !== sheet.version ||
      permissions.length !== currentPermissions.size ||
      permissions.some(({ key }) => !currentPermissions.has(key));
  });
  return blockingReview ? authorityReviewResult(blockingReview.import_batch_id, blockingReview.reason) : null;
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
      NOT: {
        OR: [
          { reason: { contains: "authority_without_recent_proof" } },
          { reason: { contains: "authority_requires_individual_review" } },
        ],
      },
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
