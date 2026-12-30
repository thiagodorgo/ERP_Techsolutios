import { Prisma, type LegacyUserReconciliation, type PrismaClient } from "@prisma/client";
import { acquireScopedTransactionLock } from "../../database/financial-period-lock.js";
import { z } from "zod";

import { withTenantRls } from "../../database/rls.js";
import { toPersistedScopeRow } from "../core-saas/access-scope/user-access-scope.js";
import type { LegacyCutoverUserInput, LegacyCutoverUserOutcome } from "./legacy-import.types.js";
import { assertLegacyArchiveProjection, LEGACY_ARCHIVE_SOURCE_SYSTEM, payloadSchemaVersion } from "../legacy-archive/legacy-archive.types.js";
import { normalizeLegacySourceKey } from "./dictionaries/index.js";
import {
  LegacyImportIssueError,
  legacyIssueKeyRef,
  mergeLegacyImportIssueReasons,
  upsertLegacyImportIssuePreservingReasons,
} from "./legacy-import-issues.service.js";
import {
  decideCutoverUser,
  deterministicLegacyUserId,
  isLegacyUserAuthorityReviewReason,
  legacyUserPermissionSheet,
  legacyUserReviewState,
  type LegacyUserDecision,
} from "./legacy-user-reconciliation.js";

export type PersistLegacyUserDecisionInput = {
  readonly importBatchId: string;
  readonly businessTimeZone: string;
  readonly decision: LegacyUserDecision;
  readonly actorUserId?: string | null;
};

type CutoverAccess = {
  readonly yardIds: readonly string[];
  readonly assertLease: (tx: Prisma.TransactionClient) => Promise<unknown>;
};

type CutoverUserResult = Pick<LegacyUserReconciliation, "import_batch_id" | "status" | "reason" | "next_action" | "user_id"> & {
  readonly id?: never;
};

const CUTOVER_DECISION_ACTION = "legacy_import.user_cutover_decided";
const CUTOVER_COMPLETION_ACTION = "legacy_import.user_cutover_completed";
const cutoverReceipt = z.object({
  fingerprint: z.string(),
  outcome: z.object({
    kind: z.enum(["existing_user", "create_user", "authority_review", "hold", "archive", "replay"]),
    reason: z.string().optional(),
  }),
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

  previewCutoverUsers(tenantId: string, rows: readonly Omit<LegacyCutoverUserInput, "importBatchId">[], batchId?: string) {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const preview = new CutoverUserPreview(batchId !== undefined);
      const outcomes: LegacyCutoverUserOutcome[] = [];
      for (const row of rows) {
        const input = { ...row, importBatchId: batchId ?? "" };
        assertLegacyArchiveProjection("usuarios", row.decision.historicalPayload);
        const decision = await decideCutoverUserRow(tx, tenantId, input, row, preview);
        if (decision.kind === "apply") {
          const { outcome, review, saved, receiptId, fingerprint } = decision;
          if (outcome.kind === "create_user") {
            preview.usersBySource.set(row.decision.sourceKey, outcome.userId);
            preview.usersByEmail.set(row.decision.normalizedEmail!, outcome.userId);
          }
          if (outcome.kind === "authority_review" && review.needsIssue) {
            await preview.rememberHistoricalUser(tx, tenantId, input, !saved);
            preview.addReview(tenantId, input, input.importBatchId, outcome.reason);
          }
          if (!saved) {
            preview.receipts.set(receiptId, { fingerprint, outcome: summarizeReceiptOutcome(outcome), result: null });
          }
        }
        outcomes.push(decision.kind === "return" ? decision.outcome : summarizeCutoverOutcome(summarizeReceiptOutcome(decision.outcome)));
      }
      return outcomes;
    }, { isolationLevel: "RepeatableRead", timeout: 60_000 });
  }


  persist(tenantId: string, input: PersistLegacyUserDecisionInput): Promise<LegacyUserReconciliation | CutoverUserResult | null>;
  persist(tenantId: string, input: PersistLegacyUserDecisionInput, access: CutoverAccess): Promise<LegacyCutoverUserOutcome>;
  persist(tenantId: string, input: PersistLegacyUserDecisionInput, access?: CutoverAccess) {
    assertLegacyArchiveProjection("usuarios", input.decision.historicalPayload);
    return withTenantRls(this.client, tenantId, async (tx) => {
      if (access) await access.assertLease(tx);
      // Serializa origens e aliases da mesma organização, inclusive quando ainda não há linha para travar.
      await acquireScopedTransactionLock(tx, `legacy_user_review:${tenantId}`, "exclusive");
      const cutover = await isCutoverBatch(tx, tenantId, input.importBatchId);
      if (cutover) {
        const { result, outcome } = await persistCutoverUser(tx, tenantId, input, access);
        return access ? outcome : result;
      }
      if (access) throw new Error("legacy_user_cutover_batch_required");
      const existing = await readExistingReconciliation(tx, tenantId, input.decision.sourceKey);
      const review = await reconcileUserReview(tx, tenantId, input.decision, existing, input.decision.status === "authority_review", input);
      if (review.blocking) {
        if (existing?.status === "authority_review" && existing.import_batch_id === review.blocking.import_batch_id) return existing;
        return review.blocking;
      }
      // Uma decisão M11 em espera pode avançar com a ficha corrigida. A virada antiga
      // só cede a chave ao M11 quando ainda não tem usuário vinculado.
      const completesM11 = input.decision.status === "awaiting_invitation" && existing !== null &&
        (existing.status === "authority_review" || existing.status === "identity_pending" ||
          existing.status === "permission_pending" || existing.status === "scope_pending");
      if (existing && (existing.user_id !== null ||
        (!completesM11 && !(await isCutoverBatch(tx, tenantId, existing.import_batch_id))))) return existing;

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
        legacy_profile_key: input.decision.legacyProfileKey,
        permission_mapping_version: input.decision.permissionMappingVersion,
        permission_mapping_issue: input.decision.permissionMappingIssue,
        mapped_role_keys: [...input.decision.mappedRoleKeys],
        mapped_permission_keys: [...input.decision.mappedPermissionKeys],
        withheld_capabilities: [...input.decision.withheldCapabilities],
        historical_record_id: historicalId,
        user_id: userId,
        import_batch_id: input.importBatchId,
        created_by: input.actorUserId ?? null,
        updated_by: input.actorUserId ?? null,
      };
      if (status === "authority_review" && review.needsIssue) {
        await ensureAuthorityIssue(tx, tenantId, input, input.importBatchId, reason);
      }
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

type CutoverReviewRow = {
  id: string;
  import_batch_id: string;
  reason: string;
  source_key_ref: string;
  state: string;
  decisions: unknown[];
};

type CutoverReceipt = z.infer<typeof cutoverReceipt>;

class CutoverUserPreview {
  readonly receipts = new Map<string, CutoverReceipt>();
  readonly usersByEmail = new Map<string, string>();
  readonly usersBySource = new Map<string, string>();
  readonly historicalUsers = new Map<string, { us_email: unknown; us_cod: unknown }>();
  readonly reviews = new Map<string, CutoverReviewRow>();
  readonly reviewStates = new Map<string, string>();

  constructor(readonly hasBatch: boolean) {}

  async rememberHistoricalUser(
    tx: Prisma.TransactionClient, tenantId: string, input: PersistLegacyUserDecisionInput, willPreserve: boolean,
  ) {
    const { sourceKey, historicalPayload } = input.decision;
    if (this.historicalUsers.has(sourceKey)) return;
    const stored = await tx.historicalRecord.findUnique({
      where: { tenant_id_source_table_source_key: { tenant_id: tenantId, source_table: "usuarios", source_key: sourceKey } },
      select: { source_system: true, payload: true },
    });
    if (!stored && willPreserve) {
      this.historicalUsers.set(sourceKey, { us_email: historicalPayload.us_email, us_cod: historicalPayload.us_cod });
    } else if (stored?.source_system === LEGACY_ARCHIVE_SOURCE_SYSTEM && stored.payload !== null &&
      typeof stored.payload === "object" && !Array.isArray(stored.payload)) {
      this.historicalUsers.set(sourceKey, { us_email: stored.payload.us_email, us_cod: stored.payload.us_cod });
    }
  }

  addReview(tenantId: string, input: PersistLegacyUserDecisionInput, batchId: string, reason: string) {
    const ref = cutoverHoldKey(tenantId, input).source_key_ref;
    const id = batchId + ":" + ref;
    this.reviews.set(id, {
      id, import_batch_id: batchId, reason, source_key_ref: ref, state: "open", decisions: [],
    });
  }
}

function isLinkedOutcome(outcome: { kind: string }) {
  return outcome.kind === "existing_user" || outcome.kind === "create_user";
}

function summarizeReceiptOutcome(outcome: ReturnType<typeof decideCutoverUser>): CutoverReceipt["outcome"] {
  return { kind: outcome.kind, reason: "reason" in outcome ? outcome.reason : undefined };
}

async function decideCutoverUserRow(
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: PersistLegacyUserDecisionInput,
  access?: Pick<CutoverAccess, "yardIds">,
  preview?: CutoverUserPreview,
) {
  const origin = input.decision;
  const fingerprint = cutoverDecisionFingerprint(input, access);
  const { receiptId, saved } = await readCutoverReceipt(tx, tenantId, input.importBatchId, origin.sourceKey, preview);
  if (saved && saved.fingerprint !== fingerprint) throw new Error("legacy_user_cutover_replay_divergence");

  const reconciliation = await readExistingReconciliation(tx, tenantId, origin.sourceKey);
  const review = await reconcileUserReview(
    tx, tenantId, origin, reconciliation, origin.isAuthority || origin.status === "authority_review",
    input, preview,
  );
  if (review.blocking) {
    const outcome: LegacyCutoverUserOutcome = { kind: "held", reason: review.blocking.reason };
    return { kind: "return", result: review.blocking, outcome } as const;
  }
  const completesReview = review.approved && origin.status === "awaiting_invitation";
  if (saved && (saved.outcome.kind !== "authority_review" || !completesReview)) {
    return { kind: "return", result: saved.result, outcome: summarizeCutoverOutcome(saved.outcome) } as const;
  }

  // Acervo e mapas podem pertencer a outro lote. Só a origem já gravada neste lote
  // sem seu recibo caracteriza uma repetição que não pode ser confirmada.
  if (!saved && (!preview || preview.hasBatch)) {
    const previousHold = await tx.legacyImportIssue.findFirst({ where: cutoverHoldKey(tenantId, input), select: { id: true } });
    const previousMap = await tx.legacyRecordMap.findFirst({
      where: { ...cutoverUserOrigin(tenantId, origin.sourceKey), import_batch_id: input.importBatchId },
      select: { target_id: true },
    });
    if (reconciliation?.import_batch_id === input.importBatchId || previousHold || previousMap) {
      throw new Error("legacy_user_cutover_replay_unverifiable");
    }
  }

  const { outcome, existingUserId } = await evaluateCutoverOutcome(tx, tenantId, origin, reconciliation, review, access !== undefined, preview);
  return { kind: "apply", outcome, existingUserId, review, saved, receiptId, fingerprint } as const;
}

async function persistCutoverUser(
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: PersistLegacyUserDecisionInput,
  access?: CutoverAccess,
): Promise<{ result: CutoverUserResult | null; outcome: LegacyCutoverUserOutcome }> {
  const decision = await decideCutoverUserRow(tx, tenantId, input, access);
  if (decision.kind === "return") return { result: decision.result, outcome: decision.outcome };
  const { outcome, existingUserId, review, saved, fingerprint, receiptId } = decision;
  const key = cutoverHoldKey(tenantId, input);
  let result: CutoverUserResult | null = null;
  const linked = isLinkedOutcome(outcome);
  if (!saved || (linked && existingUserId === null)) await preserveHistoricalUser(tx, tenantId, input, linked);
  if (outcome.kind === "existing_user" || outcome.kind === "create_user") {
    const userId = outcome.kind === "create_user"
      ? await createLegacyUser(tx, tenantId, input, outcome.userId, access)
      : outcome.userId;
    if (!saved || existingUserId === null) await closeCutoverHolds(tx, tenantId, input, userId);
    result = {
      import_batch_id: input.importBatchId,
      status: "awaiting_invitation",
      reason: "legacy_user_linked",
      next_action: "invite_in_m11_05",
      user_id: userId,
    };
  }
  if (outcome.kind === "hold" || (outcome.kind === "authority_review" && review.needsIssue)) {
    await upsertLegacyImportIssuePreservingReasons(tx, {
      tenantId,
      importBatchId: input.importBatchId,
      actorUserId: input.actorUserId,
      reuseOpenForOrigin: access !== undefined && outcome.kind === "hold",
      issue: { sourceTable: key.source_table, sourceKeyRef: key.source_key_ref, issueCode: key.issue_code, severity: "review", reason: outcome.reason },
    });
  }
  if (outcome.kind === "authority_review") result = authorityReviewResult(input.importBatchId, outcome.reason);

  if (!saved) await tx.auditLog.create({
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
  return { result, outcome: summarizeCutoverOutcome(summarizeReceiptOutcome(outcome)) };
}

/** Revalida os critérios e materializa um cadastro confirmado pela operação de completar a espera. */
export async function completeCutoverUserInTransaction(
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: LegacyCutoverUserInput,
): Promise<string> {
  const { decision } = input;
  if (decision.status !== "awaiting_invitation" || !input.yardIds.length) {
    throw new LegacyImportIssueError(422, decision.reason);
  }
  const existing = await readExistingReconciliation(tx, tenantId, decision.sourceKey);
  const review = await reconcileUserReview(tx, tenantId, decision, existing, decision.isAuthority);
  if (review.blocking) throw new LegacyImportIssueError(409, review.blocking.reason);
  const { outcome } = await evaluateCutoverOutcome(tx, tenantId, decision, existing, review, true);
  if (outcome.kind !== "create_user" && outcome.kind !== "existing_user") {
    throw new LegacyImportIssueError(422, summarizeCutoverOutcome(summarizeReceiptOutcome(outcome)).reason);
  }
  const { receiptId, saved } = await readCutoverReceipt(tx, tenantId, input.importBatchId, decision.sourceKey);
  if (!saved || saved.outcome.kind !== "hold") throw new LegacyImportIssueError(409, "legacy_user_cutover_replay_unverifiable");
  const userId = outcome.kind === "create_user"
    ? await createLegacyUser(tx, tenantId, input, outcome.userId, { yardIds: input.yardIds })
    : outcome.userId;
  // Registra a completação à parte e preserva a decisão e a impressão digital do original.
  await tx.auditLog.create({
    data: {
      tenant_id: tenantId, actor_user_id: input.actorUserId,
      id: cutoverReceiptId(tenantId, input.importBatchId, CUTOVER_COMPLETION_ACTION + ":" + receiptId),
      action: CUTOVER_COMPLETION_ACTION, entity: "legacy_import_batch", entity_id: input.importBatchId,
      metadata: {
        fingerprint: saved.fingerprint, outcome: { kind: "existing_user" },
        result: {
          import_batch_id: input.importBatchId, status: "awaiting_invitation", reason: "legacy_user_linked",
          next_action: "invite_in_m11_05", user_id: userId,
        },
      },
    },
  });
  await closeCutoverHolds(tx, tenantId, input, userId);
  return userId;
}

function cutoverUserOrigin(tenantId: string, sourceKey: string) {
  return {
    tenant_id: tenantId,
    source_system: LEGACY_ARCHIVE_SOURCE_SYSTEM,
    source_table: "usuarios",
    source_key: sourceKey,
  };
}

function readExistingReconciliation(tx: Prisma.TransactionClient, tenantId: string, sourceKey: string) {
  return tx.legacyUserReconciliation.findFirst({ where: cutoverUserOrigin(tenantId, sourceKey) });
}

function cutoverReceiptId(tenantId: string, batchId: string, sourceRef: string) {
  const receiptHash = legacyIssueKeyRef(tenantId, batchId, sourceRef);
  return [receiptHash.slice(0, 8), receiptHash.slice(8, 12), "8" + receiptHash.slice(13, 16),
    "8" + receiptHash.slice(17, 20), receiptHash.slice(20, 32)].join("-");
}

async function readCutoverReceipt(tx: Prisma.TransactionClient, tenantId: string, batchId: string, sourceKey: string, preview?: CutoverUserPreview) {
  const sourceRef = legacyIssueKeyRef(LEGACY_ARCHIVE_SOURCE_SYSTEM, "usuarios", sourceKey);
  // A PK determinística impede confirmar desfechos diferentes para a mesma linha.
  const receiptId = cutoverReceiptId(tenantId, batchId, sourceRef);
  const projected = preview?.receipts.get(receiptId);
  if (projected || preview?.hasBatch === false) return { receiptId, saved: projected ?? null };
  const receipt = await tx.auditLog.findFirst({
    where: { tenant_id: tenantId, id: receiptId, action: CUTOVER_DECISION_ACTION },
    select: { metadata: true },
  });
  const saved = receipt ? cutoverReceipt.parse(receipt.metadata) : null;
  if (saved?.outcome.kind !== "hold") return { receiptId, saved };
  const completion = await tx.auditLog.findFirst({
    where: {
      tenant_id: tenantId, id: cutoverReceiptId(tenantId, batchId, CUTOVER_COMPLETION_ACTION + ":" + receiptId),
      action: CUTOVER_COMPLETION_ACTION,
    },
    select: { metadata: true },
  });
  const completed = completion ? cutoverReceipt.parse(completion.metadata) : null;
  return { receiptId, saved: completed?.fingerprint === saved.fingerprint ? completed : saved };
}

async function evaluateCutoverOutcome(
  tx: Prisma.TransactionClient,
  tenantId: string,
  origin: LegacyUserDecision,
  reconciliation: LegacyUserReconciliation | null,
  review: Awaited<ReturnType<typeof reconcileUserReview>>,
  enforceCriteria: boolean,
  preview?: CutoverUserPreview,
) {
  const mapOrigin = cutoverUserOrigin(tenantId, origin.sourceKey);
  const completesReview = review.approved && origin.status === "awaiting_invitation";
  const targetUserId = deterministicLegacyUserId(tenantId, origin.sourceKey);
  const reconciledUserId = reconciliation?.user_id ?? null;
  const mapping = reconciledUserId === null ? await tx.legacyRecordMap.findFirst({
    where: { ...mapOrigin, target_model: "User" },
    orderBy: [{ created_at: "asc" }, { id: "asc" }],
    select: { target_id: true },
  }) : null;
  const existingUserId = reconciledUserId ?? mapping?.target_id ?? preview?.usersBySource.get(origin.sourceKey) ?? (await tx.user.findUnique({
    where: { tenant_id_id: { tenant_id: tenantId, id: targetUserId } },
    select: { id: true },
  }))?.id ?? null;
  const emailOwnerId = existingUserId === null && (!origin.isAuthority || completesReview) &&
    origin.status === "awaiting_invitation"
    ? preview?.usersByEmail.get(origin.normalizedEmail!) ?? (await findEmailOwner(tx, tenantId, origin.normalizedEmail!))?.id ?? null
    : null;

  const missingCriteria = origin.status === "identity_pending" || origin.status === "scope_pending" ||
    origin.status === "permission_pending";
  const decision = enforceCriteria && missingCriteria
    ? { kind: "hold", reason: origin.reason } as const
    : decideCutoverUser({
      origin, targetUserId, existingUserId, emailOwnerId,
      previousHoldReason: null,
      hasIndividualReview: completesReview,
    });

  const outcome = enforceCriteria && decision.kind === "create_user" && origin.isAuthority && !review.approvedAll
    ? { kind: "hold", reason: "permission_mapping_unresolved" } as const
    : decision;

  return { outcome, existingUserId };
}

function summarizeCutoverOutcome(outcome: z.infer<typeof cutoverReceipt>["outcome"]): LegacyCutoverUserOutcome {
  switch (outcome.kind) {
    case "existing_user":
    case "create_user":
      return { kind: "entered", reason: "legacy_user_linked" };
    case "archive":
      return { kind: "archived", reason: "legacy_user_archived" };
    default:
      return { kind: "held", reason: outcome.reason ?? "legacy_user_on_hold" };
  }
}

function cutoverDecisionFingerprint(input: PersistLegacyUserDecisionInput, access?: Pick<CutoverAccess, "yardIds">): string {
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
    ...(access && { yardIds: [...new Set(access.yardIds)].sort() }),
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

async function createLegacyUser(
  tx: Prisma.TransactionClient,
  tenantId: string,
  input: PersistLegacyUserDecisionInput,
  targetUserId: string,
  access?: Pick<CutoverAccess, "yardIds">,
) {
  const data = {
    id: targetUserId, tenant_id: tenantId, branch_id: null, name: input.decision.name!,
    email: input.decision.normalizedEmail!, status: "inactive", personal_data_origin: "legacy" as const,
  };
  if (access) {
    if (!access.yardIds.length) throw new Error("access_scope_required");
    // Repositórios de pessoa sob demanda: eles abrem o cliente do banco ao carregar, e a API sem banco importa este arquivo.
    const { UserRepository } = await import("../core-saas/repositories/user.repository.js");
    const users = new UserRepository(tx);
    const user = await users.create(data);
    await users.createInitialAccessScopes([...new Set(access.yardIds)].map((yardId) => ({
      tenant_id: tenantId,
      user_id: user.id,
      ...toPersistedScopeRow({ scopeType: "YARD", resourceId: yardId }),
      created_by: user.id,
      updated_by: user.id,
    })));
    await grantCutoverProfile(tx, tenantId, user.id, user.created_at, input);
    await putMap(tx, tenantId, input, "User", user.id);
    return user.id;
  }

  const user = await tx.user.upsert({
    where: { tenant_id_id: { tenant_id: tenantId, id: targetUserId } },
    create: data,
    update: {},
  });
  await putMap(tx, tenantId, input, "User", user.id);
  return user.id;
}

async function grantCutoverProfile(
  tx: Prisma.TransactionClient,
  tenantId: string,
  userId: string,
  createdAt: Date,
  input: PersistLegacyUserDecisionInput,
): Promise<void> {
  const [{ RoleRepository }, { UserRoleRepository }, { UserPermissionGrantRepository }] = await Promise.all([
    import("../core-saas/repositories/role.repository.js"),
    import("../core-saas/repositories/user-role.repository.js"),
    import("../core-saas/repositories/user-permission-grant.repository.js"),
  ]);
  const roles = new RoleRepository(tx);
  const assignments = new UserRoleRepository(tx);
  for (const key of input.decision.mappedRoleKeys) {
    const role = await roles.findByKeyForTenant(key, tenantId);
    if (!role) throw new Error("legacy_user_cutover_role_missing");
    await assignments.assignRole({ tenant_id: tenantId, user_id: userId, role_id: role.id });
  }

  const grants = new UserPermissionGrantRepository(tx);
  for (const key of input.decision.mappedPermissionKeys) {
    const permission = await tx.permission.findUnique({ where: { key }, select: { id: true } });
    if (!permission) throw new Error("legacy_user_cutover_permission_missing");
    await grants.upsert({
      tenant_id: tenantId, user_id: userId, permission_id: permission.id, effect: "allow",
      starts_at: createdAt, actor_user_id: input.actorUserId ?? userId, reason: "Mapa aprovado da virada",
    });
  }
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
  const existing = await tx.legacyImportIssue.findFirst({
    where: { ...key, import_batch_id: importBatchId },
    select: { id: true, state: true, reason: true },
  });
  if (existing && existing.state !== "open" && !isLegacyUserAuthorityReviewReason(existing.reason)) {
    // O registro histórico pode ter sido encerrado antes de identificar a revisão individual.
    await tx.legacyImportIssue.updateMany({
      where: { tenant_id: tenantId, id: existing.id, state: existing.state },
      data: {
        state: "open",
        severity: "review",
        reason: mergeLegacyImportIssueReasons(existing.reason, reason),
        resolution_note: null,
        resolved_by: null,
        resolved_at: null,
        updated_by: input.actorUserId ?? null,
      },
    });
    return;
  }
  await upsertLegacyImportIssuePreservingReasons(tx, {
    tenantId, importBatchId, actorUserId: input.actorUserId,
    issue: {
      sourceTable: key.source_table, sourceKeyRef: key.source_key_ref,
      issueCode: key.issue_code, severity: "review", reason,
    },
  });
}

async function reconcileUserReview(
  tx: Prisma.TransactionClient,
  tenantId: string,
  origin: LegacyUserDecision,
  existing: LegacyUserReconciliation | null,
  requiresReview: boolean,
  input?: PersistLegacyUserDecisionInput,
  preview?: CutoverUserPreview,
) {
  const writeInput = preview ? undefined : input;
  const { sourceKey, normalizedEmail, historicalPayload } = origin;
  const sourceRef = legacyIssueKeyRef(LEGACY_ARCHIVE_SOURCE_SYSTEM, "usuarios", sourceKey);
  const userCode = String(historicalPayload.us_cod ?? "").trim() || null;
  const storedReviews = await tx.$queryRaw<CutoverReviewRow[]>`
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
    SELECT i.id, i.import_batch_id, i.reason, i.source_key_ref, i.state,
      COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'source_key_ref', a.metadata->'permission_review'->>'source_key_ref',
          'decided_at', a.metadata->'permission_review'->>'decided_at',
          'actor_user_id', a.actor_user_id,
          'review', a.metadata->'permission_review'
        ) ORDER BY a.created_at DESC, a.id DESC) FROM audit_logs a
        WHERE a.tenant_id = i.tenant_id AND a.entity = 'legacy_import_issue' AND a.entity_id = i.id::text
          AND a.action = 'legacy_import.issue.decided' AND a.actor_user_id IS NOT NULL
          AND a.metadata->>'next_state' = 'resolved' AND a.metadata ? 'permission_review'
      ), '[]'::jsonb) AS decisions
    FROM legacy_import_issues i
    WHERE i.tenant_id = ${tenantId}::uuid AND i.source_table = 'usuarios'
      AND i.issue_code = 'hold_missing_criteria' AND i.severity = 'review'
      AND string_to_array(i.reason, ';') && ARRAY['authority_without_recent_proof', 'authority_requires_individual_review']
      AND (i.source_key_ref = ${sourceRef} OR i.source_key_ref IN (
        SELECT encode(sha256(convert_to(${LEGACY_ARCHIVE_SOURCE_SYSTEM}::text || chr(10) || 'usuarios' || chr(10) || source_key, 'UTF8')), 'hex')
        FROM related_origins
      ))
    ORDER BY i.created_at, i.id
    ${writeInput ? Prisma.sql`FOR UPDATE OF i` : Prisma.empty}
  `;
  const projectedRefs = new Set([sourceRef]);
  for (const [key, payload] of preview?.historicalUsers ?? []) {
    const email = String(payload.us_email ?? "").trim().toLowerCase();
    const code = String(payload.us_cod ?? "").trim();
    if ((normalizedEmail !== null && email === normalizedEmail) || (userCode !== null && code === userCode)) {
      projectedRefs.add(legacyIssueKeyRef(LEGACY_ARCHIVE_SOURCE_SYSTEM, "usuarios", key));
    }
  }
  const reviews = [
    ...storedReviews,
    ...[...(preview?.reviews.values() ?? [])].filter((row) => projectedRefs.has(row.source_key_ref)),
  ].map((row) => ({ ...row, state: preview?.reviewStates.get(row.id) ?? row.state }));
  const ownReviews = reviews.filter((row) => row.source_key_ref === sourceRef);
  const pending = ownReviews.find((row) => row.state === "open") ?? ownReviews[0];
  const legacyReview = existing?.status === "authority_review" ? existing : null;
  const sheet = {
    ...legacyUserPermissionSheet(origin),
    complete: origin.name !== null && origin.normalizedEmail !== null &&
      origin.organizationMappingVersion !== null && origin.mappedRoleKeys.length > 0,
    meetsCriteria: origin.status === "awaiting_invitation",
  };
  const state = legacyUserReviewState({
    sheet, sourceRef,
    decisions: ownReviews.flatMap((row) => row.decisions),
    requiresReview: requiresReview || pending !== undefined || legacyReview !== null,
    issueState: pending?.state ?? null,
    linked: existing?.user_id != null,
  });

  if (writeInput) {
    if (state.queue === "create" && legacyReview) {
      await ensureAuthorityIssue(tx, tenantId, writeInput, legacyReview.import_batch_id, legacyReview.reason);
    } else if (state.queue === "reopen" && pending) {
      await tx.legacyImportIssue.updateMany({
        where: { tenant_id: tenantId, id: pending.id, state: pending.state },
        data: { state: "open", resolution_note: null, resolved_by: null, resolved_at: null, updated_by: writeInput.actorUserId ?? null },
      });
    } else if (state.queue === "close" && pending && state.decision) {
      await tx.legacyImportIssue.updateMany({
        where: { tenant_id: tenantId, id: pending.id, state: "open" },
        data: {
          state: "resolved",
          resolution_note: "Decisão individual já registrada para esta ficha.",
          resolved_by: state.decision.actor_user_id,
          resolved_at: new Date(state.decision.decided_at),
          updated_by: writeInput.actorUserId ?? null,
        },
      });
    }
  }
  if (preview) {
    if (state.queue === "create" && legacyReview && input) {
      await preview.rememberHistoricalUser(tx, tenantId, input, false);
      preview.addReview(tenantId, input, legacyReview.import_batch_id, legacyReview.reason);
    } else if (pending && (state.queue === "reopen" || state.queue === "close")) {
      preview.reviewStates.set(pending.id, state.queue === "reopen" ? "open" : "resolved");
    }
  }
  const alias = reviews.find((row) => row.source_key_ref !== sourceRef);
  const approved = "decision" in state && state.decision !== undefined;
  const blocking = (approved ? null : pending ?? legacyReview) ?? alias;
  return {
    blocking: blocking ? authorityReviewResult(blocking.import_batch_id, blocking.reason) : null,
    approved,
    approvedAll: state.decision?.review.permissions.every(({ decision }) => decision === "approved") ?? false,
    needsIssue: state.queue === "create" && legacyReview === null,
  };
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
