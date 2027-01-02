import type { EconomicGroupManager, Prisma, PrismaClient } from "@prisma/client";

import { createLogger } from "../../../infra/logging/logger.js";
import { setTenantRlsContext } from "../../../database/rls.js";
import { EnterpriseAuditLogService } from "../../core-saas/audit/audit-log.service.js";
import {
  assertScheduledExitAdminCoverage, countOtherActiveOrgWideAdmins, isLastActiveTenantAdmin, lastOrgWideAdminError, lastTenantAdminError,
} from "../../core-saas/services/tenant-admin-guard.js";
import { revokeTrustedBrowsers } from "../../auth/repositories/trusted-browser-revocation.js";
import { GroupManagerRepositoryError, type ManagerAccess } from "./economic-group-managers.repository.js";
import {
  businessDayColumn, liveMarks, lockEconomicGroup, lockGroupTenants, resolveManagerOrigin, resolvePlatformTenantId,
} from "./economic-group-manager-origin.js";
import { accountsInOrganization, currentGroupOrganizations, membershipOn } from "./first-group-account.js";

const logger = createLogger();
const ACCESS_TX_OPTIONS = { maxWait: 30_000, timeout: 60_000 };
type ManagerOnDay = EconomicGroupManager & { readonly today: string };
type Member = Awaited<ReturnType<typeof currentGroupOrganizations>>[number];
type ManagerOrigin = Awaited<ReturnType<typeof resolveManagerOrigin>>;

export async function groupAccessMembers(tx: Prisma.TransactionClient, groupId: string, today: string) {
  const tenants = await tx.tenant.findMany({
    select: { id: true, name: true, status: true }, orderBy: { id: "asc" },
  });
  return currentGroupOrganizations(tx, groupId, businessDayColumn(today), tenants);
}

async function accessStatus(tx: Prisma.TransactionClient, member: Member, identityId: string, email: string | null) {
  const { tenant, memberSince } = member;
  if (tenant.status !== "active") return "manual_review";
  const [account] = await accountsInOrganization(tx, tenant, memberSince, { identityId, lockIdentity: true });
  if (account) {
    const active = account.status === "active";
    // accountsInOrganization usa a mesma combinação de papel e alcance da guarda do último administrador.
    const tenantAdmin = account.tenantAdmin;
    const organizationWide = account.organizationWide;
    return active && tenantAdmin && organizationWide ? "done" : "manual_review";
  }
  if (!email) return "missing";
  // A comparação insensível do Prisma usa ILIKE. Aqui o e-mail inteiro é literal.
  const [match] = await tx.$queryRaw<Array<{ occupied: boolean }>>`
    SELECT EXISTS (
      SELECT 1 FROM users
      WHERE tenant_id = ${tenant.id}::uuid AND lower(email) = lower(${email})
    ) AS occupied
  `;
  return match?.occupied ? "email_conflict" : "missing";
}

async function completeDestination(
  tx: Prisma.TransactionClient, member: Member, manager: ManagerOnDay, origin: ManagerOrigin,
): Promise<ManagerAccess> {
  const status = await accessStatus(tx, member, manager.identity_id, origin.credential.email);
  if (status !== "missing") return { organizationName: member.tenant.name, status };

  const { grantAccessInTransaction } = await import("../../core-saas/store/prisma-core-saas.store.js");
  await grantAccessInTransaction(tx, {
    tenantId: member.tenant.id,
    name: origin.name,
    email: origin.credential.email,
    asGroupManager: true,
    groupManagerGrantId: manager.id,
    groupId: manager.group_id,
    today: manager.today,
  });
  return { organizationName: member.tenant.name, status: "done" };
}

async function requireManager(tx: Prisma.TransactionClient, groupId: string, managerId?: string) {
  const platformTenantId = await resolvePlatformTenantId(tx);
  const liveManagers = await liveMarks(tx, platformTenantId, groupId);
  if (liveManagers.length > 1) throw error(409, "group_manager_origin_ambiguous");
  const [liveManager] = liveManagers;
  if (!liveManager) throw error(409, "group_manager_required");
  if (managerId && liveManager.id !== managerId) throw error(409, "group_manager_origin_invalid");
  return liveManager;
}

export async function resumeInitialManagerAccess(client: PrismaClient, groupId: string, today: string) {
  const managerId = await client.$transaction(async (tx) => {
    await lockEconomicGroup(tx, groupId);
    return (await requireManager(tx, groupId)).id;
  }, ACCESS_TX_OPTIONS);
  return completeInitialManagerAccess(client, groupId, managerId, today, true);
}

export async function completeInitialManagerAccess(
  client: PrismaClient, groupId: string, managerId: string, today: string, explicitResume = false,
): Promise<{ access: readonly ManagerAccess[] }> {
  let members: Member[];
  try {
    members = await client.$transaction(async (tx) => {
      await lockEconomicGroup(tx, groupId);
      return groupAccessMembers(tx, groupId, today);
    }, ACCESS_TX_OPTIONS);
  } catch (error) {
    if (explicitResume) throw error;
    // A nomeação inicial já foi confirmada. A leitura de detalhe volta a medir a pendência pela marca.
    logger.warn({ err: error, groupId, managerId }, "Não foi possível listar as organizações para a conclusão da marca.");
    return { access: [] };
  }
  const access: ManagerAccess[] = [];

  for (const member of members) {
    try {
      const result = await client.$transaction(async (tx) => {
        await lockEconomicGroup(tx, groupId);
        const row = await requireManager(tx, groupId, managerId);
        const locked = await lockGroupTenants(tx, [member.tenant.id, ...(row.origin_tenant_id ? [row.origin_tenant_id] : [])]);
        const manager = { ...row, today };
        const origin = await resolveManagerOrigin(tx, manager);
        const destination = locked.find(({ id }) => id === member.tenant.id);
        const current = destination ? await membershipOn(tx, destination.id, businessDayColumn(today)) : null;
        if (!destination || current?.group_id !== groupId) {
          return { organizationName: member.tenant.name, status: "failed" } as const;
        }
        return completeDestination(tx, { tenant: destination, memberSince: current.valid_from }, manager, origin);
      }, ACCESS_TX_OPTIONS);
      access.push(result);
    } catch (cause) {
      if (isOriginRefusal(cause)) {
        if (explicitResume && !access.some(({ status }) => status === "done")) throw cause;
        for (const remaining of members.slice(access.length)) {
          access.push({ organizationName: remaining.tenant.name, status: "failed" });
        }
        break;
      }
      logger.warn({ err: cause, groupId, managerId, tenantId: member.tenant.id }, "Falha ao concluir o acesso de gestor à organização.");
      access.push({ organizationName: member.tenant.name, status: "failed" });
    }
  }

  if (members.length === 0 && explicitResume) {
    await client.$transaction(async (tx) => {
      await lockEconomicGroup(tx, groupId);
      const row = await requireManager(tx, groupId, managerId);
      await resolveManagerOrigin(tx, { ...row, today });
    }, ACCESS_TX_OPTIONS);
  }

  return { access };
}

export async function managerAccessPending(client: PrismaClient, groupId: string, today: string): Promise<boolean> {
  return client.$transaction(async (tx) => {
    const platformTenant = await tx.tenant.findUnique({ where: { slug: "platform" }, select: { id: true } });
    if (!platformTenant) return false;
    const rows = await liveMarks(tx, platformTenant.id, groupId);
    if (rows.length !== 1) return rows.length > 1;
    const manager = { ...rows[0]!, today };
    try {
      const origin = await resolveManagerOrigin(tx, manager);
      const members = await groupAccessMembers(tx, groupId, today);
      for (const member of members) {
        if (await accessStatus(tx, member, manager.identity_id, origin.credential.email) !== "done") return true;
      }
      return false;
    } catch (cause) {
      if (isOriginRefusal(cause)) return true;
      throw cause;
    }
  }, ACCESS_TX_OPTIONS);
}

export async function ensureGroupManagerAccess(tx: Prisma.TransactionClient, manager: ManagerOnDay) {
  const row = await requireManager(tx, manager.group_id, manager.id);
  const origin = await resolveManagerOrigin(tx, { ...row, today: manager.today });
  const members = await groupAccessMembers(tx, manager.group_id, manager.today);
  const access: ManagerAccess[] = [];
  for (const member of members) {
    const result = await completeDestination(tx, member, manager, origin);
    if (result.status !== "done") throw error(409, "group_manager_access_incomplete");
    access.push(result);
  }
  return access;
}

export function assertManagerOriginStillEligible(tx: Prisma.TransactionClient, manager: ManagerOnDay) {
  return resolveManagerOrigin(tx, manager);
}

export async function assertManagerAccessComplete(tx: Prisma.TransactionClient, manager: ManagerOnDay) {
  for (const member of await groupAccessMembers(tx, manager.group_id, manager.today)) {
    if (await accessStatus(tx, member, manager.identity_id, null) !== "done") {
      throw error(409, "group_manager_access_incomplete");
    }
  }
}

type ManagerGrantAccount = { readonly tenantId: string; readonly userId: string };

export async function readManagerGrants(tx: Prisma.TransactionClient, previousManager: EconomicGroupManager) {
  const previousManagerId = previousManager.id;
  const tenants = await tx.tenant.findMany({ select: { id: true }, orderBy: { id: "asc" } });
  const accounts: ManagerGrantAccount[] = [];
  for (const { id: tenantId } of tenants) {
    await setTenantRlsContext(tx, tenantId);
    const grants = await tx.userCreationLog.findMany({
      where: { tenant_id: tenantId, state: "concessao", group_manager_grant_id: previousManagerId, user_id: { not: null } },
      select: { user_id: true },
      distinct: ["user_id"],
    });
    for (const { user_id: userId } of grants) {
      if (userId && !(tenantId === previousManager.origin_tenant_id && userId === previousManager.origin_user_id)) {
        accounts.push({ tenantId, userId });
      }
    }
  }
  return accounts;
}

type EndedManagerGrants = {
  readonly hadLastAdmin: boolean;
  readonly organizationsWithWideAdmin: ReadonlyMap<string, string>;
};

export async function endManagerGrants(
  tx: Prisma.TransactionClient, accounts: readonly ManagerGrantAccount[], actorId: string | null,
): Promise<EndedManagerGrants> {
  const organizationsWithWideAdmin = new Map<string, string>();
  const endingByTenant = new Map<string, string[]>();
  for (const { tenantId, userId } of accounts) {
    const ids = endingByTenant.get(tenantId);
    if (ids) ids.push(userId);
    else endingByTenant.set(tenantId, [userId]);
  }
  for (const [tenantId, endingUserIds] of endingByTenant) {
    await setTenantRlsContext(tx, tenantId);
    await assertScheduledExitAdminCoverage(tx, tenantId, endingUserIds);
  }

  let hadLastAdmin = false;
  for (const account of accounts) {
    const { tenantId, userId } = account;
    await setTenantRlsContext(tx, tenantId);
    // A transação já segura os tenants em ordem. A última conta do lote enxerga as quedas anteriores.
    if (await isLastActiveTenantAdmin(tx, tenantId, userId)) hadLastAdmin = true;
    const before = await tx.user.findFirst({
      where: { tenant_id: tenantId, id: userId, status: "active" }, select: { id: true },
    });
    if (before && await isWideAdmin(tx, account)) organizationsWithWideAdmin.set(tenantId, userId);
    await endManagerGrant(tx, account, actorId);
  }
  return { hadLastAdmin, organizationsWithWideAdmin };
}

async function isWideAdmin(tx: Prisma.TransactionClient, { tenantId, userId }: ManagerGrantAccount) {
  const admin = await tx.userRoleAssignment.findFirst({
    where: { tenant_id: tenantId, user_id: userId, role: { key: "tenant_admin" } }, select: { role_id: true },
  });
  if (!admin) return false;
  const scopes = await tx.userAccessScope.findMany({
    where: { tenant_id: tenantId, user_id: userId }, select: { scope_type: true },
  });
  return scopes.length === 0 || scopes.some(({ scope_type }) => scope_type === "ORGANIZATION");
}

export async function assertManagerRevocationKeepsAdmins(tx: Prisma.TransactionClient, ended: EndedManagerGrants) {
  for (const [tenantId, userId] of ended.organizationsWithWideAdmin) {
    await setTenantRlsContext(tx, tenantId);
    if (await countOtherActiveOrgWideAdmins(tx, tenantId, userId) === 0) throw lastOrgWideAdminError();
  }
  if (ended.hadLastAdmin) throw lastTenantAdminError();
}

async function endManagerGrant(tx: Prisma.TransactionClient, { tenantId, userId }: ManagerGrantAccount, actorId: string | null) {
  const ended = await tx.user.updateMany({
    where: { tenant_id: tenantId, id: userId, status: "active" }, data: { status: "inactive" },
  });
  await revokeTrustedBrowsers(tx, { tenantId, userId, reason: "user_deactivated", now: new Date() });
  await tx.authSession.updateMany({
    where: { tenant_id: tenantId, user_id: userId, revoked_at: null }, data: { revoked_at: new Date() },
  });
  if (ended.count === 0) return;

  const { AuditLogRepository } = await import("../../core-saas/repositories/audit-log.repository.js");
  await new EnterpriseAuditLogService(new AuditLogRepository(tx)).record({
    tenantId,
    actorId: null,
    actorType: "system",
    action: "user.access_ended_group_manager_revoked",
    resourceType: "user",
    resourceId: userId,
    outcome: "success",
    severity: "warning",
    metadata: { platform_actor_user_id: actorId },
  });
}

function isOriginRefusal(cause: unknown): cause is GroupManagerRepositoryError {
  return cause instanceof GroupManagerRepositoryError && (
    cause.reason === "group_manager_origin_invalid" || cause.reason === "group_manager_origin_ambiguous" ||
    cause.reason === "group_manager_required"
  );
}

function error(_status: 409, reason: GroupManagerRepositoryError["reason"]) {
  return new GroupManagerRepositoryError(reason);
}
