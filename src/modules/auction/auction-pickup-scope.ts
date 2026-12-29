import { Prisma } from "@prisma/client";

import { canAccessScopedResource, type EffectiveUserAccessScope, type ScopedResource } from "../core-saas/access-scope/user-access-scope.js";
import type { AuctionPickupReportFilters } from "./auction-pickup-report.types.js";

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

export function pickupRequestedReachSql(tenantId: string, scope: EffectiveUserAccessScope, filters: AuctionPickupReportFilters): Prisma.Sql {
  const yardId = filters.yardId ?? null;
  const branchId = filters.branchId ?? null;
  const authorities = filters.source === "current" ? [...scope.authorityIds] : [];
  const authorityReach = authorities.length === 0 ? Prisma.sql`FALSE` : Prisma.sql`
    EXISTS (
      SELECT 1 FROM impound_processes p
      WHERE p.tenant_id = y.tenant_id AND p.yard_id = y.id AND p.profile_id = ANY(${authorities}::uuid[])
    )`;
  return Prisma.sql`
    WITH requested_yards AS (
      SELECT y.id, y.branch_id
      FROM yards y
      WHERE y.tenant_id = ${tenantId}::uuid
        AND (y.id = ${yardId}::uuid OR y.branch_id = ${branchId}::uuid)
        AND (
          ${scope.organizationWide}
          OR y.id = ANY(${[...scope.yardIds]}::uuid[])
          OR y.branch_id = ANY(${[...scope.branchIds]}::uuid[])
          OR ${authorityReach}
        )
    )
    SELECT (
      (${yardId}::uuid IS NULL OR EXISTS (SELECT 1 FROM requested_yards y WHERE y.id = ${yardId}::uuid))
      AND (${branchId}::uuid IS NULL OR EXISTS (
        SELECT 1 FROM branches b
        WHERE b.tenant_id = ${tenantId}::uuid AND b.id = ${branchId}::uuid
          AND (${scope.organizationWide} OR b.id = ANY(${[...scope.branchIds]}::uuid[]) OR EXISTS (
            SELECT 1 FROM requested_yards y WHERE y.branch_id = b.id
          ))
      ))
    ) AS allowed
  `;
}
