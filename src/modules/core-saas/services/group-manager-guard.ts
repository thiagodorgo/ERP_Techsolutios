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

// B-USUARIO-CONVITE-EMAIL (d1) — a associação vigente da organização (o grupo econômico de hoje, com vínculo vivo no
// grupo não apagado): a MESMA leitura para a recusa do ato e para a leitura em lote da lista de usuários. Uma leitura
// por página, não uma por usuário.
async function liveGroupIdOf(tx: Prisma.TransactionClient, tenantId: string): Promise<string | null> {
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
  if (groupId === null || !members.some((member) => member.groupId === groupId && !member.deleted)) return null;
  return groupId;
}

// A marca de gestor do alvo, lida pelo braço de identidade da política sob o contexto temporário do ALVO
// (`withTargetIdentityRlsContext`): marca viva (`revoked_at IS NULL`) do grupo vigente.
async function holdsLiveManagerMark(
  tx: Prisma.TransactionClient,
  actor: AuthenticatedActor,
  targetUserId: string,
  groupId: string,
): Promise<boolean> {
  return withTargetIdentityRlsContext(tx, actor, targetUserId, async (identityId) => {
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
}

// A exceção individual depende da marca vigente, nunca do nome do perfil ou de um campo do pedido.
export async function isLiveGroupManager(tx: Prisma.TransactionClient, writer: UserWriteActor): Promise<boolean> {
  const actor = writer.authenticatedActor;
  if (actor?.authType !== "jwt" || actor.tenantId !== writer.tenantId || !isSamePerson(actor.userId, writer.userId)) return false;
  const groupId = await liveGroupIdOf(tx, writer.tenantId);
  return groupId !== null && await holdsLiveManagerMark(tx, actor, actor.userId, groupId);
}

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

  const groupId = await liveGroupIdOf(tx, tenantId);
  if (groupId === null) return;
  if (await holdsLiveManagerMark(tx, actor, targetUserId, groupId)) throw targetNotManageableError();
}

// B-USUARIO-CONVITE-EMAIL (d1, emenda do orquestrador 27/12 17:00) — leitura EM LOTE da MESMA regra de proteção acima:
// para uma lista de alvos da organização (a página da lista de usuários, no máximo), devolve os ids que
// `assertNotLiveGroupManager` recusaria com 403 `target_not_manageable` para este espectador. Reaproveita a associação
// vigente (UMA leitura) e o contexto de identidade por alvo (`withTargetIdentityRlsContext`, uma consulta por pessoa,
// limitada ao tamanho da página). A regra de recusa NÃO muda: esta função só LÊ e informa; a decisão de oferecer o ato
// é de quem monta a lista. Fluxo interno (sem ator) não protege ninguém; ator com identidade inconsistente protege
// TODOS os alvos (a recusa também recusaria todos); si mesmo e papel de plataforma nunca são protegidos.
export async function listProtectedGroupManagerIds(
  tx: Prisma.TransactionClient,
  viewer: UserWriteActor,
  targetUserIds: readonly string[],
): Promise<Set<string>> {
  const actor = viewer.authenticatedActor;
  const actorUserId = viewer.userId;
  const { tenantId } = viewer;
  if (actor === undefined && actorUserId === undefined) return new Set();
  if (
    actor?.authType !== "jwt" ||
    actor.tenantId !== tenantId ||
    (actorUserId !== undefined && !isSamePerson(actor.userId, actorUserId))
  ) {
    return new Set(targetUserIds);
  }
  if (viewer.roles.some(isPlatformRole)) return new Set();

  const groupId = await liveGroupIdOf(tx, tenantId);
  if (groupId === null) return new Set();
  const protectedIds = new Set<string>();
  for (const targetUserId of targetUserIds) {
    if (isSamePerson(actor.userId, targetUserId)) continue;
    if (await holdsLiveManagerMark(tx, actor, targetUserId, groupId)) protectedIds.add(targetUserId);
  }
  return protectedIds;
}
