import { randomUUID } from "node:crypto";

import type { Prisma, PrismaClient } from "@prisma/client";

import { EnterpriseAuditLogService, type AuditLogWriter } from "../../core-saas/audit/audit-log.service.js";
import { readWriterAndTargetReach } from "../../core-saas/access-scope/effective-reach.js";
import { canManageUserTarget, canReadUserTarget, isSamePerson } from "../../core-saas/access-scope/user-access-scope.js";
import { isPlatformRole } from "../../core-saas/permissions/catalog.js";
import { resetActorRank, resetTargetRank } from "../../core-saas/permissions/role-hierarchy.js";
import { generateInitialPassword } from "../../authority/authority-password.js";
import {
  assertRowsBelongToIdentity,
  assertRowsBelongToTenant,
  setIdentityRlsContext,
  setTenantRlsContext,
  withTargetIdentityRlsContext,
  withTenantRls,
  withTenantRlsBudget,
  type TenantRlsBudget,
} from "../../../database/rls.js";
import { acquireNamedLockExclusive } from "../../../database/financial-period-lock.js";
import { revokeOpenLoginChallenges, revokeOpenLoginChallengesForPairs } from "../repositories/mfa-login-challenge-revocation.js";
import { lockPersonForAccessEnd, revokeTrustedBrowsers } from "../repositories/trusted-browser-revocation.js";
import { AuthSessionRepository } from "../repositories/auth-session.repository.js";
import { LocalAuthCredentialRepository } from "../repositories/local-auth-credential.repository.js";
import {
  IdentityLinkRepository,
  insertAuthIdentity,
} from "../repositories/identity-link.repository.js";
import { IdentityLinkEventRepository } from "../repositories/identity-link-event.repository.js";
import { normalizePairIdentity } from "./identity-resolver.js";
import { revokeIdentitySessionsForPairs } from "./identity-session-revocation.js";
import { lockPasswordFamily, readActorPasswordFamily, siblingAcceptsPassword } from "./password-family.js";
import { validateLocalPassword } from "./local-auth-credential.service.js";
import { isTemporaryPasswordExpired } from "../temporary-password.rules.js";
import {
  groupOfTenantOn,
  todayBusinessDate,
  type MemberRow,
} from "../../subscription-billing/economic-groups/membership.rules.js";
import { hashPassword, verifyPassword } from "./password.service.js";
import type { AuthenticatedActor, LocalAuthLoginInput, LocalAuthLoginResult } from "../types/auth.types.js";
import type { RevalidatedRequester } from "../repositories/revalidated-requester.js";

// A régua de hierarquia mora em `core-saas/permissions/role-hierarchy.ts` (B-GRAVE-HIERARQUIA-ACESSO B2): a
// atribuição de perfil usa a MESMA régua. Reexportada aqui para quem já importava deste serviço.
export {
  ACCESS_MANAGEMENT_PERMISSIONS,
  minActorRoleRank,
  resetTargetRank,
} from "../../core-saas/permissions/role-hierarchy.js";

// -----------------------------------------------------------------------------------------------
// B-O6R-01 (§5 do plano) — religação, listagem e desvínculo de vínculos de identidade.
//
// O INVARIANTE (§5.2, verdadeiro por construção): a religação transfere a titularidade de
// EXATAMENTE UMA conta — a que foi provada. O alcance do ator cresce só naquela organização, que
// a credencial já concedia via login direto. Os demais vínculos da origem não se movem, não se
// apagam e não se tornam alcançáveis.
//
// I3 — revogar revoga a RENOVAÇÃO: toda remoção de vínculo revoga, NA MESMA transação, todas as
// sessões ativas do par (tenant_id, user_id) do vínculo removido. A janela declarada: o access
// token em voo sobrevive até JWT_EXPIRES_IN (15m) — a revogação corta a renovação e as rotas de
// identidade, não a requisição de negócio em voo (API_CONTRACTS.md do DELETE).
//
// SEQUÊNCIA DO GUC (dba 1 — bloqueante, §5.4/§5.6): auth_sessions e auth_identity_links estão
// sob RLS de tenant; sob role real, GUC errado = zero linhas afetadas SEM ERRO. Por isso:
//   religação — GUC de tenant vai para a organização PROVADA antes do SELECT…FOR UPDATE;
//   desvínculo — GUC de tenant vai para a organização DO VÍNCULO antes do updateMany de sessões.
// Nenhum passo da religação usa GUC de identidade (§3.7); o desvínculo usa o setter apenas para
// ler os próprios vínculos pelo braço de identidade.
// -----------------------------------------------------------------------------------------------

type AuditLogRepositoryFactory = (tx: Prisma.TransactionClient) => AuditLogWriter;

type AuthenticateFn = (input: LocalAuthLoginInput) => Promise<LocalAuthLoginResult>;

export type IdentityLinkView = {
  readonly id: string;
  readonly tenant: {
    readonly id: string;
    readonly name: string;
    readonly status: string;
  };
  readonly attachedVia: string;
  readonly createdAt: Date;
};

export type RelinkResult =
  | { readonly status: "linked" }
  | { readonly status: "already_linked" };

export type UnlinkResult =
  | { readonly status: "removed"; readonly revokedSessions: number }
  | { readonly status: "already_standalone" };

export type PasswordChangeHookResult = {
  readonly unlinked: boolean;
  readonly revokedSessions: number;
};

export type IdentityLinkError = {
  readonly statusCode: number;
  readonly code: string;
  readonly reason: string;
  readonly message: string;
};

type LinkRow = {
  readonly id: string;
  readonly identity_id: string;
  readonly tenant_id: string;
  readonly user_id: string;
  readonly attached_via: string;
};

// B-USERS-ACESSO-SEG (S1, UEM-R2-01) — o resultado do reset por administrador. A provisória sai daqui
// UMA vez, para a resposta 200; nada a guarda depois.
export type AdminPasswordResetResult = {
  readonly userId: string;
  readonly temporaryPassword: string;
  readonly revokedSessions: number;
  // B-APP-ORG-2S (1.8.3 §2.3) — quantos pátios receberam a provisória (o do ator incluído). Só o número:
  // nenhum identificador de outro pátio sai (§2.8).
  readonly affectedPatios: number;
};


// B-GRAVE-M11-2FA-RESET — o resultado da redefinição do 2º fator por administrador. Nenhuma linha
// daqui carrega segredo: só o id do alvo e contagens.
export type AdminSecondFactorResetResult = {
  readonly userId: string;
  readonly revokedEnrollments: number;
  readonly revokedSessions: number;
  // Quantos pátios tiveram o 2º fator revogado (o do ator incluído). Só o número: nenhum
  // identificador de outro pátio sai (§2.8, paridade com a senha).
  readonly affectedPatios: number;
};
// B-APP-ORG-2S (1.8.3 §2.3, P1 (a) do dono) — um par que recebe a provisória da redefinição.
export type ResetPair = {
  readonly tenantId: string;
  readonly userId: string;
};

// B-SEG-RESET-GESTOR-GRUPO (§3.2 do plano; P-8 do dono, 12/12) — o alvo do reset é a identidade gestora do grupo
// VIGENTE da organização ativa, e o ator não tem papel de plataforma. Erro INTERNO: nunca atravessa a rota; os dois
// resets o convertem no `targetNotManageableError()` existente depois de gravar a auditoria de negação.
class GroupManagerResetForbiddenError extends Error {
  constructor() {
    super("group_manager_reset_forbidden");
    this.name = "GroupManagerResetForbiddenError";
  }
}

// O que a catraca do gestor conferiu: a identidade do par que ela resolveu (null = par ainda sem vínculo). Ausente
// (`undefined`) quando a catraca não chegou à identidade (ator de plataforma, pátio sem grupo vigente ou grupo
// removido). ERRATA SEG-a E1 — os dois resets comparam esta identidade com a da linha TRAVADA do par.
type GroupManagerCheck = { readonly checkedIdentityId: string | null };

// As duas ações da auditoria de negação (§3.3 do plano), uma por reset.
const GROUP_MANAGER_RESET_DENIED_ACTION = {
  password: "user.password_reset_denied",
  secondFactor: "user.second_factor_reset_denied",
} as const;

type GroupManagerResetDeniedAction =
  (typeof GROUP_MANAGER_RESET_DENIED_ACTION)[keyof typeof GROUP_MANAGER_RESET_DENIED_ACTION];

// ERRATA SEG-a E1 — corrida de religação: a catraca resolve a identidade ANTES das travas FOR UPDATE; se uma religação
// confirmou no meio e moveu o par para outra identidade, a decisão da catraca não vale mais → 503 fixo, nada muda.
function assertGroupManagerCheckHolds(check: GroupManagerCheck | undefined, lockedIdentityId: string): void {
  if (check !== undefined && check.checkedIdentityId !== lockedIdentityId) throw resetUnavailableError();
}

function sameResetPair(a: ResetPair, b: ResetPair): boolean {
  return a.tenantId === b.tenantId && a.userId === b.userId;
}

function byResetPair(a: ResetPair, b: ResetPair): number {
  return a.tenantId === b.tenantId ? 0 : a.tenantId < b.tenantId ? -1 : 1;
}

// Relógio do dia de negócio de São Paulo que decide o grupo vigente na redefinição (GR4 o fixa). Na
// integração com o S1, vira o `groupProbeClock` da volta (leitura declarada do dev, diário dev-s2p-cl).
export const resetGroupClock = {
  now: (): Date => new Date(),
};

type ResetLinkRow = {
  readonly tenantId: string;
  readonly userId: string;
  readonly attachedVia: string;
  readonly userActive: boolean;
};

// Orçamento da transação do reset (S1): espera por conexão, duração da transação e os timeouts LOCAIS
// de trava e de statement (src/database/rls.ts, withTenantRlsBudget). Estourar qualquer um vira 503
// `reset_unavailable` e nada muda. Injetável só para o teste forçar a expiração.
export const ADMIN_RESET_BUDGET: TenantRlsBudget = {
  maxWait: 5_000,
  timeout: 15_000,
  lockTimeoutMs: 2_000,
  statementTimeoutMs: 5_000,
};

export type IdentityLinkServiceOptions = {
  readonly resetBudget?: TenantRlsBudget;
};

export class IdentityLinkService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly authenticate: AuthenticateFn,
    private readonly createAuditLogRepository?: AuditLogRepositoryFactory,
    private readonly verifyPasswordFn: typeof verifyPassword = verifyPassword,
    private readonly options: IdentityLinkServiceOptions = {},
  ) {}

  private async assertUserTargetReachable(tx: Prisma.TransactionClient, actor: AuthenticatedActor | RevalidatedRequester, targetUserId: string, _operation: "reset-password" | "reset-second-factor"): Promise<void> {
    const reach = await readWriterAndTargetReach(tx, { tenantId: actor.tenantId, actorUserId: actor.userId, targetUserId });
    if (!reach || !canReadUserTarget(reach.writer, reach.target, reach.sameUser)) {
      throw identityLinkError(404, "NOT_FOUND", "user_not_found", "User not found.");
    }
    if (!canManageUserTarget(reach.writer, reach.target, reach.sameUser)) throw targetNotManageableError();
    // Redefinir credenciais dá acesso aos relatórios da equipe da pessoa. A regra geral de edição ignora equipes.
    if (!reach.writer.organizationWide) {
      for (const teamId of reach.target.teamIds) {
        if (!reach.writer.teamIds.has(teamId)) throw targetNotManageableError();
      }
    }
  }

  // GET /auth/identity-links — vínculos da própria identidade (transação nomeada do §3.7).
  // Resposta: id do vínculo + dados da organização + data — NUNCA identity_id (varredura por
  // valor no §7 prova).
  async listLinks(actor: AuthenticatedActor): Promise<IdentityLinkView[]> {
    return this.prisma.$transaction(async (tx) => {
      let identityId = await setIdentityRlsContext(tx, actor);

      if (!identityId) {
        await normalizePairIdentity(tx, actor.tenantId, actor.userId);
        identityId = await setIdentityRlsContext(tx, actor);
      }

      if (!identityId) {
        return [];
      }

      const links = await new IdentityLinkRepository(tx).listByIdentity(identityId);
      const views: IdentityLinkView[] = [];

      for (const link of links) {
        // `tenants` não tem RLS; o nome/status da organização é legível sem trocar o GUC.
        const tenant = await tx.tenant.findFirst({
          where: { id: link.tenant_id },
          select: { id: true, name: true, status: true },
        });

        if (!tenant) {
          continue;
        }

        views.push({
          id: link.id,
          tenant,
          attachedVia: link.attached_via,
          createdAt: link.created_at,
        });
      }

      return views;
    });
  }

  // POST /auth/identity-links — religação (§5.1/§5.6): credencial da organização B provada →
  // move EXATAMENTE o vínculo da organização provada para a identidade do ator.
  async relink(
    actor: AuthenticatedActor,
    input: {
      readonly tenantId: string;
      readonly email: string;
      readonly password: string;
      readonly requestId?: string;
      readonly ipAddress?: string;
      readonly userAgent?: string;
    },
  ): Promise<RelinkResult> {
    // 1. Prova da credencial — o MESMO serviço do login; conta como tentativa DIRECIONADA
    // (senha errada incrementa e pode trancar — 423).
    const login = await this.authenticate({
      tenant_id: input.tenantId,
      email: input.email,
      password: input.password,
      request_id: input.requestId,
      ip_address: input.ipAddress,
      user_agent: input.userAgent,
    });

    if (!login.ok) {
      if (login.reason === "locked") {
        throw identityLinkError(423, "LOCKED", "account_locked", "Account is locked.");
      }
      if (login.reason === "tenant_suspended") {
        throw identityLinkError(403, "FORBIDDEN", "tenant_suspended", "Organization is not active.");
      }

      throw identityLinkError(401, "UNAUTHORIZED", "invalid_credentials", "Invalid credentials.");
    }

    // 2. Pós-prova: organização suspensa = 403 (§5.8 — o login direto em org suspensa não muda
    // neste bloco; a RELIGAÇÃO recusa).
    const provedTenant = await this.prisma.tenant.findFirst({
      where: { id: input.tenantId },
      select: { id: true, status: true },
    });

    if (!provedTenant || provedTenant.status !== "active") {
      throw identityLinkError(403, "FORBIDDEN", "tenant_suspended", "Organization is not active.");
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        // 3. Identidade do ATOR pelo par do token (braço de tenant da org ativa; C8).
        await setTenantRlsContext(tx, actor.tenantId);
        const actorIdentityId = await normalizePairIdentity(tx, actor.tenantId, actor.userId);

        if (!actorIdentityId) {
          throw identityLinkError(403, "FORBIDDEN", "identity_unresolved", "Actor identity could not be resolved.");
        }

        // 3b. B-USERS-ACESSO-SEG (P-SEG-2, Emenda 1) — a sessão da senha provisória não liga conta. T2: a
        // trava FOR SHARE do vínculo do par do ATOR, que o reset por administrador trava com FOR UPDATE (T1);
        // T3: a marca é lida DEPOIS dela — a religação que chega depois de um reset vê a marca ligada.
        // B-APP-ORG-2S (1.8.3.17 §2.1, C5-02): desde a S2p qualquer pátio do grupo redefine, então a T2 pega TODOS os
        // vínculos da identidade do ator, em todos os pátios: a redefinição por outro par trava o dela com FOR UPDATE.
        await this.selectLinkOfPairForShare(tx, actor.tenantId, actor.userId);
        await this.lockOtherLinksOfIdentityForShare(tx, actor.tenantId, actorIdentityId);

        if (await this.mustChangePassword(tx, actor.tenantId, actor.userId)) {
          throw passwordChangeRequiredError();
        }

        // 4. GUC de tenant = organização PROVADA antes da trava (dba 1): o USING da política
        // precisa passar para a org B enquanto o contexto da requisição é a A.
        await setTenantRlsContext(tx, input.tenantId);

        let provedLink = await IdentityLinkService.selectLinkOfPairForUpdate(tx, input.tenantId, login.user.id);

        if (!provedLink) {
          // Par provado ainda sem vínculo (fora do backfill): normaliza o PAR PROVADO — a
          // credencial dele acabou de ser provada — e trava.
          await normalizePairIdentity(tx, input.tenantId, login.user.id);
          provedLink = await IdentityLinkService.selectLinkOfPairForUpdate(tx, input.tenantId, login.user.id);
        }

        if (!provedLink) {
          throw identityLinkError(403, "FORBIDDEN", "identity_unresolved", "Proved identity could not be resolved.");
        }

        // 4b. B-USERS-ACESSO-SEG (P-SEG-2) — a senha provisória não PROVA conta. Lido DEPOIS da trava do
        // vínculo provado (o reset por administrador trava o mesmo vínculo): quem chega depois vê a marca.
        if (await this.mustChangePassword(tx, input.tenantId, login.user.id)) {
          throw passwordChangeRequiredError();
        }

        // 5. Idempotência: mesma identidade → 200 already_linked, nada muda.
        if (provedLink.identity_id === actorIdentityId) {
          return { status: "already_linked" } satisfies RelinkResult;
        }

        // 6. Re-check do conflito DEPOIS da trava: o ator já tem vínculo naquela organização →
        // 409, nada muda.
        const conflicting = await new IdentityLinkRepository(tx).findByIdentityAndTenant(
          actorIdentityId,
          input.tenantId,
        );

        if (conflicting) {
          throw identityLinkError(
            409,
            "CONFLICT",
            "identity_link_conflict",
            "Actor already has a link in this organization.",
          );
        }

        // 7. Move EXATAMENTE o vínculo provado. A identidade de ORIGEM permanece viva com os
        // demais vínculos e NÃO é apagada quando fica vazia (id opaco, sem PII, referente da
        // trilha — C3; higiene = pendência). Sessões vivas do par movido NÃO são revogadas no
        // move (declarado, §5.3).
        const moved = await new IdentityLinkRepository(tx).moveToIdentity(
          provedLink.id,
          actorIdentityId,
          "religacao",
        );

        if (moved.count !== 1) {
          throw identityLinkError(409, "CONFLICT", "identity_link_conflict", "Link changed concurrently.");
        }

        // 8. Evento 'religacao' na trilha (from = origem, to = ator, com actor) — sem RETURNING.
        await new IdentityLinkEventRepository(tx).append({
          link_id: provedLink.id,
          from_identity_id: provedLink.identity_id,
          to_identity_id: actorIdentityId,
          event: "religacao",
          tenant_id: input.tenantId,
          user_id: login.user.id,
          actor_tenant_id: actor.tenantId,
          actor_user_id: actor.userId,
        });

        // 9. Auditoria NA ORIGEM (organização provada; GUC já está nela) — §12.9 ADOTADO:
        // actor_scope="linked_identity", actorId nulo (o ator não é usuário local) e ZERO
        // identificadores estrangeiros na metadata.
        await this.recordAudit(tx, {
          tenantId: input.tenantId,
          actorId: null,
          actorType: "user",
          action: "auth.identity_link.moved",
          resourceType: "auth_identity_link",
          resourceId: provedLink.id,
          outcome: "success",
          severity: "info",
          metadata: {
            actor_scope: "linked_identity",
            targetUserId: login.user.id,
          },
        });

        // 10. Auditoria local do ATOR (troca o GUC na mesma transação — §5.6).
        await setTenantRlsContext(tx, actor.tenantId);
        await this.recordAudit(tx, {
          tenantId: actor.tenantId,
          actorId: actor.userId,
          actorType: "user",
          action: "auth.identity_link.attached",
          resourceType: "auth_identity_link",
          resourceId: provedLink.id,
          outcome: "success",
          severity: "info",
          metadata: {
            actor_scope: "same_org",
          },
        });

        return { status: "linked" } satisfies RelinkResult;
      });
    } catch (error) {
      // Corrida 23505 no unique (identity_id, tenant_id) → 409 com mapeamento PRÓPRIO (§5.6):
      // duas religações concorrentes terminam {201, 409|200}, nunca 500.
      if (isUniqueViolation(error)) {
        throw identityLinkError(
          409,
          "CONFLICT",
          "identity_link_conflict",
          "Actor already has a link in this organization.",
        );
      }

      throw error;
    }
  }

  // DELETE /auth/identity-links/:id — desvínculo em autosserviço (§5.4).
  async unlink(
    actor: AuthenticatedActor,
    linkId: string,
    input: {
      readonly password: string;
      readonly reauthTenantId?: string;
    },
  ): Promise<UnlinkResult> {
    // 1. Leitura sob o braço de identidade: vínculo alheio/inexistente → 404.
    const preRead = await this.prisma.$transaction(async (tx) => {
      let identityId = await setIdentityRlsContext(tx, actor);

      if (!identityId) {
        await normalizePairIdentity(tx, actor.tenantId, actor.userId);
        identityId = await setIdentityRlsContext(tx, actor);
      }

      if (!identityId) {
        return null;
      }

      const rows = await tx.$queryRaw<LinkRow[]>`
        SELECT id, identity_id, tenant_id, user_id, attached_via
        FROM auth_identity_links
        WHERE id = ${linkId}::uuid AND identity_id = ${identityId}::uuid
      `;
      const link = rows[0];

      if (!link) {
        return null;
      }

      const links = await new IdentityLinkRepository(tx).listByIdentity(identityId);

      return { identityId, link, linkCount: links.length };
    });

    if (!preRead) {
      throw identityLinkError(404, "NOT_FOUND", "identity_link_not_found", "Identity link not found.");
    }

    // 2. Único vínculo → 200 already_standalone; sessões INTACTAS (o teste prova revoked_at nulo).
    if (preRead.linkCount === 1) {
      return { status: "already_standalone" };
    }

    // 3. Reautenticação por senha de QUALQUER organização da identidade que tenha credencial —
    // JAMAIS a da organização cujo vínculo está sendo removido (S7). Conta como tentativa
    // direcionada. FORA da transação de escrita: o incremento de falha precisa sobreviver ao
    // abort do fluxo.
    await this.reauthenticate(actor, preRead.identityId, preRead.link, input);

    // 4. Transação de escrita.
    return this.prisma.$transaction(async (tx) => {
      const identityId = await setIdentityRlsContext(tx, actor);

      if (!identityId || identityId !== preRead.identityId) {
        throw identityLinkError(404, "NOT_FOUND", "identity_link_not_found", "Identity link not found.");
      }

      // B-MFA-CONFIAR-30 — a pessoa do vínculo antes do vínculo (a ordem dos atos do gestor): quem estiver criando ou
      // usando a confiança dela termina primeiro. A linha é da organização do vínculo; o contexto do ator volta em seguida.
      await setTenantRlsContext(tx, preRead.link.tenant_id);
      await lockPersonForAccessEnd(tx, preRead.link.tenant_id, preRead.link.user_id);
      await setTenantRlsContext(tx, actor.tenantId);

      const rows = await tx.$queryRaw<LinkRow[]>`
        SELECT id, identity_id, tenant_id, user_id, attached_via
        FROM auth_identity_links
        WHERE id = ${linkId}::uuid AND identity_id = ${identityId}::uuid
        FOR UPDATE
      `;
      const link = rows[0];

      if (!link) {
        throw identityLinkError(404, "NOT_FOUND", "identity_link_not_found", "Identity link not found.");
      }

      const links = await new IdentityLinkRepository(tx).listByIdentity(identityId);

      if (links.length === 1) {
        return { status: "already_standalone" } satisfies UnlinkResult;
      }

      const result = await this.detachLink(tx, link, {
        actorTenantId: actor.tenantId,
        actorUserId: actor.userId,
        actorScope: link.tenant_id === actor.tenantId ? "same_org" : "linked_identity",
      });

      return { status: "removed", revokedSessions: result.revokedSessions } satisfies UnlinkResult;
    });
  }

  // A senha atual da PRÓPRIA pessoa, com o bloqueio por tentativas (a senha errada conta para toda a família). Serve à
  // troca de senha e, desde B-CONFIGURACOES-USUARIO (F2), à ativação do segundo fator.
  async verifyOwnPassword(actor: AuthenticatedActor, password: string): Promise<{ readonly email: string }> {
    return this.verifyPasswordForPair(actor.tenantId, actor.userId, password);
  }

  // B-SEG-2FA-PASSE (F1) — a MESMA prova da senha do PRÓPRIO usuário, mas para um par (organização, usuário)
  // sem sessão/ator: serve ao cadastro forçado do 2º fator vindo da troca de pátio (`origin=tenant_switch`), que
  // chega por uma rota PÚBLICA (só o passe) e precisa pedir a senha com o mesmo bloqueio de 5 erros, contando na
  // família. Reusa `chargeSharedPasswordFailure` (a senha errada soma em todos os pares ativos da família).
  async verifyPasswordForPair(
    tenantId: string,
    userId: string,
    password: string,
  ): Promise<{ readonly email: string }> {
    const proof = await this.prisma.$transaction(async (tx) => {
      await setTenantRlsContext(tx, tenantId);

      const user = await tx.user.findFirst({
        where: { id: userId, tenant_id: tenantId },
        select: { status: true },
      });

      if (!user || user.status !== "active") {
        return { kind: "inactive" as const };
      }

      // B-SEG-2FA-PASSE — trava da família ANTES de ler `locked_until`: a conferência e a contagem são um ato só.
      await lockPasswordFamily(tx, tenantId, userId);

      const credentials = new LocalAuthCredentialRepository(tx);
      const credential = await credentials.findByUserForTenant(userId, tenantId);

      if (!credential) {
        return { kind: "unavailable" as const };
      }

      if (credential.locked_until && credential.locked_until > new Date()) {
        return { kind: "locked" as const };
      }

      const matches = await this.verifyPasswordFn(password, credential.password_hash);

      if (!matches) {
        await this.chargeSharedPasswordFailure(tx, { tenantId, userId }, credential.id);

        return { kind: "invalid" as const };
      }

      if (isTemporaryPasswordExpired(credential)) return { kind: "expired" as const };

      return { kind: "ok" as const, email: credential.email };
    });

    if (proof.kind === "inactive") {
      throw identityLinkError(403, "FORBIDDEN", "user_inactive", "User is not active.");
    }

    if (proof.kind === "unavailable") {
      throw identityLinkError(403, "FORBIDDEN", "credential_unavailable", "No local credential for this account.");
    }

    if (proof.kind === "locked") {
      throw identityLinkError(423, "LOCKED", "account_locked", "Account is locked.");
    }

    if (proof.kind === "invalid") {
      throw identityLinkError(401, "UNAUTHORIZED", "invalid_credentials", "Invalid credentials.");
    }

    // B-APP-ORG-2S (1.8.3 §2.2) — a provisória vencida não troca: só uma nova redefinição devolve o acesso.
    if (proof.kind === "expired") {
      throw identityLinkError(
        409,
        "CONFLICT",
        "temporary_password_expired",
        "Sua senha provisória venceu. Peça uma nova ao seu pátio.",
      );
    }

    return { email: proof.email };
  }

  // POST /auth/password (B-USERS-ACESSO-SEG, S7 — ajuste 5 da crítica) — o PRÓPRIO usuário troca a
  // senha, e o gancho abaixo deixa de ser inerte para esse caso (a troca pelo dono da conta; o RESET
  // por administrador continua fora, ver a PAUSA do bloco). O ator é o do JWT (rota com
  // attachAuthenticatedActor). Declarado e provado em tests/users-acesso-seg-troca-senha-db.test.ts:
  //   1. prova da senha ATUAL do par do token, por user_id (nunca pelo e-mail), como tentativa
  //      direcionada: errada incrementa e pode trancar (401); trancada → 423; fora da transação de
  //      escrita, para o incremento sobreviver; usuário inativo → 403;
  //   2. senha nova pela regra do cadastro (validateLocalPassword) e diferente da atual → senão 400;
  //   3. o gancho, numa transação: hash novo (e a marca da P1 apagada — updatePassword), desvínculo do
  //      par religado quando a identidade tem 2+ vínculos, e TODAS as sessões do par revogadas,
  //      INCLUSIVE a atual. O token de acesso já emitido vale até expirar (até 15 min, D-USERS-2).
  async changeOwnPassword(
    actor: AuthenticatedActor,
    input: { readonly currentPassword: string; readonly newPassword: string },
  ): Promise<PasswordChangeHookResult> {
    const proof = await this.verifyOwnPassword(actor, input.currentPassword);

    try {
      validateLocalPassword(input.newPassword, proof.email.trim().toLowerCase());
    } catch (error) {
      throw identityLinkError(
        400,
        "BAD_REQUEST",
        "invalid_new_password",
        error instanceof Error ? error.message : "Invalid password.",
      );
    }

    if (input.newPassword === input.currentPassword) {
      throw identityLinkError(400, "BAD_REQUEST", "invalid_new_password", "New password must differ from the current one.");
    }

    // O gancho §5.5, com a MESMA aplicação da troca que `LocalAuthCredentialService.changePasswordWithIdentityHook`
    // passa a ele (hash novo + updatePassword sob o tx do gancho, que já pôs o GUC da organização do ator).
    // Chamado direto para não instanciar repositório com o client raiz (ratchet B-SAN3-05, T13).
    const password = await hashPassword(input.newPassword);

    const newPassword = { password_hash: password.password_hash, password_algorithm: password.password_algorithm };

    return this.handlePasswordChange(actor, (tx) => this.writePasswordToFamily(tx, actor, input.currentPassword, newPassword));
  }

  private async writePasswordToFamily(
    tx: Prisma.TransactionClient,
    actor: AuthenticatedActor,
    currentPassword: string,
    newPassword: { readonly password_hash: string; readonly password_algorithm: string },
  ): Promise<void> {
    const own = { tenantId: actor.tenantId, userId: actor.userId };
    const credentials = new LocalAuthCredentialRepository(tx);
    const checked = new Map<string, boolean>();
    // A credencial pode mudar entre a prova inicial e a trava de escrita da família.
    const ownCredential = await credentials.findByUserForTenant(own.userId, own.tenantId);
    if (!await siblingAcceptsPassword(this.verifyPasswordFn, currentPassword, ownCredential?.password_hash ?? null, checked)) {
      throw identityLinkError(401, "UNAUTHORIZED", "invalid_credentials", "Invalid credentials.");
    }
    const seen: ResetPair[] = [];
    const written: ResetPair[] = [];
    let pending: ResetPair[];

    try {
      do {
        const family = await readActorPasswordFamily(tx, actor);
        pending = family
          .map((link) => ({ tenantId: link.tenant_id, userId: link.user_id }))
          .filter((pair) => !seen.some((done) => sameResetPair(done, pair)));

        for (const pair of pending) {
          seen.push(pair);
          await setTenantRlsContext(tx, pair.tenantId);
          if (!sameResetPair(own, pair)) {
            const credential = await credentials.findByUserForTenant(pair.userId, pair.tenantId);
            if (!await siblingAcceptsPassword(this.verifyPasswordFn, currentPassword, credential?.password_hash ?? null, checked)) {
              continue;
            }
          }

          await credentials.updatePassword(pair.userId, pair.tenantId, newPassword);
          written.push(pair);
        }
      } while (pending.length > 0);
      // B-SEG-2FA-PASSE (F2) — a troca fecha os desafios abertos dos
      // pares que receberam a senha nova, na MESMA transação, para o passe antigo não completar `mfa/verify`.
      await revokeOpenLoginChallengesForPairs(tx, written, new Date());
      // As sessões dos outros pares caem DEPOIS das travas do 2º fator (as do par do ator, no gancho, também depois):
      // a que uma etapa em andamento abriu durante a espera pela trava cai junto.
      for (const pair of written.filter((item) => !sameResetPair(own, item))) {
        await setTenantRlsContext(tx, pair.tenantId);
        await new AuthSessionRepository(tx).revokeAllActiveByUserForTenant(pair.userId, pair.tenantId);
      }
    } finally {
      await setTenantRlsContext(tx, actor.tenantId);
    }
  }

  // B-APP-ORG-2S (1.8.3.1 §3, GP5c) — a troca de senha também é porta das 5 tentativas: a senha atual errada
  // soma 1 em todos os pares ATIVOS da família (o mesmo contexto de RLS por pátio da volta da redefinição),
  // em ordem fixa por par. Roda na transação da prova, que sobrevive à recusa. O GUC volta ao pátio do ator.
  private async chargeSharedPasswordFailure(
    tx: Prisma.TransactionClient,
    actor: Pick<AuthenticatedActor, "tenantId" | "userId">,
    credentialId: string,
  ): Promise<void> {
    const family = await readActorPasswordFamily(tx, actor);

    try {
      for (const pair of family) {
        await setTenantRlsContext(tx, pair.tenant_id);
        const credentials = new LocalAuthCredentialRepository(tx);

        if (pair.tenant_id === actor.tenantId && pair.user_id === actor.userId) {
          await credentials.incrementFailedAttempts(credentialId, actor.tenantId);
          continue;
        }

        const user = await tx.user.findFirst({
          where: { id: pair.user_id, tenant_id: pair.tenant_id },
          select: { status: true },
        });

        if (!user || user.status !== "active") {
          continue;
        }

        const other = await credentials.findByUserForTenant(pair.user_id, pair.tenant_id);

        if (other) {
          await credentials.incrementFailedAttempts(other.id, pair.tenant_id);
        }
      }
    } finally {
      await setTenantRlsContext(tx, actor.tenantId);
    }
  }

  // POST /auth/users/:userId/reset-password (B-USERS-ACESSO-SEG, S1 — Emenda 1, UEM-R2-01) — o
  // administrador da organização ATIVA do ator redefine a senha de um usuário DELA. O ator é o do JWT
  // (a rota exige users.manage antes de chegar aqui). Numa transação só, com orçamento de tempo:
  //   1. o alvo existe NA organização ativa (senão 404 user_not_found, também para o de outra
  //      organização) e está ativo (senão 409 user_inactive);
  //   1b. B-GRAVE-HIERARQUIA-ACESSO (Fatia A; D-DONO-0712-2FA-HIERARQUIA-A, Q1 = A +
  //      D-DONO-0912-HIERARQUIA-3-SIM item 2) — a MESMA régua de hierarquia do reset do 2º fator, no
  //      MESMO código: ator sem `tenant_admin` e sem papel de plataforma só redefine alvo de degrau
  //      MENOR no pátio do ator (`assertOwnPairManageable`), e a régua vale para CADA par da família,
  //      lido no pátio do par e antes de qualquer escrita da volta (`assertFamilyPairsManageable`).
  //      Um par que falha recusa o reset INTEIRO com 403 `target_not_manageable`, sem gravar nada;
  //   2. a identidade do par do alvo, lida da linha do vínculo TRAVADA com FOR UPDATE (T1 — a
  //      serialização com a religação, UEM-02);
  //   3. P-SEG-1 (D-USERS-1): a identidade tem vínculo em OUTRA organização? → 409
  //      `identity_linked_elsewhere`, mensagem fixa, nada muda (`assertNotLinkedElsewhere`);
  //   4. grava a PROVISÓRIA (só o hash, marca da P1 ligada), revoga as sessões ativas do alvo e audita
  //      `user.password_reset` (ator, alvo e organização ativa; nada de provisória, hash ou outra
  //      organização).
  // Qualquer erro que não seja um dos códigos fixos vira 503 `reset_unavailable` com mensagem fixa: nada
  // de mensagem crua no tratador genérico (UEM-03, `P-HTTP-ERRO-ECOA-MENSAGEM-CRUA`).
  async resetPasswordByAdmin(actor: AuthenticatedActor, targetUserId: string): Promise<AdminPasswordResetResult> {
    if (targetUserId === actor.userId) {
      throw identityLinkError(
        409,
        "CONFLICT",
        "cannot_reset_self",
        "Use the password change to replace your own password.",
      );
    }

    // A provisória e o hash nascem FORA da transação (o scrypt é lento; a transação fica curta).
    const temporaryPassword = generateInitialPassword();
    // B-APP-ORG-2S (1.8.3 §2.3) — a mesma hora em todos os pares que recebem a provisória.
    const password = { ...(await hashPassword(temporaryPassword)), written_at: new Date() };
    const budget = this.options.resetBudget ?? ADMIN_RESET_BUDGET;
    // O prazo da transação, contado ANTES de abri-la (um pouco antes do relógio do Prisma: falha fechada).
    // Medido na sonda do S1·f: o Prisma não cancela a instrução bloqueada quando o `timeout` da transação
    // vence; a sonda acaba quando a trava solta e o callback seguiria com a resposta dela. Passado o prazo, a
    // verificação não vale mais: 503 `reset_unavailable`, nada muda.
    const deadline = Date.now() + budget.timeout;

    try {
      return await withTenantRlsBudget(
        this.prisma,
        actor.tenantId,
        budget,
        async (tx) => {
          const target = await tx.user.findFirst({
            where: { id: targetUserId, tenant_id: actor.tenantId },
            select: { id: true, email: true, status: true },
          });

          if (!target) {
            throw identityLinkError(404, "NOT_FOUND", "user_not_found", "User not found.");
          }

          await this.assertUserTargetReachable(tx, actor, target.id, "reset-password");
          assertDeadline(deadline);
          if (target.status !== "active") {
            throw identityLinkError(
              409,
              "CONFLICT",
              "user_inactive",
              "The user is inactive. Reactivate the user before resetting the password.",
            );
          }

          // P-RESET-AUTORIDADE (conserto do #527, F3) — o administrador da organização não redefine a senha de
          // alvo com papel de PLATAFORMA (`isPlatformRole`, fonte única `ROLE_AUTHORITY`; o mesmo conjunto que o
          // portão de plataforma reconhece). Os papéis do alvo são lidos NESTA organização, sob o GUC da
          // organização ativa, na mesma transação, depois do 404 e do 409 `user_inactive`; recusa fixa, nada muda.
          const targetAssignments = await tx.userRoleAssignment.findMany({
            where: { tenant_id: actor.tenantId, user_id: target.id },
            select: { role: { select: { key: true } } },
          });

          if (targetAssignments.some((assignment) => isPlatformRole(assignment.role.key))) {
            throw targetNotManageableError();
          }

          // B-GRAVE-HIERARQUIA-ACESSO (Fatia A) — a régua do passo 4b do 2º fator, DIRETO no pátio do
          // ator: é o MESMO método, não uma cópia (CA-A7). Depois do teste de plataforma e antes de
          // qualquer trava ou escrita, dentro de `withTenantRlsBudget`.
          const groupManagerCheck = await this.assertOwnPairManageable(tx, actor, target.id, targetAssignments.map((assignment) => assignment.role.key), deadline);

          // T1 (UEM-02, reset × religação) — trava FOR UPDATE do vínculo do PAR do alvo ANTES de ler a
          // identidade dele: a religação que move esse vínculo (o alvo como conta provada) trava a mesma linha
          // com FOR UPDATE, e a do próprio alvo (o alvo como ator) com FOR SHARE (T2). Quem chega depois espera
          // o outro confirmar e lê o estado novo: a identidade vem da linha TRAVADA (a versão confirmada).
          // B-APP-ORG-2S (GR5) — a identidade lida como pista ordena as travas dos vínculos: primeiro os pares
          // de pátios menores recebem FOR SHARE, em ordem de id; depois o próprio par recebe FOR UPDATE. Duas
          // redefinições da mesma identidade seguem a mesma ordem e não formam o ciclo que causava impasse.
          // Se a religação mover a identidade no meio, a conferência logo abaixo classifica e nada muda.
          // B-SEG-2FA-PASSE — a trava da família vem ANTES das travas de vínculo e de credencial (a troca pelo
          // próprio usuário toma nesta ordem; invertida, as duas se esperariam).
          await lockPasswordFamily(tx, actor.tenantId, target.id);
          const hintedIdentityId = await this.identityOfPair(tx, actor.tenantId, target.id);
          if (hintedIdentityId !== null) await this.lockEarlierLinksOfIdentity(tx, actor.tenantId, hintedIdentityId, deadline);
          let pairLink = await IdentityLinkService.selectLinkOfPairForUpdate(tx, actor.tenantId, target.id);

          if (!pairLink) {
            // Par sem vínculo ainda (fora do backfill): normaliza e trava.
            await normalizePairIdentity(tx, actor.tenantId, target.id);
            pairLink = await IdentityLinkService.selectLinkOfPairForUpdate(tx, actor.tenantId, target.id);
          }

          if (!pairLink) {
            throw resetUnavailableError();
          }

          // Pista divergiu da linha travada: classifica a identidade confirmada (religação ou vínculo ativo fora
          // do grupo dão 409, D-USERS-1); sem o que recusar, 503. Este ramo nunca grava.
          if (hintedIdentityId !== null && pairLink.identity_id !== hintedIdentityId) {
            await this.resolveResetFamily(tx, actor.tenantId, pairLink, deadline);
            throw resetUnavailableError();
          }

          // ERRATA SEG-a E1 — a identidade travada é a que a catraca do gestor conferiu; senão 503, nada muda.
          assertGroupManagerCheckHolds(groupManagerCheck, pairLink.identity_id);

          // B-APP-ORG-2S (1.8.3 §2.3, P1 (a)) — descobre e grava os pares pendentes em ordem de pátio; depois da
          // última escrita, repete a descoberta até uma volta não achar par novo. Assim, concessão em voo também
          // recebe a MESMA provisória (mesmo hash, marca ligada, mesma hora, contador zerado), e as sessões do
          // técnico caem em todos os pares alcançados.
          const actorTenant = await tx.tenant.findUnique({ where: { id: actor.tenantId }, select: { name: true } });
          const actorTenantName = actorTenant?.name ?? "";

          const ownPair: ResetPair = { tenantId: actor.tenantId, userId: target.id };
          const written: ResetPair[] = [];
          let pending: ResetPair[];

          do {
            const found = await this.resolveResetFamily(tx, actor.tenantId, pairLink, deadline);
            pending = [ownPair, ...found].filter((pair) => !written.some((done) => sameResetPair(done, pair))).sort(byResetPair);
            // B-GRAVE-HIERARQUIA-ACESSO (Fatia A) — a régua vale em CADA pátio da família, com o papel
            // do par lido no pátio do par e ANTES de qualquer escrita desta volta. O par da organização
            // do ator já passou por `assertOwnPairManageable` e fica de fora; se um par falha, o reset
            // inteiro é recusado e a transação desfaz o que as voltas anteriores gravaram.
            await this.assertFamilyPairsManageable(tx, actor, pending.filter((pair) => !sameResetPair(pair, ownPair)), deadline);
            for (const pair of pending) await this.writeTemporaryPassword(tx, pair, target.email, password);
            written.push(...pending);
          } while (pending.length > 0);

          const family = written.filter((pair) => pair !== ownPair);

          // B-SEG-2FA-PASSE (F2) — o reset por administrador também fecha os desafios abertos da família
          // (o passe antigo não completa `mfa/verify` depois), sob as mesmas travas do reset do 2º fator. Vem ANTES
          // de derrubar as sessões: a que uma etapa em andamento abriu durante a espera pela trava cai junto.
          await revokeOpenLoginChallengesForPairs(tx, written, password.written_at);

          let revokedSessions = 0;

          for (const pair of [{ tenantId: actor.tenantId, userId: target.id }, ...family]) {
            await setTenantRlsContext(tx, pair.tenantId);
            const revoked = await new AuthSessionRepository(tx).revokeAllActiveByUserForTenant(pair.userId, pair.tenantId);
            revokedSessions += revoked.count;
          }

          for (const pair of family) await this.recordPeerResetAudit(tx, pair, actorTenantName);

          await setTenantRlsContext(tx, actor.tenantId);
          await this.recordAudit(tx, {
            tenantId: actor.tenantId,
            actorId: actor.userId,
            actorType: "user",
            action: "user.password_reset",
            resourceType: "user",
            resourceId: target.id,
            outcome: "success",
            severity: "warning",
            metadata: {
              revoked_sessions: revokedSessions,
              must_change_password: true,
              affected_patios: family.length + 1,
            },
          });

          return { userId: target.id, temporaryPassword, revokedSessions, affectedPatios: family.length + 1 };
        },
      );
    } catch (error) {
      if (error instanceof GroupManagerResetForbiddenError) {
        await this.denyGroupManagerReset(actor, targetUserId, GROUP_MANAGER_RESET_DENIED_ACTION.password);
      }

      if (isIdentityLinkError(error)) {
        throw error;
      }

      throw resetUnavailableError();
    }
  }

  // B-USUARIO-TROCA-EMAIL (n6, voto jtrocaemail-2612 G1/G2) — o PORTÃO ÚNICO da pergunta "este ator PODERIA
  // redefinir a senha desta pessoa AGORA?". A troca administrada de e-mail (pedido, cancelamento e confirmação)
  // passa por aqui: trocar o e-mail de alguém equivale a poder redefinir a senha dela, então as checagens são as
  // MESMAS de `resetPasswordByAdmin` — os mesmos métodos (`assertUserTargetReachable`, `assertOwnPairManageable`
  // com a catraca do gestor do grupo, `resolveResetFamily`, `assertFamilyPairsManageable`), a mesma ordem de
  // travas (família, vínculos anteriores, vínculo do par FOR UPDATE) e os mesmos códigos (404 `user_not_found`,
  // 409 `user_inactive`, 403 `target_not_manageable`, 409 `identity_linked_elsewhere`, 503 `reset_unavailable`).
  // Nenhuma consulta nasce aqui: o alvo (id, status e papéis) vem lido e travado pelo chamador, sob o GUC da
  // organização. Nada é escrito — salvo a normalização idempotente de identidade do par sem vínculo, a mesma do
  // reset. Não substitui `resetPasswordByAdmin`, que continua revalidando a família a cada volta de escrita.
  async assertActorMayResetTargetPassword(
    tx: Prisma.TransactionClient,
    actor: AuthenticatedActor | RevalidatedRequester,
    target: { readonly id: string; readonly status: string; readonly roleKeys: readonly string[] },
    deadline: number,
  ): Promise<void> {
    try {
      await this.assertUserTargetReachable(tx, actor, target.id, "reset-password");
      assertDeadline(deadline);
      if (target.status !== "active") {
        throw identityLinkError(
          409,
          "CONFLICT",
          "user_inactive",
          "The user is inactive. Reactivate the user before resetting the password.",
        );
      }
      if (target.roleKeys.some((roleKey) => isPlatformRole(roleKey))) {
        throw targetNotManageableError();
      }
      const groupManagerCheck = await this.assertOwnPairManageable(tx, actor, target.id, target.roleKeys, deadline);
      await lockPasswordFamily(tx, actor.tenantId, target.id);
      const hintedIdentityId = await this.identityOfPair(tx, actor.tenantId, target.id);
      if (hintedIdentityId !== null) await this.lockEarlierLinksOfIdentity(tx, actor.tenantId, hintedIdentityId, deadline);
      let pairLink = await IdentityLinkService.selectLinkOfPairForUpdate(tx, actor.tenantId, target.id);
      if (!pairLink) {
        await normalizePairIdentity(tx, actor.tenantId, target.id);
        pairLink = await IdentityLinkService.selectLinkOfPairForUpdate(tx, actor.tenantId, target.id);
      }
      if (!pairLink) throw resetUnavailableError();
      if (hintedIdentityId !== null && pairLink.identity_id !== hintedIdentityId) {
        await this.resolveResetFamily(tx, actor.tenantId, pairLink, deadline);
        throw resetUnavailableError();
      }
      assertGroupManagerCheckHolds(groupManagerCheck, pairLink.identity_id);
      const family = await this.resolveResetFamily(tx, actor.tenantId, pairLink, deadline);
      await this.assertFamilyPairsManageable(tx, actor, family, deadline);
    } catch (error) {
      // O erro interno da catraca do gestor do grupo vira a mesma recusa pública do reset (sem a auditoria de
      // negação, que é própria das ações de reset); nada mais é convertido aqui.
      if (error instanceof GroupManagerResetForbiddenError) throw targetNotManageableError();
      throw error;
    } finally {
      // `resolveResetFamily` e `assertFamilyPairsManageable` trocam o GUC por pátio e não o repõem; o chamador
      // (confirmação da troca) ainda escreve sob o GUC da organização do pedido.
      await setTenantRlsContext(tx, actor.tenantId);
    }
  }

  // POST /auth/users/:userId/reset-second-factor (B-GRAVE-M11-2FA-RESET, N-1/N-2/N-3) — o
  // administrador da organização ATIVA redefine o 2º fator de um usuário DELA que perdeu o aparelho.
  // É a MESMA máquina do reset de senha (guards fixos, família de pares, orçamento, RLS, auditoria
  // allowlist); muda só a escrita: em vez da provisória, REVOGA o enrollment pendente/ativo, invalida
  // os códigos de recuperação vivos, fecha os desafios abertos e derruba as sessões. O cadastro
  // forçado do 05F reemite o autenticador no próximo acesso. Regras:
  //   1. o alvo existe NA organização ativa (senão 404 `user_not_found`, também para o de outra
  //      organização) e está ativo (senão 409 `user_inactive`);
  //   2. alvo com papel de PLATAFORMA → 403 `target_not_manageable` (paridade com a senha);
  //   3. E-850 (D-DONO-0712-2FA-HIERARQUIA-A, Q1 = A): `users.manage` também é concedível
  //      INDIVIDUALMENTE, então ator sem `tenant_admin` e sem papel de plataforma NÃO redefine o 2º
  //      fator de alvo com papel MAIOR OU IGUAL ao seu → 403 `target_not_manageable`. VOLTA
  //      A-952-01: o degrau do ALVO é `resetTargetRank` — mede o PODER do par (catálogo,
  //      `role_permissions` do pátio e concessão individual `allow` não revogada), não só o NOME do
  //      papel — e o do ATOR é `resetActorRank` (D-DONO-0912-HIERARQUIA-3-SIM: o Gestor de unidade
  //      alcança quem está abaixo dele; todo outro papel legado não alcança ninguém);
  //   4. vínculo do par travado FOR UPDATE e família de pares do grupo vigente (religação, ou vínculo
  //      ativo fora do grupo → 409 `identity_linked_elsewhere`);
  //   5. qualquer erro fora dos seis reasons fixos → 503 `reset_unavailable`, nada muda (UEM-03).
  async resetSecondFactorByAdmin(
    actor: AuthenticatedActor,
    targetUserId: string,
  ): Promise<AdminSecondFactorResetResult> {
    if (targetUserId === actor.userId) throw identityLinkError(409, "CONFLICT", "cannot_reset_self", "Another administrator must reset your own second factor.");

    const budget = this.options.resetBudget ?? ADMIN_RESET_BUDGET;
    // Prazo contado ANTES de abrir a transação: o Prisma não cancela a instrução bloqueada quando o
    // `timeout` vence, então quem decide é este relógio (sonda da S1·f).
    const resetDeadline = Date.now() + budget.timeout;
    // A mesma hora em todos os pares da família (B-APP-ORG-2S).
    const now = new Date();

    try {
      return await withTenantRlsBudget(
        this.prisma,
        actor.tenantId,
        budget,
        async (tx) => {
          const target = await tx.user.findFirst({
            where: { id: targetUserId, tenant_id: actor.tenantId },
            select: { id: true, email: true, status: true },
          });

          if (!target) {
            throw identityLinkError(404, "NOT_FOUND", "user_not_found", "User not found.");
          }

          await this.assertUserTargetReachable(tx, actor, target.id, "reset-second-factor");
          assertDeadline(resetDeadline);
          if (target.status !== "active") {
            throw identityLinkError(
              409,
              "CONFLICT",
              "user_inactive",
              "The user is inactive. Reactivate the user before resetting the second factor.",
            );
          }

          // P-RESET-AUTORIDADE — os papéis do alvo são lidos NESTA organização, sob o GUC da organização
          // ativa, na mesma transação, depois do 404 e do 409 `user_inactive`; recusa fixa, nada muda.
          const targetAssignments = await tx.userRoleAssignment.findMany({
            where: { tenant_id: actor.tenantId, user_id: target.id },
            select: { role: { select: { key: true } } },
          });

          if (targetAssignments.some((assignment) => isPlatformRole(assignment.role.key))) throw targetNotManageableError();

          // E-850 (Q1 = A) — régua de hierarquia ator × alvo, fail-closed: `tenant_admin` e papel de
          // plataforma estão FORA da comparação. A leitura dos papéis do alvo é a MESMA do passo 4; o
          // PODER do par (catálogo, `role_permissions` deste pátio e concessão individual `allow` não
          // revogada) vem de `readPairHeldPermissionKeys`, sob o GUC que já está na organização do
          // ator — a recusa continua dentro de `withTenantRlsBudget`, antes de qualquer escrita.
          const groupManagerCheck = await this.assertOwnPairManageable(tx, actor, target.id, targetAssignments.map((assignment) => assignment.role.key), resetDeadline);

          // T1 (UEM-02) + GR5 — a identidade lida como pista ordena as travas; a identidade definitiva
          // vem da linha do próprio par sob FOR UPDATE.
          const hintedIdentityId = await this.identityOfPair(tx, actor.tenantId, target.id);
          if (hintedIdentityId !== null) await this.lockEarlierLinksOfIdentity(tx, actor.tenantId, hintedIdentityId, resetDeadline);
          let pairLink = await IdentityLinkService.selectLinkOfPairForUpdate(tx, actor.tenantId, target.id);

          if (!pairLink) {
            // Par sem vínculo ainda (fora do backfill): normaliza e trava.
            await normalizePairIdentity(tx, actor.tenantId, target.id);
            pairLink = await IdentityLinkService.selectLinkOfPairForUpdate(tx, actor.tenantId, target.id);
          }

          if (!pairLink) {
            throw resetUnavailableError();
          }

          // Pista divergiu da linha travada: classifica a identidade confirmada e não grava nada.
          if (hintedIdentityId !== null && pairLink.identity_id !== hintedIdentityId) {
            await this.resolveResetFamily(tx, actor.tenantId, pairLink, resetDeadline);
            throw resetUnavailableError();
          }

          // ERRATA SEG-a E1 — a identidade travada é a que a catraca do gestor conferiu; senão 503, nada muda.
          assertGroupManagerCheckHolds(groupManagerCheck, pairLink.identity_id);

          const actorTenant = await tx.tenant.findUnique({ where: { id: actor.tenantId }, select: { name: true } });
          const actorTenantName = actorTenant?.name ?? "";

          const ownPair: ResetPair = { tenantId: actor.tenantId, userId: target.id };
          const writtenPairs: ResetPair[] = [];
          let pendingPairs: ResetPair[];
          let revokedEnrollments = 0;
          let invalidatedCodes = 0;

          do {
            const found = await this.resolveResetFamily(tx, actor.tenantId, pairLink, resetDeadline);
            pendingPairs = [ownPair, ...found].filter((pair) => !writtenPairs.some((done) => sameResetPair(done, pair))).sort(byResetPair);
            // VOLTA A-01 — a régua do passo 4b vale em CADA pátio da família, com o papel do par lido
            // no pátio do par e ANTES de qualquer escrita desta volta. O par da organização do ator já
            // passou pelo passo 4b e fica de fora; se um par falha, o reset inteiro é recusado.
            await this.assertFamilyPairsManageable(tx, actor, pendingPairs.filter((pair) => !sameResetPair(pair, ownPair)), resetDeadline);
            for (const pair of pendingPairs) {
              // `updated_by` é o ator só no par da organização dele; nos pares peer a ação é de sistema.
              const revoked = await this.revokePairSecondFactor(
                tx,
                pair,
                sameResetPair(pair, ownPair) ? actor.userId : null,
                now,
              );

              if (revoked.revokedEnrollment) revokedEnrollments += 1;
              invalidatedCodes += revoked.invalidatedCodes;
            }
            writtenPairs.push(...pendingPairs);
          } while (pendingPairs.length > 0);

          const family = writtenPairs.filter((pair) => pair !== ownPair);

          const revokedSessions = await revokeIdentitySessionsForPairs(tx, [ownPair, ...family]);

          for (const pair of family) await this.recordPeerSecondFactorResetAudit(tx, pair, actorTenantName);

          // O GUC fica na última organização sondada pela família: repor o da organização do ator.
          await setTenantRlsContext(tx, actor.tenantId);
          await this.recordAudit(tx, {
            tenantId: actor.tenantId,
            actorId: actor.userId,
            actorType: "user",
            action: "user.second_factor_reset",
            resourceType: "user",
            resourceId: target.id,
            outcome: "success",
            severity: "warning",
            // Allowlist: só contagens — sem segredo, sem hash, sem id ou nome de outra organização.
            metadata: {
              revoked_enrollments: revokedEnrollments,
              revoked_sessions: revokedSessions,
              affected_patios: family.length + 1,
              invalidated_recovery_codes: invalidatedCodes,
            },
          });

          return {
            userId: target.id,
            revokedEnrollments,
            revokedSessions,
            affectedPatios: family.length + 1,
          };
        },
      );
    } catch (error) {
      if (error instanceof GroupManagerResetForbiddenError) {
        await this.denyGroupManagerReset(actor, targetUserId, GROUP_MANAGER_RESET_DENIED_ACTION.secondFactor);
      }

      if (isIdentityLinkError(error)) {
        throw error;
      }

      throw resetUnavailableError();
    }
  }

  // B-GRAVE-HIERARQUIA-ACESSO (Fatia A) — a régua de hierarquia ator × alvo NO PÁTIO DO ATOR, extraída
  // do passo 4b do 2º fator para que os DOIS resets (senha e 2º fator) chamem o MESMO código, nunca uma
  // cópia (CA-A7: uma mutação aqui tem de derrubar teste da senha E teste do 2º fator). Fail-closed:
  // `tenant_admin` e papel de plataforma estão FORA da comparação; o degrau do ALVO é `resetTargetRank`
  // (PODER: catálogo, `role_permissions` do pátio e concessão individual `allow` não revogada) e o do
  // ATOR é `resetActorRank` (papéis do claim). `targetRank <= actorRank` → 403 `target_not_manageable`
  // lançado dentro da transação, antes de qualquer escrita.
  // B-SEG-RESET-GESTOR-GRUPO (§3.2 do plano) — antes da comparação de degrau, a catraca do gestor do grupo: o gestor
  // vivo do grupo vigente só é alcançado por papel de plataforma. ERRATA SEG-a E1 — devolve o que a catraca conferiu,
  // para os dois resets o compararem com a identidade da linha travada.
  private async assertOwnPairManageable(
    tx: Prisma.TransactionClient,
    actor: AuthenticatedActor | RevalidatedRequester,
    targetUserId: string,
    targetRoleKeys: readonly string[],
    deadline: number,
  ): Promise<GroupManagerCheck | undefined> {
    const actorHasOrgAdmin = actor.roles.includes("tenant_admin");
    const actorHasPlatform = actor.roles.some((role) => isPlatformRole(role));
    const groupManagerCheck = await IdentityLinkService.assertTargetIsNotGroupManager(tx, actor, targetUserId, deadline);

    if (!actorHasOrgAdmin && !actorHasPlatform) {
      const actorRank = resetActorRank(actor.roles);
      const targetRank = resetTargetRank(targetRoleKeys, await this.readPairHeldPermissionKeys(tx, actor.tenantId, targetUserId, deadline));

      if (targetRank <= actorRank) throw targetNotManageableError();
    }

    return groupManagerCheck;
  }

  // B-SEG-RESET-GESTOR-GRUPO (§3.2 do plano; P-8 do dono, 12/12) — a catraca do gestor do grupo, SÓ LEITURA, antes de
  // qualquer trava ou escrita do reset. O alvo está protegido quando, no mesmo instante lógico: o par (organização do
  // ator, alvo) resolve uma identidade; a organização ativa tem vínculo vigente hoje (dia de negócio de São Paulo,
  // `[valid_from, valid_to)`, o MESMO relógio e a MESMA regra da família); o grupo não está removido; a identidade tem
  // marca viva DESSE grupo; e o ator não tem papel de plataforma. A marca é lida pelo braço de IDENTIDADE da política
  // (nunca pela organização da plataforma), sob o contexto temporário de `withTargetIdentityRlsContext`, com o canário de
  // identidade. Marca viva → `GroupManagerResetForbiddenError`; senão a hierarquia segue.
  private static async assertTargetIsNotGroupManager(
    tx: Prisma.TransactionClient,
    actor: AuthenticatedActor | RevalidatedRequester | Pick<AuthenticatedActor, "tenantId" | "userId">,
    targetUserId: string,
    deadline: number,
  ): Promise<GroupManagerCheck | undefined> {
    if ("roles" in actor && actor.roles.some(isPlatformRole)) return;

    await setTenantRlsContext(tx, actor.tenantId);
    // P-10: a proteção do designado independe de permissão e de vínculo com grupo.
    const designation = await tx.providerChangeConfirmer.findFirst({
      where: { tenant_id: actor.tenantId, user_id: targetUserId, revoked_at: null },
      select: { id: true },
    });
    assertDeadline(deadline);
    if (designation) throw new GroupManagerResetForbiddenError();
    const day = todayBusinessDate(resetGroupClock.now());
    const groupId = await IdentityLinkService.groupOfTenantToday(tx, actor.tenantId, day);
    if (groupId === null) return;

    const liveGroup = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id::text AS id FROM economic_groups
      WHERE id = ${groupId}::uuid
        AND deleted_at IS NULL
    `;
    if (liveGroup.length === 0) return;

    if (!("roles" in actor)) throw resetUnavailableError();
    const decision = await withTargetIdentityRlsContext(tx, actor, targetUserId, async (identityId) => {
      if (identityId === null) return { checkedIdentityId: null, marked: false };

      const marks = await tx.$queryRaw<Array<{ identityId: string }>>`
        SELECT gm.identity_id::text AS "identityId"
        FROM economic_group_managers gm
        WHERE TRUE
          AND gm.identity_id = ${identityId}::uuid
          AND group_id = ${groupId}::uuid
          AND revoked_at IS NULL
      `;

      assertRowsBelongToIdentity(marks, identityId, "economic_group_managers");
      assertDeadline(deadline);

      return { checkedIdentityId: identityId, marked: marks.length > 0 };
    });

    if (decision.marked) throw new GroupManagerResetForbiddenError();

    return { checkedIdentityId: decision.checkedIdentityId };
  }

  // A própria pessoa conserva o alcance original destas duas operações. Os resets mantêm a
  // regra própria. A recusa só grava a auditoria, que precisa confirmar antes da resposta 403.
  static async checkAdministrativeTarget(
    tx: Prisma.TransactionClient,
    actor: AuthenticatedActor | Pick<AuthenticatedActor, "tenantId" | "userId">,
    targetUserId: string,
    action: "user.session_revoke_denied" | "user.invitation_resend_denied",
    createAuditLogRepository: AuditLogRepositoryFactory | undefined,
  ): Promise<boolean> {
    if (isSamePerson(actor.userId, targetUserId)) return true;
    try {
      const check = await IdentityLinkService.assertTargetIsNotGroupManager(
        tx, actor, targetUserId, Date.now() + ADMIN_RESET_BUDGET.timeout,
      );
      if (check) {
        // A trava da família precede a do vínculo, como no reset de senha.
        if (action === "user.invitation_resend_denied") await lockPasswordFamily(tx, actor.tenantId, targetUserId);
        const link = await IdentityLinkService.selectLinkOfPairForUpdate(tx, actor.tenantId, targetUserId);
        if (link) assertGroupManagerCheckHolds(check, link.identity_id);
        else if (check.checkedIdentityId !== null) throw resetUnavailableError();
      }
      return true;
    } catch (error) {
      if (!(error instanceof GroupManagerResetForbiddenError) || !createAuditLogRepository) {
        throw administrativeSecurityUnavailable();
      }
      try {
        await IdentityLinkService.recordGroupManagerDenial(createAuditLogRepository(tx), actor, targetUserId, action);
      } catch {
        throw administrativeSecurityUnavailable();
      }
      return false;
    }
  }

  // B-SEG-RESET-GESTOR-GRUPO (§3.3 do plano) — a recusa do gestor do grupo: grava a auditoria de negação e lança o
  // reason público existente. Falha da auditoria (ERRATA SEG-a E6: também a falta do repositório) → 503 fixo; o reset
  // já voltou inteiro, nada mudou.
  private async denyGroupManagerReset(
    actor: AuthenticatedActor,
    targetUserId: string,
    action: GroupManagerResetDeniedAction,
  ): Promise<never> {
    try {
      await this.recordGroupManagerResetDenied(actor, targetUserId, action);
    } catch {
      throw resetUnavailableError();
    }

    throw targetNotManageableError();
  }

  // A auditoria de negação roda em transação PRÓPRIA da organização do ator, porque a do reset precisa voltar inteira.
  // Allowlist: os campos principais (organização do ator, ator, recurso `user` + id do alvo, `denied`, `warning`) e, na
  // metadata, SÓ o reason. Nada de senha, token, segredo, código, hash, sessão, identidade, grupo nem organização externa.
  private async recordGroupManagerResetDenied(
    actor: AuthenticatedActor,
    targetUserId: string,
    action: GroupManagerResetDeniedAction,
  ): Promise<void> {
    const createAuditLogRepository = this.createAuditLogRepository;

    if (!createAuditLogRepository) throw resetUnavailableError();

    await withTenantRls(this.prisma, actor.tenantId, async (tx) => {
      await IdentityLinkService.recordGroupManagerDenial(createAuditLogRepository(tx), actor, targetUserId, action);
    });
  }

  private static async recordGroupManagerDenial(
    writer: AuditLogWriter,
    actor: Pick<AuthenticatedActor, "tenantId" | "userId">,
    targetUserId: string,
    action: GroupManagerResetDeniedAction | "user.session_revoke_denied" | "user.invitation_resend_denied",
  ): Promise<void> {
    await new EnterpriseAuditLogService(writer).record({
      tenantId: actor.tenantId,
      actorId: actor.userId,
      actorType: "user",
      action,
      resourceType: "user",
      resourceId: targetUserId,
      outcome: "denied",
      severity: "warning",
      metadata: { reason: "target_not_manageable" },
    });
  }

  // VOLTA A-01 (em-2fa-volta-cl-0912; D-DONO-0712-2FA-HIERARQUIA-A, Q1 = A) — a régua de hierarquia do
  // passo 4b passa a valer em CADA pátio da família, com o papel do par lido NO pátio do par, sob o GUC
  // dele, na mesma transação e ANTES de qualquer escrita. Um par que falha recusa o reset INTEIRO com
  // 403 `target_not_manageable`, e como a recusa é um `identityLinkError` lançado dentro de
  // `withTenantRlsBudget`, a transação desfaz o que as voltas anteriores já tinham gravado. Regras, na
  // ordem do plano:
  //   1. par com papel de plataforma → 403 (paridade com o passo 4);
  //   2. ator com papel de plataforma → passa (paridade com o passo 4b);
  //   3. senão, `pairRank <= familyActorRank` → 403.
  // Leitura declarada do planejador (§A6), que o dono pode desfazer: no pátio do próprio ator o
  // `tenant_admin` está fora da régua (Q1 = A); nos pátios irmãos ele NÃO tem essa exceção — a
  // autoridade dele vem do pátio dele, não do irmão —, então compara como degrau 0 (fail-closed).
  // Par da família INATIVO também passa pela régua: conta inativa pode ser reativada, e o reset revoga
  // o 2º fator dela. `actorHasOrgAdmin`/`actorHasPlatform` são as MESMAS expressões do passo 4b (função
  // pura de `actor.roles`), nunca uma régua paralela; o GUC é reposto pelo próprio fluxo (cada
  // `revokePairSecondFactor` e a reposição antes da auditoria final já o fazem).
  private async assertFamilyPairsManageable(
    tx: Prisma.TransactionClient,
    actor: AuthenticatedActor | RevalidatedRequester,
    pairs: readonly ResetPair[],
    deadline: number,
  ): Promise<void> {
    const actorHasOrgAdmin = actor.roles.includes("tenant_admin");
    const actorHasPlatform = actor.roles.some((role) => isPlatformRole(role));
    const familyActorRank = actorHasOrgAdmin ? 0 : resetActorRank(actor.roles);

    for (const pair of pairs) {
      await setTenantRlsContext(tx, pair.tenantId);

      const assignments = await tx.userRoleAssignment.findMany({
        where: { tenant_id: pair.tenantId, user_id: pair.userId },
        select: { tenant_id: true, role: { select: { key: true } } },
      });

      assertDeadline(deadline);
      // Canário: linha de outro pátio sob o contexto da volta derruba o reset (vira 503 pelo `catch`),
      // nunca vira resultado.
      assertRowsBelongToTenant(assignments.map(({ tenant_id }) => ({ tenantId: tenant_id })), pair.tenantId, "user_role_assignments");

      if (assignments.some((assignment) => isPlatformRole(assignment.role.key))) {
        throw targetNotManageableError();
      }
      if (actorHasPlatform) continue;

      const pairRank = resetTargetRank(assignments.map((assignment) => assignment.role.key), await this.readPairHeldPermissionKeys(tx, pair.tenantId, pair.userId, deadline));

      if (pairRank <= familyActorRank) throw targetNotManageableError();
    }
  }

  // VOLTA A-952-01 (§4 item 5 da emenda em-2fa-952-fb-954) — o PODER que o par carrega NAQUELE pátio,
  // lido sob o GUC que o chamador JÁ pôs (no passo 4b é o da organização do ator; na família é o do
  // par, posto pelo `setTenantRlsContext` do laço). Duas fontes, as MESMAS que a autorização de fato
  // usa: as permissões dos papéis atribuídos ao par (`role_permissions`, pelo select aninhado) e as
  // concessões INDIVIDUAIS `effect = "allow"` não revogadas. Não se olha data nem negação — concessão
  // vencida, agendada ou anulada por um `deny` ainda conta: a régua é fechada e sem relógio, e quem a
  // quer fora revoga (leitura do planejador, declarada no §3 da emenda). Método NOVO de propósito: as
  // chaves de censo nascem com nome novo e nenhuma chave existente muda de contagem.
  private async readPairHeldPermissionKeys(
    tx: Prisma.TransactionClient,
    tenantId: string,
    userId: string,
    deadline: number,
  ): Promise<string[]> {
    const roleRows = await tx.userRoleAssignment.findMany({
      where: { tenant_id: tenantId, user_id: userId },
      select: { tenant_id: true, role: { select: { role_permissions: { select: { permission: { select: { key: true } } } } } } },
    });

    assertDeadline(deadline);
    // Canário: linha de outro pátio sob o contexto da volta derruba o reset (vira 503 pelo `catch`),
    // nunca vira poder do par.
    assertRowsBelongToTenant(roleRows.map(({ tenant_id }) => ({ tenantId: tenant_id })), tenantId, "user_role_assignments");

    const grantRows = await tx.userPermissionGrant.findMany({
      where: { tenant_id: tenantId, user_id: userId, effect: "allow", revoked_at: null },
      select: { tenant_id: true, permission: { select: { key: true } } },
    });

    assertDeadline(deadline);
    assertRowsBelongToTenant(grantRows.map(({ tenant_id }) => ({ tenantId: tenant_id })), tenantId, "user_permission_grants");

    return [
      ...roleRows.flatMap((row) => row.role.role_permissions.map((rp) => rp.permission.key)),
      ...grantRows.map((row) => row.permission.key),
    ];
  }

  // B-GRAVE-M11-2FA-RESET (N-2) — revoga o 2º fator de UM par. Trava os dois fluxos de conta na ordem
  // fixa (`mfa` depois `mfa-login` — as MESMAS chaves de `lockUserSecurityFlow`, o que serializa com o
  // enroll e com o desafio em voo; cada fluxo alheio toma uma só trava, logo não há ciclo), revoga o
  // enrollment pendente/ativo, invalida os códigos de recuperação vivos e fecha os desafios abertos.
  // Os códigos já usados ficam como histórico; o re-enroll apaga todos (§2.3).
  private async revokePairSecondFactor(
    tx: Prisma.TransactionClient,
    pair: ResetPair,
    actorUserId: string | null,
    now: Date,
  ): Promise<{ revokedEnrollment: boolean; invalidatedCodes: number }> {
    await setTenantRlsContext(tx, pair.tenantId);
    await acquireNamedLockExclusive(tx, `account_security:${pair.tenantId}:${pair.userId}:mfa`);
    await acquireNamedLockExclusive(tx, `account_security:${pair.tenantId}:${pair.userId}:mfa-login`);
    await revokeTrustedBrowsers(tx, { tenantId: pair.tenantId, userId: pair.userId, reason: "second_factor_reset", now });

    const updatedBy = actorUserId;
    const enrollment = await tx.mfaEnrollment.updateMany({
      where: { tenant_id: pair.tenantId, user_id: pair.userId, status: { in: ["pending", "active"] } },
      data: { status: "revoked", revoked_at: now, failed_attempts: 0, locked_until: null, updated_by: updatedBy },
    });
    const invalidatedCodes = await tx.mfaRecoveryCode.updateMany({
      where: { tenant_id: pair.tenantId, user_id: pair.userId, used_at: null },
      data: { used_at: now, updated_by: updatedBy },
    });

    // Fecha a janela de um desafio emitido ANTES do reset (não o marca como consumido).
    await tx.mfaLoginChallenge.updateMany({
      where: { tenant_id: pair.tenantId, user_id: pair.userId, consumed_at: null, revoked_at: null },
      data: { revoked_at: now },
    });

    return { revokedEnrollment: enrollment.count === 1, invalidatedCodes: invalidatedCodes.count };
  }

  // B-GRAVE-M11-2FA-RESET (N-3) — no outro pátio atingido: o técnico DAQUELE pátio e o NOME do pátio
  // que gerou. Sem identificador de outro pátio, sem o ator de fora, sem segredo nem código.
  private async recordPeerSecondFactorResetAudit(
    tx: Prisma.TransactionClient,
    pair: ResetPair,
    originPatioName: string,
  ): Promise<void> {
    await setTenantRlsContext(tx, pair.tenantId);
    await this.recordAudit(tx, {
      tenantId: pair.tenantId,
      actorId: null,
      actorType: "system",
      action: "user.second_factor_reset_by_group_patio",
      resourceType: "user",
      resourceId: pair.userId,
      outcome: "success",
      severity: "warning",
      metadata: { origin_patio_name: originPatioName },
    });
  }

  // Gancho da troca de senha (§5.5) — armado; desde o B-USERS-ACESSO-SEG (S7) é chamado pela troca
  // do PRÓPRIO usuário (`changeOwnPassword`, rota POST /auth/password); o reset por administrador
  // (S1) tem caminho próprio, `resetPasswordByAdmin`, que NÃO passa pelo gancho. Na MESMA
  // transação: (opcional) aplica a troca de senha via `applyPasswordUpdate`; (a) se o vínculo do
  // par chegou por 'religacao' (LIDO DE auth_identity_links.attached_via sob o braço de tenant —
  // legível sob a role real; NUNCA da trilha, ilegível — terceira armadilha, opção A) e a
  // identidade tem 2+ vínculos, desvincula com a mecânica do §5.4; vínculo de casa ('backfill')
  // não desvincula; (b) em QUALQUER troca, revoga as sessões do par.
  async handlePasswordChange(
    actor: AuthenticatedActor,
    applyPasswordUpdate?: (tx: Prisma.TransactionClient) => Promise<void>,
  ): Promise<PasswordChangeHookResult> {
    return this.prisma.$transaction(async (tx) => {
      const identityId = await setIdentityRlsContext(tx, actor);

      if (applyPasswordUpdate) {
        // B-SEG-2FA-PASSE — gravar a senha da família exige a trava dela, antes de qualquer linha travada.
        await lockPasswordFamily(tx, actor.tenantId, actor.userId);
        await applyPasswordUpdate(tx);
      }

      // B-MFA-CONFIAR-30 — depois do callback (que já pode ter tomado estas travas) e antes do vínculo.
      await revokeOpenLoginChallenges(tx, actor.tenantId, actor.userId, new Date());

      let unlinked = false;
      let revokedByDetach = 0;

      if (identityId) {
        const rows = await tx.$queryRaw<LinkRow[]>`
          SELECT id, identity_id, tenant_id, user_id, attached_via
          FROM auth_identity_links
          WHERE tenant_id = ${actor.tenantId}::uuid AND user_id = ${actor.userId}::uuid
          FOR UPDATE
        `;
        const link = rows[0];

        if (link && link.attached_via === "religacao") {
          const links = await new IdentityLinkRepository(tx).listByIdentity(identityId);

          if (links.length >= 2) {
            const detached = await this.detachLink(tx, link, {
              actorTenantId: actor.tenantId,
              actorUserId: actor.userId,
              actorScope: "same_org",
            });

            unlinked = true;
            revokedByDetach = detached.revokedSessions;
          }
        }
      }

      // (b) — sessões do par revogadas em QUALQUER troca de senha. Quando o desvínculo do (a)
      // já revogou (o par do vínculo removido É o par da credencial trocada), este updateMany
      // encontra zero — o total reportado soma as duas etapas.
      await setTenantRlsContext(tx, actor.tenantId);
      const revoked = await new AuthSessionRepository(tx).revokeAllActiveByUserForTenant(
        actor.userId,
        actor.tenantId,
      );
      const revokedSessions = revokedByDetach + revoked.count;

      await this.recordAudit(tx, {
        tenantId: actor.tenantId,
        actorId: actor.userId,
        actorType: "user",
        action: "auth.password.sessions_revoked",
        resourceType: "auth_session",
        resourceId: actor.userId,
        outcome: "success",
        severity: "info",
        metadata: {
          actor_scope: "same_org",
          revoked_sessions: revokedSessions,
          unlinked,
        },
      });

      return { unlinked, revokedSessions };
    });
  }

  // Mecânica compartilhada do desvínculo (§5.4): identidade NOVA (INSERT sem RETURNING, com o
  // GUC de identidade ainda na ANTIGA), move do vínculo, revogação das sessões do par NA MESMA
  // transação (GUC de tenant trocado para a organização DO VÍNCULO antes do updateMany — dba 1),
  // evento 'desvinculo' e auditoria local com actor_scope + contagem.
  private async detachLink(
    tx: Prisma.TransactionClient,
    link: LinkRow,
    attribution: {
      readonly actorTenantId: string;
      readonly actorUserId: string;
      readonly actorScope: "same_org" | "linked_identity";
    },
  ): Promise<{ readonly revokedSessions: number }> {
    const newIdentityId = randomUUID();

    await insertAuthIdentity(tx, newIdentityId);

    await setTenantRlsContext(tx, link.tenant_id);

    const moved = await new IdentityLinkRepository(tx).moveToIdentity(
      link.id,
      newIdentityId,
      "desvinculo",
    );

    if (moved.count !== 1) {
      throw identityLinkError(409, "CONFLICT", "identity_link_conflict", "Link changed concurrently.");
    }

    await revokeTrustedBrowsers(tx, { tenantId: link.tenant_id, userId: link.user_id, reason: "access_ended", now: new Date() });
    const revoked = await new AuthSessionRepository(tx).revokeAllActiveByUserForTenant(
      link.user_id,
      link.tenant_id,
    );

    await new IdentityLinkEventRepository(tx).append({
      link_id: link.id,
      from_identity_id: link.identity_id,
      to_identity_id: newIdentityId,
      event: "desvinculo",
      tenant_id: link.tenant_id,
      user_id: link.user_id,
      actor_tenant_id: attribution.actorTenantId,
      actor_user_id: attribution.actorUserId,
    });

    await this.recordAudit(tx, {
      tenantId: link.tenant_id,
      actorId:
        attribution.actorScope === "same_org" ? attribution.actorUserId : null,
      actorType: "user",
      action: "auth.identity_link.removed",
      resourceType: "auth_identity_link",
      resourceId: link.id,
      outcome: "success",
      severity: "info",
      metadata: {
        actor_scope: attribution.actorScope,
        revoked_sessions: revoked.count,
        targetUserId: link.user_id,
      },
    });

    return { revokedSessions: revoked.count };
  }

  // Reautenticação do desvínculo (S7). Elegível: credencial de qualquer organização da própria
  // identidade EXCETO a do vínculo removido. Falha de senha incrementa o contador (tentativa
  // direcionada); lock ativo → 423.
  private async reauthenticate(
    actor: AuthenticatedActor,
    identityId: string,
    removedLink: LinkRow,
    input: { readonly password: string; readonly reauthTenantId?: string },
  ): Promise<void> {
    const reauthTenantId = input.reauthTenantId?.trim() || actor.tenantId;

    if (reauthTenantId === removedLink.tenant_id) {
      // A senha da organização do vínculo removido NÃO é elegível (S7): quem rouba a credencial
      // de B não pode usar B para destacar o próprio B.
      throw identityLinkError(
        403,
        "FORBIDDEN",
        "reauth_credential_unavailable",
        "Reauthentication must use a credential from another linked organization.",
      );
    }

    const outcome = await this.prisma.$transaction(async (tx) => {
      await setTenantRlsContext(tx, reauthTenantId);

      const rows = await tx.$queryRaw<Array<{ user_id: string }>>`
        SELECT user_id FROM auth_identity_links
        WHERE tenant_id = ${reauthTenantId}::uuid AND identity_id = ${identityId}::uuid
      `;
      const reauthUserId = rows[0]?.user_id;

      if (!reauthUserId) {
        return { kind: "unavailable" as const };
      }

      await lockPasswordFamily(tx, reauthTenantId, reauthUserId);

      const credentials = new LocalAuthCredentialRepository(tx);
      const credential = await credentials.findByUserForTenant(reauthUserId, reauthTenantId);

      if (!credential) {
        return { kind: "unavailable" as const };
      }

      if (credential.locked_until && credential.locked_until > new Date()) {
        return { kind: "locked" as const };
      }

      const matches = await this.verifyPasswordFn(input.password, credential.password_hash);

      if (!matches) {
        await credentials.incrementFailedAttempts(credential.id, reauthTenantId);

        return { kind: "invalid" as const };
      }

      await credentials.resetFailedAttempts(credential.id, reauthTenantId);

      return { kind: "ok" as const };
    });

    if (outcome.kind === "unavailable") {
      throw identityLinkError(
        403,
        "FORBIDDEN",
        "reauth_credential_unavailable",
        "No eligible credential is available for reauthentication.",
      );
    }

    if (outcome.kind === "locked") {
      throw identityLinkError(423, "LOCKED", "account_locked", "Account is locked.");
    }

    if (outcome.kind === "invalid") {
      throw identityLinkError(401, "UNAUTHORIZED", "invalid_credentials", "Invalid credentials.");
    }
  }

  private static async selectLinkOfPairForUpdate(
    tx: Prisma.TransactionClient,
    tenantId: string,
    userId: string,
  ): Promise<LinkRow | null> {
    const rows = await tx.$queryRaw<LinkRow[]>`
      SELECT id, identity_id, tenant_id, user_id, attached_via
      FROM auth_identity_links
      WHERE tenant_id = ${tenantId}::uuid AND user_id = ${userId}::uuid
      FOR UPDATE
    `;

    return rows[0] ?? null;
  }

  // B-USERS-ACESSO-SEG (T2, UEM-02) — a trava compartilhada do vínculo do par do ATOR na religação: não
  // conflita com outra religação do mesmo ator (FOR SHARE × FOR SHARE), mas espera o reset por
  // administrador (FOR UPDATE, T1) e o faz esperar. Pré-condição: o GUC da organização do par está posto.
  private async selectLinkOfPairForShare(
    tx: Prisma.TransactionClient,
    tenantId: string,
    userId: string,
  ): Promise<void> {
    await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM auth_identity_links
      WHERE tenant_id = ${tenantId}::uuid AND user_id = ${userId}::uuid
      FOR SHARE
    `;
  }

  // B-USERS-ACESSO-SEG (S1, P-SEG-1 — Emenda 1, opção a) — a recusa da D-USERS-1 sob o papel real. Sob o
  // braço de tenant da organização ativa, o vínculo de OUTRA organização é invisível; o braço de identidade
  // só se liga pelo ator do JWT. Por isso, com os setters de organização que já existem (sem mudar
  // src/database/rls.ts, sem migração, sem SECURITY DEFINER), organização a organização: o GUC vai para ela
  // e a sonda pergunta só se a identidade do alvo tem vínculo LÁ. Só EXISTÊNCIA; para no primeiro achado;
  // nada da outra organização sai deste método (nem id, nem nome, nem a linha): o retorno é a recusa fixa.
  //   - A lista é a tabela global `tenants` (sem RLS, o precedente de `traccar-resolution.ts`), TODAS as
  //     organizações menos a ativa, inclusive a suspensa (a organização suspensa ainda conta: falha
  //     fechada).
  //   - Em cada organização, duas perguntas: (1) uma leitura simples — há vínculo da identidade aqui? Não
  //     há: próxima organização. (2) Há: a MESMA leitura com FOR SHARE, que espera uma mudança em voo nesse
  //     vínculo (religação ou desvínculo, que travam FOR UPDATE) até o `lock_timeout` do orçamento. Seguiu
  //     lá: 409 `identity_linked_elsewhere`. Sumiu na espera (o vínculo foi removido no meio): 503
  //     `reset_unavailable` — a verificação não terminou sobre um estado firme; nada muda, tente de novo.
  //     Passou do `lock_timeout`: o PostgreSQL cancela a leitura e o reset também sai 503.
  //   - Canário `assertRowsBelongToTenant` nas duas leituras de cada volta: linha de outra organização sob
  //     o contexto da volta derruba o reset (vira 503), nunca vira resultado.
  //   - O prazo da transação (`deadline`) é conferido depois de cada leitura e no fim: vencido, a resposta é
  //     503 `reset_unavailable`, ache a sonda o vínculo ou não.
  //   - B-APP-ORG-2S (1.8.3 §2.3, P1 (a) do dono; era `assertNotLinkedElsewhere`) — a volta não para mais no
  //     primeiro achado: CLASSIFICA cada vínculo firme. Vínculo `religacao`, ou par do alvo `religacao`: 409,
  //     como antes (a `D-USERS-1` segue). Pátio fora do grupo vigente do pátio do ator (dia de São Paulo) com
  //     o usuário ativo: 409; inativo: ignorado. Pátio do grupo: entra na família e recebe a provisória. O
  //     retorno são só os pares (pátio e usuário), que nunca saem na resposta.
  // Pós-condição: o GUC fica na ÚLTIMA organização sondada; o chamador repõe o da organização ativa antes
  // de escrever.
  private async resolveResetFamily(
    tx: Prisma.TransactionClient,
    activeTenantId: string,
    pairLink: LinkRow,
    deadline: number,
  ): Promise<readonly ResetPair[]> {
    const identityId = pairLink.identity_id;
    const ownVia = pairLink.attached_via;
    const day = todayBusinessDate(resetGroupClock.now());
    await setTenantRlsContext(tx, activeTenantId);
    const ownGroupId = await IdentityLinkService.groupOfTenantToday(tx, activeTenantId, day);
    const peers = new Set<string>();
    const family: ResetPair[] = [];
    const others = await tx.tenant.findMany({
      where: { id: { not: activeTenantId } },
      select: { id: true },
      orderBy: { id: "asc" },
    });

    for (const other of others) {
      await setTenantRlsContext(tx, other.id);

      const seen = await tx.$queryRaw<Array<{ tenantId: string }>>`
        SELECT tenant_id::text AS "tenantId" FROM auth_identity_links
        WHERE tenant_id = ${other.id}::uuid AND identity_id = ${identityId}::uuid
        LIMIT 1
      `;

      assertDeadline(deadline);
      assertRowsBelongToTenant(seen, other.id, "auth_identity_links");

      if (seen.length === 0) {
        continue;
      }

      const firm = await tx.$queryRaw<ResetLinkRow[]>`
        SELECT l.tenant_id::text AS "tenantId", l.user_id::text AS "userId", l.attached_via AS "attachedVia",
               (u.status = 'active') AS "userActive"
        FROM auth_identity_links l
        JOIN users u ON u.tenant_id = l.tenant_id AND u.id = l.user_id
        WHERE l.tenant_id = ${other.id}::uuid AND l.identity_id = ${identityId}::uuid
        LIMIT 1
        FOR SHARE OF l
      `;

      assertDeadline(deadline);
      assertRowsBelongToTenant(firm, other.id, "auth_identity_links");

      const link = firm[0];

      if (!link) {
        throw resetUnavailableError();
      }

      if (ownGroupId !== null && (await IdentityLinkService.groupOfTenantToday(tx, other.id, day)) === ownGroupId) peers.add(other.id);
      if (link.attachedVia === "religacao" || ownVia === "religacao") throw identityLinkedElsewhereError();
      if (!peers.has(other.id)) { if (link.userActive) throw identityLinkedElsewhereError(); continue; }
      family.push({ tenantId: other.id, userId: link.userId });
    }

    assertDeadline(deadline);

    return family;
  }

  // B-APP-ORG-2S (GR5) — lê sem trava a identidade do par como pista para ordenar as travas anteriores. A
  // identidade definitiva vem da linha do próprio par sob FOR UPDATE; par sem vínculo ainda devolve null.
  private async identityOfPair(
    tx: Prisma.TransactionClient,
    tenantId: string,
    userId: string,
  ): Promise<string | null> {
    const rows = await tx.$queryRaw<Array<{ identityId: string }>>`
      SELECT identity_id::text AS "identityId" FROM auth_identity_links
      WHERE tenant_id = ${tenantId}::uuid AND user_id = ${userId}::uuid
    `;
    const identityId = rows[0]?.identityId ?? null;

    return identityId;
  }

  private async lockOtherLinksOfIdentityForShare(
    tx: Prisma.TransactionClient,
    activeTenantId: string,
    identityId: string,
  ): Promise<void> {
    const others = await tx.tenant.findMany({ where: { id: { not: activeTenantId } }, select: { id: true }, orderBy: { id: "asc" } });

    try {
      for (const other of others) {
        await setTenantRlsContext(tx, other.id);

        const rows = await tx.$queryRaw<Array<{ tenantId: string }>>`
          SELECT tenant_id::text AS "tenantId" FROM auth_identity_links
          WHERE tenant_id = ${other.id}::uuid AND identity_id = ${identityId}::uuid
          FOR SHARE
        `;

        assertRowsBelongToTenant(rows, other.id, "auth_identity_links");
      }
    } finally {
      await setTenantRlsContext(tx, activeTenantId);
    }
  }

  private async lockEarlierLinksOfIdentity(
    tx: Prisma.TransactionClient,
    activeTenantId: string,
    identityId: string,
    deadline: number,
  ): Promise<void> {
    const earlier = await tx.tenant.findMany({ where: { id: { lt: activeTenantId } }, select: { id: true }, orderBy: { id: "asc" } });

    try {
      for (const other of earlier) {
        await setTenantRlsContext(tx, other.id);

        const rows = await tx.$queryRaw<Array<{ tenantId: string }>>`
          SELECT tenant_id::text AS "tenantId" FROM auth_identity_links
          WHERE tenant_id = ${other.id}::uuid AND identity_id = ${identityId}::uuid
          FOR SHARE
        `;

        assertDeadline(deadline);
        assertRowsBelongToTenant(rows, other.id, "auth_identity_links");
      }
    } finally {
      await setTenantRlsContext(tx, activeTenantId);
    }
  }

  // B-APP-ORG-2S (1.8.3 §2.3) — o grupo vigente de UM pátio no dia de São Paulo, lido sob o GUC dele (o
  // chamador já o pôs). Dois vínculos no mesmo dia falham fechado (`MembershipOverlapError` → 503).
  private static async groupOfTenantToday(
    tx: Prisma.TransactionClient,
    tenantId: string,
    day: string,
  ): Promise<string | null> {
    const rows = await tx.$queryRaw<Array<{ tenantId: string; groupId: string; validFrom: string; validTo: string | null }>>`
      SELECT tenant_id::text AS "tenantId", group_id::text AS "groupId",
             valid_from::text AS "validFrom", valid_to::text AS "validTo"
      FROM economic_group_members WHERE tenant_id = ${tenantId}::uuid
    `;

    assertRowsBelongToTenant(rows, tenantId, "economic_group_members");

    const members: MemberRow[] = rows.map((row) => ({ ...row }));

    return groupOfTenantOn(members, tenantId, day);
  }

  // B-APP-ORG-2S (1.8.3 §2.3) — grava a provisória num par, sob o GUC do pátio dele.
  private async writeTemporaryPassword(
    tx: Prisma.TransactionClient,
    pair: ResetPair,
    email: string,
    password: { readonly password_hash: string; readonly password_algorithm: string; readonly written_at: Date },
  ): Promise<void> {
    await setTenantRlsContext(tx, pair.tenantId);
    await new LocalAuthCredentialRepository(tx).upsertTemporaryPassword({
      tenant_id: pair.tenantId,
      user_id: pair.userId,
      email,
      password_hash: password.password_hash,
      password_algorithm: password.password_algorithm,
      password_updated_at: password.written_at,
    });
  }

  // B-APP-ORG-2S (1.8.3 §2.2, auditoria) — no outro pátio atingido: o técnico DAQUELE pátio e o NOME do pátio
  // que gerou. Sem identificador de outro pátio, sem o ator de fora, sem valor nem hash.
  private async recordPeerResetAudit(
    tx: Prisma.TransactionClient,
    pair: ResetPair,
    originPatioName: string,
  ): Promise<void> {
    await setTenantRlsContext(tx, pair.tenantId);
    await this.recordAudit(tx, {
      tenantId: pair.tenantId,
      actorId: null,
      actorType: "system",
      action: "user.password_reset_by_group_patio",
      resourceType: "user",
      resourceId: pair.userId,
      outcome: "success",
      severity: "warning",
      metadata: { origin_patio_name: originPatioName },
    });
  }

  // B-USERS-ACESSO-SEG (P-SEG-2) — a marca da senha provisória do PAR. Pré-condição do chamador: o GUC
  // de tenant da organização do par já está posto na transação (local_auth_credentials tem RLS).
  private async mustChangePassword(
    tx: Prisma.TransactionClient,
    tenantId: string,
    userId: string,
  ): Promise<boolean> {
    const rows = await tx.$queryRaw<Array<{ must_change_password: boolean }>>`
      SELECT must_change_password FROM local_auth_credentials
      WHERE tenant_id = ${tenantId}::uuid AND user_id = ${userId}::uuid
    `;

    return rows.some((row) => row.must_change_password);
  }

  private async recordAudit(
    tx: Prisma.TransactionClient,
    input: Parameters<EnterpriseAuditLogService["record"]>[0],
  ): Promise<void> {
    if (!this.createAuditLogRepository) {
      return;
    }

    await new EnterpriseAuditLogService(this.createAuditLogRepository(tx)).record(input);
  }
}

export function identityLinkError(
  statusCode: number,
  code: string,
  reason: string,
  message: string,
): IdentityLinkError {
  return { statusCode, code, reason, message };
}

// B-USERS-ACESSO-SEG (P-SEG-2) — o mesmo código e motivo da troca de organização (core-saas).
export function passwordChangeRequiredError(): IdentityLinkError {
  return identityLinkError(
    403,
    "FORBIDDEN",
    "password_change_required",
    "Password change is required before this action.",
  );
}

// B-USERS-ACESSO-SEG (S1, P-SEG-1 / UEM-03) — a recusa da D-USERS-1: código e mensagem FIXOS. Revela só o
// que a decisão do dono já revela (que o usuário tem acesso a outra organização), nunca qual.
export function identityLinkedElsewhereError(): IdentityLinkError {
  return identityLinkError(
    409,
    "CONFLICT",
    "identity_linked_elsewhere",
    "This user also has access to another organization. Only the user can change this password.",
  );
}

// P-RESET-AUTORIDADE — o alvo tem papel de plataforma (`isPlatformRole`): o administrador da organização
// não o alcança. Código e mensagem FIXOS; nada da causa sai.
export function targetNotManageableError(): IdentityLinkError {
  return identityLinkError(
    403,
    "FORBIDDEN",
    "target_not_manageable",
    "This account cannot be managed by an organization administrator.",
  );
}

// B-USERS-ACESSO-SEG (S1, UEM-03) — o reset que não pôde terminar com segurança (trava ou transação
// estourou o orçamento, identidade do par ilegível, falha do banco): código e mensagem FIXOS, sem
// nada da causa. Nada mudou (a transação desfez).
export function resetUnavailableError(): IdentityLinkError {
  return identityLinkError(
    503,
    "SERVICE_UNAVAILABLE",
    "reset_unavailable",
    "The password reset could not be completed. Nothing was changed; try again.",
  );
}

function administrativeSecurityUnavailable(): IdentityLinkError {
  return identityLinkError(503, "SERVICE_UNAVAILABLE", "account_security_unavailable", "Account security is unavailable.");
}

// O prazo da transação do reset venceu → 503 fixo (a verificação não vale mais).
function assertDeadline(deadline: number): void {
  if (Date.now() >= deadline) {
    throw resetUnavailableError();
  }
}

// O erro de domínio deste serviço é um objeto simples (identityLinkError), não uma instância de Error:
// reconhecido pela forma, como o sendRouteError o reconhece.
function isIdentityLinkError(error: unknown): error is IdentityLinkError {
  if (typeof error !== "object" || error === null) {
    return false;
  }

  const candidate = error as Partial<Record<keyof IdentityLinkError, unknown>>;

  return (
    typeof candidate.statusCode === "number" &&
    typeof candidate.code === "string" &&
    typeof candidate.reason === "string" &&
    typeof candidate.message === "string"
  );
}

function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }

  const candidate = error as { readonly code?: unknown };

  return candidate.code === "P2002" || candidate.code === "23505";
}

// Runtime lazy (espelho de getSessionAdminService): resolve Prisma + o serviço de login real.
let identityLinkServicePromise: Promise<IdentityLinkService> | undefined;

export function getIdentityLinkService(): Promise<IdentityLinkService> {
  identityLinkServicePromise ??= createIdentityLinkService();

  return identityLinkServicePromise;
}

async function createIdentityLinkService(): Promise<IdentityLinkService> {
  const [{ prisma }, { AuditLogRepository }, { getLocalAuthLoginService }] = await Promise.all([
    import("../../../database/prisma.js"),
    import("../../core-saas/repositories/index.js"),
    import("../auth-runtime.js"),
  ]);

  return new IdentityLinkService(
    prisma,
    async (input) => (await getLocalAuthLoginService()).authenticateLocalCredential(input),
    (tx) => new AuditLogRepository(tx),
  );
}
