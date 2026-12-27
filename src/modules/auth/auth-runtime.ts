import type { AnonymousLockedRunner, LocalAuthLoginService } from "./services/local-auth-login.service.js";
import type { AuthSessionService } from "./services/auth-session.service.js";
import type { SharedPasswordPair } from "./services/password-family.js";
import type { AccountSecurityService } from "./services/account-security.service.js";

import { grantEndedByGroupExit } from "../core-saas/services/grant-group-guard.js";
import { ROLE_PERMISSIONS, resolvePermissionsForRoles, type Role } from "../core-saas/permissions/catalog.js";

// B-LEG-M11-05F (E4-1) — a MESMA resolução de permissões de papel do login e da renovação. Chave fora do
// catálogo não entra no cálculo: o spread de `ROLE_PERMISSIONS[role]` lançaria TypeError e o catch
// fail-closed da renovação revogaria quem NÃO é obrigado ao 2º fator. O filtro só REMOVE permissões.
export function resolveKnownRolePermissions(roleKeys: readonly string[]): string[] {
  const known = roleKeys.filter((key): key is Role => key in ROLE_PERMISSIONS);
  return resolvePermissionsForRoles(known);
}

let localAuthLoginServicePromise: Promise<LocalAuthLoginService> | undefined;
let authSessionServicePromise: Promise<AuthSessionService> | undefined;
let accountSecurityServicePromise: Promise<AccountSecurityService> | undefined;

export function getLocalAuthLoginService(): Promise<LocalAuthLoginService> {
  localAuthLoginServicePromise ??= createLocalAuthLoginService();

  return localAuthLoginServicePromise;
}

export function getAuthSessionService(): Promise<AuthSessionService> {
  authSessionServicePromise ??= createAuthSessionService();

  return authSessionServicePromise;
}

export function getAccountSecurityService(): Promise<AccountSecurityService> {
  accountSecurityServicePromise ??= createAccountSecurityService();
  return accountSecurityServicePromise;
}

async function createLocalAuthLoginService(): Promise<LocalAuthLoginService> {
  const [
    { prisma },
    { setTenantRlsContext, withTenantRls },
    { LocalAuthCredentialRepository },
    { AuditLogRepository, TenantRepository, UserRepository, UserRoleRepository },
    { LocalAuthLoginService },
    { resolveIdentityIdForPair },
    { readLoginPasswordPairs, lockPasswordFamily, passwordFamilyLockKey },
    { acquireNamedLockExclusive },
  ] = await Promise.all([
    import("../../database/prisma.js"),
    import("../../database/rls.js"),
    import("./repositories/local-auth-credential.repository.js"),
    import("../core-saas/repositories/index.js"),
    import("./services/local-auth-login.service.js"),
    import("./services/identity-resolver.js"),
    import("./services/password-family.js"),
    import("../../database/financial-period-lock.js"),
  ]);

  // B-APP-ORG-2S (1.8.3.2 §1; 1.8.3.17 §2.2, C2-04) — a porta da senha compartilhada do LOGIN: a leitura E a escrita
  // nos pares rodam na MESMA transação do login que as pediu (a `tx`), par a par, em ordem de pátio, com o GUC do
  // par no começo de cada volta e o do pátio do login reposto no fim. O login usa UMA conexão; todos os pares mudam
  // junto com o login ou nenhum muda. Nada de transação nova no cliente global de dentro da do login.
  const acrossPairsInTx = async (
    tx: Parameters<Parameters<typeof withTenantRls>[2]>[0],
    restoreTenantId: string,
    pairs: readonly SharedPasswordPair[],
    work: (pair: SharedPasswordPair) => Promise<void>,
  ): Promise<void> => {
    try {
      for (const pair of pairs) {
        await setTenantRlsContext(tx, pair.tenantId);
        await work(pair);
      }
    } finally {
      await setTenantRlsContext(tx, restoreTenantId);
    }
  };

  const buildService = (tx: Parameters<Parameters<typeof withTenantRls>[2]>[0]) =>
    new LocalAuthLoginService(
      new LocalAuthCredentialRepository(tx),
      new TenantRepository(tx),
      new UserRepository(tx),
      new UserRoleRepository(tx),
      new AuditLogRepository(tx),
      async (_tenantId, work) => work(),
      (tenantId, userId) => resolveIdentityIdForPair(tx, tenantId, userId),
      {
        lockFamily: (tenantId, userId) => lockPasswordFamily(tx, tenantId, userId),
        pairsOf: (tenantId, credentialId, email) => readLoginPasswordPairs(tx, tenantId, credentialId, email),
        registerFailureAcrossPairs: (tenantId, pairs) =>
          acrossPairsInTx(tx, tenantId, pairs, async (pair) => {
            await buildService(tx).registerFailure(pair.credentialId, pair.tenantId);
          }),
        clearAcrossPairs: (tenantId, pairs, ownCredentialId) =>
          acrossPairsInTx(tx, tenantId, pairs, async (pair) => {
            const credentials = new LocalAuthCredentialRepository(tx);
            await (pair.credentialId === ownCredentialId
              ? credentials.markSuccessfulLogin(pair.credentialId, pair.tenantId)
              : credentials.resetFailedAttempts(pair.credentialId, pair.tenantId));
          }),
      },
      tx,
    );

  // B-SEG-2FA-PASSE — uma transação só para a entrada sem organização: trava as famílias dos candidatos em ordem
  // crescente de chave e roda conferência, contagem e zeragem dentro dela, cada uma sob o GUC do seu candidato.
  const runAnonymousLocked: AnonymousLockedRunner = (candidates, work) =>
    withTenantRls(prisma, candidates[0]!.tenantId, async (tx) => {
      const keys = new Set<string>();
      for (const candidate of candidates) {
        await setTenantRlsContext(tx, candidate.tenantId);
        keys.add(await passwordFamilyLockKey(tx, candidate.tenantId, candidate.userId));
      }
      for (const key of [...keys].sort()) await acquireNamedLockExclusive(tx, key);

      const inTenant = async (tenantId: string) => {
        await setTenantRlsContext(tx, tenantId);
        return buildService(tx);
      };

      return work({
        verifyCandidate: async (tenantId, email, password, verifyPasswordFn) =>
          (await inTenant(tenantId)).verifyAnonymousCandidate({ tenant_id: tenantId, email, password }, verifyPasswordFn),
        registerFailure: async (tenantId, credentialId, email, auditContext) =>
          (await inTenant(tenantId)).registerAnonymousFailure(tenantId, credentialId, email, auditContext),
        finalizeSuccess: async (tenantId, credentialId, user, roleCount, auditContext, auditGate) =>
          (await inTenant(tenantId)).finalizeAnonymousLogin(tenantId, credentialId, user, roleCount, auditContext, auditGate),
      });
    });

  const service = {
    runAnonymousLocked,
    recordSessionLogin(audit, success, tx) {
      if (tx) return buildService(tx).recordSessionLogin(audit, success);
      // O registro de falha roda depois que a transação da sessão já foi revertida.
      return withTenantRls(prisma, audit.tenantId, async (tx) =>
        buildService(tx).recordSessionLogin(audit, success),
      );
    },
    authenticateLocalCredential(input, auditGate) {
      return withTenantRls(prisma, input.tenant_id, async (tx) => {
        let endedByGroupExit = false;
        const login = await buildService(tx).authenticateLocalCredential(input, async (audit, roleKeys, auditTx) => {
          endedByGroupExit = await grantEndedByGroupExit(tx, { tenantId: audit.tenantId, userId: audit.userId });
          if (endedByGroupExit) return false;
          return auditGate ? auditGate(audit, roleKeys, auditTx) : true;
        });
        return endedByGroupExit ? { ok: false, reason: "inactive" } as const : login;
      });
    },
    // B-O6R-01 — verificação anônima de UM candidato, na organização do candidato (withTenantRls
    // por candidato, §6.2). Sem efeito colateral em falha (§6.4.3).
    verifyAnonymousCandidate(input, verifyPasswordFn) {
      return withTenantRls(prisma, input.tenant_id, async (tx) =>
        buildService(tx).verifyAnonymousCandidate(input, verifyPasswordFn),
      );
    },
    // B-O6R-01 — finalização do sucesso anônimo único (contadores + auditoria na organização
    // que autenticou).
    finalizeAnonymousLogin(tenantId, credentialId, user, roleCount, auditContext, auditGate) {
      return withTenantRls(prisma, tenantId, async (tx) =>
        buildService(tx).finalizeAnonymousLogin(tenantId, credentialId, user, roleCount, auditContext, auditGate),
      );
    },
    // B-O6R-07a CICLO 2 (C2·3) — cobrança única pós-veredicto da falha anônima, na organização do
    // candidato cobrado (ampliação NOMINAL do C2·5: só este espelho, na forma do método acima).
    registerAnonymousFailure(tenantId, credentialId, email, auditContext) {
      return withTenantRls(prisma, tenantId, async (tx) =>
        buildService(tx).registerAnonymousFailure(tenantId, credentialId, email, auditContext),
      );
    },
  } as LocalAuthLoginService;

  return service;
}

async function createAuthSessionService(): Promise<AuthSessionService> {
  const [
    { prisma },
    { withTenantRls },
    { AuditLogRepository },
    { AuthSessionService },
    { resolveSecondFactorRequirement },
  ] = await Promise.all([
    import("../../database/prisma.js"),
    import("../../database/rls.js"),
    import("../core-saas/repositories/index.js"),
    import("./services/auth-session.service.js"),
    import("./services/second-factor-policy.js"),
  ]);

  return new AuthSessionService(
    (tenantId, work) => withTenantRls(prisma, tenantId, work),
    (tx) => new AuditLogRepository(tx),
    {
      resolveSecondFactorRequirement: async (tx, input) => {
        const [enrollment, grants] = await Promise.all([
          tx.mfaEnrollment.findUnique({
            where: { tenant_id_user_id: { tenant_id: input.tenantId, user_id: input.userId } },
            select: { status: true },
          }),
          tx.userPermissionGrant.findMany({
            where: {
              tenant_id: input.tenantId,
              user_id: input.userId,
              effect: "allow",
              revoked_at: null,
              starts_at: { lte: new Date() },
              OR: [{ expires_at: null }, { expires_at: { gt: new Date() } }],
            },
            select: { permission: { select: { key: true } } },
          }),
        ]);
        return resolveSecondFactorRequirement({
          roles: input.roleKeys,
          permissions: [
            ...resolveKnownRolePermissions(input.roleKeys),
            ...grants.map((grant) => grant.permission.key),
          ],
          enrollmentStatus: enrollment?.status === "active" || enrollment?.status === "pending" || enrollment?.status === "revoked"
            ? enrollment.status
            : null,
        });
      },
    },
  );
}

async function createAccountSecurityService(): Promise<AccountSecurityService> {
  const [{ prisma }, { accountSecurityRootSecretIsStretched, getAccountSecurityRootSecret }, { PrismaAccountSecurityRepository }, { AccountSecurityService }] = await Promise.all([
    import("../../database/prisma.js"),
    import("../../config/env.js"),
    import("./repositories/account-security.repository.js"),
    import("./services/account-security.service.js"),
  ]);

  const rootSecret = getAccountSecurityRootSecret();
  if (accountSecurityRootSecretIsStretched()) {
    const { createLogger } = await import("../../infra/logging/logger.js");
    createLogger().warn(
      "JWT_SECRET com menos de 32 caracteres fora de produção: raiz da segurança de conta esticada por SHA-256 (valor não registrado).",
    );
  }

  // B-EMAIL-SES — a entrega por e-mail sobre a porta única. Sem `EMAIL_DELIVERY_PROVIDER=ses` o remetente é o
  // desligado: `isAvailable()` falso, convite 503 sem gravar e recuperação 202 sem envio, como antes do bloco.
  const [{ env }, { createLogger }, { createTransactionalEmailSender, emailDeliveryConfigFromEnv }, { EmailAccountSecurityDelivery }] = await Promise.all([
    import("../../config/env.js"),
    import("../../infra/logging/logger.js"),
    import("../../infra/email/create-email-sender.js"),
    import("./services/email-account-security-delivery.js"),
  ]);
  const logger = createLogger();
  return new AccountSecurityService(
    new PrismaAccountSecurityRepository(prisma),
    new EmailAccountSecurityDelivery({
      sender: createTransactionalEmailSender(emailDeliveryConfigFromEnv(env)),
      linkBaseUrl: env.EMAIL_LINK_BASE_URL,
      // A chave do balde deriva da raiz da segurança de conta (já lida no ponto fechado de env.ts): este arquivo
      // não lê o segredo do ERP direto (guarda A12/G2 de users-acesso-seg-portao-estatico).
      bucketSecret: rootSecret,
      logger,
    }),
    rootSecret,
    () => new Date(),
    logger,
  );
}


let emailChangeServicePromise: Promise<import("./services/email-change.service.js").EmailChangeService> | undefined;
export function getEmailChangeService(): Promise<import("./services/email-change.service.js").EmailChangeService> {
  emailChangeServicePromise ??= createEmailChangeService();
  return emailChangeServicePromise;
}

async function createEmailChangeService(): Promise<import("./services/email-change.service.js").EmailChangeService> {
  const [{ prisma }, { env, getAccountSecurityRootSecret }, { PrismaEmailChangeRepository }, { EmailChangeService }, { createTransactionalEmailSender, emailDeliveryConfigFromEnv }] = await Promise.all([
    import("../../database/prisma.js"),
    import("../../config/env.js"),
    import("./repositories/email-change.repository.js"),
    import("./services/email-change.service.js"),
    import("../../infra/email/create-email-sender.js"),
  ]);
  const sender = createTransactionalEmailSender(emailDeliveryConfigFromEnv(env));
  return new EmailChangeService(new PrismaEmailChangeRepository(prisma), {
    async sendConfirmation(input) {
      if (!sender.enabled) return false;
      const link = `${env.EMAIL_LINK_BASE_URL}/confirm-email-change#t=${encodeURIComponent(input.token)}`;
      await sender.send({ to: input.email, subject: "Confirmação de alteração de e-mail", text: `Abra o link para confirmar a alteração de e-mail: ${link}`, html: `<p>Abra o link para confirmar a alteração de e-mail:</p><p>${link}</p>` });
      return true;
    },
    // B-USUARIO-TROCA-EMAIL (conserto n5): o aviso ao e-mail antigo é ENFILEIRADO pela fila existente
    // (job `auth.email-change-notice`, que envia e marca a linha). O registro durável (previous_email) já foi
    // gravado na MESMA transação do pedido; se a fila estiver fora do ar, o serviço ignora a falha aqui e a
    // recuperação periódica do worker envia pela linha pendente — o aviso nunca se perde.
    async sendPreviousNotice(input) {
      const { getDefaultJobQueue } = await import("../../infra/jobs/job.queue.js");
      await getDefaultJobQueue().enqueue("auth.email-change-notice", { email: input.email, tenantId: input.tenantId, changeId: input.changeId });
    },
  }, getAccountSecurityRootSecret());
}