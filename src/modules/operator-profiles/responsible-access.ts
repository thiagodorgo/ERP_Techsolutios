import { env } from "../../config/env.js";
import { canManageUserTarget, canReadUserTarget, isSamePerson } from "../core-saas/access-scope/user-access-scope.js";
import { resolveUsersReach } from "../core-saas/access-scope/user-target-reach.js";
import { getMemoryOperatorProfileRepositoryForTests } from "./operator-profile.service.js";

async function responsibleOwners(tenantId: string, ids: readonly string[]) {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return getMemoryOperatorProfileRepositoryForTests().findByIds(tenantId, ids);
  }
  const { createPrismaOperatorProfileRepository } = await import("./operator-profile-prisma.repository.js");
  return (await createPrismaOperatorProfileRepository()).findByIds(tenantId, ids);
}

export type ResponsibleReferences = {
  readonly responsibleOwners?: (tenantId: string, ids: readonly string[]) => Promise<readonly { id: string; userId: string }[]>;
  readonly reachUsers?: typeof resolveUsersReach;
};

export async function responsibleAccess(
  actor: { tenantId: string; userId: string },
  references: ResponsibleReferences,
  next: string | null,
  current?: string,
): Promise<"ausente" | "visivel" | "gerenciavel"> {
  const ids = [next, current].filter((id): id is string => id != null);
  const profiles = await (references.responsibleOwners ?? responsibleOwners)(actor.tenantId, ids);
  const reach = await (references.reachUsers ?? resolveUsersReach)({
    tenantId: actor.tenantId,
    actorUserId: actor.userId,
    userIds: profiles.map(profile => profile.userId),
  });
  let manageable = true;
  for (const id of ids) {
    const profile = profiles.find(profile => profile.id === id);
    if (!profile) return "ausente";
    const target = reach.scopeOf(profile.userId);
    const same = isSamePerson(actor.userId, profile.userId);
    if (!canReadUserTarget(reach.actorScope, target, same)) return "ausente";
    if (!canManageUserTarget(reach.actorScope, target, same)) manageable = false;
  }
  return manageable ? "gerenciavel" : "visivel";
}
