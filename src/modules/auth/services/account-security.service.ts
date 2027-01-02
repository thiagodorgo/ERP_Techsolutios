import type { Prisma } from "@prisma/client";

import type { AuditLogWriter } from "../../core-saas/audit/audit-log.service.js";
import { targetNotManageableError } from "../../core-saas/services/tenant-admin-guard.js";
import type { AuthenticatedActor } from "../types/auth.types.js";
import { IdentityLinkService } from "./identity-link.service.js";

import { LoginSuccessAuditError, type LoginSuccessAudit, type LoginSuccessAuditDetails } from "./local-auth-login.service.js";
import { hashPassword } from "./password.service.js";
import {
  createOpaqueToken,
  createRecoveryCode,
  createTotpSecret,
  decryptTotpSecret,
  encryptTotpSecret,
  formatRecoveryCode,
  hashOpaqueValue,
  openLoginChallenge,
  openActionToken,
  sealLoginChallenge,
  sealActionToken,
  verifyTotp,
  type EncryptedSecret,
} from "./account-security.crypto.js";
import {
  resolveSecondFactorRequirement,
  requiresSecondFactorForAccess,
  type SecondFactorMethod,
  type SecondFactorRequirement,
} from "./second-factor-policy.js";
import { EmailDeliveryError, type EmailFailureClass } from "../../../infra/email/transactional-email.js";
import { LOGIN_LOCKOUT_MAX_FAILED_ATTEMPTS, MAX_LOGIN_CANDIDATES } from "../anonymous-login.constants.js";

export const PASSWORD_RECOVERY_TTL_MS = 30 * 60 * 1000;
export const INVITATION_TTL_MS = 24 * 60 * 60 * 1000;
export const MFA_RECOVERY_CODE_COUNT = 10;
export const MFA_LOGIN_CHALLENGE_TTL_MS = 5 * 60 * 1000;
// B-MFA-CONFIAR-30 — 30 dias fixos (decisão do dono): usar não renova.
export const TRUSTED_BROWSER_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MFA_ISSUER = "Pátio Sul";

export type SecurityUser = {
  readonly tenantId: string;
  readonly userId: string;
  readonly email: string;
  readonly name: string;
  readonly userStatus: string;
  readonly tenantStatus: string;
};

export type StoredMfaEnrollment = EncryptedSecret & {
  readonly id: string;
  readonly tenantId: string;
  readonly userId: string;
  readonly status: "pending" | "active" | "revoked";
  readonly failedAttempts?: number;
  readonly lockedUntil?: Date | null;
};

export type StoredMfaLoginChallenge = {
  readonly id: string;
  readonly tenantId: string;
  readonly userId: string;
  readonly purpose: "verify" | "enroll";
  readonly origin: "login" | "tenant_switch";
  readonly expiresAt: Date;
};

export type SecurityLoginPair = {
  readonly user: { readonly id: string; readonly tenant_id: string; readonly email: string; readonly name: string; readonly status: string };
  readonly tenant: { readonly id: string; readonly name: string };
  readonly roles: readonly { readonly id: string; readonly key: string; readonly name: string }[];
  readonly mustChangePassword: boolean;
  // Instante da última troca de senha do par (`null` sem credencial). Etapa de 2º fator e link de recuperação emitidos
  // antes dele não valem mais.
  readonly passwordUpdatedAt?: Date | null;
};

export interface AccountSecurityRepository {
  findSecurityUserByEmail(tenantId: string, normalizedEmail: string): Promise<SecurityUser | null>;
  findSecurityUserById(tenantId: string, userId: string): Promise<SecurityUser | null>;
  readPasswordSetupState(tenantId: string, userId: string): Promise<"none" | "provisional" | "own">;
  runInvitationUnit?<R>(
    input: { tenantId: string; actorUserId: string; targetUserId: string },
    work: (repository: AccountSecurityRepository, tx: Prisma.TransactionClient, audit: AuditLogWriter) => Promise<R>,
  ): Promise<R>;
  replaceInvitation(input: {
    tenantId: string;
    userId: string;
    email: string;
    tokenHash: string;
    expiresAt: Date;
    actorUserId: string;
  }): Promise<void>;
  consumeInvitationAndSetPassword(input: PasswordConsumptionInput): Promise<PasswordConsumptionResult | null>;
  replacePasswordRecovery(input: {
    tenantId: string;
    userId: string;
    tokenHash: string;
    requestHash?: string;
    recipientEmail: string;
    expiresAt: Date;
  }): Promise<void>;
  consumePasswordRecoveryAndSetPassword(input: PasswordConsumptionInput): Promise<PasswordConsumptionResult | null>;
  // B-FECHA-M11-05R — os pares (organização, usuário) que guardam a mesma senha que o par dado (a família de
  // `password-family.ts`, o próprio incluído). Opcional: sem ele, o serviço trata o par como família de um só.
  familyPairsOf?(tenantId: string, userId: string): Promise<readonly RecoveryPair[]>;
  savePendingEnrollment(input: {
    tenantId: string;
    userId: string;
    secret: EncryptedSecret;
    actorUserId: string;
  }): Promise<boolean>;
  findEnrollment(tenantId: string, userId: string): Promise<StoredMfaEnrollment | null>;
  activateEnrollment(input: {
    tenantId: string;
    userId: string;
    codeHashes: readonly string[];
    actorUserId: string;
  }): Promise<boolean>;
  replaceMfaRecoveryCodes?(input: {
    tenantId: string;
    userId: string;
    codeHashes: readonly string[];
    actorUserId: string;
  }): Promise<boolean>;
  consumeTotpStep(tenantId: string, userId: string, step: bigint): Promise<boolean>;
  consumeRecoveryCode(tenantId: string, userId: string, codeHash: string): Promise<boolean>;
  listIndividualPermissionKeys?(tenantId: string, userId: string): Promise<readonly string[]>;
  within?(tx: Prisma.TransactionClient): AccountSecurityRepository;
  recordCompletedLogin?(challenge: StoredMfaLoginChallenge): Promise<void>;
  replaceLoginChallenge?(input: {
    tenantId: string;
    userId: string;
    tokenHash: string;
    loginAudit?: LoginSuccessAuditDetails;
    purpose: "verify" | "enroll";
    origin: "login" | "tenant_switch";
    expiresAt: Date;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<void>;
  findLoginChallenge?(tenantId: string, tokenHash: string): Promise<StoredMfaLoginChallenge | null>;
  consumeLoginChallenge?(tenantId: string, challengeId: string): Promise<boolean>;
  registerMfaFailure?(tenantId: string, userId: string, now: Date): Promise<{ failedAttempts: number; lockedUntil: Date | null }>;
  clearMfaFailures?(tenantId: string, userId: string): Promise<void>;
  countRemainingRecoveryCodes?(tenantId: string, userId: string): Promise<number>;
  readLoginPair?(tenantId: string, userId: string): Promise<SecurityLoginPair | null>;
  // B-SEG-2FA-ANDAMENTO-SENHA — reconfere, na transação que abre a sessão e sob a trava da família de senha (try,
  // sem esperar), que a senha do par não mudou desde `sinceMs`. `false` = mudou OU uma redefinição de senha está em
  // andamento (a trava da família está ocupada). Só `true` com a credencial intacta e destravada.
  recheckPasswordUnchanged?(tenantId: string, userId: string, sinceMs: number): Promise<boolean>;
  // B-MFA-CONFIAR-30 — a confiança do navegador. Os quatro só valem dentro de `runSecondFactorUnit`.
  // Prende a organização e a pessoa; `false` = uma das duas não está ativa.
  lockActivePairForTrust?(tenantId: string, userId: string): Promise<boolean>;
  createTrustedBrowser?(input: {
    tenantId: string;
    userId: string;
    tokenHash: string;
    previousTokenHash?: string;
    createdAt: Date;
    expiresAt: Date;
  }): Promise<void>;
  useTrustedBrowser?(tenantId: string, userId: string, tokenHash: string, now: Date): Promise<boolean>;
  recordTrustedLogin?(audit: LoginSuccessAudit): Promise<void>;
  // B-SEG-2FA-PASSE (F3) — a unidade travada do 2º fator do par: o repositório entregue a `work` roda numa
  // transação só (`work` lançando, nada fica). Sem ela (dublês sem banco), o serviço usa este repositório.
  runSecondFactorUnit?<R>(
    tenantId: string,
    userId: string,
    work: (repository: AccountSecurityRepository, tx: Prisma.TransactionClient) => Promise<R>,
  ): Promise<R>;
  // A unidade travada do pedido de recuperação: os desafios da família inteira gravados juntos, um pedido por vez.
  runPasswordRecoveryUnit?<R>(
    pairs: readonly RecoveryPair[],
    work: (repository: AccountSecurityRepository) => Promise<R>,
  ): Promise<R>;
  // B-EMAIL-SES — auditoria `critical` da falha de envio (só `purpose`, `failureClass` e `provider`).
  recordEmailDeliveryFailure?(input: {
    tenantId: string;
    userId: string;
    actorUserId: string | null;
    purpose: AccountEmailPurpose;
    failureClass: EmailFailureClass;
  }): Promise<void>;
}

// B-FECHA-M11-05R — um par (organização, usuário). Só circula dentro do servidor; nunca sai na resposta.
export type RecoveryPair = {
  readonly tenantId: string;
  readonly userId: string;
};

// B-EMAIL-SES — os dois propósitos de e-mail de conta. `tenantId`/`userId` servem só ao limite e à auditoria da
// entrega; nunca são enviados para fora (o e-mail não leva organização nem id).
export type AccountEmailPurpose = "invitation" | "password_recovery";

export type AccountSecurityDeliveryInput = {
  readonly email: string;
  readonly token: string;
  readonly expiresAt: Date;
  readonly tenantId: string;
  readonly userId: string;
  // Chaves do limite POR PESSOA (uma por par da família de senha). Sem elas vale só o `userId`.
  readonly personKeys?: readonly string[];
  // O envio já foi reservado no limite por `admit`: a entrega não conta de novo nem barra.
  readonly admitted?: boolean;
};

// Abre a sessão DENTRO da unidade travada do 2º fator (`tx`; ausente nos dublês sem banco): ela só existe se o passe
// foi consumido na mesma transação, e a troca de senha, que toma as mesmas travas, a alcança.
export type SecondFactorSessionOpener<S> = (
  pair: SecurityLoginPair,
  method: SecondFactorMethod,
  tx?: Prisma.TransactionClient,
) => Promise<S>;

// B-MFA-CONFIAR-30 — presente só quando a pessoa marcou a caixa numa tela nossa.
export type TrustedBrowserRequest = {
  // O segredo que este navegador já tinha para o par: a confiança nova o substitui.
  readonly previousSecret: (tenantId: string, userId: string) => string | null;
};

// `secret` só existe para a rota virar cookie: nunca vai ao corpo, ao log nem à auditoria.
export type GrantedTrustedBrowser = { readonly secret: string };

export type TrustedBrowserLogin<S> =
  | { readonly kind: "opened"; readonly session: S }
  // A confiança não vale (mais): o navegador esquece o cookie e o código é pedido.
  | { readonly kind: "not_trusted" }
  // Não deu para conferir: nada ficou gravado, o cookie fica e o código é pedido.
  | { readonly kind: "unavailable"; readonly error?: unknown };

export type AccountSecurityDelivery = {
  isAvailable(): boolean;
  // Opcional: os dublês antigos não limitam; a entrega por e-mail real limita por usuário e por organização.
  // Verdadeiro RESERVA o envio, antes de gravar: quem grava um link novo tem o envio garantido no limite.
  admit?(input: { readonly purpose: AccountEmailPurpose; readonly tenantId: string; readonly userId: string; readonly personKeys?: readonly string[] }): boolean;
  deliverInvitation(input: AccountSecurityDeliveryInput): Promise<void>;
  deliverPasswordRecovery(input: AccountSecurityDeliveryInput): Promise<void>;
};

export type AccountSecurityFailureLogger = {
  error(message: string): void;
};

type PasswordConsumptionInput = {
  readonly tenantId: string;
  readonly tokenHash: string;
  readonly provenEmail: string;
  readonly passwordHash: string;
  readonly passwordAlgorithm: "scrypt-v1";
  readonly now: Date;
};

type PasswordConsumptionResult = {
  readonly tenantId: string;
  readonly userId: string;
  readonly revokedSessions: number;
};

export class AccountSecurityError extends Error {
  constructor(
    readonly reason:
      | "invalid_or_expired_token"
      | "invalid_credentials"
      | "invalid_password"
      | "invalid_mfa_code"
      | "invalid_or_expired_challenge"
      | "second_factor_locked"
      | "second_factor_check_unavailable"
      | "mfa_enrollment_required"
      | "mfa_already_active"
      | "inactive_account"
      | "delivery_unavailable"
      | "delivery_rate_limited"
      | "invitation_not_pending"
      | "account_security_unavailable",
    readonly statusCode: number,
  ) {
    super(reason);
    this.name = "AccountSecurityError";
  }
}

export class AccountSecurityService {
  constructor(
    private readonly repository: AccountSecurityRepository,
    private readonly delivery: AccountSecurityDelivery,
    private readonly rootSecret: string,
    private readonly clock: () => Date = () => new Date(),
    private readonly failureLogger?: AccountSecurityFailureLogger,
    private readonly hasher: typeof hashPassword = hashPassword,
  ) {}

  isDeliveryAvailable(): boolean {
    return this.delivery.isAvailable();
  }

  async issueInvitation(tenantId: string, userId: string, actorUserId: string): Promise<void> {
    const invitation = await this.storeInvitation(this.repository, tenantId, userId, actorUserId);
    await this.deliverInvitation(invitation, actorUserId);
  }

  private async storeInvitation(
    repository: AccountSecurityRepository,
    tenantId: string,
    userId: string,
    actorUserId: string,
  ): Promise<AccountSecurityDeliveryInput> {
    if (!this.delivery.isAvailable()) throw new AccountSecurityError("delivery_unavailable", 503);
    const user = await repository.findSecurityUserById(tenantId, userId);
    assertEligible(user);
    // B-SENHA-CONVITE (CA-01/CA-19) — o limite é POR PESSOA e vem ANTES de gravar (o convite anterior continua
    // valendo): a entrega só passa se TODAS as chaves da família tiverem ficha.
    const personKeys = personLimitKeys(await this.passwordFamilyPairs(tenantId, userId, repository));
    if (this.delivery.admit && !this.delivery.admit({ purpose: "invitation", tenantId, userId, personKeys })) {
      throw new AccountSecurityError("delivery_rate_limited", 429);
    }
    const issuedAt = this.clock().getTime();
    const token = sealActionToken(tenantId, user.email, this.rootSecret, issuedAt);
    const expiresAt = new Date(issuedAt + INVITATION_TTL_MS);
    await repository.replaceInvitation({
      tenantId,
      userId,
      email: user.email,
      tokenHash: hashOpaqueValue(token),
      expiresAt,
      actorUserId,
    });
    return { email: user.email, token, expiresAt, tenantId, userId, personKeys, admitted: Boolean(this.delivery.admit) };
  }

  private async deliverInvitation(invitation: AccountSecurityDeliveryInput, actorUserId: string): Promise<void> {
    const { tenantId, userId } = invitation;
    try {
      await this.delivery.deliverInvitation(invitation);
    } catch (error) {
      await this.recordDeliveryFailure(error, { tenantId, userId, actorUserId, purpose: "invitation" });
      throw new AccountSecurityError("delivery_unavailable", 503);
    }
  }

  async resendInvitation(tenantId: string, userId: string, actorUserId: string, actor?: AuthenticatedActor): Promise<void> {
    const resend = async (repository: AccountSecurityRepository) => {
      const state = await repository.readPasswordSetupState(tenantId, userId);
      if (state === "own") throw new AccountSecurityError("invitation_not_pending", 409);
      return this.storeInvitation(repository, tenantId, userId, actorUserId);
    };

    // A plataforma já usa a sua própria autorização. No reenvio da organização a
    // decisão e a troca dos convites são atômicas, com entrega só depois do commit.
    if (!actor) {
      await this.deliverInvitation(await resend(this.repository), actorUserId);
      return;
    }
    if (!this.repository.runInvitationUnit || actor.tenantId !== tenantId || actor.userId !== actorUserId) {
      throw new AccountSecurityError("account_security_unavailable", 503);
    }
    const input = { tenantId, actorUserId, targetUserId: userId };
    const invitation = await this.repository.runInvitationUnit(input, async (repository, tx, audit) => {
      const allowed = await IdentityLinkService.checkAdministrativeTarget(
        tx, actor, userId, "user.invitation_resend_denied", () => audit,
      );
      return allowed ? resend(repository) : null;
    });
    if (!invitation) throw targetNotManageableError();
    await this.deliverInvitation(invitation, actorUserId);
  }

  async acceptInvitation(token: string, password: string): Promise<PasswordConsumptionResult> {
    return this.consumePassword(token, password, "invitation");
  }

  async requestPasswordRecovery(
    tenantId: string,
    email: string,
    requestFingerprint?: string,
  ): Promise<void> {
    await this.issuePasswordRecovery(tenantId, email, requestFingerprint);
  }

  // B-FECHA-M11-05R (F1) — "esqueci a senha" só com o e-mail. As organizações do e-mail vêm da entrada única da
  // consulta por e-mail (`listCandidates` = `listLoginCandidates` do core-saas, a mesma do login sem organização),
  // no máximo as 3 primeiras (a 4ª linha é a sentinela do teto e fica de fora). Vai UM link por família de senha
  // (`password-family.ts`: um login e uma senha em todos os pátios), nunca um por pátio: depois de emitir para um
  // candidato, os pares da família dele saem da lista. Em série, nunca em paralelo. Toda saída é calada: quem
  // chama responde sempre o mesmo 202 (anti-enumeração), exista ou não a conta, e a falha da fonte só vira uma
  // linha de log sem dado.
  async requestPasswordRecoveryByEmail(
    email: string,
    listCandidates: (email: string) => Promise<readonly RecoveryPair[]>,
    requestFingerprint?: string,
  ): Promise<void> {
    const normalizedEmail = normalizeEmail(email);
    if (!this.delivery.isAvailable()) return;
    let candidates: readonly RecoveryPair[];
    try {
      candidates = await listCandidates(normalizedEmail);
    } catch {
      this.failureLogger?.error("password_recovery_candidates_unavailable");
      return;
    }
    if (candidates.length === 0) return;
    const servedPairs = new Set<string>();
    for (const candidate of candidates.slice(0, MAX_LOGIN_CANDIDATES)) {
      if (servedPairs.has(recoveryPairKey(candidate))) continue;
      const family = await this.issuePasswordRecovery(candidate.tenantId, normalizedEmail, requestFingerprint);
      // Sai da lista a família de quem recebeu o link OU foi barrado pelo limite (o limite é da pessoa, a conta irmã não
      // o contorna). Um par inelegível não tira o link de um par irmão elegível.
      if (!family) continue;
      servedPairs.add(recoveryPairKey(candidate));
      for (const pair of family) servedPairs.add(recoveryPairKey(pair));
    }
  }

  // Devolve a família de senha do par quando ele recebeu um desafio novo ou foi barrado pelo limite (o envio pode ainda
  // falhar, calado); `null` quando o par não é elegível.
  private async issuePasswordRecovery(
    tenantId: string,
    email: string,
    requestFingerprint?: string,
  ): Promise<readonly RecoveryPair[] | null> {
    const normalizedEmail = normalizeEmail(email);
    if (!this.delivery.isAvailable()) return null;
    const user = await this.repository.findSecurityUserByEmail(tenantId, normalizedEmail);
    // Anti-enumeração: inexistente, usuário inativo e organização inativa produzem exatamente o
    // mesmo retorno público e não chamam a entrega.
    if (!isEligible(user)) return null;
    const family = await this.passwordFamilyPairs(tenantId, user.userId);
    const personKeys = personLimitKeys(family);
    // B-SENHA-CONVITE (CA-01/CA-19) — acima do limite POR PESSOA: mesma resposta pública, sem desafio novo e sem envio.
    if (this.delivery.admit && !this.delivery.admit({ purpose: "password_recovery", tenantId, userId: user.userId, personKeys })) {
      return family;
    }
    const issuedAt = this.clock().getTime();
    const recipientEmail = normalizeEmail(user.email);
    const token = sealActionToken(tenantId, recipientEmail, this.rootSecret, issuedAt);
    const expiresAt = new Date(issuedAt + PASSWORD_RECOVERY_TTL_MS);
    // Pedido novo derruba os links pendentes das contas irmãs: cada uma recebe um desafio cujo segredo ninguém tem, o
    // que revoga os anteriores pelo mesmo caminho do pedido comum. Tudo numa unidade só: entre pedidos simultâneos,
    // vale exatamente o link do último a gravar.
    const replaceFamily = async (repository: AccountSecurityRepository): Promise<void> => {
      for (const pair of family) {
        if (pair.tenantId === tenantId && pair.userId === user.userId) continue;
        await repository.replacePasswordRecovery({
          tenantId: pair.tenantId,
          userId: pair.userId,
          tokenHash: hashOpaqueValue(createOpaqueToken()),
          recipientEmail,
          expiresAt,
        });
      }
      await repository.replacePasswordRecovery({
        tenantId,
        userId: user.userId,
        tokenHash: hashOpaqueValue(token),
        recipientEmail,
        ...(requestFingerprint ? { requestHash: hashOpaqueValue(requestFingerprint) } : {}),
        expiresAt,
      });
    };
    await (this.repository.runPasswordRecoveryUnit
      ? this.repository.runPasswordRecoveryUnit(family, replaceFamily)
      : replaceFamily(this.repository));
    try {
      await this.delivery.deliverPasswordRecovery({
        email: recipientEmail, token, expiresAt, tenantId, userId: user.userId, personKeys, admitted: Boolean(this.delivery.admit),
      });
    } catch (error) {
      await this.recordDeliveryFailure(error, { tenantId, userId: user.userId, actorUserId: null, purpose: "password_recovery" });
      // O endpoint público continua uniforme; a indisponibilidade deve ser observada internamente
      // pelo adaptador de entrega, nunca exposta como prova de que a conta existe.
    }
    return family;
  }

  // B-EMAIL-SES — falha de envio do provedor vira auditoria `critical` (só a classe). O limite interno não é auditado.
  // Falha ao gravar a auditoria não muda a resposta e sai como uma linha `error` sem dado.
  private async recordDeliveryFailure(
    error: unknown,
    input: { tenantId: string; userId: string; actorUserId: string | null; purpose: AccountEmailPurpose },
  ): Promise<void> {
    if (!(error instanceof EmailDeliveryError) || error.failureClass === "rate_limited") return;
    if (!this.repository.recordEmailDeliveryFailure) return;
    try {
      await this.repository.recordEmailDeliveryFailure({ ...input, failureClass: error.failureClass });
    } catch {
      this.failureLogger?.error("email_delivery_audit_failed");
    }
  }

  async completePasswordRecovery(token: string, password: string): Promise<PasswordConsumptionResult> {
    return this.consumePassword(token, password, "recovery");
  }

  private async passwordFamilyPairs(
    tenantId: string,
    userId: string,
    repository = this.repository,
  ): Promise<readonly RecoveryPair[]> {
    return repository.familyPairsOf ? repository.familyPairsOf(tenantId, userId) : [{ tenantId, userId }];
  }

  async startMfaEnrollment(input: {
    tenantId: string;
    userId: string;
    email: string;
  }): Promise<{ readonly secret: string; readonly otpauthUri: string }> {
    const secret = createTotpSecret();
    const saved = await this.repository.savePendingEnrollment({
      tenantId: input.tenantId,
      userId: input.userId,
      secret: encryptTotpSecret(secret, this.rootSecret),
      actorUserId: input.userId,
    });
    if (!saved) throw new AccountSecurityError("mfa_already_active", 409);
    const label = encodeURIComponent(`${MFA_ISSUER}:${normalizeEmail(input.email)}`);
    const issuer = encodeURIComponent(MFA_ISSUER);
    return { secret, otpauthUri: `otpauth://totp/${label}?secret=${secret}&issuer=${issuer}&digits=6&period=30` };
  }

  async confirmMfaEnrollment(
    input: {
      tenantId: string;
      userId: string;
      code: string;
    },
    repository: AccountSecurityRepository = this.repository,
    // Roda depois de o código conferir e antes de ativar; lançando, nada é ativado.
    beforeActivate?: () => Promise<void>,
  ): Promise<{ readonly recoveryCodes: readonly string[] }> {
    const enrollment = await repository.findEnrollment(input.tenantId, input.userId);
    if (!enrollment || enrollment.status !== "pending") {
      throw new AccountSecurityError("invalid_mfa_code", 401);
    }
    const secret = decryptTotpSecret(enrollment, this.rootSecret);
    if (!verifyTotp(secret, input.code, this.clock()).valid) {
      throw new AccountSecurityError("invalid_mfa_code", 401);
    }
    const recoveryCodes: readonly string[] = [];
    await beforeActivate?.();
    const activated = await repository.activateEnrollment({
      tenantId: input.tenantId,
      userId: input.userId,
      codeHashes: recoveryCodes.map((code) => hashOpaqueValue(formatRecoveryCode(code))),
      actorUserId: input.userId,
    });
    if (!activated) throw new AccountSecurityError("invalid_mfa_code", 401);
    return { recoveryCodes };
  }

  async createMfaRecoveryCodes(input: {
    tenantId: string;
    userId: string;
    code: string;
    passwordVerifiedAt: number;
  }): Promise<{ readonly recoveryCodes: readonly string[] }> {
    const work = async (repository: AccountSecurityRepository) => {
      const user = await repository.findSecurityUserById(input.tenantId, input.userId);
      assertEligible(user);
      if (!Number.isFinite(input.passwordVerifiedAt) || (repository.recheckPasswordUnchanged
        && !(await repository.recheckPasswordUnchanged(input.tenantId, input.userId, input.passwordVerifiedAt)))) {
        throw new AccountSecurityError("invalid_credentials", 401);
      }
      const enrollment = await repository.findEnrollment(input.tenantId, input.userId);
      if (!enrollment || enrollment.status !== "active") throw new AccountSecurityError("invalid_mfa_code", 401);
      if (enrollment.lockedUntil && enrollment.lockedUntil > this.clock()) {
        throw new AccountSecurityError("second_factor_locked", 423);
      }
      // Só TOTP: um código de reserva não autoriza substituir todos os outros.
      const verification = /^\d{6}$/.test(input.code)
        ? verifyTotp(decryptTotpSecret(enrollment, this.rootSecret), input.code, this.clock())
        : { valid: false, step: undefined };
      if (!verification.valid || verification.step === undefined
        || !(await repository.consumeTotpStep(input.tenantId, input.userId, verification.step))) {
        const failure = await repository.registerMfaFailure?.(input.tenantId, input.userId, this.clock());
        return { error: failure && failure.failedAttempts >= LOGIN_LOCKOUT_MAX_FAILED_ATTEMPTS
          ? new AccountSecurityError("second_factor_locked", 423)
          : new AccountSecurityError("invalid_mfa_code", 401) };
      }
      const recoveryCodes = Array.from({ length: MFA_RECOVERY_CODE_COUNT }, () => createRecoveryCode());
      if (!repository.replaceMfaRecoveryCodes || !(await repository.replaceMfaRecoveryCodes({
        tenantId: input.tenantId,
        userId: input.userId,
        codeHashes: recoveryCodes.map((code) => hashOpaqueValue(formatRecoveryCode(code))),
        actorUserId: input.userId,
      }))) throw new AccountSecurityError("account_security_unavailable", 503);
      await repository.clearMfaFailures?.(input.tenantId, input.userId);
      return { recoveryCodes };
    };
    const outcome = this.repository.runSecondFactorUnit
      ? await this.repository.runSecondFactorUnit(input.tenantId, input.userId, work)
      : await work(this.repository);
    if ("error" in outcome) throw outcome.error;
    return outcome;
  }

  async verifyLoginSecondFactor(
    input: {
      tenantId: string;
      userId: string;
      permissions: readonly string[];
      code?: string;
    },
    // Na unidade travada, o repositório dela.
    repository: AccountSecurityRepository = this.repository,
  ): Promise<Exclude<SecondFactorMethod, "enrollment"> | null> {
    const enrollment = await repository.findEnrollment(input.tenantId, input.userId);
    const requiredByPolicy = requiresMfaForPermissions(input.permissions);
    if (!enrollment || enrollment.status !== "active") {
      if (requiredByPolicy) throw new AccountSecurityError("mfa_enrollment_required", 403);
      return null;
    }
    if (!input.code) throw new AccountSecurityError("invalid_mfa_code", 401);
    const normalizedRecovery = formatRecoveryCode(input.code);
    if (/^[A-F0-9]{20}$/.test(normalizedRecovery)) {
      const consumed = await repository.consumeRecoveryCode(input.tenantId, input.userId, hashOpaqueValue(normalizedRecovery));
      if (consumed) return "recovery_code";
      throw new AccountSecurityError("invalid_mfa_code", 401);
    }
    const secret = decryptTotpSecret(enrollment, this.rootSecret);
    const verification = verifyTotp(secret, input.code, this.clock());
    if (!verification.valid || verification.step === undefined) {
      throw new AccountSecurityError("invalid_mfa_code", 401);
    }
    if (!(await repository.consumeTotpStep(input.tenantId, input.userId, verification.step))) {
      throw new AccountSecurityError("invalid_mfa_code", 401);
    }
    return "totp";
  }

  async resolveLoginSecondFactor(input: {
    tenantId: string;
    userId: string;
    roleKeys: readonly string[];
    rolePermissions: readonly string[];
  }, tx?: Prisma.TransactionClient): Promise<SecondFactorRequirement> {
    const scoped = tx && this.repository.within?.(tx);
    const repository = scoped ?? this.repository;
    // O reset da senha já aconteceu. Uma falha na leitura da política não deve desfazê-lo.
    if (tx && scoped) await tx.$executeRaw`SAVEPOINT login_second_factor`;
    try {
      const enrollment = await repository.findEnrollment(input.tenantId, input.userId);
      const individual = await repository.listIndividualPermissionKeys?.(input.tenantId, input.userId) ?? [];
      const requirement = resolveSecondFactorRequirement({
        roles: input.roleKeys,
        permissions: [...new Set([...input.rolePermissions, ...individual])],
        enrollmentStatus: enrollment?.status ?? null,
      });
      if (tx && scoped) await tx.$executeRaw`RELEASE SAVEPOINT login_second_factor`;
      return requirement;
    } catch {
      if (tx && scoped) await tx.$executeRaw`ROLLBACK TO SAVEPOINT login_second_factor`;
      throw new AccountSecurityError("second_factor_check_unavailable", 503);
    }
  }

  async issueLoginChallenge(input: {
    tenantId: string;
    userId: string;
    purpose: "verify" | "enroll";
    origin: "login" | "tenant_switch";
    loginAudit?: LoginSuccessAuditDetails;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<{ readonly challengeToken: string; readonly expiresIn: number }> {
    if (!this.repository.replaceLoginChallenge) {
      throw new AccountSecurityError("second_factor_check_unavailable", 503);
    }
    const challengeToken = sealLoginChallenge(input.tenantId, this.rootSecret);
    await this.repository.replaceLoginChallenge({
      ...input,
      tokenHash: hashOpaqueValue(challengeToken),
      expiresAt: new Date(this.clock().getTime() + MFA_LOGIN_CHALLENGE_TTL_MS),
    });
    return { challengeToken, expiresIn: MFA_LOGIN_CHALLENGE_TTL_MS / 1000 };
  }

  async inspectLoginChallenge(
    token: string,
    expectedPurpose: "verify" | "enroll",
  ): Promise<StoredMfaLoginChallenge> {
    const routing = openLoginChallenge(token, this.rootSecret);
    if (!routing || !this.repository.findLoginChallenge) {
      throw new AccountSecurityError("invalid_or_expired_challenge", 401);
    }
    const challenge = await this.repository.findLoginChallenge(routing.tenantId, hashOpaqueValue(token));
    if (!challenge || challenge.purpose !== expectedPurpose || challenge.expiresAt <= this.clock()) {
      throw new AccountSecurityError("invalid_or_expired_challenge", 401);
    }
    // A senha mudou depois que a etapa foi aberta (recuperação, troca ou redefinição): a etapa morre junto, na mesma
    // gravação que trocou a senha. O instante de abertura é o vencimento menos a validade (o mesmo relógio da troca).
    if (await this.passwordChangedSince(challenge.tenantId, challenge.userId, challenge.expiresAt.getTime() - MFA_LOGIN_CHALLENGE_TTL_MS)) {
      throw new AccountSecurityError("invalid_or_expired_challenge", 401);
    }
    return challenge;
  }

  async verifyLoginChallenge<S = undefined>(
    token: string,
    code: string,
    openSession?: SecondFactorSessionOpener<S>,
    trustBrowser?: TrustedBrowserRequest,
  ): Promise<{
    readonly challenge: StoredMfaLoginChallenge;
    readonly method: Exclude<SecondFactorMethod, "enrollment">;
    readonly recoveryCodesRemaining: number;
    readonly session?: S;
    readonly trustedBrowser?: GrantedTrustedBrowser;
  }> {
    const challenge = await this.inspectLoginChallenge(token, "verify");
    // B-SEG-2FA-PASSE (F3) — o erro de código DEVOLVE (o contador precisa confirmar antes de virar exceção); passe
    // fechado e bloqueio LANÇAM sem ter gravado nada; passe que não se consome desfaz o código gasto.
    const outcome = await this.inSecondFactorUnit(challenge, async (repository, tx) => {
      // Organização e pessoa vêm antes de qualquer outra linha (a ordem única das travas).
      if (tx && trustBrowser && !(await repository.lockActivePairForTrust?.(challenge.tenantId, challenge.userId))) {
        throw new AccountSecurityError("invalid_or_expired_challenge", 401);
      }
      await assertChallengeStillOpen(repository, challenge, token);
      const enrollment = await repository.findEnrollment(challenge.tenantId, challenge.userId);
      if (enrollment?.lockedUntil && enrollment.lockedUntil > this.clock()) {
        throw new AccountSecurityError("second_factor_locked", 423);
      }
      let method: Exclude<SecondFactorMethod, "enrollment"> | null;
      try {
        method = await this.verifyLoginSecondFactor(
          { tenantId: challenge.tenantId, userId: challenge.userId, permissions: [], code },
          repository,
        );
      } catch (error) {
        if (!(error instanceof AccountSecurityError) || error.reason !== "invalid_mfa_code") throw error;
        const failure = await repository.registerMfaFailure?.(challenge.tenantId, challenge.userId, this.clock());
        const locked = failure && failure.failedAttempts >= LOGIN_LOCKOUT_MAX_FAILED_ATTEMPTS;
        return { error: locked ? new AccountSecurityError("second_factor_locked", 423) : error };
      }
      if (!method) throw new AccountSecurityError("invalid_or_expired_challenge", 401);
      await consumeChallengeAndClearFailures(repository, challenge);
      const recoveryCodesRemaining = repository.countRemainingRecoveryCodes
        ? await repository.countRemainingRecoveryCodes(challenge.tenantId, challenge.userId)
        : 0;
      await this.recheckChallengePassword(repository, challenge);
      // O código de recuperação entra, mas não cria confiança: ele vale uma vez só.
      const trustedBrowser = tx && trustBrowser && method === "totp"
        ? await this.grantTrustedBrowser(repository, challenge, trustBrowser)
        : undefined;
      const session = await this.openCompletedLogin(challenge, repository, method, tx, openSession);
      return { method, recoveryCodesRemaining, session, trustedBrowser };
    });
    if ("error" in outcome) throw outcome.error;
    return { challenge, ...outcome };
  }

  private async grantTrustedBrowser(
    repository: AccountSecurityRepository,
    challenge: StoredMfaLoginChallenge,
    request: TrustedBrowserRequest,
  ): Promise<GrantedTrustedBrowser | undefined> {
    if (!repository.createTrustedBrowser) return undefined;
    const { tenantId, userId } = challenge;
    const secret = createOpaqueToken();
    const previousSecret = request.previousSecret(tenantId, userId);
    const createdAt = this.clock();
    await repository.createTrustedBrowser({
      tenantId,
      userId,
      tokenHash: hashOpaqueValue(secret),
      ...(previousSecret ? { previousTokenHash: hashOpaqueValue(previousSecret) } : {}),
      createdAt,
      expiresAt: new Date(createdAt.getTime() + TRUSTED_BROWSER_TTL_MS),
    });
    return { secret };
  }

  // B-MFA-CONFIAR-30 — a entrada por navegador de confiança. Quem chama JÁ conferiu a senha (ou a sessão, na troca de
  // organização) e já sabe que a exigência é `verify`. Falha fechada: qualquer erro desfaz tudo e o código é pedido.
  async openTrustedBrowserLogin<S>(
    input: {
      readonly tenantId: string;
      readonly userId: string;
      readonly secret: string;
      // O início do pedido que conferiu a senha: trocada depois disso, a confiança não vale.
      readonly passwordCheckedSince?: number;
      // Só na entrada com senha; a troca de organização não é uma entrada nova.
      readonly loginAudit?: LoginSuccessAudit;
    },
    openSession: SecondFactorSessionOpener<S>,
  ): Promise<TrustedBrowserLogin<S>> {
    const { tenantId, userId } = input;
    if (!this.repository.runSecondFactorUnit) return { kind: "unavailable" };
    try {
      return await this.repository.runSecondFactorUnit<TrustedBrowserLogin<S>>(tenantId, userId, async (repository, tx) => {
        if (!repository.lockActivePairForTrust || !repository.recheckPasswordUnchanged
          || !repository.useTrustedBrowser || !repository.readLoginPair) return { kind: "unavailable" };
        if (!(await repository.lockActivePairForTrust(tenantId, userId))) return { kind: "not_trusted" };
        if (input.passwordCheckedSince !== undefined
          && !(await repository.recheckPasswordUnchanged(tenantId, userId, input.passwordCheckedSince))) {
          return { kind: "not_trusted" };
        }
        if (!(await repository.useTrustedBrowser(tenantId, userId, hashOpaqueValue(input.secret), this.clock()))) {
          return { kind: "not_trusted" };
        }
        const pair = await repository.readLoginPair(tenantId, userId);
        if (!pair) throw new AccountSecurityError("second_factor_check_unavailable", 503);
        if (input.loginAudit) await repository.recordTrustedLogin?.(input.loginAudit);
        return { kind: "opened", session: await openSession(pair, "trusted_browser", tx) };
      });
    } catch (error) {
      return { kind: "unavailable", error };
    }
  }

  private inSecondFactorUnit<R>(
    challenge: StoredMfaLoginChallenge,
    work: (repository: AccountSecurityRepository, tx?: Prisma.TransactionClient) => Promise<R>,
  ): Promise<R> {
    return this.repository.runSecondFactorUnit
      ? this.repository.runSecondFactorUnit(challenge.tenantId, challenge.userId, work)
      : work(this.repository);
  }

  async startChallengeEnrollment(token: string): Promise<{
    readonly challenge: StoredMfaLoginChallenge;
    readonly secret: string;
    readonly otpauthUri: string;
  }> {
    const challenge = await this.inspectLoginChallenge(token, "enroll");
    const user = await this.repository.findSecurityUserById(challenge.tenantId, challenge.userId);
    assertEligible(user);
    return { challenge, ...(await this.startMfaEnrollment({
      tenantId: challenge.tenantId,
      userId: challenge.userId,
      email: user.email,
    })) };
  }

  async confirmChallengeEnrollment<S = undefined>(token: string, code: string, openSession?: SecondFactorSessionOpener<S>): Promise<{
    readonly challenge: StoredMfaLoginChallenge;
    readonly recoveryCodes: readonly string[];
    readonly session?: S;
  }> {
    const challenge = await this.inspectLoginChallenge(token, "enroll");
    // B-SEG-2FA-PASSE (F3) — ativar e consumir o passe na MESMA unidade: com 401, nada fica ativo.
    const result = await this.inSecondFactorUnit(challenge, async (repository, tx) => {
      await assertChallengeStillOpen(repository, challenge, token);
      const { recoveryCodes } = await this.confirmMfaEnrollment(
        { tenantId: challenge.tenantId, userId: challenge.userId, code },
        repository,
        async () => {
          await this.recheckChallengePassword(repository, challenge);
          await consumeChallengeAndClearFailures(repository, challenge);
        },
      );
      const session = await this.openCompletedLogin(challenge, repository, "enrollment", tx, openSession);
      return { recoveryCodes, session };
    });
    return { challenge, ...result };
  }

  private async openCompletedLogin<S>(
    challenge: StoredMfaLoginChallenge,
    repository: AccountSecurityRepository,
    method: SecondFactorMethod,
    tx: Prisma.TransactionClient | undefined,
    openSession?: SecondFactorSessionOpener<S>,
  ): Promise<S | undefined> {
    if (!openSession) return undefined;
    const pair = await this.readLoginPairForChallenge(challenge, repository);
    if (challenge.origin === "login") {
      try {
        await repository.recordCompletedLogin?.(challenge);
      } catch (error) {
        throw new LoginSuccessAuditError("Unable to record login audit.", { cause: error });
      }
    }
    return openSession(pair, method, tx);
  }

  async readLoginPairForChallenge(
    challenge: StoredMfaLoginChallenge,
    // Na unidade travada, o repositório dela.
    repository: AccountSecurityRepository = this.repository,
  ): Promise<SecurityLoginPair> {
    if (!repository.readLoginPair) throw new AccountSecurityError("second_factor_check_unavailable", 503);
    const pair = await repository.readLoginPair(challenge.tenantId, challenge.userId);
    if (!pair) throw new AccountSecurityError("inactive_account", 401);
    return pair;
  }

  private async passwordChangedSince(tenantId: string, userId: string, sinceMs: number): Promise<boolean> {
    const pair = await this.repository.readLoginPair?.(tenantId, userId);
    return Boolean(pair?.passwordUpdatedAt && pair.passwordUpdatedAt.getTime() > sinceMs);
  }

  // B-SEG-2FA-ANDAMENTO-SENHA — a conclusão do 2º fator (verificar e cadastrar) reconfere a senha NA MESMA
  // transação que abre a sessão e sob a trava da família de senha: se a senha mudou desde a emissão do desafio, ou
  // uma redefinição está em andamento (trava ocupada), a etapa morre com o MESMO 401 uniforme de um passe vencido,
  // sem motivação para quem está de fora; registra o motivo só no log interno.
  private async recheckChallengePassword(repository: AccountSecurityRepository, challenge: StoredMfaLoginChallenge): Promise<void> {
    if (!repository.recheckPasswordUnchanged) return;
    const issuedAt = challenge.expiresAt.getTime() - MFA_LOGIN_CHALLENGE_TTL_MS;
    const intact = await repository.recheckPasswordUnchanged(challenge.tenantId, challenge.userId, issuedAt);
    if (!intact) {
      this.failureLogger?.error("mfa_challenge_password_changed");
      throw new AccountSecurityError("invalid_or_expired_challenge", 401);
    }
  }

  private async consumePassword(
    token: string,
    password: string,
    kind: "invitation" | "recovery",
  ): Promise<PasswordConsumptionResult> {
    const routing = openActionToken(token, this.rootSecret);
    if (!routing) throw new AccountSecurityError("invalid_or_expired_token", 400);
    const provenEmail = normalizeEmail(routing.email);
    if (!provenEmail) throw new AccountSecurityError("invalid_or_expired_token", 400);
    // Convites sem emissão autenticada não passam ao cálculo de senha nem ao repositório.
    if (kind === "invitation" && (routing.issuedAt === undefined || !Number.isFinite(routing.issuedAt)
      || this.clock().getTime() >= routing.issuedAt + INVITATION_TTL_MS)) {
      throw new AccountSecurityError("invalid_or_expired_token", 400);
    }
    if (
      password.length < 8
      || password.length > 256
      || password.trim().toLowerCase() === provenEmail
    ) {
      throw new AccountSecurityError("invalid_password", 400);
    }
    // Link de recuperação vencido ou já superado por uma troca de senha é recusado ANTES do cálculo pesado.
    if (kind === "recovery" && routing.issuedAt !== undefined) {
      if (this.clock().getTime() >= routing.issuedAt + PASSWORD_RECOVERY_TTL_MS) {
        throw new AccountSecurityError("invalid_or_expired_token", 400);
      }
      const user = await this.repository.findSecurityUserByEmail(routing.tenantId, provenEmail);
      if (user && await this.passwordChangedSince(routing.tenantId, user.userId, routing.issuedAt)) {
        throw new AccountSecurityError("invalid_or_expired_token", 400);
      }
    }
    const passwordHash = await this.hasher(password);
    const input = {
      tenantId: routing.tenantId,
      tokenHash: hashOpaqueValue(token),
      provenEmail,
      passwordHash: passwordHash.password_hash,
      passwordAlgorithm: passwordHash.password_algorithm,
      now: this.clock(),
    } as const;
    const result = kind === "invitation"
      ? await this.repository.consumeInvitationAndSetPassword(input)
      : await this.repository.consumePasswordRecoveryAndSetPassword(input);
    if (!result) throw new AccountSecurityError("invalid_or_expired_token", 400);
    return result;
  }
}

async function assertChallengeStillOpen(
  repository: AccountSecurityRepository,
  challenge: StoredMfaLoginChallenge,
  token: string,
): Promise<void> {
  if (!(await repository.findLoginChallenge?.(challenge.tenantId, hashOpaqueValue(token)))) {
    throw new AccountSecurityError("invalid_or_expired_challenge", 401);
  }
}

async function consumeChallengeAndClearFailures(
  repository: AccountSecurityRepository,
  challenge: StoredMfaLoginChallenge,
): Promise<void> {
  if (!(await repository.consumeLoginChallenge?.(challenge.tenantId, challenge.id))) {
    throw new AccountSecurityError("invalid_or_expired_challenge", 401);
  }
  await repository.clearMfaFailures?.(challenge.tenantId, challenge.userId);
}

export function requiresMfaForPermissions(permissions: readonly string[]): boolean {
  return requiresSecondFactorForAccess({ roles: [], permissions });
}

// B-SENHA-CONVITE (CA-01/CA-19) — as chaves do limite POR PESSOA: UMA por par (organização, usuário) da família de
// senha. Nunca a menor nem a identidade: a menor muda quando entra outra organização, e a identidade muda de "nenhuma"
// para "uma" na primeira religação. As chaves nunca vão para log, auditoria nem e-mail.
function personLimitKeys(family: readonly RecoveryPair[]): readonly string[] {
  return family.map(recoveryPairKey);
}

function recoveryPairKey(pair: RecoveryPair): string {
  return `${pair.tenantId}:${pair.userId}`;
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function isEligible(user: SecurityUser | null): user is SecurityUser {
  return Boolean(user && user.userStatus === "active" && user.tenantStatus === "active");
}

function assertEligible(user: SecurityUser | null): asserts user is SecurityUser {
  if (!isEligible(user)) throw new AccountSecurityError("inactive_account", 409);
}
