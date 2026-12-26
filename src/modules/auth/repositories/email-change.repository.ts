// Persistência de pedidos de troca de e-mail; todas as operações são limitadas à organização.
import type { Prisma, PrismaClient } from "@prisma/client";
import { assertWriterSeesTarget, readWriterAndTargetReach, writerManagesTarget } from "../../core-saas/access-scope/effective-reach.js";
import { assertTargetBelowActor, permissionKeysByRole, targetNotManageableError } from "../../core-saas/services/tenant-admin-guard.js";
import { CoreSaasError } from "../../core-saas/types/core-saas.types.js";
import { withTenantRls } from "../../../database/rls.js";
import { lockPasswordFamily } from "../services/password-family.js";
import type { RecoveryPair } from "../services/account-security.service.js";
import { revokeOpenLoginChallengesForPairs } from "./mfa-login-challenge-revocation.js";
import { lockOpenLinks, readFamilyPairs, revokeOpenLinks } from "./open-link-revocation.js";
import type { EmailChangeRepository } from "../services/email-change.service.js";

type AuthorizeTarget = (tx: Prisma.TransactionClient, tenantId: string, userId: string, actorUserId: string) => Promise<void>;

const authorizeTarget: AuthorizeTarget = async (tx, tenantId, userId, actorUserId) => {
  if (userId.toLowerCase() === actorUserId.toLowerCase()) throw new CoreSaasError(403, "FORBIDDEN", "self_change_forbidden", "A pessoa não pode alterar o próprio e-mail.");
  await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${tenantId}::uuid FOR NO KEY UPDATE`;
  await tx.$queryRaw`SELECT id FROM users WHERE tenant_id = ${tenantId}::uuid AND id = ${userId}::uuid FOR NO KEY UPDATE`;
  const target = await tx.user.findFirst({ where: { tenant_id: tenantId, id: userId }, select: {
    role_assignments: { select: { role: { select: { key: true, role_permissions: { select: { permission: { select: { key: true } } } } } } } },
    permission_grants: { where: { effect: "allow", revoked_at: null }, select: { permission: { select: { key: true } } } },
  } });
  if (!target) throw new CoreSaasError(404, "NOT_FOUND", "user_not_found", "User was not found for this organization.");
  const actor = await tx.user.findFirst({ where: { tenant_id: tenantId, id: actorUserId }, select: {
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
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${input.tenantId.toLowerCase() + ":" + input.userId.toLowerCase() + ":email-change"}, 0))`;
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
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId.toLowerCase() + ":" + userId.toLowerCase() + ":email-change"}, 0))`;
      await this.authorize(tx, tenantId, userId, actorUserId);
      await tx.$executeRaw`UPDATE user_email_changes SET revoked_at = now(), cancelled_by = ${actorUserId}::uuid WHERE tenant_id = ${tenantId}::uuid AND user_id = ${userId}::uuid AND used_at IS NULL AND revoked_at IS NULL`;
      // Auditoria do cancelamento: quem cancelou e o pedido (pela pessoa), sem e-mail nem token.
      await tx.auditLog.create({ data: { tenant_id: tenantId, actor_user_id: actorUserId, action: "auth.email_change.cancelled", entity: "user", entity_id: userId } });
    });
  }

  async confirm(input: Parameters<EmailChangeRepository["confirm"]>[0]): Promise<boolean> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(tenant_id::text || ':' || user_id::text || ':email-change', 0)) FROM user_email_changes WHERE tenant_id = ${input.tenantId}::uuid AND token_hash = ${input.tokenHash}`;
      const seed = await tx.$queryRaw<Array<{ user_id: string; requested_by: string }>>`SELECT user_id, requested_by FROM user_email_changes WHERE tenant_id = ${input.tenantId}::uuid AND token_hash = ${input.tokenHash} AND used_at IS NULL AND revoked_at IS NULL`;
      if (!seed[0]) return false;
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
