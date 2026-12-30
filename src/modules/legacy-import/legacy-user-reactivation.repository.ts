import type { Prisma, PrismaClient } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";

import { acquireScopedTransactionLock } from "../../database/financial-period-lock.js";
import { withTenantRls } from "../../database/rls.js";
import { toPersistedScopeRow } from "../core-saas/access-scope/user-access-scope.js";
import { isValidPermission, ORG_ROLE_SOURCE_ONLY_PERMISSIONS } from "../core-saas/permissions/catalog.js";
import {
  LEGACY_ACCESS_ROLE_PERMISSIONS,
  type LegacyAccessRole,
} from "../core-saas/permissions/legacy-access.catalog.js";
import { PLATFORM_ONLY_SCREEN_KEYS } from "../core-saas/permissions/fleet-grant-authority.js";
import { CoreSaasError } from "../core-saas/types/core-saas.types.js";
import { LEGACY_ARCHIVE_SOURCE_SYSTEM } from "../legacy-archive/legacy-archive.types.js";
import { positiveLegacyId } from "./legacy-import-yard-selection.js";
import { LEGACY_FIXED_ACCESS_PROFILES } from "../core-saas/permissions/legacy-access.catalog.js";
import { isLegacyAuthorityUser } from "./legacy-permission-mapping.js";

const approvedAction = "legacy_import.user_reactivation_approved";
const invitationAction = "legacy_import.user_reactivation_invitation";
const entity = "legacy_user_reconciliation";
const invitationClaimWindowMs = 15 * 60 * 1000;
const uuid = z.string().uuid().transform((value) => value.toLowerCase());

export const reactivationApproval = z.object({
  version: z.string().regex(/^[a-f0-9]{64}$/),
  reason: z.string().trim().min(1).max(500),
  yardIds: z.array(uuid).min(1).max(200),
  permissions: z.array(z.object({
    key: z.string().min(1).max(150),
    decision: z.enum(["approved", "denied"]),
  }).strict()).min(1).max(1000),
}).strict();

type Approval = z.infer<typeof reactivationApproval>;

export type ReactivationActor = {
  readonly tenantId: string;
  readonly userId: string;
};

export type InvitationStatus = "sent" | "disabled" | "failed" | "rate_limited" | "pending";

function notFound() {
  return new CoreSaasError(404, "NOT_FOUND", "legacy_user_not_found", "Conta histórica não encontrada.");
}

function conflict(reason: string) {
  return new CoreSaasError(409, "CONFLICT", reason, "Confira a ficha da conta histórica e tente novamente.");
}

function forbiddenSelf() {
  return new CoreSaasError(403, "FORBIDDEN", "legacy_user_self_reactivation", "A própria conta não pode ser reativada.");
}

async function assertCompanyAdmin(tx: Prisma.TransactionClient, actor: ReactivationActor) {
  const admin = await tx.user.findFirst({
    where: {
      tenant_id: actor.tenantId, id: actor.userId, status: "active",
      role_assignments: { some: {
        tenant_id: actor.tenantId, role: { tenant_id: null, key: "tenant_admin" },
      } },
    },
    select: { id: true },
  });
  if (!admin) throw new CoreSaasError(403, "FORBIDDEN", "legacy_user_company_admin_required", "Acesso não permitido.");
}

async function readAccount(tx: Prisma.TransactionClient, tenantId: string, id: string) {
  const account = await tx.legacyUserReconciliation.findFirst({
    where: { id, tenant_id: tenantId, source_system: LEGACY_ARCHIVE_SOURCE_SYSTEM, source_table: "usuarios" },
    include: {
      historical_record: { select: { payload: true } },
      import_batch: { select: { dry_run: true } },
    },
  });
  if (!account || account.import_batch.dry_run) throw notFound();
  return account;
}

type Account = Awaited<ReturnType<typeof readAccount>>;

const companyAuthority = z.object({
  us_autoridade: z.union([z.string(), z.number(), z.null()])
    .refine((us_autoridade) => !isLegacyAuthorityUser({ us_autoridade })),
});

const historicalProfile = companyAuthority.extend({
  us_nome: z.string().trim().min(1).max(255),
  us_patio: z.union([z.string(), z.number(), z.null()]).optional(),
  us_setor: z.union([z.string(), z.number(), z.null()]).optional(),
});

const decisionRecord = z.object({
  userId: uuid,
  version: z.string(),
  yardIds: z.array(uuid),
  roleKeys: z.array(z.string()),
});

const acceptanceRecord = z.object({
  importBatchIds: z.tuple([uuid, uuid]).refine(([first, second]) => first !== second),
  permissionMappingVersion: z.string().min(1),
  counts: z.object({
    classified: z.number().int().nonnegative(),
    reviewed: z.number().int().nonnegative(),
    awaitingInvitation: z.number().int().nonnegative(),
    retained: z.number().int().nonnegative(),
    missing: z.literal(0),
  }),
  uncoveredRequiredRoles: z.array(z.object({
    unitId: z.string(), yardId: uuid.nullable(), roleKey: z.string(),
  })),
}).refine(({ counts }) => counts.classified === counts.awaitingInvitation + counts.retained &&
  counts.reviewed <= counts.classified);

async function readApproval(tx: Prisma.TransactionClient, tenantId: string, id: string) {
  return tx.auditLog.findFirst({
    where: { tenant_id: tenantId, entity, entity_id: id, action: approvedAction },
    select: { id: true, metadata: true, created_at: true },
  });
}

async function readSheet(tx: Prisma.TransactionClient, tenantId: string, account: Account) {
  const profile = historicalProfile.safeParse(account.historical_record.payload);
  if (!profile.success) throw notFound();

  const roleKeys = account.mapped_role_keys.filter((key): key is LegacyAccessRole =>
    Object.hasOwn(LEGACY_ACCESS_ROLE_PERMISSIONS, key) && key !== "legacy_unit_authority_manager");
  const roles = await tx.role.findMany({
    where: { tenant_id: null, key: { in: roleKeys } },
    select: { id: true, key: true, role_permissions: { select: { permission: { select: { key: true } } } } },
    orderBy: { key: "asc" },
  });
  const permissions = [...new Set([
    ...roleKeys.flatMap((key) => LEGACY_ACCESS_ROLE_PERMISSIONS[key]),
    ...account.mapped_permission_keys,
  // Frota e localização saem também do que já está gravado na conta: só o Admin da Plataforma as libera.
  ])].filter((key) => isValidPermission(key) && !PLATFORM_ONLY_SCREEN_KEYS.includes(key)).sort();
  const directYard = positiveLegacyId(profile.data.us_patio);
  const yardLinks = directYard ? await tx.legacyRecordMap.findMany({
    where: { tenant_id: tenantId, source_system: account.source_system, source_table: "patios", source_key: directYard, target_model: "Yard" },
    select: { target_id: true },
  }) : [];
  const linkedYardIds = [...new Set(yardLinks.map((link) => link.target_id))];
  const allowedYards = await tx.yard.findMany({
    where: { tenant_id: tenantId, active: true, ...(directYard && { id: { in: linkedYardIds.length === 1 ? linkedYardIds : [] } }) },
    select: { id: true, name: true },
    orderBy: { id: "asc" },
  });
  const email = z.string().email().safeParse(account.normalized_email);
  const review = {
    reconciliationId: account.id,
    status: account.status,
    reason: account.reason,
    legacyProfile: account.legacy_profile_key,
    lastActivityAt: account.last_activity_at,
    mappingVersion: account.permission_mapping_version,
    mappingIssue: account.permission_mapping_issue,
    legacyYard: profile.data.us_patio ?? null,
    legacySector: profile.data.us_setor ?? null,
    suggestedRoleKeys: roleKeys,
    permissions,
    withheldCapabilities: [...account.withheld_capabilities].sort(),
    yards: allowedYards,
  };
  const rolePermissions = roles.map((role) => ({
    id: role.id, key: role.key, permissions: role.role_permissions.map(({ permission }) => permission.key).sort(),
  }));
  const complete = account.status === "blocked_historical" && email.success &&
    !!account.organization_mapping_version && !!account.permission_mapping_version &&
    account.permission_mapping_issue === null && rolePermissions.length === roleKeys.length &&
    roleKeys.length === account.mapped_role_keys.length && permissions.length > 0 && allowedYards.length > 0;
  const version = createHash("sha256").update(JSON.stringify({
    ...review, rolePermissions, userId: account.user_id, updatedAt: account.updated_at,
    name: profile.data.us_nome, email: account.normalized_email,
  })).digest("hex");
  return { ...review, version, canApprove: complete, name: profile.data.us_nome, email, rolePermissions };
}

async function useReviewLock(tx: Prisma.TransactionClient, tenantId: string) {
  // Mesmo lock da persistência M11. A ficha e a origem não podem mudar durante a decisão.
  await acquireScopedTransactionLock(tx, `legacy_user_review:${tenantId}`, "exclusive");
}

export class LegacyUserReactivationRepository {
  constructor(private readonly client: PrismaClient) {}

  list(tenantId: string, after?: string) {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const pageSize = 50;
      const items: (Pick<Account, "id" | "legacy_profile_key" | "last_activity_at" | "reason"> & { name: string | null })[] = [];
      let cursor = after;
      for (;;) {
        const rows = await tx.legacyUserReconciliation.findMany({
          where: {
            tenant_id: tenantId, source_system: LEGACY_ARCHIVE_SOURCE_SYSTEM, source_table: "usuarios",
            import_batch: { dry_run: false }, status: "blocked_historical", ...(cursor && { id: { gt: cursor } }),
          },
          select: {
            id: true, legacy_profile_key: true, last_activity_at: true, reason: true,
            historical_record: { select: { payload: true } },
          },
          orderBy: { id: "asc" },
          take: pageSize + 1,
        });
        for (const { historical_record, ...item } of rows) {
          // O nome é o mesmo que a ficha já mostra sob a mesma permissão; sem nome legível a conta continua na fila.
          if (companyAuthority.safeParse(historical_record.payload).success) {
            const named = historicalProfile.pick({ us_nome: true }).safeParse(historical_record.payload);
            items.push({ ...item, name: named.success ? named.data.us_nome : null });
          }
          if (items.length > pageSize) return { items: items.slice(0, pageSize), next: items[pageSize - 1].id };
        }
        if (rows.length <= pageSize) break;
        cursor = rows[rows.length - 1].id;
      }
      return { items, next: null };
    }, { isolationLevel: "RepeatableRead" });
  }

  readSheet(tenantId: string, id: string) {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const account = await readAccount(tx, tenantId, id);
      const { email, rolePermissions, ...sheet } = await readSheet(tx, tenantId, account);
      const approval = await readApproval(tx, tenantId, id);
      return { ...sheet, approvedAt: approval?.created_at ?? null };
    }, { isolationLevel: "RepeatableRead" });
  }

  approve(actor: ReactivationActor, id: string, input: Approval) {
    const tenantId = actor.tenantId;
    return withTenantRls(this.client, tenantId, async (tx) => {
      await useReviewLock(tx, tenantId);
      await assertCompanyAdmin(tx, actor);
      const account = await readAccount(tx, tenantId, id);
      if (account.user_id === actor.userId) throw forbiddenSelf();
      const prior = await readApproval(tx, tenantId, id);
      if (prior) throw conflict("legacy_user_already_approved");
      const sheet = await readSheet(tx, tenantId, account);
      if (!sheet.canApprove || !sheet.email.success) throw conflict("legacy_user_not_reviewable");
      if (input.version !== sheet.version) throw conflict("legacy_user_sheet_changed");

      const decisions = new Map(input.permissions.map(({ key, decision }) => [key, decision]));
      if (decisions.size !== input.permissions.length || decisions.size !== sheet.permissions.length ||
        sheet.permissions.some((key) => !decisions.has(key))) throw conflict("legacy_user_permission_review_incomplete");
      const approved = sheet.permissions.filter((key) => decisions.get(key) === "approved");
      const approvedKeys = new Set<string>(approved);
      const matchedRoles = sheet.rolePermissions.filter((role) => {
        const suggested = LEGACY_ACCESS_ROLE_PERMISSIONS[role.key as LegacyAccessRole];
        return suggested.some((key) => approvedKeys.has(key));
      });
      const matchedRolePermissions = new Set(matchedRoles.flatMap((role) => role.permissions));
      if (approved.length === 0 ||
        approved.some((key) => !matchedRolePermissions.has(key) && ORG_ROLE_SOURCE_ONLY_PERMISSIONS.has(key))) {
        throw conflict("legacy_user_permission_review_ineligible");
      }
      // A sessão exige um papel. Sem correspondência, use um principal da própria
      // ficha e negue inclusive as permissões instaladas fora da seleção.
      const roles = matchedRoles.length ? matchedRoles : sheet.rolePermissions.filter((role) =>
        LEGACY_FIXED_ACCESS_PROFILES.some(({ key, kind }) => kind === "principal" && key === role.key),
      ).slice(0, 1);
      if (!roles.length) throw conflict("legacy_user_permission_review_ineligible");
      const roleGranted = new Set(roles.flatMap((role) => role.permissions));
      const individualKeys = approved.filter((key) => !roleGranted.has(key));
      // Negações individuais prevalecem sobre categoria, complementos e telas derivadas.
      const deniedKeys = [...new Set([...sheet.permissions, ...roleGranted])].filter((key) => !approvedKeys.has(key));
      const grantKeys = [...individualKeys, ...deniedKeys];

      const yardIds = [...new Set(input.yardIds)].sort();
      const allowedYards = new Set(sheet.yards.map(({ id: yardId }) => yardId));
      if (yardIds.length !== input.yardIds.length || yardIds.some((yardId) => !allowedYards.has(yardId))) {
        throw conflict("legacy_user_yard_review_invalid");
      }

      const userId = await prepareAccount(tx, actor, account, sheet.name, sheet.email.data);
      const permissions = await tx.permission.findMany({ where: { key: { in: grantKeys } }, select: { id: true, key: true } });
      if (permissions.length !== grantKeys.length) throw conflict("legacy_user_permission_not_installed");
      await tx.userRoleAssignment.createMany({
        data: roles.map((role) => ({ tenant_id: tenantId, user_id: userId, role_id: role.id })),
      });
      if (permissions.length) {
        await tx.userPermissionGrant.createMany({
          data: permissions.map((permission) => ({
            tenant_id: tenantId, user_id: userId, permission_id: permission.id,
            effect: approvedKeys.has(permission.key) ? "allow" : "deny",
            reason: "Revisão individual de conta histórica", created_by: actor.userId, updated_by: actor.userId,
          })),
        });
      }
      await tx.userAccessScope.createMany({
        data: yardIds.map((yardId) => ({
          tenant_id: tenantId, user_id: userId, ...toPersistedScopeRow({ scopeType: "YARD", resourceId: yardId }),
          created_by: actor.userId, updated_by: actor.userId,
        })),
      });
      const { count } = await tx.user.updateMany({
        where: { tenant_id: tenantId, id: userId, status: "inactive" },
        data: { status: "active" },
      });
      if (count !== 1) throw conflict("legacy_user_target_changed");
      await tx.legacyUserReconciliation.update({
        where: { tenant_id_id: { tenant_id: tenantId, id } },
        data: {
          user_id: userId, status: "awaiting_invitation", reason: "legacy_user_reactivation_approved",
          next_action: "invite_in_m11_05", updated_by: actor.userId,
        },
      });
      const approval = await tx.auditLog.create({
        data: {
          tenant_id: tenantId, actor_user_id: actor.userId, entity, entity_id: id, action: approvedAction,
          metadata: {
            userId, version: input.version, yardIds,
            roleKeys: roles.filter((role) => LEGACY_ACCESS_ROLE_PERMISSIONS[role.key as LegacyAccessRole]
              .every((key) => approvedKeys.has(key))).map(({ key }) => key),
            permissions: input.permissions, reason: input.reason,
          },
        },
        select: { id: true },
      });
      return { userId, approvalId: approval.id };
    });
  }

  claimInvitation(actor: ReactivationActor, id: string, requestId: string, approvalId?: string) {
    const tenantId = actor.tenantId;
    return withTenantRls(this.client, tenantId, async (tx) => {
      await useReviewLock(tx, tenantId);
      await assertCompanyAdmin(tx, actor);
      const account = await readAccount(tx, tenantId, id);
      if (account.user_id === actor.userId) throw forbiddenSelf();
      const approval = await readApproval(tx, tenantId, id);
      if (!approval || (approvalId && approval.id !== approvalId)) throw notFound();
      const decision = decisionRecord.parse(approval.metadata);
      if (account.user_id !== decision.userId) throw conflict("legacy_user_target_changed");
      const user = await tx.user.findFirst({
        where: { tenant_id: tenantId, id: decision.userId, status: "active", email: account.normalized_email ?? "" },
        select: { id: true, _count: { select: { local_auth_credentials: true } } },
      });
      if (!user || user._count.local_auth_credentials > 0) throw conflict("legacy_user_invitation_not_pending");

      const attempts = { tenant_id: tenantId, entity, entity_id: id, action: invitationAction };
      const attempt = await tx.auditLog.findFirst({
        where: { ...attempts, metadata: { path: ["requestId"], equals: requestId } },
        select: { metadata: true },
      });
      if (attempt) {
        const claimed = invitationAttempt.parse(attempt.metadata);
        return { status: claimed.status };
      }
      const pending = await tx.auditLog.findFirst({
        where: {
          ...attempts, metadata: { path: ["status"], equals: "pending" },
          created_at: { gt: new Date(Date.now() - invitationClaimWindowMs) },
        },
        select: { id: true },
      });
      if (pending) return { status: "pending" as const };
      const claimId = randomUUID();
      await tx.auditLog.create({
        data: { ...attempts, id: claimId, actor_user_id: actor.userId, metadata: { requestId, status: "pending" } },
      });
      return { claimId, userId: user.id };
    });
  }

  finishInvitation(tenantId: string, claimId: string, requestId: string, status: InvitationStatus) {
    return withTenantRls(this.client, tenantId, (tx) => tx.auditLog.updateMany({
      where: { tenant_id: tenantId, id: claimId, action: invitationAction },
      data: { metadata: { requestId, status } },
    }));
  }

  readAcceptanceReport(tenantId: string, batchId: string) {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const batch = await tx.legacyImportBatch.findFirst({ where: { tenant_id: tenantId, id: batchId }, select: { id: true } });
      if (!batch) throw notFound();
      const report = await tx.legacyReconciliationResult.findFirst({
        where: {
          tenant_id: tenantId, import_batch_id: batchId, report_version: "legacy-user-reactivation-v1",
          dimension: "counts", status: "ready",
        },
        select: { result: true },
      });
      const acceptance = acceptanceRecord.safeParse(report?.result);
      const counts = await tx.legacyUserReconciliation.groupBy({
        by: ["status"], where: { tenant_id: tenantId, import_batch_id: batchId }, _count: { _all: true },
      });
      return {
        batchId, acceptance: acceptance.success ? acceptance.data : null,
        state: acceptance.success ? "accepted" : "depends_on_rehearsals",
        dispositions: counts.map(({ status, _count }) => ({ status, count: _count._all })),
      };
    }, { isolationLevel: "RepeatableRead" });
  }
}

const invitationAttempt = z.object({
  status: z.enum(["pending", "sent", "disabled", "failed", "rate_limited"]),
});

async function prepareAccount(
  tx: Prisma.TransactionClient, actor: ReactivationActor, account: Account, name: string, email: string,
) {
  const tenantId = actor.tenantId;
  const sameEmail = await tx.user.findMany({
    where: { tenant_id: tenantId, email: { equals: email, mode: "insensitive" } },
    select: {
      id: true, status: true, branch_id: true, personal_data_origin: true,
      _count: { select: {
        local_auth_credentials: true, auth_sessions: true, user_invitations: true,
        role_assignments: true, permission_grants: true, access_scopes: true,
      } },
    },
  });
  if (sameEmail.some(({ id }) => id === actor.userId)) throw forbiddenSelf();
  if (account.user_id) {
    const [user] = sameEmail;
    if (sameEmail.length !== 1 || user.id !== account.user_id || user.status !== "inactive" ||
      user.personal_data_origin !== "legacy" || user.branch_id || Object.values(user._count).some(Boolean)) {
      throw conflict("legacy_user_target_not_pristine");
    }
    return user.id;
  }
  if (sameEmail.length) throw conflict("legacy_user_target_not_pristine");
  const user = await tx.user.create({
    data: { tenant_id: tenantId, name, email, status: "inactive", personal_data_origin: "legacy" },
    select: { id: true },
  });
  return user.id;
}
