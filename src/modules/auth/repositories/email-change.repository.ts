// Persistência de pedidos de troca de e-mail; todas as operações são limitadas à organização.
import type { Prisma, PrismaClient } from "@prisma/client";
import { CoreSaasError } from "../../core-saas/types/core-saas.types.js";
import { withTenantRls } from "../../../database/rls.js";
import { acquireNamedLockExclusive } from "../../../database/financial-period-lock.js";
import { lockPasswordFamily } from "../services/password-family.js";
import type { RecoveryPair } from "../services/account-security.service.js";
import { revokeOpenLoginChallengesForPairs } from "./mfa-login-challenge-revocation.js";
import { lockOpenLinks, readFamilyPairs, revokeOpenLinks } from "./open-link-revocation.js";
import type { EmailChangeRepository } from "../services/email-change.service.js";
import { revalidateRequester, type RevalidatedRequester } from "./revalidated-requester.js";

export { requesterAuthoritySource, type ActorStateForAuthority } from "./revalidated-requester.js";

type AuthorizeTarget = (tx: Prisma.TransactionClient, tenantId: string, userId: string, actorUserId: string) => Promise<void>;

// A trava única da troca de e-mail (pedido, cancelamento e confirmação tomam a MESMA chave por par
// organização:pessoa). A emissão de `pg_advisory` mora SÓ em financial-period-lock.ts (o guard de varredura
// reprova emissão em qualquer outro arquivo de src/**); a chave continua no formato do bloco.
const emailChangeLockKey = (tenantId: string, userId: string): string => `${tenantId.toLowerCase()}:${userId.toLowerCase()}:email-change`;

// G1+G2 — o pedido, o cancelamento e a confirmação usam a mesma autorização da redefinição de senha pelo administrador
// (`IdentityLinkService.assertActorMayResetTargetPassword`: família em todos os pátios/organizações dentro do
// alcance de quem pede, papel de plataforma do alvo, régua de hierarquia e catraca do gestor do grupo), com os
// MESMOS códigos dela. O erro em forma de identity-link é convertido para CoreSaasError (a forma que as rotas
// da troca entendem; na confirmação, qualquer CoreSaasError vira "link inválido" e nada muda).
export const resetAuthoritySource = {
  async assertMayResetTargetPassword(
    tx: Prisma.TransactionClient,
    input: { requester: RevalidatedRequester; target: { id: string; status: string; roleKeys: readonly string[] } },
  ): Promise<void> {
    const { getIdentityLinkService, ADMIN_RESET_BUDGET } = await import("../services/identity-link.service.js");
    try {
      const service = await getIdentityLinkService();
      await service.assertActorMayResetTargetPassword(
        tx,
        input.requester,
        input.target,
        Date.now() + ADMIN_RESET_BUDGET.timeout,
      );
    } catch (error) {
      if (
        typeof error === "object" && error !== null &&
        "statusCode" in error && typeof error.statusCode === "number" &&
        "code" in error && typeof error.code === "string" &&
        "reason" in error && typeof error.reason === "string" &&
        "message" in error && typeof error.message === "string"
      ) {
        throw new CoreSaasError(error.statusCode, error.code, error.reason, error.message);
      }
      throw error;
    }
  },
};

const authorizeTarget: AuthorizeTarget = async (tx, tenantId, userId, actorUserId) => {
  const checked = await revalidateRequester(tx, tenantId, userId, actorUserId);
  // A família pode crescer entre o pedido e a confirmação. Revalidar o alcance em ambos preserva os códigos 403/409.
  await resetAuthoritySource.assertMayResetTargetPassword(tx, checked);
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
      // B-MFA-CONFIAR-30 — a família de senha vem antes da organização e da pessoa, como na confirmação: a autorização a
      // toma depois delas, e a entrada por navegador de confiança a toma primeiro.
      await lockPasswordFamily(tx, input.tenantId, input.userId);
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
      await lockPasswordFamily(tx, tenantId, userId);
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
