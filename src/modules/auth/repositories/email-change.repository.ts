// Persistência de pedidos de troca de e-mail; todas as operações são limitadas à organização.
import type { Prisma, PrismaClient } from "@prisma/client";
import { assertWriterSeesTarget, readWriterAndTargetReach, writerManagesTarget } from "../../core-saas/access-scope/effective-reach.js";
import { assertTargetBelowActor, permissionKeysByRole, targetNotManageableError } from "../../core-saas/services/tenant-admin-guard.js";
import { CoreSaasError } from "../../core-saas/types/core-saas.types.js";
import { withTenantRls } from "../../../database/rls.js";
import { acquireNamedLockExclusive } from "../../../database/financial-period-lock.js";
import { lockPasswordFamily } from "../services/password-family.js";
import type { RecoveryPair } from "../services/account-security.service.js";
import { revokeOpenLoginChallengesForPairs } from "./mfa-login-challenge-revocation.js";
import { lockOpenLinks, readFamilyPairs, revokeOpenLinks } from "./open-link-revocation.js";
import type { EmailChangeRepository } from "../services/email-change.service.js";

type AuthorizeTarget = (tx: Prisma.TransactionClient, tenantId: string, userId: string, actorUserId: string) => Promise<void>;

// A trava única da troca de e-mail (pedido, cancelamento e confirmação tomam a MESMA chave por par
// organização:pessoa). A emissão de `pg_advisory` mora SÓ em financial-period-lock.ts (o guard de varredura
// reprova emissão em qualquer outro arquivo de src/**); a chave continua no formato do bloco.
const emailChangeLockKey = (tenantId: string, userId: string): string => `${tenantId.toLowerCase()}:${userId.toLowerCase()}:email-change`;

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
        // O estado do ator já foi lido e travado por `authorizeTarget` na mesma transação; o resolvedor
        // recebe essa leitura (fail-closed dele para inativo/senha provisória segue valendo).
        findStatusForTenant: async () => ({ status: input.actor.status, mustChangePassword: input.actor.mustChangePassword }),
      },
      new UserPermissionGrantRepository(tx),
    );
    const effective = await service.resolveForActor({ tenantId: input.tenantId, userId: input.actorUserId });
    if (!effective.permissions.includes("users.manage")) throw targetNotManageableError();
  },
};

// G1+G2 (voto jtrocaemail-2612) — trocar o e-mail de alguém equivale a poder redefinir a senha dela: o pedido,
// o cancelamento e a confirmação passam pelo MESMO portão único da redefinição de senha pelo administrador
// (`IdentityLinkService.assertActorMayResetTargetPassword`: família em todos os pátios/organizações dentro do
// alcance de quem pede, papel de plataforma do alvo, régua de hierarquia e catraca do gestor do grupo), com os
// MESMOS códigos dela. O erro em forma de identity-link é convertido para CoreSaasError (a forma que as rotas
// da troca entendem; na confirmação, qualquer CoreSaasError vira "link inválido" e nada muda).
export const resetAuthoritySource = {
  async assertMayResetTargetPassword(
    tx: Prisma.TransactionClient,
    input: { tenantId: string; actorUserId: string; actorRoles: readonly string[]; target: { id: string; status: string; roleKeys: readonly string[] } },
  ): Promise<void> {
    const { getIdentityLinkService, ADMIN_RESET_BUDGET } = await import("../services/identity-link.service.js");
    try {
      const service = await getIdentityLinkService();
      await service.assertActorMayResetTargetPassword(
        tx,
        { tenantId: input.tenantId, userId: input.actorUserId, roles: input.actorRoles },
        input.target,
        Date.now() + ADMIN_RESET_BUDGET.timeout,
      );
    } catch (error) {
      if (typeof error === "object" && error !== null && "statusCode" in error && "reason" in error) {
        const shaped = error as { statusCode: unknown; code: unknown; reason: unknown; message: unknown };
        if (typeof shaped.statusCode === "number" && typeof shaped.code === "string" && typeof shaped.reason === "string" && typeof shaped.message === "string") {
          throw new CoreSaasError(shaped.statusCode, shaped.code, shaped.reason, shaped.message);
        }
      }
      throw error;
    }
  },
};

const authorizeTarget: AuthorizeTarget = async (tx, tenantId, userId, actorUserId) => {
  if (userId.toLowerCase() === actorUserId.toLowerCase()) throw new CoreSaasError(403, "FORBIDDEN", "self_change_forbidden", "A pessoa não pode alterar o próprio e-mail.");
  const org = await tx.$queryRaw<Array<{ status: string }>>`SELECT status FROM tenants WHERE id = ${tenantId}::uuid FOR NO KEY UPDATE`;
  await tx.$queryRaw`SELECT id FROM users WHERE tenant_id = ${tenantId}::uuid AND id = ${userId}::uuid FOR NO KEY UPDATE`;
  // G3 — organização ativa: quem não poderia redefinir senhas nesta organização também não troca e-mail nela.
  if (org[0] && org[0].status !== "active") throw targetNotManageableError();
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
  assertTargetBelowActor({
    actorRoles: actor.role_assignments.map(({ role }) => role.key), isSelf: false,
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
  // G1+G2 — o portão único da redefinição de senha: a família inteira (outros pátios/organizações) tem de
  // estar ao alcance de quem pede e o alvo não pode ter papel de plataforma. Vale no pedido E na confirmação
  // (a família pode crescer entre um e outro); os códigos são os da redefinição (403/409).
  await resetAuthoritySource.assertMayResetTargetPassword(tx, {
    tenantId,
    actorUserId,
    actorRoles: actor.role_assignments.map(({ role }) => role.key),
    target: { id: userId, status: target.status, roleKeys: target.role_assignments.map(({ role }) => role.key) },
  });
};
// A confirmação da troca REUTILIZA as travas e a revogação da conclusão de convite/recuperação — as MESMAS
// funções (open-link-revocation.js e mfa-login-challenge-revocation.js), nenhuma consulta nova —, na MESMA ordem
// de `lockPersonPasswordFlow`: trava da família de senha, família lida, travas dos links abertos. Com isso a
// corrida inversa fica serializada: aceitar convite ou concluir recuperação AO MESMO TEMPO que a confirmação ou
// acha os links abertos (e termina antes, legitimamente) ou os acha revogados por ela (e não grava senha nenhuma).
// O guard é injetável para os testes sem banco medirem a ordem; o padrão é o reuso real.
export type EmailChangeLinkGuard = {
  lockFamilyAndOpenLinks(tx: Prisma.TransactionClient, own: RecoveryPair): Promise<readonly RecoveryPair[]>;
  revokeFamilyLinks(tx: Prisma.TransactionClient, own: RecoveryPair, family: readonly RecoveryPair[], now: Date): Promise<void>;
};

export const defaultEmailChangeLinkGuard: EmailChangeLinkGuard = {
  async lockFamilyAndOpenLinks(tx, own) {
    await lockPasswordFamily(tx, own.tenantId, own.userId);
    const family = await readFamilyPairs(tx, own);
    await lockOpenLinks(tx, family, ["invitation", "recovery"]);
    return family;
  },
  async revokeFamilyLinks(tx, own, family, now) {
    await revokeOpenLoginChallengesForPairs(tx, family, now);
    await revokeOpenLinks(tx, own, family, ["invitation", "recovery"]);
  },
};

export class PrismaEmailChangeRepository implements EmailChangeRepository {
  constructor(
    private readonly client: PrismaClient,
    private readonly authorize: AuthorizeTarget = authorizeTarget,
    private readonly links: EmailChangeLinkGuard = defaultEmailChangeLinkGuard,
  ) {}

  async replace(input: Parameters<EmailChangeRepository["replace"]>[0]): Promise<{ previousEmail: string; changeId: string }> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      await acquireNamedLockExclusive(tx, emailChangeLockKey(input.tenantId, input.userId));
      await this.authorize(tx, input.tenantId, input.userId, input.actorUserId);
      const existing = await tx.user.findFirst({ where: { tenant_id: input.tenantId, email: input.newEmail }, select: { id: true } });
      if (existing) throw new CoreSaasError(409, "CONFLICT", "email_already_used", "email_already_used");
      const target = await tx.user.findFirst({ where: { tenant_id: input.tenantId, id: input.userId }, select: { email: true } });
      if (!target) throw new Error("email_change_user_not_found");
      await tx.$executeRaw`UPDATE user_email_changes SET revoked_at = now() WHERE tenant_id = ${input.tenantId}::uuid AND user_id = ${input.userId}::uuid AND used_at IS NULL AND revoked_at IS NULL`;
      const created = await tx.$queryRaw<Array<{ id: string }>>`INSERT INTO user_email_changes (tenant_id, user_id, requested_by, new_email, token_hash, expires_at, previous_email) VALUES (${input.tenantId}::uuid, ${input.userId}::uuid, ${input.actorUserId}::uuid, ${input.newEmail}, ${input.tokenHash}, ${input.expiresAt}, ${target.email}) RETURNING id`;
      // Auditoria do pedido: quem pediu e para quem (id), SEM o e-mail (novo ou anterior) e sem token/hash.
      await tx.auditLog.create({ data: { tenant_id: input.tenantId, actor_user_id: input.actorUserId, action: "auth.email_change.requested", entity: "user", entity_id: input.userId, metadata: { expiresAt: input.expiresAt.toISOString() } } });
      return { previousEmail: target.email, changeId: created[0]?.id ?? "" };
    });
  }

  async cancel(tenantId: string, userId: string, actorUserId: string): Promise<void> {
    await withTenantRls(this.client, tenantId, async (tx) => {
      await acquireNamedLockExclusive(tx, emailChangeLockKey(tenantId, userId));
      await this.authorize(tx, tenantId, userId, actorUserId);
      await tx.$executeRaw`UPDATE user_email_changes SET revoked_at = now(), cancelled_by = ${actorUserId}::uuid WHERE tenant_id = ${tenantId}::uuid AND user_id = ${userId}::uuid AND used_at IS NULL AND revoked_at IS NULL`;
      // Auditoria do cancelamento: quem cancelou e o pedido (pela pessoa), sem e-mail nem token.
      await tx.auditLog.create({ data: { tenant_id: tenantId, actor_user_id: actorUserId, action: "auth.email_change.cancelled", entity: "user", entity_id: userId } });
    });
  }

  async confirm(input: Parameters<EmailChangeRepository["confirm"]>[0]): Promise<boolean> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      const seed = await tx.$queryRaw<Array<{ user_id: string; requested_by: string }>>`SELECT user_id, requested_by FROM user_email_changes WHERE tenant_id = ${input.tenantId}::uuid AND token_hash = ${input.tokenHash} AND used_at IS NULL AND revoked_at IS NULL`;
      if (!seed[0]) return false;
      // A MESMA trava por (organização, pessoa) do pedido e do cancelamento, ANTES de consumir o pedido (a
      // emissão de pg_advisory mora só em financial-period-lock.ts). Ler a semente antes de travar é seguro:
      // o consumo é decidido pelo predicado atômico do UPDATE abaixo, que relê used_at/revoked_at.
      await acquireNamedLockExclusive(tx, emailChangeLockKey(input.tenantId, seed[0].user_id));
      const own: RecoveryPair = { tenantId: input.tenantId, userId: seed[0].user_id };
      // As MESMAS travas da conclusão de convite/recuperação, na MESMA ordem, ANTES de consumir o pedido.
      const family = await this.links.lockFamilyAndOpenLinks(tx, own);
      // A confirmação confere DE NOVO se quem pediu ainda pode administrar aquela pessoa; se não pode, o pedido
      // não vale e nada muda — nada foi escrito até aqui, e a recusa de autorização devolve "link inválido".
      try {
        await this.authorize(tx, input.tenantId, own.userId, seed[0].requested_by);
      } catch (error) {
        if (error instanceof CoreSaasError) return false;
        throw error;
      }
      const rows = await tx.$queryRaw<Array<{ user_id: string; new_email: string; requested_by: string }>>`UPDATE user_email_changes SET used_at = ${input.now} WHERE tenant_id = ${input.tenantId}::uuid AND token_hash = ${input.tokenHash} AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ${input.now} AND EXISTS (SELECT 1 FROM users account JOIN tenants organization ON organization.id = account.tenant_id WHERE account.id = user_email_changes.user_id AND account.tenant_id = user_email_changes.tenant_id AND account.status = 'active' AND organization.status = 'active') RETURNING user_id, new_email, requested_by`;
      const row = rows[0];
      if (!row) return false;
      try {
        const updated = await tx.user.updateMany({ where: { tenant_id: input.tenantId, id: row.user_id }, data: { email: row.new_email } });
        if (updated.count !== 1) throw new Error("email_change_user_not_found");
        await tx.localAuthCredential.updateMany({ where: { tenant_id: input.tenantId, user_id: row.user_id }, data: { email: row.new_email } });
      } catch (error) {
        if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
          throw new CoreSaasError(409, "CONFLICT", "email_already_used", "email_already_used");
        }
        throw error;
      }
      // Na mesma transação: desafios de segundo fator abertos e links abertos (convites e recuperações) da
      // FAMÍLIA inteira caem; depois as sessões (a ordem de `applyPersonPassword`: 2º fator antes de sessão).
      await this.links.revokeFamilyLinks(tx, own, family, input.now);
      await tx.authSession.updateMany({ where: { tenant_id: input.tenantId, user_id: row.user_id, revoked_at: null }, data: { revoked_at: input.now } });
      // Auditoria diz QUEM PEDIU a troca; sem e-mail (inteiro ou parcial) e sem token.
      await tx.auditLog.create({ data: { tenant_id: input.tenantId, actor_user_id: row.requested_by, action: "auth.email_change.confirmed", entity: "user", entity_id: row.user_id } });
      return true;
    });
  }
}
