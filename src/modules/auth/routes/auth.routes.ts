import { sendPasswordWorkBusy } from "../../../infra/http/password-work.js";
import { Router, type Request, type Response } from "express";

import {
  getAccountSecurityService,
  getEmailChangeService,
  getAuthSessionService,
  getLocalAuthLoginService,
  resolveKnownRolePermissions,
} from "../auth-runtime.js";
import {
  getAccessTokenExpiresInSeconds,
  signAccessToken,
} from "../services/jwt.service.js";
import { AnonymousLoginService, loginIpBucketKey } from "../services/anonymous-login.service.js";
import { LOGIN_IP_BUCKET } from "../anonymous-login.constants.js";
import {
  InMemoryTokenBucketStore,
  TokenBucket,
  type TokenBucketConfig,
  type TokenBucketStore,
} from "../../portal-shared/token-bucket.js";
import { env } from "../../../config/env.js";
import { resolveMobileAppChannel } from "../../mobile/mobile-access.js";
import { readSessionMobileYardAccess, type SessionIdentity } from "../../mobile/mobile-yard-access-reader.js";
import { apiClientIp } from "../../../infra/http/client-ip.js";
import { rateLimitAddress } from "../../../infra/http/rate-limit-address.js";
import {
  attachAuthenticatedActor,
  getAuthenticatedActor,
} from "../middleware/authenticated-actor.middleware.js";
import type { AuthSessionService, RenewalBinding } from "../services/auth-session.service.js";
import {
  getIdentityLinkService,
  resetUnavailableError,
  type IdentityLinkError,
  type IdentityLinkService,
} from "../services/identity-link.service.js";
import {
  LoginSuccessAuditError,
  type AnonymousCandidateResult,
  type LocalAuthLoginService,
  type LoginAuditGate,
  type LoginSuccessAuditDetails,
  type LoginSuccessAudit,
} from "../services/local-auth-login.service.js";
import type { LocalAuthLoginResult } from "../types/auth.types.js";
import type { verifyPassword } from "../services/password.service.js";
import type { ICoreSaasService } from "../../core-saas/services/core-saas-service.interface.js";
import { publishAuditLogCreated } from "../../core-saas/audit/audit-log.service.js";
import { grantEndedByGroupExit } from "../../core-saas/services/grant-group-guard.js";
import { CoreSaasError } from "../../core-saas/types/core-saas.types.js";
import {
  createPersistentRbacContextMiddleware,
  type PersistentAuthorizationResolver,
} from "../../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../../core-saas/middleware/tenant-context.middleware.js";
import { readRouteParam, sendRouteError } from "../../core-saas/routes/http.js";
import { canManageUserTarget, canReadUserTarget } from "../../core-saas/access-scope/user-access-scope.js";
import { resolveUserTargetReach } from "../../core-saas/access-scope/user-target-reach.js";
import { readSqlState } from "../repositories/login-candidates.repository.js";
import { resolveAccessTokenScope } from "../services/access-token-scope.js";
import {
  AccountSecurityError,
  type AccountSecurityService,
  type SecondFactorSessionOpener,
  type SecurityLoginPair,
} from "../services/account-security.service.js";
import type { SecondFactorMethod } from "../services/second-factor-policy.js";
import {
  clearTrustedBrowserCookie,
  isTrustedBrowserOrigin,
  readTrustedBrowserSecret,
  setTrustedBrowserCookie,
} from "../services/trusted-browser-cookie.js";
import type { AuthorityMobileAuthService } from "../../authority/authority-mobile-auth.js";

// Permissões efetivas dos papéis do usuário — a MESMA resolução que o backend usa
// no RBAC (tenant-context). Vai no corpo do login para o frontend derivar os guards
// da fonte de verdade (catálogo), em vez de um mapa hardcoded que sai de sincronia.
function resolveLoginPermissions(roleKeys: readonly string[]): string[] {
  return resolveKnownRolePermissions(roleKeys);
}

// B-APP-SO-CAMPO (fix d14appxfix) — a decisão de quem entra no app também vai em login/renovação/leitura de sessão,
// na mesma forma do bootstrap (`access.channel.mobile_app`). O app lê o bootstrap como fonte; estes corpos publicam a
// decisão para o ciclo inteiro da sessão, com o mesmo resolvedor fail-closed do servidor.
async function buildMobileAppAccess(permissions: readonly string[], roles: readonly string[], identity: SessionIdentity | null) {
  const yard = await readSessionMobileYardAccess(identity);
  return {
    channel: {
      mobile_app: yard.enabled
        ? { allowed: true, reason: null }
        : resolveMobileAppChannel(permissions, { roles, adminEntry: env.MOBILE_APP_ADMIN_ENTRY }),
    },
    yard,
  };
}

// B-LEG-M11-05F (E3-2a.3) — o 503 do 2º fator não pode ser mudo: a CLASSE e o motivo do erro vão no log
// da requisição (logger único, com saneador), nunca o segredo nem o token.
function logSecondFactorCheckFailure(request: Request, error: unknown): void {
  request.log?.warn(
    {
      errorClass: error instanceof Error ? error.name : typeof error,
      reason: error instanceof Error ? error.message : "unknown",
    },
    "Second factor check unavailable.",
  );
}

type AuthRouterOptions = {
  readonly getEmailChangeService?: typeof getEmailChangeService;
  readonly getLoginService?: () => Promise<LocalAuthLoginService>;
  readonly getSessionService?: () => Promise<AuthSessionService>;
  readonly getAccountSecurityService?: () => Promise<AccountSecurityService>;
  readonly signAccessToken?: typeof signAccessToken;
  readonly getAccessTokenExpiresInSeconds?: typeof getAccessTokenExpiresInSeconds;
  readonly getCoreSaasService?: () => Promise<ICoreSaasService>;
  // B-O6R-01 (§6) — serviço do login sem organização; injetável nos testes (espião do contador
  // de scrypt, relógio, sleep). O default compõe o core-saas + o serviço de login reais.
  readonly getAnonymousLoginService?: () => Promise<AnonymousLoginService>;
  // B-O6R-07a (§3.5) — freio por IP das DUAS vias de POST /login. Tudo injetável para teste
  // (store, parâmetros, relógio e extrator de IP); em produção nada disto é passado e valem os
  // defaults: LOGIN_IP_BUCKET, Date.now e o IP do SOCKET.
  readonly loginIpRateLimit?: {
    readonly store?: TokenBucketStore;
    readonly config?: TokenBucketConfig;
    readonly clock?: () => number;
    readonly resolveClientIp?: (request: Request) => string;
  };
  // B-USERS-ACESSO-SEG (S1) — o serviço de identidade do reset por administrador; injetável para o
  // teste medir sob o papel efêmero. Resolvido só quando a rota do reset é chamada (o modo memória e os
  // testes sem banco não o tocam).
  readonly getIdentityLinkService?: () => Promise<IdentityLinkService>;
  // B-USERS-ACESSO-SEG (S1) — o resolvedor do RBAC persistente da rota do reset; injetável para o teste
  // ligá-lo ao papel efêmero (createPersistentAuthorizationResolver). Em produção nada é passado e vale o
  // padrão do middleware (o cliente global, com CORE_SAAS_PERSISTENCE=prisma).
  readonly resolvePersistentAuthorization?: PersistentAuthorizationResolver;
  // B-APP-AUTORIDADE-a (M-02) — o emissor de sessão MÓVEL da AUTORIDADE, resolvido lazy só quando o shape do
  // POST /login é o de username (login ÚNICO). Ausente (produção deste app) → a via MÓVEL responde 500 fechado
  // (o BFF móvel é deploy separado; só os testes o injetam).
  readonly getAuthorityMobileAuthService?: () => Promise<AuthorityMobileAuthService>;
  // B-SENHA-CONVITE (F2, CA-09) — quantos proxies confiáveis acrescentam entrada ao X-Forwarded-For antes do
  // app. Só para os testes da porta pública injetarem o número medido; em produção vale o padrão (`env`).
  readonly trustedProxyHops?: number;
};

type SecondFactorSession = {
  readonly pair: SecurityLoginPair;
  readonly login: Awaited<ReturnType<AuthSessionService["createSession"]>>;
};

type LoginRequestBody = {
  readonly tenantId?: unknown;
  readonly email?: unknown;
  readonly password?: unknown;
};

type RefreshRequestBody = {
  readonly refreshToken?: unknown;
  readonly refresh_token?: unknown;
  // B-APP-SESSAO-RENOVA (S5) — a prova de posse do reenvio: o 1º envio leva o compromisso, os reenvios a prova.
  readonly renewalCommit?: unknown;
  readonly renewalProof?: unknown;
};

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function createAuthRouter(options: AuthRouterOptions = {}): Router {
  const router = Router();
  const resolveEmailChangeService = options.getEmailChangeService ?? getEmailChangeService;
  const resolveLoginService = options.getLoginService ?? getLocalAuthLoginService;
  const resolveSessionService = options.getSessionService ?? getAuthSessionService;
  const resolveAccountSecurityService = options.getAccountSecurityService ?? getAccountSecurityService;
  const issueAccessToken = options.signAccessToken ?? signAccessToken;
  const resolveTokenExpiration =
    options.getAccessTokenExpiresInSeconds ?? getAccessTokenExpiresInSeconds;
  const resolveCoreSaasService = options.getCoreSaasService;
  const resolveIdentityLinkService = options.getIdentityLinkService ?? getIdentityLinkService;
  const resolveAuthorityMobileAuthService = options.getAuthorityMobileAuthService;

  // B-O6R-01 (§6) — o serviço anônimo é cacheado por router: o balde por e-mail vive entre
  // requisições. Sem core-saas configurado não há fonte de candidatos → o login sem tenantId
  // responde 400 (abaixo).
  let defaultAnonymousLoginService: AnonymousLoginService | undefined;
  const resolveAnonymousLoginService =
    options.getAnonymousLoginService ??
    (async (): Promise<AnonymousLoginService> => {
      if (!defaultAnonymousLoginService) {
        const coreSaasService = await resolveCoreSaasService!();
        const loginService = await resolveLoginService();

        defaultAnonymousLoginService = new AnonymousLoginService({
          runLocked: loginService.runAnonymousLocked,
          listCandidates: (email) => coreSaasService.listLoginCandidates(email),
          verifyCandidate: (
            tenantId: string,
            email: string,
            password: string,
            verifyPasswordFn: typeof verifyPassword,
          ): Promise<AnonymousCandidateResult> =>
            loginService.verifyAnonymousCandidate(
              { tenant_id: tenantId, email, password },
              verifyPasswordFn,
            ),
          finalizeSuccess: (tenantId, credentialId, user, roleCount, auditContext, auditGate) =>
            loginService.finalizeAnonymousLogin(tenantId, credentialId, user, roleCount, auditContext, auditGate),
          // B-O6R-07a CICLO 2 (C2·3) — cobrança única pós-veredicto da falha anônima.
          registerFailure: (tenantId, credentialId, email, auditContext) =>
            loginService.registerAnonymousFailure(tenantId, credentialId, email, auditContext),
        });
      }

      return defaultAnonymousLoginService;
    });

  // B-O6R-07a (§3.5) — balde por IP, cacheado por router (vive entre requisições, como o balde
  // por e-mail do B01). TokenBucket REUSADO de portal-shared: zero dependência nova.
  const loginIpRateLimit = options.loginIpRateLimit ?? {};
  const loginIpBucket = new TokenBucket(
    loginIpRateLimit.store ?? new InMemoryTokenBucketStore(),
    loginIpRateLimit.config ?? LOGIN_IP_BUCKET,
  );
  const loginIpClock = loginIpRateLimit.clock ?? Date.now;
  // B-SENHA-CONVITE (F2, CA-09) — IP real atrás do balanceador: com 1 salto, a última entrada do
  // X-Forwarded-For é escrita pelo balanceador e não pode ser forjada. Sem saltos, o cabeçalho é ignorado.
  const trustedProxyHops = options.trustedProxyHops ?? env.BILLING_WEBHOOK_TRUSTED_PROXY_HOPS;
  const resolveLoginClientIp =
    loginIpRateLimit.resolveClientIp ?? ((request: Request) => readSocketIp(request, trustedProxyHops));
  const recoveryBucket = new TokenBucket(new InMemoryTokenBucketStore(), {
    capacity: 5,
    refillTokens: 5,
    refillIntervalMs: 60 * 60 * 1000,
  });

  // Balde próprio da conclusão da recuperação, por endereço real: atrás do balanceador, o endereço vem da entrada que ele
  // acrescenta ao X-Forwarded-For (mesma leitura e mesmo número de saltos confiáveis do webhook de cobrança); o que o
  // cliente escreve no cabeçalho não conta.
  const recoveryCompleteBucket = new TokenBucket(new InMemoryTokenBucketStore(), {
    capacity: 20,
    refillTokens: 20,
    refillIntervalMs: 15 * 60 * 1000,
  });

  // O aceite de convite tem balde próprio para não permitir cálculo ilimitado por endereço.
  const invitationAcceptBucket = new TokenBucket(new InMemoryTokenBucketStore(), {
    capacity: 20,
    refillTokens: 20,
    refillIntervalMs: 15 * 60 * 1000,
  });

  const consumeSecondFactorIpBucket = (request: Request, response: Response): boolean => {
    const clientIp = resolveLoginClientIp(request);
    const key = loginIpBucketKey(env.JWT_SECRET, clientIp);
    const now = loginIpClock();
    if (!loginIpBucket.wouldAllow(key, now)) {
      response.status(429).json({ error: { code: "RATE_LIMITED", message: "Too many attempts. Try again later." } });
      return false;
    }
    loginIpBucket.consume(key, now);
    return true;
  };

  // Abre a sessão DENTRO da unidade travada do 2º fator (`tx`): ela nasce junto com o consumo do passe ou não nasce.
  const secondFactorSessionOpener = async (request: Request): Promise<SecondFactorSessionOpener<SecondFactorSession>> => {
    const sessions = await resolveSessionService();
    return async (pair, method, tx) => {
      if (tx && (await grantEndedByGroupExit(tx, { tenantId: pair.tenant.id, userId: pair.user.id }))) {
        // A sessão, o consumo do desafio e a auditoria de sucesso compartilham a transação.
        throw new AccountSecurityError("invalid_or_expired_challenge", 401);
      }
      return {
        pair,
        login: await (tx ? sessions.within(tx) : sessions).createSession({
          tenant_id: pair.tenant.id,
          user_id: pair.user.id,
          user_agent: readHeader(request.headers["user-agent"]),
          ip_address: request.ip,
          second_factor_method: method,
        }),
      };
    };
  };

  // B-MFA-CONFIAR-30 — a entrada sem código, por navegador de confiança. Só depois da senha certa (ou da sessão, na troca
  // de organização) e com a exigência `verify`. `null` = segue para o código, como sempre.
  const openTrustedBrowserSession = async (
    request: Request,
    response: Response,
    security: AccountSecurityService,
    input: {
      readonly tenantId: string;
      readonly userId: string;
      readonly passwordCheckedSince?: number;
      readonly loginAudit?: LoginSuccessAudit;
    },
  ): Promise<SecondFactorSession["login"] | null> => {
    if (!isTrustedBrowserOrigin(request)) return null;
    const secret = readTrustedBrowserSecret(request, input.tenantId, input.userId);
    if (secret === null) return null;
    const outcome = await security.openTrustedBrowserLogin({ ...input, secret }, await secondFactorSessionOpener(request));
    if (outcome.kind === "opened") return outcome.session.login;
    if (outcome.kind === "not_trusted") {
      clearTrustedBrowserCookie(response, input.tenantId, input.userId);
      return null;
    }
    // Só a classe do erro e o código do banco: nunca a mensagem, o cookie nem o segredo.
    if (outcome.error !== undefined) {
      request.log?.warn(
        {
          errorClass: outcome.error instanceof Error ? outcome.error.name : typeof outcome.error,
          sqlState: readSqlState(outcome.error),
        },
        "Trusted browser check unavailable.",
      );
    }
    return null;
  };

  const sendCompletedSecondFactorLogin = async (input: {
    session: SecondFactorSession | undefined;
    method: SecondFactorMethod;
    request: Request;
    response: Response;
    recoveryCodesRemaining?: number;
    recoveryCodes?: readonly string[];
  }): Promise<void> => {
    if (!input.session) throw new AccountSecurityError("invalid_or_expired_challenge", 401);
    const { pair, login: loginSession } = input.session;
    const roleKeys = pair.roles.map((role) => role.key);
    const tokenScope = resolveAccessTokenScope(pair.mustChangePassword, roleKeys, !!loginSession.personalData?.bloqueado);
    let identityId: string | null = null;
    if (resolveCoreSaasService) {
      try {
        identityId = await (await resolveCoreSaasService()).resolveIdentityForUser({
          tenantId: pair.tenant.id,
          userId: pair.user.id,
        });
      } catch {
        identityId = null;
      }
    }
    const accessToken = await issueAccessToken({
      user_id: pair.user.id,
      tenant_id: pair.tenant.id,
      email: pair.user.email,
      roles: tokenScope.roles,
      ...(tokenScope.scope ? { scope: tokenScope.scope } : {}),
      ...(identityId ? { identity_id: identityId } : {}),
      session_id: loginSession.sessionId,
    });
    const accessTokenExpiresIn = resolveTokenExpiration();
    input.response.status(200).json({
      data: {
        authenticated: true,
        personalData: loginSession.personalData ?? null,
        access_token: accessToken,
        accessToken,
        token_type: "Bearer",
        tokenType: "Bearer",
        expires_in: accessTokenExpiresIn,
        expiresIn: accessTokenExpiresIn,
        refresh_token: loginSession.refreshToken,
        refreshToken: loginSession.refreshToken,
        refresh_expires_at: loginSession.refreshTokenExpiresAt.toISOString(),
        refreshExpiresAt: loginSession.refreshTokenExpiresAt.toISOString(),
        refresh_expires_in: loginSession.refreshTokenExpiresIn,
        refreshExpiresIn: loginSession.refreshTokenExpiresIn,
        session_id: loginSession.sessionId,
        sessionId: loginSession.sessionId,
        user: pair.user,
        tenant: pair.tenant,
        must_change_password: tokenScope.scope === "password_change",
        roles: tokenScope.restricted ? [] : pair.roles,
        permissions: tokenScope.restricted ? [] : resolveLoginPermissions(tokenScope.roles),
        access: await buildMobileAppAccess(
          tokenScope.restricted ? [] : resolveLoginPermissions(tokenScope.roles), tokenScope.roles,
          tokenScope.restricted ? null : { tenantId: pair.tenant.id, userId: pair.user.id },
        ),
        second_factor: {
          method: input.method,
          ...(input.recoveryCodesRemaining !== undefined
            ? { recovery_codes_remaining: input.recoveryCodesRemaining }
            : {}),
        },
        ...(input.recoveryCodes ? { recovery_codes: input.recoveryCodes } : {}),
      },
    });
  };

  router.post("/login", async (request, response) => {
    const requestStartedAt = Date.now();
    try {
      // O freio por IP vem ANTES de qualquer trabalho — parse de corpo incluso: corpo malformado
      // em volume não pode ser a via barata de contornar o freio. Sem oráculo de conta: o 429 fala
      // do volume da PRÓPRIA origem, não da existência de e-mail ou organização.
      const clientIp = resolveLoginClientIp(request);
      const ipBucketKey = loginIpBucketKey(env.JWT_SECRET, clientIp);
      const ipBucketNowMs = loginIpClock();

      if (!loginIpBucket.wouldAllow(ipBucketKey, ipBucketNowMs)) {
        response.status(429).json({
          error: {
            code: "RATE_LIMITED",
            message: "Too many attempts. Try again later.",
          },
        });
        return;
      }

      loginIpBucket.consume(ipBucketKey, ipBucketNowMs);

      // B-APP-AUTORIDADE-a (M-02) — desvio do shape AUTORIDADE ANTES de qualquer parse ERP. O freio por IP acima já
      // cobrou a via MÓVEL (mesmo balde, mais restritivo vence com o rate do próprio serviço móvel). O shape
      // AMBÍGUO (username E email) FECHA EM FALHA (401 uniforme, sem oráculo de qual conta existe), e o shape ERP
      // (email sem username) segue o parser existente — a fatia a NÃO altera NENHUM caminho ERP.
      const authorityMobileInput = parseAuthorityMobileLoginBody(request.body);
      if (authorityMobileInput.kind === "ambiguous") {
        sendAuthorityAuthenticationFailed(response);
        return;
      }
      if (authorityMobileInput.kind === "authority") {
        if (!resolveAuthorityMobileAuthService) {
          response.status(500).json({
            error: {
              code: "INTERNAL_SERVER_ERROR",
              message: "Unable to process login.",
            },
          });
          return;
        }
        const mobileService = await resolveAuthorityMobileAuthService();
        const mobileResult = await mobileService.login({
          username: authorityMobileInput.username,
          password: authorityMobileInput.password,
          challengeId: authorityMobileInput.challengeId,
          solution: authorityMobileInput.solution,
          ip: clientIp,
          userAgent: readHeader(request.headers["user-agent"]),
        });
        if (mobileResult.kind === "authenticated") {
          response.status(200).json({
            data: {
              principal_kind: "authority",
              authorityName: mobileResult.response.authorityName,
              locationNoticeRequired: mobileResult.response.locationNoticeRequired,
              session: mobileResult.response.session,
            },
          });
        } else if (mobileResult.kind === "invalid") {
          sendAuthorityAuthenticationFailed(response);
        } else if (mobileResult.kind === "rate_limited") {
          response.status(429).json({
            error: {
              code: "RATE_LIMITED",
              message: "Too many attempts. Try again later.",
            },
          });
        } else {
          // challenge_failed — a razão NUNCA vaza (só vai ao PortalAccessLog).
          response.status(400).json({ error: { code: "CHALLENGE_FAILED" } });
        }
        return;
      }

      const parsedBody = parseLoginRequestBody(request.body);

      if (!parsedBody.ok) {
        response.status(400).json({
          error: {
            code: "BAD_REQUEST",
            message: parsedBody.message,
          },
        });
        return;
      }

      const checkSecondFactor = async (
        tenantId: string, userId: string, roleKeys: readonly string[], tx?: Parameters<LoginAuditGate>[2],
      ) => {
        try {
          const security = await resolveAccountSecurityService();
          const requirement = await security.resolveLoginSecondFactor({
            tenantId, userId, roleKeys, rolePermissions: resolveLoginPermissions(roleKeys),
          }, tx);
          return { ok: true as const, security, requirement };
        } catch (error) {
          return { ok: false as const, error };
        }
      };
      let secondFactor: Awaited<ReturnType<typeof checkSecondFactor>> | undefined;
      let loginAudit: LoginSuccessAuditDetails | undefined;
      const completion: { audit?: LoginSuccessAudit } = {};
      const checkMfa = env.CORE_SAAS_PERSISTENCE === "prisma" || options.getAccountSecurityService;
      const gate: LoginAuditGate = async (audit, roleKeys, tx) => {
        completion.audit = audit;
        if (checkMfa) {
          secondFactor = await checkSecondFactor(audit.tenantId, audit.userId, roleKeys, tx);
          if (secondFactor.ok) {
            const { tenantId: _tenantId, userId: _userId, ...details } = audit;
            loginAudit = details;
          }
        }
        return false;
      };

      let resolvedTenantId = parsedBody.tenantId;
      let loginResult: LocalAuthLoginResult;

      if (!resolvedTenantId) {
        // B-O6R-01 (§6.2) — login SEM organização (Forma B): o e-mail nunca decide (I1); a
        // credencial decide, sob balde por e-mail, teto de candidatos e piso de latência. O
        // antigo fallback por listTenantsForUserEmail (Ω6R-TEN-001) foi removido.
        if (!resolveCoreSaasService) {
          response.status(400).json({ error: { code: "BAD_REQUEST", message: "tenantId is required." } });
          return;
        }

        const anonymousLoginService = await resolveAnonymousLoginService();
        const outcome = await anonymousLoginService.attempt({
          email: parsedBody.email,
          password: parsedBody.password,
          ipAddress: request.ip,
          userAgent: readHeader(request.headers["user-agent"]),
          auditGate: gate,
        });

        if (outcome.kind === "rate_limited") {
          response.status(429).json({
            error: {
              code: "RATE_LIMITED",
              message: "Too many attempts. Try again later.",
            },
          });
          return;
        }

        if (outcome.kind === "tenant_id_required") {
          response.status(400).json({
            error: {
              code: "TENANT_ID_REQUIRED",
              message: "tenantId is required for this email.",
            },
          });
          return;
        }

        if (outcome.kind === "invalid") {
          // 401 UNIFORME — o mesmo corpo do login direcionado, inclusive com candidato em lock
          // (o 423 não existe no caminho anônimo).
          response.status(401).json({
            error: {
              code: "INVALID_CREDENTIALS",
              message: "Invalid credentials.",
            },
          });
          return;
        }

        if (outcome.kind === "selection_required") {
          // SOMENTE as organizações PROVADAS pela credencial.
          response.status(409).json({
            error: {
              code: "TENANT_SELECTION_REQUIRED",
              message: "Credential matches more than one organization. Choose one.",
              tenants: outcome.tenants,
            },
          });
          return;
        }

        resolvedTenantId = outcome.tenantId;
        loginResult = outcome.login;
      } else {
        const loginService = await resolveLoginService();

        loginResult = await loginService.authenticateLocalCredential({
          tenant_id: resolvedTenantId,
          email: parsedBody.email,
          password: parsedBody.password,
          request_id: readRequestId(request),
          correlation_id: readHeader(request.headers["x-correlation-id"]) ?? readRequestId(request),
          ip_address: request.ip,
          user_agent: readHeader(request.headers["user-agent"]),
        }, gate);
      }

      if (!loginResult.ok) {
        if ((loginResult as { reason: string }).reason === "tenant_suspended") {
          response.status(403).json({
            error: {
              code: "FORBIDDEN",
              reason: "tenant_suspended",
              message: "Organization is suspended.",
            },
          });
          return;
        }

        if (loginResult.reason === "locked") {
          response.status(423).json({
            error: {
              code: "ACCOUNT_LOCKED",
              message: "Account is locked.",
            },
          });
          return;
        }

        if (loginResult.reason === "inactive") {
          response.status(403).json({
            error: {
              code: "FORBIDDEN",
              reason: "user_inactive",
              message: "User is inactive.",
            },
          });
          return;
        }

        response.status(401).json({
          error: {
            code: "INVALID_CREDENTIALS",
            message: "Invalid credentials.",
          },
        });
        return;
      }

      // B-O6R-01 (§3.5) — claim identity_id (dica de roteamento; nunca fonte de GUC/
      // autorização). Falha na resolução = claim omitido: o token sem claim resolve por par.
      let identityId: string | null = null;

      if (resolveCoreSaasService) {
        try {
          identityId = await (
            await resolveCoreSaasService()
          ).resolveIdentityForUser({
            tenantId: loginResult.user.tenant_id,
            userId: loginResult.user.id,
          });
        } catch {
          identityId = null;
        }
      }

      const roleKeys = loginResult.roles.map((role) => role.key);
      let trustedSession: SecondFactorSession["login"] | null = null;
      if (checkMfa) {
        try {
          const decision = secondFactor ?? await checkSecondFactor(loginResult.user.tenant_id, loginResult.user.id, roleKeys);
          if (!decision.ok) throw decision.error;
          const { security, requirement } = decision;
          if (requirement === "verify") {
            trustedSession = await openTrustedBrowserSession(request, response, security, {
              tenantId: loginResult.user.tenant_id,
              userId: loginResult.user.id,
              passwordCheckedSince: requestStartedAt,
              loginAudit: completion.audit,
            });
          }
          if (requirement !== "none" && !trustedSession) {
            const challenge = await security.issueLoginChallenge({
              tenantId: loginResult.user.tenant_id,
              userId: loginResult.user.id,
              purpose: requirement,
              origin: "login",
              loginAudit,
              ipAddress: request.ip,
              userAgent: readHeader(request.headers["user-agent"]),
            });
            sendSecondFactorRequirement(response, requirement, challenge, "login");
            return;
          }
        } catch (error) {
          if (error instanceof AccountSecurityError) {
            if (error.statusCode === 503) {
              logSecondFactorCheckFailure(request, error);
            }
            sendAccountSecurityError(response, error);
            return;
          }
          logSecondFactorCheckFailure(request, error);
          response.status(503).json({ error: { code: "SERVICE_UNAVAILABLE", reason: "second_factor_check_unavailable", message: "Unable to confirm the second factor now." } });
          return;
        }
      }
      // B-USERS-SEG-DESATIVADO (P-SESSAO-VIVA) — a sessão nasce ANTES do token, para o token carregá-la (`sid`).
      // Se a assinatura falhar depois, sobra uma sessão sem token entregue, que vence sozinha (R4 do plano).
      const audit = completion.audit;
      let loginSession: Awaited<ReturnType<AuthSessionService["createSession"]>>;
      try {
        const sessions = await resolveSessionService();
        // A entrada por navegador de confiança já abriu a sessão e já gravou o registro de entrada.
        loginSession = trustedSession ?? await sessions.createSession({
          tenant_id: loginResult.user.tenant_id,
          user_id: loginResult.user.id,
          user_agent: readHeader(request.headers["user-agent"]),
          ip_address: request.ip,
        }, audit && (async (tx) => {
          return (await resolveLoginService()).recordSessionLogin(audit, true, tx);
        }));
      } catch (error) {
        if (audit) {
          try {
            const failure = await (await resolveLoginService()).recordSessionLogin(audit, false);
            await publishAuditLogCreated(failure);
          } catch { /* preserva o erro original */ }
        }
        throw error;
      }
      const tokenScope = resolveAccessTokenScope(loginResult.mustChangePassword, roleKeys, !!loginSession.personalData?.bloqueado);
      const accessToken = await issueAccessToken({
        user_id: loginResult.user.id,
        tenant_id: loginResult.user.tenant_id,
        email: loginResult.user.email,
        roles: tokenScope.roles,
        ...(tokenScope.scope ? { scope: tokenScope.scope } : {}),
        ...(identityId ? { identity_id: identityId } : {}),
        session_id: loginSession.sessionId,
      });
      const accessTokenExpiresIn = resolveTokenExpiration();
      // O corpo devolve a MESMA sessão que o token carrega (o `sid`).
      const { sessionId: loginSessionId } = loginSession;

      response.status(200).json({
        data: {
          authenticated: true,
          personalData: loginSession.personalData ?? null,
          access_token: accessToken,
          accessToken,
          token_type: "Bearer",
          tokenType: "Bearer",
          expires_in: accessTokenExpiresIn,
          expiresIn: accessTokenExpiresIn,
          refresh_token: loginSession.refreshToken,
          refreshToken: loginSession.refreshToken,
          refresh_expires_at: loginSession.refreshTokenExpiresAt.toISOString(),
          refreshExpiresAt: loginSession.refreshTokenExpiresAt.toISOString(),
          refresh_expires_in: loginSession.refreshTokenExpiresIn,
          refreshExpiresIn: loginSession.refreshTokenExpiresIn,
          session_id: loginSessionId,
          sessionId: loginSessionId,
          user: loginResult.user,
          tenant: loginResult.tenant,
          // P-SESSAO-RESTRITA — o corpo segue o token (mesma decisão do helper, falha fechada).
          must_change_password: tokenScope.scope === "password_change",
          roles: tokenScope.restricted ? [] : loginResult.roles,
          permissions: tokenScope.restricted ? [] : resolveLoginPermissions(tokenScope.roles),
          access: await buildMobileAppAccess(
            tokenScope.restricted ? [] : resolveLoginPermissions(tokenScope.roles),
            tokenScope.roles,
            tokenScope.restricted ? null : { tenantId: loginResult.tenant.id, userId: loginResult.user.id },
          ),
        },
      });
    } catch (error) {
      if (sendPasswordWorkBusy(response, error)) return;
      sendLoginServerError(response);
    }
  });

  router.post("/refresh", async (request, response) => {
    try {
      const refreshToken = parseRefreshTokenRequestBody(request.body);

      if (!refreshToken) {
        response.status(400).json({
          error: {
            code: "BAD_REQUEST",
            message: "refreshToken is required.",
          },
        });
        return;
      }

      const refreshResult = await (await resolveSessionService()).refreshSession(refreshToken, parseRenewalBinding(request.body)); // a prova do reenvio, se veio

      if (!refreshResult.ok) {
        response.status(401).json({
          error: {
            code: "INVALID_REFRESH_TOKEN",
            ...(refreshResult.reason === "second_factor_required" ? { reason: "second_factor_required" } : {}),
            message: "Invalid or expired refresh token.",
          },
        });
        return;
      }

      const refreshRoles = refreshResult.roles ?? [];
      response.status(200).json({
        data: {
          access_token: refreshResult.accessToken,
          accessToken: refreshResult.accessToken,
          token_type: "Bearer",
          tokenType: "Bearer",
          expires_in: refreshResult.accessTokenExpiresIn,
          expiresIn: refreshResult.accessTokenExpiresIn,
          refresh_token: refreshResult.refreshToken,
          refreshToken: refreshResult.refreshToken,
          refresh_expires_at: refreshResult.refreshTokenExpiresAt.toISOString(),
          refreshExpiresAt: refreshResult.refreshTokenExpiresAt.toISOString(),
          refresh_expires_in: refreshResult.refreshTokenExpiresIn,
          refreshExpiresIn: refreshResult.refreshTokenExpiresIn,
          session_id: refreshResult.sessionId,
          sessionId: refreshResult.sessionId,
          personalData: refreshResult.personalData,
          access: await buildMobileAppAccess(resolveLoginPermissions(refreshRoles), refreshRoles, refreshResult.unrestrictedIdentity ?? null),
        },
      });
    } catch {
      response.status(500).json({
        error: {
          code: "INTERNAL_SERVER_ERROR",
          message: "Unable to refresh session.",
        },
      });
    }
  });

  // B-O6R-01 (Ω6R-TEN-001, §6.5) — a troca de organização passa a decidir pelo VÍNCULO
  // explícito, nunca pelo e-mail. O ator vem do middleware JWT (o único lugar que constrói
  // AuthenticatedActor); header legado não alcança este fluxo.
  router.post("/active-tenant", attachAuthenticatedActor(), async (request, response) => {
    if (!resolveCoreSaasService) {
      response.status(501).json({
        error: { code: "NOT_IMPLEMENTED", message: "active-tenant not configured." },
      });
      return;
    }

    const actor = getAuthenticatedActor(request);

    if (!actor) {
      response.status(401).json({
        error: { code: "UNAUTHORIZED", message: "Bearer token required." },
      });
      return;
    }

    const body = isRecord(request.body) ? (request.body as Record<string, unknown>) : {};
    const requestedTenantId = readString(body.tenantId ?? body.tenant_id);

    if (!requestedTenantId) {
      response.status(400).json({
        error: { code: "BAD_REQUEST", message: "tenantId is required." },
      });
      return;
    }

    try {
      const service = await resolveCoreSaasService();
      // Fail-closed (§3.4): ausência de vínculo na organização pedida = 403 — jamais fallback
      // por e-mail. Usuário inativo e organização suspensa também resolvem para null.
      const match = await service.findMembershipForIdentity(actor, requestedTenantId);

      if (!match) {
        response.status(403).json({
          error: { code: "FORBIDDEN", message: "User does not belong to the requested tenant." },
        });
        return;
      }

      let trustedSession: SecondFactorSession["login"] | null = null;
      if (env.CORE_SAAS_PERSISTENCE === "prisma" || options.getAccountSecurityService) {
        try {
          const security = await resolveAccountSecurityService();
          const requirement = await security.resolveLoginSecondFactor({
            tenantId: match.tenant.id,
            userId: match.user.id,
            roleKeys: match.user.roles,
            rolePermissions: resolveLoginPermissions(match.user.roles),
          });
          if (requirement === "verify") {
            // O par vem do Bearer e do vínculo, nunca do cookie.
            trustedSession = await openTrustedBrowserSession(request, response, security, {
              tenantId: match.tenant.id,
              userId: match.user.id,
            });
          }
          if (requirement !== "none" && !trustedSession) {
            const challenge = await security.issueLoginChallenge({
              tenantId: match.tenant.id,
              userId: match.user.id,
              purpose: requirement,
              origin: "tenant_switch",
              ipAddress: request.ip,
              userAgent: readHeader(request.headers["user-agent"]),
            });
            sendSecondFactorRequirement(response, requirement, challenge, "tenant_switch");
            return;
          }
        } catch (error) {
          if (error instanceof AccountSecurityError) {
            if (error.statusCode === 503) {
              logSecondFactorCheckFailure(request, error);
            }
            sendAccountSecurityError(response, error);
            return;
          }
          logSecondFactorCheckFailure(request, error);
          response.status(503).json({ error: { code: "SERVICE_UNAVAILABLE", reason: "second_factor_check_unavailable", message: "Unable to confirm the second factor now." } });
          return;
        }
      }

      let identityId: string | null = null;

      try {
        identityId = await service.resolveIdentityForUser({
          tenantId: match.tenant.id,
          userId: match.user.id,
        });
      } catch {
        identityId = null;
      }

      // P-SESSAO-RESTRITA — a marca do par de DESTINO; ausente (adaptador que não a leu) = restrita.
      // B-USERS-SEG-DESATIVADO (P-SESSAO-VIVA) — mesma inversão do login: a sessão do par de destino nasce antes
      // do token, que a carrega (`sid`).
      const tenantSwitchSession = trustedSession ?? await (
        await resolveSessionService()
      ).createSession({
        tenant_id: match.tenant.id,
        user_id: match.user.id,
        user_agent: readHeader(request.headers["user-agent"]),
        ip_address: request.ip,
      });
      const tokenScope = resolveAccessTokenScope(match.mustChangePassword ?? true, match.user.roles, !!tenantSwitchSession.personalData?.bloqueado);
      const accessToken = await issueAccessToken({
        user_id: match.user.id,
        tenant_id: match.tenant.id,
        email: match.user.email,
        roles: tokenScope.roles,
        ...(tokenScope.scope ? { scope: tokenScope.scope } : {}),
        ...(identityId ? { identity_id: identityId } : {}),
        session_id: tenantSwitchSession.sessionId,
      });
      const accessTokenExpiresIn = resolveTokenExpiration();
      // O corpo devolve a MESMA sessão que o token carrega (o `sid`).
      const { sessionId: tenantSwitchSessionId } = tenantSwitchSession;

      response.status(200).json({
        data: {
          access_token: accessToken,
          accessToken,
          token_type: "Bearer",
          tokenType: "Bearer",
          expires_in: accessTokenExpiresIn,
          expiresIn: accessTokenExpiresIn,
          refresh_token: tenantSwitchSession.refreshToken,
          refreshToken: tenantSwitchSession.refreshToken,
          refresh_expires_at: tenantSwitchSession.refreshTokenExpiresAt.toISOString(),
          refreshExpiresAt: tenantSwitchSession.refreshTokenExpiresAt.toISOString(),
          refresh_expires_in: tenantSwitchSession.refreshTokenExpiresIn,
          refreshExpiresIn: tenantSwitchSession.refreshTokenExpiresIn,
          session_id: tenantSwitchSessionId,
          sessionId: tenantSwitchSessionId,
          personalData: tenantSwitchSession.personalData ?? null,
          tenant: { id: match.tenant.id, name: match.tenant.name },
          user: { id: match.user.id, name: match.user.name, email: match.user.email },
          must_change_password: tokenScope.scope === "password_change",
          roles: [...tokenScope.roles],
          permissions: tokenScope.restricted ? [] : resolveLoginPermissions(tokenScope.roles),
          access: await buildMobileAppAccess(
            tokenScope.restricted ? [] : resolveLoginPermissions(tokenScope.roles),
            tokenScope.roles,
            tokenScope.restricted ? null : { tenantId: match.tenant.id, userId: match.user.id },
          ),
        },
      });
    } catch (error) {
      // B-USERS-ACESSO-SEG (P-SEG-2) — a recusa da sessão da senha provisória sai com o código dela
      // (403 password_change_required, mensagem fixa do serviço). Qualquer outra falha segue no 500
      // genérico, sem a mensagem crua.
      if (error instanceof CoreSaasError && error.statusCode === 403) {
        response.status(403).json({
          error: { code: error.code, reason: error.reason, message: error.message },
        });
        return;
      }

      response.status(500).json({
        error: { code: "INTERNAL_SERVER_ERROR", message: "Unable to switch tenant." },
      });
    }
  });

  // B-USERS-ACESSO-SEG (S1, Emenda 1 — UEM-R2-01) — POST /auth/users/:userId/reset-password: o
  // administrador redefine a senha de um usuário da organização ATIVA dele. A rota monta ela mesma a
  // cadeia (P-SEG-3): ator do JWT (sem ele, 401: cabeçalho legado não chega aqui), contexto de
  // organização, RBAC persistente e users.manage. Corpo vazio; o id do alvo é UUID. A provisória sai SÓ
  // nesta resposta, uma vez (UEM-01), com Cache-Control: no-store. Os erros do serviço saem com o código
  // e a mensagem FIXOS dele; qualquer outra falha vira 503 reset_unavailable (nunca a mensagem crua do
  // tratador genérico — UEM-03).
  router.post(
    "/password-recovery/request",
    async (request, response) => {
      const body = isRecord(request.body) ? request.body : {};
      // B-FECHA-M11-05R — o `tenantId` passou a ser opcional: ausente ou string vazia, o pedido vale só pelo
      // e-mail. Presente, tem de ser string UUID. Tipo errado (número, null, objeto…) é rejeitado com 400, nunca
      // tratado como ausência (`readString` converteria número/null em vazio e abriria o caminho só do e-mail).
      const tenantIdWrongType = body.tenantId !== undefined && typeof body.tenantId !== "string";
      const tenantId = typeof body.tenantId === "string" ? body.tenantId.trim() : "";
      const email = readString(body.email).trim().toLowerCase();
      if (tenantIdWrongType || (tenantId !== "" && !uuidPattern.test(tenantId)) || !isBasicEmail(email)) {
        response.status(400).json({
          error: { code: "BAD_REQUEST", reason: "invalid_request", message: "tenantId and email must be valid." },
        });
        return;
      }
      const nowMs = Date.now();
      // O balde é por IP, não por e-mail: trocar o endereço consultado não contorna o freio.
      const rateKey = loginIpBucketKey(env.JWT_SECRET, `recovery:${readSocketIp(request, trustedProxyHops)}`);
      if (!recoveryBucket.wouldAllow(rateKey, nowMs)) {
        response.status(429).json({
          error: { code: "RATE_LIMITED", reason: "too_many_requests", message: "Try again later." },
        });
        return;
      }
      recoveryBucket.consume(rateKey, nowMs);
      const requestFingerprint = `${readSocketIp(request, trustedProxyHops)}:${readHeader(request.headers["user-agent"]) ?? "unknown"}`;
      const accountSecurity = await resolveAccountSecurityService();
      // A consulta, a gravação e o envio rodam DEPOIS da resposta: o tempo dela não depende de a conta existir.
      const issue = async (): Promise<void> => {
        if (tenantId) {
          await accountSecurity.requestPasswordRecovery(tenantId, email, requestFingerprint);
        } else if (resolveCoreSaasService) {
          // Sem organização: a fonte é a entrada única da consulta por e-mail (a do login sem organização). Sem
          // core-saas configurado não há fonte, e a resposta é a mesma, sem envio.
          const coreSaasSource = resolveCoreSaasService;
          await accountSecurity.requestPasswordRecoveryByEmail(
            email,
            async (value) => (await coreSaasSource()).listLoginCandidates(value),
            requestFingerprint,
          );
        }
      };
      // A resposta continua uniforme para conta existente e inexistente (anti-enumeração): o estado da entrega é
      // global, não por conta. A tela usa `delivery_enabled` para dizer a verdade quando o envio está desligado
      // (SES fora do ar), em vez de mandar esperar um e-mail que não vem.
      // B-FECHA-M11-05R (ajuste devusu1b) — sem o método `isDeliveryAvailable` (montagem de produção que não expõe a
      // pergunta), o servidor declara a entrega INDISPONÍVEL, nunca disponível: sem como conferir, ninguém deve
      // receber a promessa de um e-mail que pode não chegar (fail-closed).
      const deliveryEnabled = typeof accountSecurity.isDeliveryAvailable === "function"
        ? accountSecurity.isDeliveryAvailable()
        : false;
      response.status(202).json({
        data: {
          accepted: true,
          delivery_enabled: deliveryEnabled,
          message: "If the account is eligible, recovery instructions will be sent.",
        },
      });
      // A falha de envio já vira auditoria dentro do serviço; o que sobrar vira uma linha de log sem dado.
      void issue().catch(() => request.log?.error("password_recovery_request_failed"));
    },
  );

  router.post("/password-recovery/complete", async (request, response) => {
    const ipKey = loginIpBucketKey(env.JWT_SECRET, `recovery-complete:${readSocketIp(request, trustedProxyHops)}`);
    const nowMs = loginIpClock();
    if (!recoveryCompleteBucket.wouldAllow(ipKey, nowMs)) {
      response.status(429).json({ error: { code: "RATE_LIMITED", reason: "too_many_requests", message: "Try again later." } });
      return;
    }
    recoveryCompleteBucket.consume(ipKey, nowMs);
    const body = isRecord(request.body) ? request.body : {};
    try {
      const result = await (await resolveAccountSecurityService()).completePasswordRecovery(
        readString(body.token),
        readString(body.password),
      );
      response.status(200).json({ data: { password_changed: true, revoked_sessions: result.revokedSessions } });
    } catch (error) {
      sendAccountSecurityError(response, error);
    }
  });

  router.post("/email-change/confirm", async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    const ipKey = loginIpBucketKey(env.JWT_SECRET, `email-change-confirm:${readSocketIp(request, trustedProxyHops)}`);
    const nowMs = loginIpClock();
    if (!recoveryCompleteBucket.wouldAllow(ipKey, nowMs)) {
      response.status(429).json({ error: { code: "RATE_LIMITED", reason: "too_many_requests", message: "Try again later." } });
      return;
    }
    recoveryCompleteBucket.consume(ipKey, nowMs);
    const body = isRecord(request.body) ? request.body : {};
    try {
      const confirmed = await (await resolveEmailChangeService()).confirm(readString(body.token));
      if (!confirmed) {
        response.status(400).json({ error: { code: "BAD_REQUEST", reason: "invalid_or_expired_token", message: "The link is invalid or expired." } });
        return;
      }
      response.status(200).json({ data: { email_changed: true } });
    } catch (error) {
      if (error instanceof CoreSaasError) {
        // Recusa clara do serviço (p. ex. 409 email_already_used na confirmação) em vez de 500, sem revelar de
        // quem é o e-mail: só o código e o motivo saem; a mensagem interna, não.
        response.status(error.statusCode).json({ error: { code: error.code, reason: error.reason, message: "The request could not be completed." } });
        return;
      }
      response.status(500).json({ error: { code: "INTERNAL_SERVER_ERROR", reason: "email_change_failed", message: "The request could not be completed." } });
    }
  });
  router.post("/invitations/accept", async (request, response) => {
    const ipKey = loginIpBucketKey(env.JWT_SECRET, `invitation-accept:${readSocketIp(request, trustedProxyHops)}`);
    const nowMs = loginIpClock();
    if (!invitationAcceptBucket.wouldAllow(ipKey, nowMs)) {
      response.status(429).json({ error: { code: "RATE_LIMITED", reason: "too_many_requests", message: "Try again later." } });
      return;
    }
    invitationAcceptBucket.consume(ipKey, nowMs);
    const body = isRecord(request.body) ? request.body : {};
    try {
      const result = await (await resolveAccountSecurityService()).acceptInvitation(
        readString(body.token),
        readString(body.password),
      );
      response.status(200).json({ data: { invitation_accepted: true, revoked_sessions: result.revokedSessions } });
    } catch (error) {
      sendAccountSecurityError(response, error);
    }
  });

  router.post("/mfa/verify", async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    if (!consumeSecondFactorIpBucket(request, response)) return;
    const body = isRecord(request.body) ? request.body : {};
    const challengeToken = readString(body.challengeToken ?? body.challenge_token);
    const code = readString(body.code);
    if (!challengeToken || (!/^\d{6}$/.test(code) && !/^[A-Fa-f0-9-]{20,24}$/.test(code))) {
      response.status(400).json({ error: { code: "BAD_REQUEST", reason: "invalid_request", message: "Challenge and code are required." } });
      return;
    }
    try {
      const security = await resolveAccountSecurityService();
      // B-MFA-CONFIAR-30 — a caixa "Confiar neste navegador por 30 dias", só de uma tela nossa.
      const trustBrowser = body.trustBrowser === true && isTrustedBrowserOrigin(request)
        ? { previousSecret: (tenantId: string, userId: string) => readTrustedBrowserSecret(request, tenantId, userId) }
        : undefined;
      const result = await security.verifyLoginChallenge(
        challengeToken, code, await secondFactorSessionOpener(request), trustBrowser,
      );
      if (result.trustedBrowser) {
        const { tenantId, userId } = result.challenge;
        setTrustedBrowserCookie(request, response, { tenantId, userId, secret: result.trustedBrowser.secret });
      }
      await sendCompletedSecondFactorLogin({
        session: result.session,
        method: result.method,
        request,
        response,
        recoveryCodesRemaining: result.recoveryCodesRemaining,
      });
    } catch (error) {
      if (error instanceof AccountSecurityError && error.statusCode === 503) {
        logSecondFactorCheckFailure(request, error);
      }
      sendAccountSecurityError(response, error);
    }
  });

  router.post("/mfa/challenge/enroll", async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    if (!consumeSecondFactorIpBucket(request, response)) return;
    const body = isRecord(request.body) ? request.body : {};
    const challengeToken = readString(body.challengeToken ?? body.challenge_token);
    const password = readString(body.password);
    if (!challengeToken) {
      response.status(400).json({ error: { code: "BAD_REQUEST", reason: "invalid_request", message: "Challenge is required." } });
      return;
    }
    try {
      const security = await resolveAccountSecurityService();
      // B-SEG-2FA-PASSE (F1) — o cadastro forçado vindo da TROCA DE PÁTIO (sessão já aberta, sem a senha digitada
      // agora) exige a senha ATUAL do par, com o mesmo bloqueio de 5 erros que conta na família. A origem gravada
      // no desafio (`tenant_switch`) governa; no `login` a senha acabou de ser provada e não se pede de novo.
      const challenge = await security.inspectLoginChallenge(challengeToken, "enroll");
      if (challenge.origin === "tenant_switch") {
        if (!password) {
          response.status(400).json({ error: { code: "BAD_REQUEST", reason: "current_password_required", message: "Current password is required." } });
          return;
        }
        try {
          await (await resolveIdentityLinkService()).verifyPasswordForPair(challenge.tenantId, challenge.userId, password);
        } catch (error) {
          sendRouteError(response, error);
          return;
        }
      }
      const result = await security.startChallengeEnrollment(challengeToken);
      response.status(201).json({ data: { secret: result.secret, otpauth_uri: result.otpauthUri } });
    } catch (error) {
      sendAccountSecurityError(response, error);
    }
  });

  router.post("/mfa/challenge/confirm", async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    if (!consumeSecondFactorIpBucket(request, response)) return;
    const body = isRecord(request.body) ? request.body : {};
    const challengeToken = readString(body.challengeToken ?? body.challenge_token);
    const code = readString(body.code);
    if (!challengeToken || !/^\d{6}$/.test(code)) {
      response.status(400).json({ error: { code: "BAD_REQUEST", reason: "invalid_request", message: "Challenge and code are required." } });
      return;
    }
    try {
      const security = await resolveAccountSecurityService();
      const result = await security.confirmChallengeEnrollment(challengeToken, code, await secondFactorSessionOpener(request));
      await sendCompletedSecondFactorLogin({
        session: result.session,
        method: "enrollment",
        request,
        response,
        recoveryCodes: result.recoveryCodes,
      });
    } catch (error) {
      sendAccountSecurityError(response, error);
    }
  });

  router.post("/mfa/enroll", attachAuthenticatedActor(), async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    const actor = getAuthenticatedActor(request);
    if (!actor) {
      response.status(401).json({ error: { code: "UNAUTHORIZED", reason: "jwt_required", message: "Bearer token required." } });
      return;
    }
    // B-CONFIGURACOES-USUARIO (F2) — a sessão aberta não basta: quem achasse um computador destravado ligaria o próprio
    // celular e trancaria o dono da conta. A senha errada conta para o bloqueio, como na troca de senha.
    const body = isRecord(request.body) ? request.body : {};
    const currentPassword = readString(body.currentPassword ?? body.current_password);
    if (!currentPassword) {
      response.status(400).json({ error: { code: "BAD_REQUEST", reason: "current_password_required", message: "Current password is required." } });
      return;
    }
    try {
      const identityLinks = await resolveIdentityLinkService();
      await identityLinks.verifyOwnPassword(actor, currentPassword);
    } catch (error) {
      sendRouteError(response, error);
      return;
    }
    try {
      const result = await (await resolveAccountSecurityService()).startMfaEnrollment({
        tenantId: actor.tenantId,
        userId: actor.userId,
        email: actor.email,
      });
      response.status(201).json({ data: { secret: result.secret, otpauth_uri: result.otpauthUri } });
    } catch (error) {
      sendAccountSecurityError(response, error);
    }
  });

  router.post("/mfa/recovery-codes", attachAuthenticatedActor(), async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    const actor = getAuthenticatedActor(request);
    if (!actor) {
      response.status(401).json({ error: { code: "UNAUTHORIZED", reason: "jwt_required", message: "Bearer token required." } });
      return;
    }
    const body = isRecord(request.body) ? request.body : {};
    const currentPassword = readString(body.currentPassword ?? body.current_password);
    const code = readString(body.code);
    if (!currentPassword || !/^\d{6}$/.test(code)) {
      response.status(400).json({ error: { code: "BAD_REQUEST", reason: "invalid_request", message: "Current password and application code are required." } });
      return;
    }
    const passwordVerifiedAt = Date.now();
    try {
      await (await resolveIdentityLinkService()).verifyOwnPassword(actor, currentPassword);
    } catch (error) {
      sendRouteError(response, error);
      return;
    }
    try {
      const result = await (await resolveAccountSecurityService()).createMfaRecoveryCodes({
        tenantId: actor.tenantId, userId: actor.userId, code, passwordVerifiedAt,
      });
      response.status(200).json({ data: { recovery_codes: result.recoveryCodes } });
    } catch (error) {
      sendAccountSecurityError(response, error);
    }
  });

  router.post("/mfa/confirm", attachAuthenticatedActor(), async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    const actor = getAuthenticatedActor(request);
    if (!actor) {
      response.status(401).json({ error: { code: "UNAUTHORIZED", reason: "jwt_required", message: "Bearer token required." } });
      return;
    }
    const body = isRecord(request.body) ? request.body : {};
    try {
      const result = await (await resolveAccountSecurityService()).confirmMfaEnrollment({
        tenantId: actor.tenantId,
        userId: actor.userId,
        code: readString(body.code),
      });
      if (actor.sessionId) {
        await (await resolveSessionService()).markSecondFactor(actor.tenantId, actor.sessionId, "enrollment");
      }
      response.status(200).json({ data: { enabled: true, recovery_codes: result.recoveryCodes } });
    } catch (error) {
      sendAccountSecurityError(response, error);
    }
  });

  router.post(
    "/users/:userId/invite",
    attachAuthenticatedActor(),
    tenantContextMiddleware,
    createPersistentRbacContextMiddleware(
      options.resolvePersistentAuthorization
        ? { resolveAuthorization: options.resolvePersistentAuthorization }
        : {},
    ),
    requirePermission("users.manage"), // convite: porta
    async (request, response) => {
      const actor = getAuthenticatedActor(request);
      const targetUserId = readRouteParam(request.params.userId);
      if (!actor) {
        response.status(401).json({ error: { code: "UNAUTHORIZED", reason: "jwt_required", message: "Bearer token required." } });
        return;
      }
      if (!uuidPattern.test(targetUserId)) {
        response.status(400).json({ error: { code: "BAD_REQUEST", reason: "invalid_request", message: "userId must be a valid UUID." } });
        return;
      }
      try {
        const accountSecurity = await resolveAccountSecurityService();
        const coreSaas = resolveCoreSaasService ? await resolveCoreSaasService() : undefined;
        if (coreSaas) {
          try {
            await coreSaas.getUserForTenant(targetUserId, actor.tenantId);
          } catch (error) {
            if (!(error instanceof CoreSaasError && error.statusCode === 404)) throw error;
            response.status(404).json({ error: { code: "NOT_FOUND", reason: "user_not_found", message: "User was not found for this organization." } });
            return;
          }
          const reach = await resolveUserTargetReach({ tenantId: actor.tenantId, actorUserId: actor.userId, targetUserId });
          if (!canReadUserTarget(reach.actorScope, reach.targetScope, reach.sameUser)) {
            response.status(404).json({ error: { code: "NOT_FOUND", reason: "user_not_found", message: "User was not found for this organization." } });
            return;
          }
          if (!canManageUserTarget(reach.actorScope, reach.targetScope, reach.sameUser)) {
            response.status(403).json({ error: { code: "FORBIDDEN", reason: "target_not_manageable", message: "The target user is outside the actor's access scope." } });
            return;
          }
          await accountSecurity.resendInvitation(actor.tenantId, targetUserId, actor.userId, actor);
        } else {
          if (env.CORE_SAAS_PERSISTENCE === "prisma") throw new AccountSecurityError("account_security_unavailable", 503);
          await accountSecurity.issueInvitation(actor.tenantId, targetUserId, actor.userId);
        }
        response.status(202).json({ data: { accepted: true } });
      } catch (error) {
        if (error instanceof CoreSaasError && error.statusCode === 404 && error.reason === "user_not_found") {
          response.status(404).json({ error: { code: "NOT_FOUND", reason: "user_not_found", message: "User was not found for this organization." } });
          return;
        }
        if (error instanceof CoreSaasError && error.reason === "target_not_manageable") {
          sendRouteError(response, error);
          return;
        }
        sendAccountSecurityError(response, error);
      }
    },
  );

  router.post(
    "/users/:userId/reset-password",
    attachAuthenticatedActor(),
    (request, response, next) => {
      if (!getAuthenticatedActor(request)) {
        response.status(401).json({
          error: { code: "UNAUTHORIZED", reason: "jwt_required", message: "Bearer token required." },
        });
        return;
      }

      next();
    },
    tenantContextMiddleware,
    createPersistentRbacContextMiddleware(
      options.resolvePersistentAuthorization
        ? { resolveAuthorization: options.resolvePersistentAuthorization }
        : {},
    ),
    requirePermission("users.manage"),
    async (request, response) => {
      response.setHeader("Cache-Control", "no-store");

      const actor = getAuthenticatedActor(request);

      if (!actor) {
        response.status(401).json({
          error: { code: "UNAUTHORIZED", reason: "jwt_required", message: "Bearer token required." },
        });
        return;
      }

      const targetUserId = readRouteParam(request.params.userId);
      const body: unknown = request.body ?? {};

      if (!uuidPattern.test(targetUserId)) {
        response.status(400).json({
          error: { code: "BAD_REQUEST", reason: "invalid_request", message: "userId must be a valid UUID." },
        });
        return;
      }

      if (!isRecord(body) || Object.keys(body).length > 0) {
        response.status(400).json({
          error: { code: "BAD_REQUEST", reason: "invalid_request", message: "The request body must be empty." },
        });
        return;
      }

      try {
        const service = await resolveIdentityLinkService();
        const result = await service.resetPasswordByAdmin(actor, targetUserId);

        response.status(200).json({
          data: {
            user_id: result.userId,
            temporary_password: result.temporaryPassword,
            must_change_password: true,
            revoked_sessions: result.revokedSessions,
            affected_patios: result.affectedPatios,
          },
        });
      } catch (error) {
        const failure = isResetDomainError(error) ? error : resetUnavailableError();

        response.status(failure.statusCode).json({
          error: { code: failure.code, reason: failure.reason, message: failure.message },
        });
      }
    },
  );


  // B-GRAVE-M11-2FA-RESET (N-1) — POST /auth/users/:userId/reset-second-factor: o administrador da
  // organização ativa redefine o 2º fator de um usuário DELA que perdeu o aparelho. MESMA cadeia de
  // middleware do reset de senha acima e MESMA lista fechada de reasons (nenhum reason novo). A
  // resposta carrega só contagens: nenhum segredo, nenhum código, nenhum id ou nome de outra
  // organização (allowlist, §2 regra 8).
  router.post(
    "/users/:userId/reset-second-factor",
    attachAuthenticatedActor(),
    (request, response, next) => {
      if (!getAuthenticatedActor(request)) {
        response.status(401).json({
          error: { code: "UNAUTHORIZED", reason: "jwt_required", message: "Bearer token required." },
        });
        return;
      }

      next();
    },
    tenantContextMiddleware,
    createPersistentRbacContextMiddleware(
      options.resolvePersistentAuthorization
        ? { resolveAuthorization: options.resolvePersistentAuthorization }
        : {},
    ),
    requirePermission("users.manage"),
    async (request, response) => {
      response.setHeader("Cache-Control", "no-store");

      const actor = getAuthenticatedActor(request);

      if (!actor) {
        response.status(401).json({
          error: { code: "UNAUTHORIZED", reason: "jwt_required", message: "Bearer token required." },
        });
        return;
      }

      const targetUserId = readRouteParam(request.params.userId);
      const body: unknown = request.body ?? {};

      if (!uuidPattern.test(targetUserId)) {
        response.status(400).json({
          error: { code: "BAD_REQUEST", reason: "invalid_request", message: "userId must be a valid UUID." },
        });
        return;
      }

      if (!isRecord(body) || Object.keys(body).length > 0) {
        response.status(400).json({
          error: { code: "BAD_REQUEST", reason: "invalid_request", message: "The request body must be empty." },
        });
        return;
      }

      try {
        const service = await resolveIdentityLinkService();
        const result = await service.resetSecondFactorByAdmin(actor, targetUserId);

        response.status(200).json({
          data: {
            user_id: result.userId,
            revoked_enrollments: result.revokedEnrollments,
            revoked_sessions: result.revokedSessions,
            affected_patios: result.affectedPatios,
          },
        });
      } catch (error) {
        const failure = isResetDomainError(error) ? error : resetUnavailableError();

        response.status(failure.statusCode).json({
          error: { code: failure.code, reason: failure.reason, message: failure.message },
        });
      }
    },
  );
  // B-APP-SESSAO-RENOVA (S1) — o "Sair" diz a verdade: 200 `{revoked:true}` só quando este token não renova mais
  // nenhuma sessão (revogado agora, já revogado, vencido ou inválido); sem token, 400; falha interna, 503.
  router.post("/logout", async (request, response) => {
    const refreshToken = parseRefreshTokenRequestBody(request.body);

    if (!refreshToken) { // sem token não há o que revogar
      response.status(400).json({
        error: { code: "BAD_REQUEST", reason: "refresh_token_required", message: "refreshToken is required." },
      });
      return;
    }

    try {
      await (await resolveSessionService()).logout(refreshToken);
      response.status(200).json({ data: { revoked: true } });
    } catch {
      response.status(503).json({ // a falha interna não vira 200
        error: { code: "SERVICE_UNAVAILABLE", reason: "logout_failed", message: "Unable to revoke the session." },
      });
    }
  });

  return router;
}

type ParsedLoginRequestBody =
  | {
      readonly ok: true;
      readonly tenantId: string | null;
      readonly email: string;
      readonly password: string;
    }
  | {
      readonly ok: false;
      readonly message: string;
    };

// B-APP-AUTORIDADE-a (M-02) — discriminação do shape do POST /login. O login da AUTORIDADE usa username (login
// ÚNICO da credencial); o login ERP usa email. Vias MUTUAMENTE EXCLUSIVAS e SEM oráculo de conta:
//   · username SEM email → via MÓVEL (emissor de sessão x-authority-session, PoW manual)
//   · username E email   → AMBÍGUO → 401 fechado (mesmo corpo do AUTHENTICATION_FAILED)
//   · sem username        → via ERP (parser existente, INALTERADO)
type AuthorityMobileLoginBodyInput =
  | {
      readonly kind: "authority";
      readonly username: string;
      readonly password: string;
      readonly challengeId: string;
      readonly solution: string;
    }
  | { readonly kind: "ambiguous" }
  | { readonly kind: "erp" };

function parseAuthorityMobileLoginBody(body: unknown): AuthorityMobileLoginBodyInput {
  const input = isRecord(body) ? body : {};
  const username = readString(input.username).trim();
  const email = readString(input.email).trim();
  if (username.length === 0) return { kind: "erp" };
  if (email.length !== 0) return { kind: "ambiguous" };
  return {
    kind: "authority",
    username,
    password: readString(input.password),
    challengeId: readString(input.challengeId),
    solution: readString(input.solution),
  };
}

// 401 UNIFORME da via MÓVEL — EXATAMENTE o corpo médio do plano (sem oráculo: inexistente ≡ senha-errada ≡
// status≠ACTIVE ≡ bloqueado). Byte-idêntico em todos os desfechos de credencial.
function sendAuthorityAuthenticationFailed(response: Response): void {
  response.status(401).json({
    error: {
      code: "AUTHENTICATION_FAILED",
      message: "Usuário ou senha inválidos.",
    },
  });
}

function parseLoginRequestBody(body: unknown): ParsedLoginRequestBody {
  const input = isRecord(body) ? (body as LoginRequestBody) : {};
  const tenantIdRaw = readString(input.tenantId);
  const tenantId = tenantIdRaw || null;
  const email = readString(input.email).trim().toLowerCase();
  const password = readString(input.password);

  // If tenantId is provided, validate it is a UUID
  if (tenantId && !uuidPattern.test(tenantId)) {
    return {
      ok: false,
      message: "tenantId must be a valid UUID.",
    };
  }

  if (!email || !isBasicEmail(email)) {
    return {
      ok: false,
      message: "email must be valid.",
    };
  }

  if (!password) {
    return {
      ok: false,
      message: "password is required.",
    };
  }

  return {
    ok: true,
    tenantId,
    email,
    password,
  };
}

function readString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function sendSecondFactorRequirement(
  response: Response,
  requirement: "verify" | "enroll",
  challenge: { readonly challengeToken: string; readonly expiresIn: number },
  origin: "login" | "tenant_switch",
): void {
  response.setHeader("Cache-Control", "no-store");
  response.status(401).json({
    error: {
      code: requirement === "verify" ? "MFA_REQUIRED" : "MFA_ENROLLMENT_REQUIRED",
      reason: requirement === "verify" ? "second_factor_required" : "mfa_enrollment_required",
      message: requirement === "verify" ? "Second factor required." : "Second factor enrollment required.",
      challenge_token: challenge.challengeToken,
      challenge_expires_in: challenge.expiresIn,
      // B-SEG-2FA-PASSE (F1) — a origem vai ao cliente para a tela saber se o cadastro forçado exige a senha
      // (o `tenant_switch` vem de uma sessão já aberta; o `login` acabou de provar a senha).
      challenge_origin: origin,
      ...(requirement === "verify" ? { methods: ["totp", "recovery_code"] } : {}),
    },
  });
}

function sendLoginServerError(response: Response): void {
  response.status(500).json({ error: { code: "INTERNAL_SERVER_ERROR", message: "Unable to process login." } });
}

export function sendAccountSecurityError(response: Response, error: unknown): void {
  if (sendPasswordWorkBusy(response, error)) return;
  if (error instanceof LoginSuccessAuditError) {
    sendLoginServerError(response);
    return;
  }
  if (!(error instanceof AccountSecurityError)) {
    // C-08 (CA-10) — falha de servidor não vira "link vencido": a classe do erro vai ao log, sem
    // mensagem nem dado pessoal, e a resposta é 503 (o link continua valendo, tente de novo).
    response.req.log?.error(
      { errorClass: error instanceof Error ? error.name : typeof error },
      "account_security_unavailable",
    );
  }
  const failure = error instanceof AccountSecurityError
    ? error
    : new AccountSecurityError("account_security_unavailable", 503);
  response.status(failure.statusCode).json({
    error: {
      code: failure.reason === "invalid_or_expired_challenge"
        ? "invalid_or_expired_challenge"
        : failure.reason === "invalid_mfa_code"
          ? "invalid_mfa_code"
          : failure.statusCode === 429
            ? "RATE_LIMITED"
          : failure.statusCode === 503
        ? "SERVICE_UNAVAILABLE"
        : failure.statusCode === 423
          ? "ACCOUNT_LOCKED"
          : failure.statusCode === 409
            ? "CONFLICT"
            : failure.statusCode === 401
              ? "UNAUTHORIZED"
              : "BAD_REQUEST",
      reason: failure.reason,
      message: failure.reason === "delivery_unavailable"
        ? "Invitation delivery is not configured."
        : failure.reason === "delivery_rate_limited"
          ? "Too many invitations for now. Try again later."
          : "The security action could not be completed.",
    },
  });
}

// B-SENHA-CONVITE (F2, CA-09) — IP de verdade atrás do balanceador: mesma leitura do webhook de
// cobrança (`webhookClientIp`), com o salto do CloudFront só quando ele prova a origem (`apiClientIp`). Com `trustedProxyHops` = 1, a última entrada do X-Forwarded-For é a
// escrita pelo balanceador; o que o cliente forjou à esquerda não conta. Sem saltos, o cabeçalho é
// ignorado e vale o socket. Origem indeterminável cai num balde único "unknown" — fail-closed:
// some com o freio, não sem ele.
function readSocketIp(request: Request, trustedProxyHops: number): string {
  return rateLimitAddress(apiClientIp(request, trustedProxyHops, env.EDGE_ORIGIN_SECRET));
}

function readHeader(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) {
    return value.join(", ");
  }

  return value;
}

function readRequestId(request: Request): string | undefined {
  const candidate = (request as typeof request & { id?: unknown }).id;

  return typeof candidate === "string" ? candidate : readHeader(request.headers["x-request-id"]);
}

function parseRefreshTokenRequestBody(body: unknown): string {
  const input = isRecord(body) ? (body as RefreshRequestBody) : {};

  return readString(input.refreshToken || input.refresh_token).trim();
}

function isBasicEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

// B-APP-SESSAO-RENOVA (S5) — só o formato de 32 bytes em base64url (43 caracteres) conta; qualquer outra coisa é
// ignorada, como se não viesse.
function parseRenewalBinding(body: unknown): RenewalBinding {
  const input = isRecord(body) ? (body as RefreshRequestBody) : {};
  const valid = (value: unknown) => (typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value) ? value : undefined); // 32 bytes em base64url; o resto é ignorado
  return { commit: valid(input.renewalCommit), proof: valid(input.renewalProof) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// B-USERS-ACESSO-SEG (S1, UEM-03) — só os erros FIXOS do reset passam com o próprio código; qualquer outro
// objeto (inclusive um com a forma certa e um motivo desconhecido) vira 503 reset_unavailable. Lista
// fechada: o motivo novo nasce aqui, de propósito.
const RESET_DOMAIN_REASONS: ReadonlySet<string> = new Set([
  "user_not_found",
  "user_inactive",
  "cannot_reset_self",
  "identity_linked_elsewhere",
  "target_not_manageable",
  "reset_unavailable",
]);

function isResetDomainError(error: unknown): error is IdentityLinkError {
  if (!isRecord(error)) {
    return false;
  }

  return (
    typeof error.statusCode === "number" &&
    typeof error.code === "string" &&
    typeof error.reason === "string" &&
    typeof error.message === "string" &&
    RESET_DOMAIN_REASONS.has(error.reason)
  );
}
