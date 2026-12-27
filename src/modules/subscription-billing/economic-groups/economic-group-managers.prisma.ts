import { Prisma, type EconomicGroupManager, type PrismaClient } from "@prisma/client";

import { SubscriptionBillingError } from "../plans/plan-types.js";
import { setTenantRlsContext } from "../../../database/rls.js";
import {
  GroupManagerRepositoryError,
  PLATFORM_ORGANIZATION_SLUG,
  type EconomicGroupManagersRepository,
  type GrantGroupManagerInput,
  type GroupManager,
  type GroupManagerAccount,
} from "./economic-group-managers.repository.js";
import {
  accountsInOrganization,
  currentGroupOrganizations,
  firstGroupAccount,
  membershipOn,
  readGroupAccounts,
  requireEligibleFirstAccount,
  type GroupAccount,
} from "./first-group-account.js";

type ManagerTransition = (
  tx: Prisma.TransactionClient,
  previous: EconomicGroupManager | undefined,
  next: EconomicGroupManager,
) => Promise<void>;

const TX_OPTIONS = { maxWait: 30_000, timeout: 60_000 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class PrismaEconomicGroupManagersRepository implements EconomicGroupManagersRepository {
  constructor(private readonly client: PrismaClient, private readonly onSuccession?: ManagerTransition) {}

  async list(groupId: string, today: string): Promise<GroupManager[] | null> {
    if (!UUID.test(groupId)) return null;
    return this.client.$transaction(async (tx) => {
      const group = await tx.economicGroup.findFirst({ where: { id: groupId, deleted_at: null }, select: { id: true } });
      if (!group) return null;
      const platformTenantId = await resolvePlatformTenantId(tx);
      const rows = await liveMarks(tx, platformTenantId, groupId);
      if (rows.length === 0) return [];
      const tenants = await tx.tenant.findMany({ where: { status: "active" }, select: { id: true, name: true, status: true }, orderBy: { id: "asc" } });
      const members = await currentGroupOrganizations(tx, groupId, businessDayColumn(today), tenants);
      const managers = [];
      for (const row of rows) {
        managers.push(mapManager(row, await accountsForIdentity(tx, members, row.identity_id, row.origin_tenant_id)));
      }
      return managers;
    }, TX_OPTIONS);
  }

  async grant(input: GrantGroupManagerInput): Promise<GroupManager> {
    const { groupId, today } = input;
    return this.client.$transaction(async (tx) => {
      await lockEconomicGroup(tx, groupId);
      const platformTenantId = await resolvePlatformTenantId(tx);
      if (!input.selection) {
        const manager = await nominateInitial(tx, platformTenantId, input);
        if (!manager) throw new GroupManagerRepositoryError("group_without_account");
        return manager;
      }

      const { organizationId, userId, reason } = input.selection;
      const marksBeforeTenantLocks = await liveMarks(tx, platformTenantId, groupId);
      const previous = singleManager(marksBeforeTenantLocks);
      const previousTenantId = previous ? await revocationTenant(tx, previous) : undefined;
      const affected = await lockGroupTenants(tx, [organizationId, ...(previousTenantId ? [previousTenantId] : [])]);
      if (previousTenantId && !affected.some(({ id }) => id === previousTenantId)) {
        throw new GroupManagerRepositoryError("group_manager_origin_invalid");
      }
      // A linha do grupo continua travada. Os estados de conta, perfil e vínculo são lidos após as travas dos tenants.
      const liveManager = singleManager(await liveMarks(tx, platformTenantId, groupId));
      const day = businessDayColumn(today);
      const tenant = await tx.tenant.findUnique({ where: { id: organizationId }, select: { id: true, name: true, status: true } });
      const membership = tenant ? await membershipOn(tx, tenant.id, day) : null;
      const candidateGroupId = membership?.group_id;
      const [candidate] = tenant && membership ? await accountsInOrganization(tx, tenant, membership.valid_from, { userId }) : [];
      if (!(candidate && candidate.status === "active" && candidate.organizationWideAdmin && candidateGroupId === groupId)) {
        throw new GroupManagerRepositoryError("group_manager_origin_invalid");
      }
      if (liveManager?.identity_id === candidate.identityId) throw new GroupManagerRepositoryError("already_group_manager");

      const actorId = uuidOrNull(input.actorUserId);
      const now = new Date();
      if (liveManager && previousTenantId) {
        await setTenantRlsContext(tx, platformTenantId);
        await tx.economicGroupManager.updateMany({
          where: { tenant_id: platformTenantId, group_id: groupId, id: liveManager.id, revoked_at: null },
          data: { revoked_at: now, revoked_by: actorId },
        });
        await writeRevocationTrails(tx, liveManager, previousTenantId, actorId);
      }
      const nextManager = await createManagerMark(tx, { platformTenantId, groupId, origin: candidate, actorId, reason, previousManagerId: liveManager?.id });
      await this.onSuccession?.(tx, liveManager, nextManager);
      const tenants = await tx.tenant.findMany({ where: { status: "active" }, select: { id: true, name: true, status: true }, orderBy: { id: "asc" } });
      const members = await currentGroupOrganizations(tx, groupId, day, tenants);
      return mapManager(nextManager, await accountsForIdentity(tx, members, nextManager.identity_id, candidate.tenantId));
    }, TX_OPTIONS);
  }

  async nominateIfFirst(input: GrantGroupManagerInput, firstPair: { tenantId: string; userId: string }): Promise<void> {
    await this.client.$transaction(async (tx) => {
      await lockEconomicGroup(tx, input.groupId);
      const platformTenantId = await resolvePlatformTenantId(tx);
      await nominateInitial(tx, platformTenantId, input, firstPair);
    }, TX_OPTIONS);
  }

  async revoke(groupId: string, managerId: string, actorUserId: string | null): Promise<boolean> {
    if (!UUID.test(managerId)) return false;
    return this.client.$transaction(async (tx) => {
      await lockEconomicGroup(tx, groupId);
      const platformTenantId = await resolvePlatformTenantId(tx);
      const marks = await liveMarks(tx, platformTenantId, groupId);
      const manager = marks.find((row) => row.id === managerId);
      if (!manager) return false;
      const liveManagers = marks.length;
      if (liveManagers <= 1) throw new GroupManagerRepositoryError("group_manager_required");

      const auditTenantId = await revocationTenant(tx, manager);
      const [originTenant] = await lockGroupTenants(tx, [auditTenantId]);
      if (!originTenant) throw new GroupManagerRepositoryError("group_manager_origin_invalid");
      const actorId = uuidOrNull(actorUserId);
      await tx.economicGroupManager.updateMany({
        where: { tenant_id: platformTenantId, group_id: groupId, id: managerId, revoked_at: null },
        data: { revoked_at: new Date(), revoked_by: actorId },
      });
      await writeRevocationTrails(tx, manager, auditTenantId, actorId);
      return true;
    }, TX_OPTIONS);
  }
}

async function nominateInitial(
  tx: Prisma.TransactionClient,
  platformTenantId: string,
  input: GrantGroupManagerInput,
  firstPair?: { tenantId: string; userId: string },
): Promise<GroupManager | undefined> {
  const { groupId, today } = input;
  const tenants = await tx.tenant.findMany({ select: { id: true, name: true, status: true }, orderBy: { id: "asc" } });
  const day = businessDayColumn(today);
  const membershipBeforeLocks = await currentGroupOrganizations(tx, groupId, day, tenants);
  const lockedIds = membershipBeforeLocks.map(({ tenant }) => tenant.id);
  const lockedTenants = await lockGroupTenants(tx, lockedIds);
  const liveManager = (await liveMarks(tx, platformTenantId, groupId))[0];
  if (firstPair && liveManager) return;
  if (liveManager) throw error(409, "already_group_manager");
  const members = await currentGroupOrganizations(tx, groupId, day, lockedTenants);
  const accounts = await readGroupAccounts(tx, members);
  if (firstPair) {
    const first = firstGroupAccount(accounts);
    if (first?.tenantId !== firstPair.tenantId || first.userId !== firstPair.userId) return;
  }
  const origin = requireEligibleFirstAccount(accounts);
  const row = await createManagerMark(tx, { platformTenantId, groupId, origin, actorId: uuidOrNull(input.actorUserId) });
  return mapManager(row, accounts.filter((account) => account.status === "active" && account.identityId === origin.identityId).map(accountDto));
}

async function liveMarks(tx: Prisma.TransactionClient, platformTenantId: string, groupId: string) {
  await setTenantRlsContext(tx, platformTenantId);
  return tx.economicGroupManager.findMany({
    where: { tenant_id: platformTenantId, group_id: groupId, revoked_at: null },
    orderBy: [{ granted_at: "asc" }, { id: "asc" }],
  });
}

function singleManager(rows: readonly EconomicGroupManager[]): EconomicGroupManager | undefined {
  if (rows.length > 1) throw new GroupManagerRepositoryError("group_manager_origin_ambiguous");
  return rows[0];
}

export async function lockEconomicGroup(tx: Prisma.TransactionClient, groupId: string): Promise<void> {
  if (!UUID.test(groupId)) throw new GroupManagerRepositoryError("group_not_found");
  const [group] = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM economic_groups WHERE id = ${groupId}::uuid AND deleted_at IS NULL FOR UPDATE
  `;
  if (!group) throw new GroupManagerRepositoryError("group_not_found");
}

export async function lockGroupTenants(tx: Prisma.TransactionClient, tenantIds: readonly string[]) {
  if (tenantIds.length === 0) return [];
  return tx.$queryRaw<Array<{ id: string; name: string; status: string; slug: string }>>`
    SELECT id, name, status, slug FROM tenants
    WHERE id IN (${Prisma.join([...new Set(tenantIds)].map((id) => Prisma.sql`${id}::uuid`))})
    ORDER BY id FOR NO KEY UPDATE
  `;
}

export function businessDayColumn(today: string): Date {
  return new Date(`${today}T00:00:00.000Z`);
}

export async function resolvePlatformTenantId(tx: Prisma.TransactionClient) {
  const tenant = await tx.tenant.findUnique({ where: { slug: PLATFORM_ORGANIZATION_SLUG }, select: { id: true } });
  if (!tenant) throw new GroupManagerRepositoryError("platform_organization_missing");
  return tenant.id;
}

async function revocationTenant(tx: Prisma.TransactionClient, manager: EconomicGroupManager): Promise<string> {
  let legacyAuditTenantId: string | undefined;
  if (manager.origin_tenant_id === null) {
    const audits = await tx.platformAuditLog.findMany({
      where: { action: "economic_group.manager_granted", entity: "economic_group_manager", entity_id: manager.id },
      select: { tenant_id: true },
      distinct: ["tenant_id"],
    });
    if (audits.length === 1) legacyAuditTenantId = audits[0]?.tenant_id ?? undefined;
  }
  const auditTenantId = manager.origin_tenant_id ?? legacyAuditTenantId;
  if (!auditTenantId) throw new GroupManagerRepositoryError("group_manager_origin_invalid");
  return auditTenantId;
}

async function writeRevocationTrails(tx: Prisma.TransactionClient, manager: EconomicGroupManager, originTenantId: string, actorId: string | null) {
  await writeOrganizationAudit(tx, { tenantId: originTenantId, action: "economic_group.manager_revoked", groupId: manager.group_id });
  await setTenantRlsContext(tx, manager.tenant_id);
  await writePlatformAudit(tx, { action: "economic_group.manager_revoked", managerId: manager.id, groupId: manager.group_id, originTenantId, actorUserId: actorId });
}

export async function createManagerMark(tx: Prisma.TransactionClient, input: {
  platformTenantId: string;
  groupId: string;
  origin: GroupAccount;
  actorId: string | null;
  previousManagerId?: string | undefined;
  reason?: string;
}) {
  const { platformTenantId, groupId, origin, actorId } = input;
  await setTenantRlsContext(tx, platformTenantId);
  const manager = await tx.economicGroupManager.create({
    data: {
      tenant_id: platformTenantId, group_id: groupId, identity_id: origin.identityId, granted_by: actorId,
      origin_tenant_id: origin.tenantId, origin_user_id: origin.userId,
    },
  });
  await writeOrganizationAudit(tx, { tenantId: origin.tenantId, action: "economic_group.manager_granted", groupId });
  await setTenantRlsContext(tx, platformTenantId);
  await writePlatformAudit(tx, {
    action: "economic_group.manager_granted", managerId: manager.id, groupId, originTenantId: origin.tenantId,
    actorUserId: actorId, previousManagerId: input.previousManagerId, reason: input.reason,
  });
  return manager;
}

async function writeOrganizationAudit(tx: Prisma.TransactionClient, input: { tenantId: string; action: string; groupId: string }): Promise<void> {
  await setTenantRlsContext(tx, input.tenantId);
  const [{ EnterpriseAuditLogService }, { AuditLogRepository }] = await Promise.all([
    import("../../core-saas/audit/audit-log.service.js"),
    import("../../core-saas/repositories/audit-log.repository.js"),
  ]);
  await new EnterpriseAuditLogService(new AuditLogRepository(tx)).record({
    tenantId: input.tenantId, actorId: null, actorType: "system", action: input.action,
    resourceType: "economic_group", resourceId: input.groupId, metadata: { origin: "platform" },
  });
}

async function writePlatformAudit(tx: Prisma.TransactionClient, input: {
  action: string;
  managerId: string;
  groupId: string;
  originTenantId: string;
  actorUserId: string | null;
  previousManagerId?: string | undefined;
  reason?: string | undefined;
}): Promise<void> {
  const { reason } = input;
  await tx.platformAuditLog.create({ data: {
    actor_user_id: input.actorUserId, action: input.action, entity: "economic_group_manager",
    entity_id: input.managerId, tenant_id: input.originTenantId,
    metadata: {
      group_id: input.groupId,
      ...(reason === undefined ? {} : { previous_manager_id: input.previousManagerId ?? null, reason: reason }),
    },
  } });
}

async function accountsForIdentity(
  tx: Prisma.TransactionClient,
  members: Awaited<ReturnType<typeof currentGroupOrganizations>>,
  identityId: string,
  originTenantId: string | null,
): Promise<GroupManagerAccount[]> {
  const accounts: GroupAccount[] = [];
  for (const { tenant, memberSince } of members) {
    const linked = await accountsInOrganization(tx, tenant, memberSince, { identityId });
    accounts.push(...linked.filter((account) => account.status === "active"));
  }
  accounts.sort((a, b) => Number(b.tenantId === originTenantId) - Number(a.tenantId === originTenantId));
  return accounts.map(accountDto);
}

function accountDto(account: GroupAccount): GroupManagerAccount {
  return { organizationId: account.tenantId, organizationName: account.organizationName, userId: account.userId, userName: account.name };
}

function mapManager(row: EconomicGroupManager, accounts: readonly GroupManagerAccount[]): GroupManager {
  return {
    id: row.id, tenantId: row.tenant_id, groupId: row.group_id, identityId: row.identity_id,
    originTenantId: row.origin_tenant_id, originUserId: row.origin_user_id, grantedBy: row.granted_by,
    grantedAt: row.granted_at, revokedBy: row.revoked_by, revokedAt: row.revoked_at, accounts,
  };
}

function uuidOrNull(value: string | null): string | null {
  return value && UUID.test(value) ? value : null;
}

function error(status: number, reason: string): SubscriptionBillingError {
  return new SubscriptionBillingError(status, "SUBSCRIPTION_BILLING_GROUP_MANAGER", reason, reason);
}
