import { Prisma, type EconomicGroupManager } from "@prisma/client";

import { setTenantRlsContext } from "../../../database/rls.js";
import { LocalAuthCredentialRepository } from "../../auth/repositories/local-auth-credential.repository.js";
import { GroupManagerRepositoryError, PLATFORM_ORGANIZATION_SLUG } from "./economic-group-managers.repository.js";
import { accountsInOrganization, membershipOn } from "./first-group-account.js";

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function liveMarks(tx: Prisma.TransactionClient, platformTenantId: string, groupId: string) {
  await setTenantRlsContext(tx, platformTenantId);
  return tx.economicGroupManager.findMany({
    where: { tenant_id: platformTenantId, group_id: groupId, revoked_at: null },
    orderBy: [{ granted_at: "asc" }, { id: "asc" }],
  });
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

type ManagerOriginInput = EconomicGroupManager & {
  readonly today: string;
  readonly destinationTenantId?: string;
};

export async function resolveManagerOrigin(tx: Prisma.TransactionClient, manager: ManagerOriginInput) {
  const originTenantId = manager.origin_tenant_id;
  const originUserId = manager.origin_user_id;
  if (!originTenantId || !originUserId) throw error(409, "group_manager_origin_invalid");

  const day = businessDayColumn(manager.today);
  const tenant = await tx.tenant.findUnique({
    where: { id: originTenantId },
    select: { id: true, name: true, status: true },
  });
  if (!tenant || tenant.status !== "active") throw error(409, "group_manager_origin_invalid");
  const originMembership = await membershipOn(tx, originTenantId, day);
  const originGroupId = originMembership?.group_id;
  let destinationGroupId = manager.group_id;
  if (manager.destinationTenantId && manager.destinationTenantId !== originTenantId) {
    const destination = await tx.tenant.findUnique({
      where: { id: manager.destinationTenantId }, select: { status: true },
    });
    if (destination?.status !== "active") throw error(409, "group_manager_origin_invalid");
    destinationGroupId = (await membershipOn(tx, manager.destinationTenantId, day))?.group_id ?? "";
  }

  const matchingOrigins = await accountsInOrganization(tx, tenant, originMembership?.valid_from ?? day, {
    userId: originUserId, lockIdentity: true,
  });
  if (matchingOrigins.length > 1) throw error(409, "group_manager_origin_ambiguous");
  const account = matchingOrigins[0];
  const link = account && { identity_id: account.identityId };
  if (!(account && account.status === "active" && account.organizationWideAdmin && link
    && link.identity_id === manager.identity_id
    && originGroupId === manager.group_id
    && destinationGroupId === manager.group_id)) {
    throw error(409, "group_manager_origin_invalid");
  }
  const credential = await new LocalAuthCredentialRepository(tx).findForShareByPair(originTenantId, originUserId);
  if (!credential) throw error(409, "group_manager_origin_invalid");

  return { tenantId: originTenantId, identityId: account.identityId, name: account.name, credential };
}

function error(_status: 409, reason: "group_manager_origin_invalid" | "group_manager_origin_ambiguous") {
  return new GroupManagerRepositoryError(reason);
}
