import type { Prisma } from "@prisma/client";

import {
  assertRowsBelongToIdentity,
  assertRowsBelongToTenant,
  withTargetIdentityRlsContext,
} from "../../../database/rls.js";
import type { AuthenticatedActor } from "../../auth/types/auth.types.js";
import { groupOfTenantOn, todayBusinessDate, type MemberRow } from "../../subscription-billing/economic-groups/membership.rules.js";
import { isSamePerson } from "../access-scope/user-access-scope.js";
import { isPlatformRole } from "../permissions/catalog.js";
import type { AuthenticatedActor as RbacActor } from "../types/core-saas.types.js";
import { targetNotManageableError } from "./tenant-admin-guard.js";

export type UserWriteActor = RbacActor & {
  readonly authenticatedActor?: AuthenticatedActor;
};

type GroupManagerWriter = {
  readonly tenantId: string;
  readonly actor?: AuthenticatedActor;
  readonly actorUserId?: string;
  readonly actorRoles?: readonly string[];
  readonly targetUserId: string;
};

export async function assertNotLiveGroupManager(
  tx: Prisma.TransactionClient,
  writer: GroupManagerWriter,
): Promise<void> {
  const { actor, actorUserId, tenantId, targetUserId } = writer;
  if (actor === undefined && actorUserId === undefined) return;
  if (
    actor?.authType !== "jwt" ||
    actor.tenantId !== tenantId ||
    (actorUserId !== undefined && !isSamePerson(actor.userId, actorUserId))
  ) {
    throw targetNotManageableError();
  }
  if (isSamePerson(actor.userId, targetUserId) || (writer.actorRoles ?? actor.roles).some(isPlatformRole)) return;

  const members = await tx.$queryRaw<Array<MemberRow & { deleted: boolean }>>`
    SELECT m.tenant_id::text AS "tenantId", m.group_id::text AS "groupId",
           m.valid_from::text AS "validFrom", m.valid_to::text AS "validTo",
           g.deleted_at IS NOT NULL AS deleted
    FROM economic_group_members m
    JOIN economic_groups g ON g.id = m.group_id
    WHERE m.tenant_id = ${tenantId}::uuid
  `;
  assertRowsBelongToTenant(members, tenantId, "economic_group_members");
  const groupId = groupOfTenantOn(members, tenantId, todayBusinessDate(new Date()));
  if (groupId === null || !members.some((member) => member.groupId === groupId && !member.deleted)) return;

  const marked = await withTargetIdentityRlsContext(tx, actor, targetUserId, async (identityId) => {
    if (identityId === null) return false;

    const marks = await tx.$queryRaw<Array<{ identityId: string }>>`
      SELECT gm.identity_id::text AS "identityId"
      FROM economic_group_managers gm
      WHERE gm.identity_id = ${identityId}::uuid
        AND gm.group_id = ${groupId}::uuid
        AND gm.revoked_at IS NULL
    `;
    assertRowsBelongToIdentity(marks, identityId, "economic_group_managers");
    return marks.length > 0;
  });

  if (marked) throw targetNotManageableError();
}
