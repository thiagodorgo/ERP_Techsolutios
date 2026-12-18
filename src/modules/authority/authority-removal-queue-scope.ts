import type { PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import type { AuthenticatedActor } from "../auth/types/auth.types.js";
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
