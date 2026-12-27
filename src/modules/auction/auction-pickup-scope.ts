import { Prisma } from "@prisma/client";

import { canAccessScopedResource, type EffectiveUserAccessScope, type ScopedResource } from "../core-saas/access-scope/user-access-scope.js";

export const PICKUP_SCOPE_DIMENSIONS = [
  { resource: "yardId", grants: "yardIds", column: Prisma.sql`p.yard_id` },
  { resource: "branchId", grants: "branchIds", column: Prisma.sql`y.branch_id` },
  { resource: "authorityId", grants: "authorityIds", column: Prisma.sql`p.profile_id` },
] as const;

export type PickupProcessScope = {
  readonly yardId?: string | null;
  readonly yardBranchId?: string | null;
  readonly profileId: string;
};

export function pickupScopeResource(process: PickupProcessScope): ScopedResource {
  return { yardId: process.yardId, branchId: process.yardBranchId, authorityId: process.profileId };
}

function hasPickupDimensions(scope: EffectiveUserAccessScope): boolean {
  return PICKUP_SCOPE_DIMENSIONS.some(({ grants }) => scope[grants].size > 0);
}

export function canReadPickupProcess(scope: EffectiveUserAccessScope, process: PickupProcessScope): boolean {
  if (scope.organizationWide) return true;
  if (!hasPickupDimensions(scope)) return false;
  return canAccessScopedResource(scope, pickupScopeResource(process));
}

export function pickupScopeSql(scope: EffectiveUserAccessScope): Prisma.Sql {
  if (scope.organizationWide) return Prisma.sql`TRUE`;
  const emptyScopePredicate = Prisma.sql`FALSE`;
  if (!hasPickupDimensions(scope)) return emptyScopePredicate;

  const granted = PICKUP_SCOPE_DIMENSIONS.filter(({ grants }) => scope[grants].size > 0);
  return Prisma.sql`(${Prisma.join(granted.map(({ column, grants }) =>
    Prisma.sql`${column} = ANY(${[...scope[grants]]}::uuid[])`), " OR ")})`;
}
