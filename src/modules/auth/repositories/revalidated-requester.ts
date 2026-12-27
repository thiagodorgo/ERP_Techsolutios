import type { Prisma } from "@prisma/client";
import { assertWriterSeesTarget, readWriterAndTargetReach, writerManagesTarget } from "../../core-saas/access-scope/effective-reach.js";
import { assertTargetBelowActor, permissionKeysByRole, targetNotManageableError } from "../../core-saas/services/tenant-admin-guard.js";
import { CoreSaasError } from "../../core-saas/types/core-saas.types.js";

const revalidatedRequesterBrand: unique symbol = Symbol("RevalidatedRequester");

export type RevalidatedRequester = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly string[];
  readonly [revalidatedRequesterBrand]: true;
};

export type ActorStateForAuthority = { readonly status: string; readonly mustChangePassword: boolean };

// G3 (voto jtrocaemail-2612) — quem pediu tem de PODER redefinir a senha do alvo AGORA: ativo, com organização
// ativa e ainda com a permissão efetiva de administrar usuários. A permissão efetiva é o MESMO predicado da
// rota (PersistentAuthorizationService: papéis + concessões − negações, fail-closed para desativado e para
// senha provisória). Injetável para teste; o padrão importa preguiçosamente (o grafo das rotas anônimas,
// que carrega este repositório SEM banco, continua leve).
export const requesterAuthoritySource = {
  async assertMayAdministerUsers(
    tx: Prisma.TransactionClient,
    input: { tenantId: string; actorUserId: string; actor: ActorStateForAuthority },
  ): Promise<void> {
    const [{ PersistentAuthorizationService }, { UserRoleRepository }, { RoleRepository }, { UserPermissionGrantRepository }] = await Promise.all([
      import("../../core-saas/services/persistent-authorization.service.js"),
      import("../../core-saas/repositories/user-role.repository.js"),
      import("../../core-saas/repositories/role.repository.js"),
      import("../../core-saas/repositories/user-permission-grant.repository.js"),
    ]);
    const service = new PersistentAuthorizationService(
      new UserRoleRepository(tx),
      new RoleRepository(tx),
      {
        // O estado do solicitante já foi lido por `revalidateRequester` na mesma transação; o resolvedor
        // recebe essa leitura (fail-closed dele para inativo/senha provisória segue valendo).
        findStatusForTenant: async () => ({ status: input.actor.status, mustChangePassword: input.actor.mustChangePassword }),
      },
      new UserPermissionGrantRepository(tx),
    );
    const effective = await service.resolveForActor({ tenantId: input.tenantId, userId: input.actorUserId });
    if (!effective.permissions.includes("users.manage")) throw targetNotManageableError();
  },
};

// A troca já está sob o contexto da organização. O solicitante só vale nesta transação.
export async function revalidateRequester(
  tx: Prisma.TransactionClient,
  tenantId: string,
  userId: string,
  actorUserId: string,
) {
  if (userId.toLowerCase() === actorUserId.toLowerCase()) throw new CoreSaasError(403, "FORBIDDEN", "self_change_forbidden", "A pessoa não pode alterar o próprio e-mail.");
  const org = await tx.$queryRaw<Array<{ status: string }>>`SELECT status FROM tenants WHERE id = ${tenantId}::uuid FOR NO KEY UPDATE`;
  await tx.$queryRaw`SELECT id FROM users WHERE tenant_id = ${tenantId}::uuid AND id = ${userId}::uuid FOR NO KEY UPDATE`;
  // G3 — organização ativa: quem não poderia redefinir senhas nesta organização também não troca e-mail nela.
  if (org[0]?.status !== "active") throw targetNotManageableError();
  const target = await tx.user.findFirst({ where: { tenant_id: tenantId, id: userId }, select: {
    status: true,
    role_assignments: { select: { role: { select: { key: true, role_permissions: { select: { permission: { select: { key: true } } } } } } } },
    permission_grants: { where: { effect: "allow", revoked_at: null }, select: { permission: { select: { key: true } } } },
  } });
  if (!target) throw new CoreSaasError(404, "NOT_FOUND", "user_not_found", "User was not found for this organization.");
  const actor = await tx.user.findFirst({ where: { tenant_id: tenantId, id: actorUserId }, select: {
    status: true,
    local_auth_credentials: { select: { must_change_password: true } },
    role_assignments: { select: { role: { select: { key: true, role_permissions: { select: { permission: { select: { key: true } } } } } } } },
    permission_grants: { where: { effect: "deny", revoked_at: null }, select: { permission: { select: { key: true } } } },
  } });
  if (!actor) throw targetNotManageableError();
  const reach = await readWriterAndTargetReach(tx, { tenantId, actorUserId, targetUserId: userId });
  assertWriterSeesTarget(reach, userId);
  const withinReach = writerManagesTarget(reach);
  if (!withinReach) throw targetNotManageableError();
  const roles = actor.role_assignments.map(({ role }) => role.key);
  assertTargetBelowActor({
    actorRoles: roles, isSelf: false,
    currentRoles: target.role_assignments.map(({ role }) => role.key),
    heldPermissionKeys: [...target.role_assignments.flatMap(({ role }) => role.role_permissions.map(({ permission }) => permission.key)), ...target.permission_grants.map(({ permission }) => permission.key)],
    actorHeldPermissionKeys: permissionKeysByRole([actor]), targetWithinActorReach: withinReach,
    changesName: true, changesStatus: false, nextRoles: undefined,
  });
  // G3 — quem pede tem de estar ativo (o resolvedor é fail-closed) e ainda ter users.manage efetiva. Na
  // confirmação isto é decisivo: o link vale por até 24 h e quem pediu pode ter sido desativado ou perdido a
  // permissão nesse meio tempo; sem isso o link não vale e nada muda.
  await requesterAuthoritySource.assertMayAdministerUsers(tx, {
    tenantId,
    actorUserId,
    actor: { status: actor.status, mustChangePassword: actor.local_auth_credentials.some((credential) => credential.must_change_password) },
  });

  const requester: RevalidatedRequester = {
    tenantId,
    userId: actorUserId,
    roles,
    [revalidatedRequesterBrand]: true,
  };
  return {
    requester,
    target: { id: userId, status: target.status, roleKeys: target.role_assignments.map(({ role }) => role.key) },
  };
}
