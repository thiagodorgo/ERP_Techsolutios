import { Prisma } from "@prisma/client";

import { parseBusinessDate } from "../../../config/business-time.js";
import { setTenantRlsContext } from "../../../database/rls.js";
import { GroupManagerRepositoryError } from "./economic-group-managers.repository.js";

export type GroupAccount = {
  readonly tenantId: string;
  readonly userId: string;
  readonly identityId: string;
  readonly name: string;
  readonly organizationName: string;
  readonly status: string;
  readonly organizationWideAdmin: boolean;
  readonly createdAt: Date;
  readonly memberSince: Date;
};

export function firstGroupAccount<T extends Pick<GroupAccount, "createdAt" | "memberSince" | "userId">>(accounts: readonly T[]): T | undefined {
  const order = (account: T) => {
    const createdAt = account.createdAt.getTime();
    const memberSince = account.memberSince.getTime();
    const joinedAt = Math.max(createdAt, memberSince);
    return { joinedAt, createdAt };
  };
  return [...accounts].sort((a, b) => {
    const left = order(a);
    const right = order(b);
    return left.joinedAt - right.joinedAt || left.createdAt - right.createdAt || a.userId.localeCompare(b.userId);
  })[0];
}

export function requireEligibleFirstAccount(accounts: readonly GroupAccount[]): GroupAccount {
  const first = firstGroupAccount(accounts);
  if (!first) throw new GroupManagerRepositoryError("group_without_account");
  if (first.status !== "active") throw new GroupManagerRepositoryError("first_account_inactive");
  if (!first.organizationWideAdmin) throw new GroupManagerRepositoryError("first_account_not_admin");
  return first;
}

export type GroupOrganization = {
  readonly id: string;
  readonly name: string;
  readonly status: string;
};

type LinkedAccount = {
  user_id: string;
  identity_id: string;
  name: string;
  status: string;
  created_at: Date;
  tenant_admin: boolean;
  organization_wide: boolean;
};

export async function membershipOn(tx: Prisma.TransactionClient, tenantId: string, day: Date) {
  await setTenantRlsContext(tx, tenantId);
  return tx.economicGroupMember.findFirst({
    where: {
      tenant_id: tenantId,
      valid_from: { lte: day },
      OR: [{ valid_to: null }, { valid_to: { gt: day } }],
    },
    select: { group_id: true, valid_from: true },
  });
}

export async function accountsInOrganization(
  tx: Prisma.TransactionClient,
  tenant: GroupOrganization,
  memberSince: Date,
  filter: { userId?: string; identityId?: string; lockIdentity?: boolean } = {},
): Promise<(GroupAccount & { tenantAdmin: boolean; organizationWide: boolean })[]> {
  await setTenantRlsContext(tx, tenant.id);
  const rows = await tx.$queryRaw<LinkedAccount[]>`
    SELECT u.id AS user_id, link.identity_id, u.name, u.status, u.created_at,
      EXISTS (
        SELECT 1 FROM user_role_assignments ura
        JOIN roles r ON r.id = ura.role_id AND r.key = 'tenant_admin'
        WHERE ura.tenant_id = u.tenant_id AND ura.user_id = u.id
      ) AS tenant_admin,
      (
        NOT EXISTS (
          SELECT 1 FROM user_access_scopes s
          WHERE s.tenant_id = u.tenant_id AND s.user_id = u.id
        ) OR EXISTS (
          SELECT 1 FROM user_access_scopes s
          WHERE s.tenant_id = u.tenant_id AND s.user_id = u.id AND s.scope_type = 'ORGANIZATION'
        )
      ) AS organization_wide
    FROM auth_identity_links link
    JOIN users u ON u.tenant_id = link.tenant_id AND u.id = link.user_id
    WHERE link.tenant_id = ${tenant.id}::uuid
      AND (${filter.userId ?? null}::uuid IS NULL OR u.id = ${filter.userId ?? null}::uuid)
      AND (${filter.identityId ?? null}::uuid IS NULL OR link.identity_id = ${filter.identityId ?? null}::uuid)
    ${filter.lockIdentity ? Prisma.sql`FOR SHARE OF link` : Prisma.empty}
  `;
  return rows.map((row) => ({
    tenantId: tenant.id,
    userId: row.user_id,
    identityId: row.identity_id,
    name: row.name,
    organizationName: tenant.name,
    status: tenant.status === "active" ? row.status : "inactive",
    organizationWideAdmin: row.tenant_admin && row.organization_wide,
    tenantAdmin: row.tenant_admin,
    organizationWide: row.organization_wide,
    createdAt: row.created_at,
    memberSince: parseBusinessDate(memberSince.toISOString().slice(0, 10)),
  }));
}

export async function currentGroupOrganizations(
  tx: Prisma.TransactionClient,
  groupId: string,
  day: Date,
  tenants: readonly GroupOrganization[],
) {
  const members = [];
  for (const tenant of tenants) {
    const membership = await membershipOn(tx, tenant.id, day);
    if (membership?.group_id === groupId) members.push({ tenant, memberSince: membership.valid_from });
  }
  return members;
}

export async function readGroupAccounts(
  tx: Prisma.TransactionClient,
  members: readonly { tenant: GroupOrganization; memberSince: Date }[],
): Promise<GroupAccount[]> {
  const accounts: GroupAccount[] = [];
  for (const { tenant, memberSince } of members) {
    accounts.push(...await accountsInOrganization(tx, tenant, memberSince));
  }
  return accounts;
}
