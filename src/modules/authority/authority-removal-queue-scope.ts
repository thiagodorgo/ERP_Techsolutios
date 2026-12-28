import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type { AuthenticatedActor } from "../auth/types/auth.types.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import type { RemovalClaimDriver } from "./authority-removal-queue.types.js";
import {
  resolveActorAccessScope,
  type UserAccessScopeReader,
} from "../core-saas/access-scope/user-access-scope.js";
import { fiscalMembershipDay } from "../fiscal/fiscal-prisma.repository.js";
import type { GroupManagerMarksReader } from "../group-panel/group-panel.types.js";

export type RemovalQueueActor = AuthenticatedActor;

export type RemovalQueueYardScope =
  | { readonly kind: "organization"; readonly source: "user_scope" }
  | { readonly kind: "all_yards"; readonly source: "group_manager" }
  | {
      readonly kind: "yards";
      readonly yardIds: readonly string[];
      readonly source: "user_scope";
    };

export type RemovalQueueGroupMembershipInput = {
  readonly tenantId: string;
  readonly groupIds: readonly string[];
  readonly day: Date;
};

export interface RemovalQueueGroupMembershipReader {
  findActiveForTenant(
    input: RemovalQueueGroupMembershipInput,
  ): Promise<{ readonly id: string } | null>;
}

export type RemovalQueueScopeDeps = {
  readonly scopes: UserAccessScopeReader;
  readonly marks: GroupManagerMarksReader;
  readonly memberships: RemovalQueueGroupMembershipReader;
  readonly clock: () => Date;
};

export class RemovalQueueScopeUnavailableError extends Error {
  readonly status = 503;
  readonly reason = "queue_scope_unavailable";

  constructor() {
    super("queue_scope_unavailable");
    this.name = "RemovalQueueScopeUnavailableError";
  }
}

export class PrismaRemovalQueueGroupMembershipReader
  implements RemovalQueueGroupMembershipReader
{
  constructor(private readonly prisma: PrismaClient) {}

  findActiveForTenant(
    input: RemovalQueueGroupMembershipInput,
  ): Promise<{ readonly id: string } | null> {
    return withTenantRls(this.prisma, input.tenantId, async (tx) => {
      return tx.economicGroupMember.findFirst({
        where: {
          tenant_id: input.tenantId,
          group_id: { in: [...input.groupIds] },
          valid_from: { lte: input.day },
          OR: [{ valid_to: null }, { valid_to: { gt: input.day } }],
        },
        select: { id: true },
      });
    });
  }
}

function userScopeYards(yardIds: ReadonlySet<string>): RemovalQueueYardScope {
  return { kind: "yards", yardIds: [...yardIds], source: "user_scope" };
}

export async function resolveRemovalQueueYardScope(
  deps: RemovalQueueScopeDeps,
  actor: RemovalQueueActor,
): Promise<RemovalQueueYardScope> {
  try {
    const scope = await resolveActorAccessScope(deps.scopes, actor);
    if (scope.organizationWide) return { kind: "organization", source: "user_scope" };

    const marks = await deps.marks.listMarksForActor(actor);
    const liveGroupIds = marks.filter((mark) => mark.revokedAt === null).map((mark) => mark.groupId);
    if (liveGroupIds.length === 0) return userScopeYards(scope.yardIds);

    const membership = await deps.memberships.findActiveForTenant({
      tenantId: actor.tenantId,
      groupIds: liveGroupIds,
      day: fiscalMembershipDay(deps.clock()),
    });
    if (membership !== null) return { kind: "all_yards", source: "group_manager" };

    return userScopeYards(scope.yardIds);
  } catch (error) {
    if (error instanceof RemovalQueueScopeUnavailableError) throw error;
    throw new RemovalQueueScopeUnavailableError();
  }
}

// Intersect the supplier's active branch/yard grants with the driver's own
// branch/yard and the actor's effective reach. All reads use the caller's tx.
export async function readRemovalClaimDriverInTx(
  tx: Prisma.TransactionClient,
  actor: Pick<RemovalQueueActor, "tenantId" | "userId">,
): Promise<RemovalClaimDriver | undefined> {
  const tenant = { tenant_id: actor.tenantId };
  const drivers = await tx.towDriver.findMany({
    where: { ...tenant, user_id: actor.userId, is_active: true },
    take: 2,
    select: {
      id: true, full_name: true, branch_id: true, yard_id: true, supplier_id: true,
      supplier: {
        select: {
          is_active: true,
          access_scopes: {
            where: { ...tenant, is_active: true, scope_type: { in: ["BRANCH", "YARD"] } },
            select: { scope_type: true, branch_id: true, yard_id: true },
          },
        },
      },
      usual_vehicle: { select: { supplier_id: true, is_active: true, plate: true } },
    },
  });
  if (drivers.length !== 1) return undefined;
  const [driver] = drivers;
  const grants = driver.supplier?.is_active ? driver.supplier.access_scopes : [];
  const result = {
    id: driver.id,
    name: driver.full_name,
    vehiclePlate: driver.usual_vehicle?.is_active && driver.usual_vehicle.supplier_id === driver.supplier_id
      ? driver.usual_vehicle.plate : null,
  };
  if (grants.length === 0) return { ...result, yardIds: [] };

  const reach = await readEffectiveReachInTx(tx, actor);
  const yards = await tx.yard.findMany({
    where: {
      ...tenant,
      active: true,
      id: driver.yard_id ?? undefined,
      branch_id: driver.branch_id ?? undefined,
      AND: [
        {
          OR: grants.flatMap<Prisma.YardWhereInput>((grant) => {
            if (grant.scope_type === "BRANCH" && grant.branch_id) return [{ branch_id: grant.branch_id }];
            if (grant.scope_type === "YARD" && grant.yard_id) return [{ id: grant.yard_id }];
            return [];
          }),
        },
        ...(reach.organizationWide ? [] : [{
          OR: [{ id: { in: [...reach.yardIds] } }, { branch_id: { in: [...reach.branchIds] } }],
        }]),
      ],
    },
    select: { id: true },
  });
  return { ...result, yardIds: yards.map(({ id }) => id) };
}
