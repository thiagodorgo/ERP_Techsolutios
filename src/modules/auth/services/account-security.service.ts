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
import { MAX_LOGIN_CANDIDATES } from "../anonymous-login.constants.js";

export const PASSWORD_RECOVERY_TTL_MS = 30 * 60 * 1000;
export const INVITATION_TTL_MS = 24 * 60 * 60 * 1000;
export const MFA_RECOVERY_CODE_COUNT = 10;
export const MFA_LOGIN_CHALLENGE_TTL_MS = 5 * 60 * 1000;
export const MFA_MAX_FAILED_ATTEMPTS = 5;
export const MFA_LOCK_MS = 15 * 60 * 1000;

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

// B-SEG-2FA-PASSE (F3) — o contexto que `runVerifyLoginChallengeAttempt` entrega ao serviço, já sob a trava
// `mfa` do par e dentro da MESMA transação: todas as operações abaixo rodam no `tx` travado.
export type VerifyChallengeAttemptContext = {
  readonly enrollment: StoredMfaEnrollment | null;
  consumeTotpStep(step: bigint): Promise<boolean>;
  consumeRecoveryCode(codeHash: string): Promise<boolean>;
  registerMfaFailure(now: Date): Promise<{ failedAttempts: number; lockedUntil: Date | null }>;
  clearMfaFailures(): Promise<void>;
};

// B-SEG-2FA-PASSE (F3) — a conferência sob a trava DEVOLVE o resultado em vez de lançar: o incremento do erro
// fica no `tx` e precisa COMITAR antes de virar erro para o chamador (lançando DENTRO da transação, o
// `$transaction` desfaz o próprio incremento e o contador nunca chega a 5). O chamador converte `error` no
// `AccountSecurityError` adequado DEPOIS de `runVerifyLoginChallengeAttempt` ter confirmado.
export type VerifyChallengeAttemptResult = {
  readonly method: Exclude<SecondFactorMethod, "enrollment"> | null;
  readonly error?: "invalid_mfa_code" | "second_factor_locked";
};

export type SecurityLoginPair = {
  readonly user: { readonly id: string; readonly tenant_id: string; readonly email: string; readonly name: string; readonly status: string };
  readonly tenant: { readonly id: string; readonly name: string };
  readonly roles: readonly { readonly id: string; readonly key: string; readonly name: string }[];
  readonly mustChangePassword: boolean;
};

export interface AccountSecurityRepository {
  findSecurityUserByEmail(tenantId: string, normalizedEmail: string): Promise<SecurityUser | null>;
  findSecurityUserById(tenantId: string, userId: string): Promise<SecurityUser | null>;
  readPasswordSetupState(tenantId: string, userId: string): Promise<"none" | "provisional" | "own">;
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
  consumeTotpStep(tenantId: string, userId: string, step: bigint): Promise<boolean>;
  consumeRecoveryCode(tenantId: string, userId: string, codeHash: string): Promise<boolean>;
  listIndividualPermissionKeys?(tenantId: string, userId: string): Promise<readonly string[]>;
  replaceLoginChallenge?(input: {
    tenantId: string;
    userId: string;
    tokenHash: string;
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
  // B-SEG-2FA-PASSE (F3) — confere o código do desafio sob a TRAVA por par (uma transação que segura a
  // `mfa` concorrente): a leitura de `locked_until` + a conferência do código + o incremento do erro ficam
  // atômicos, fechando a corrida em que N pedidos paralelos leem a trava solta e todos conferem o código.
  runVerifyLoginChallengeAttempt?<R>(
    tenantId: string,
    userId: string,
    attempt: (ctx: VerifyChallengeAttemptContext) => Promise<R>,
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
};

export type AccountSecurityDelivery = {
  isAvailable(): boolean;
  // Opcional: os dublês antigos não limitam; a entrega por e-mail real limita por usuário e por organização.
  admit?(input: { readonly purpose: AccountEmailPurpose; readonly tenantId: string; readonly userId: string }): boolean;
  deliverInvitation(input: AccountSecurityDeliveryInput): Promise<void>;
  deliverPasswordRecovery(input: AccountSecurityDeliveryInput): Promise<void>;
};

export type AccountSecurityFailureLogger = {
  error(message: string): void;
};

type PasswordConsumptionInput = {
  readonly tenantId: string;
  readonly tokenHash: string;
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
      | "invitation_not_pending",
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
  ) {}

  isDeliveryAvailable(): boolean {
    return this.delivery.isAvailable();
  }

  async issueInvitation(tenantId: string, userId: string, actorUserId: string): Promise<void> {
    if (!this.delivery.isAvailable()) throw new AccountSecurityError("delivery_unavailable", 503);
    const user = await this.repository.findSecurityUserById(tenantId, userId);
    assertEligible(user);
    // B-EMAIL-SES — limite por usuário e por organização ANTES de gravar: o convite anterior continua valendo.
    if (this.delivery.admit && !this.delivery.admit({ purpose: "invitation", tenantId, userId })) {
      throw new AccountSecurityError("delivery_rate_limited", 429);
    }
    const token = sealActionToken(tenantId, user.email, this.rootSecret);
    const expiresAt = new Date(this.clock().getTime() + INVITATION_TTL_MS);
    await this.repository.replaceInvitation({
      tenantId,
      userId,
      email: user.email,
      tokenHash: hashOpaqueValue(token),
      expiresAt,
      actorUserId,
    });
    try {
      await this.delivery.deliverInvitation({ email: user.email, token, expiresAt, tenantId, userId });
    } catch (error) {
      await this.recordDeliveryFailure(error, { tenantId, userId, actorUserId, purpose: "invitation" });
      throw new AccountSecurityError("delivery_unavailable", 503);
    }
  }

  async resendInvitation(tenantId: string, userId: string, actorUserId: string): Promise<void> {
    const state = await this.repository.readPasswordSetupState(tenantId, userId);
    if (state === "own") throw new AccountSecurityError("invitation_not_pending", 409);
    await this.issueInvitation(tenantId, userId, actorUserId);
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
      const issued = await this.issuePasswordRecovery(candidate.tenantId, normalizedEmail, requestFingerprint);
      // Só a família de quem recebeu o link sai da lista: um par inelegível ou acima do limite não tira o link
      // de um par irmão elegível.
      if (!issued) continue;
      const family = this.repository.familyPairsOf
        ? await this.repository.familyPairsOf(candidate.tenantId, candidate.userId)
        : [candidate];
      servedPairs.add(recoveryPairKey(candidate));
      for (const pair of family) servedPairs.add(recoveryPairKey(pair));
    }
  }

  // Devolve `true` quando gravou um desafio novo para o par (o envio pode ainda falhar, calado).
  private async issuePasswordRecovery(
    tenantId: string,
    email: string,
    requestFingerprint?: string,
  ): Promise<boolean> {
    const normalizedEmail = normalizeEmail(email);
    if (!this.delivery.isAvailable()) return false;
    const user = await this.repository.findSecurityUserByEmail(tenantId, normalizedEmail);
    // Anti-enumeração: inexistente, usuário inativo e organização inativa produzem exatamente o
    // mesmo retorno público e não chamam a entrega.
    if (!isEligible(user)) return false;
    // B-EMAIL-SES — acima do limite: mesma resposta pública, sem desafio novo e sem envio.
    if (this.delivery.admit && !this.delivery.admit({ purpose: "password_recovery", tenantId, userId: user.userId })) return false;
    const token = sealActionToken(tenantId, user.email, this.rootSecret);
    const expiresAt = new Date(this.clock().getTime() + PASSWORD_RECOVERY_TTL_MS);
    await this.repository.replacePasswordRecovery({
      tenantId,
      userId: user.userId,
      tokenHash: hashOpaqueValue(token),
      ...(requestFingerprint ? { requestHash: hashOpaqueValue(requestFingerprint) } : {}),
      expiresAt,
    });
    try {
      await this.delivery.deliverPasswordRecovery({ email: user.email, token, expiresAt, tenantId, userId: user.userId });
    } catch (error) {
      await this.recordDeliveryFailure(error, { tenantId, userId: user.userId, actorUserId: null, purpose: "password_recovery" });
      // O endpoint público continua uniforme; a indisponibilidade deve ser observada internamente
      // pelo adaptador de entrega, nunca exposta como prova de que a conta existe.
    }
    return true;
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
    const label = encodeURIComponent(`ERP Techsolutions:${normalizeEmail(input.email)}`);
    const issuer = encodeURIComponent("ERP Techsolutions");
    return { secret, otpauthUri: `otpauth://totp/${label}?secret=${secret}&issuer=${issuer}&digits=6&period=30` };
  }

  async confirmMfaEnrollment(input: {
    tenantId: string;
    userId: string;
    code: string;
  }): Promise<{ readonly recoveryCodes: readonly string[] }> {
    const enrollment = await this.repository.findEnrollment(input.tenantId, input.userId);
    if (!enrollment || enrollment.status !== "pending") {
      throw new AccountSecurityError("invalid_mfa_code", 401);
    }
    const secret = decryptTotpSecret(enrollment, this.rootSecret);
    if (!verifyTotp(secret, input.code, this.clock()).valid) {
      throw new AccountSecurityError("invalid_mfa_code", 401);
    }
    const recoveryCodes = Array.from({ length: MFA_RECOVERY_CODE_COUNT }, () => createRecoveryCode());
    const activated = await this.repository.activateEnrollment({
      tenantId: input.tenantId,
      userId: input.userId,
      codeHashes: recoveryCodes.map((code) => hashOpaqueValue(formatRecoveryCode(code))),
      actorUserId: input.userId,
    });
    if (!activated) throw new AccountSecurityError("invalid_mfa_code", 401);
    return { recoveryCodes };
  }

  async verifyLoginSecondFactor(
    input: {
      tenantId: string;
      userId: string;
      permissions: readonly string[];
      code?: string;
    },
    // B-SEG-2FA-PASSE (F3) — quando a conferência roda sob a trava do par, o serviço recebe aqui as mesmas
    // três operações do repositório, já presas ao `tx` travado. Sem nada, usa o repositório (caminho antigo).
    access?: {
      findEnrollment(): Promise<StoredMfaEnrollment | null>;
      consumeTotpStep(step: bigint): Promise<boolean>;
      consumeRecoveryCode(codeHash: string): Promise<boolean>;
    },
  ): Promise<Exclude<SecondFactorMethod, "enrollment"> | null> {
    const readEnrollment = access?.findEnrollment ?? (() => this.repository.findEnrollment(input.tenantId, input.userId));
    const consumeTotpStep = access?.consumeTotpStep ?? ((step: bigint) => this.repository.consumeTotpStep(input.tenantId, input.userId, step));
    const consumeRecoveryCode = access?.consumeRecoveryCode ?? ((codeHash: string) => this.repository.consumeRecoveryCode(input.tenantId, input.userId, codeHash));

    const enrollment = await readEnrollment();
    const requiredByPolicy = requiresMfaForPermissions(input.permissions);
    if (!enrollment || enrollment.status !== "active") {
      if (requiredByPolicy) throw new AccountSecurityError("mfa_enrollment_required", 403);
      return null;
    }
    if (!input.code) throw new AccountSecurityError("invalid_mfa_code", 401);
    const normalizedRecovery = formatRecoveryCode(input.code);
    if (/^[A-F0-9]{20}$/.test(normalizedRecovery)) {
      const consumed = await consumeRecoveryCode(hashOpaqueValue(normalizedRecovery));
      if (consumed) return "recovery_code";
      throw new AccountSecurityError("invalid_mfa_code", 401);
    }
    const secret = decryptTotpSecret(enrollment, this.rootSecret);
    const verification = verifyTotp(secret, input.code, this.clock());
    if (!verification.valid || verification.step === undefined) {
      throw new AccountSecurityError("invalid_mfa_code", 401);
    }
    if (!(await consumeTotpStep(verification.step))) {
      throw new AccountSecurityError("invalid_mfa_code", 401);
    }
    return "totp";
  }

  async resolveLoginSecondFactor(input: {
    tenantId: string;
    userId: string;
    roleKeys: readonly string[];
    rolePermissions: readonly string[];
  }): Promise<SecondFactorRequirement> {
    try {
      const enrollment = await this.repository.findEnrollment(input.tenantId, input.userId);
      const individual = this.repository.listIndividualPermissionKeys
        ? await this.repository.listIndividualPermissionKeys(input.tenantId, input.userId)
        : [];
      return resolveSecondFactorRequirement({
        roles: input.roleKeys,
        permissions: [...new Set([...input.rolePermissions, ...individual])],
        enrollmentStatus: enrollment?.status ?? null,
      });
    } catch {
      throw new AccountSecurityError("second_factor_check_unavailable", 503);
    }
  }

  async issueLoginChallenge(input: {
    tenantId: string;
    userId: string;
    purpose: "verify" | "enroll";
    origin: "login" | "tenant_switch";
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
    return challenge;
  }

  async verifyLoginChallenge(token: string, code: string): Promise<{
    readonly challenge: StoredMfaLoginChallenge;
    readonly method: Exclude<SecondFactorMethod, "enrollment">;
    readonly recoveryCodesRemaining: number;
  }> {
    const challenge = await this.inspectLoginChallenge(token, "verify");
    // B-SEG-2FA-PASSE (F3) — com o repositório que oferece a conferência sob a trava por par, o caminho
    // natural (banco) fica atômico. Sem ele (dublês antigos dos testes sem banco), cai no comportamento de antes.
    if (this.repository.runVerifyLoginChallengeAttempt) {
      const result = await this.repository.runVerifyLoginChallengeAttempt(
        challenge.tenantId,
        challenge.userId,
        (ctx) => this.verifyChallengeCodeAttempt(challenge, code, ctx),
      );
      // O incremento do erro já confirmou (o `attempt` devolveu em vez de lançar); o erro vira Exception
      // AQUI, fora da transação, para não desfazer o contador.
      if (result.error) {
        throw new AccountSecurityError(
          result.error,
          result.error === "second_factor_locked" ? 423 : 401,
        );
      }
      return this.finishLoginChallenge(challenge, result.method);
    }
    const enrollment = await this.repository.findEnrollment(challenge.tenantId, challenge.userId);
    if (enrollment?.lockedUntil && enrollment.lockedUntil > this.clock()) {
      throw new AccountSecurityError("second_factor_locked", 423);
    }
    try {
      const method = await this.verifyLoginSecondFactor({
        tenantId: challenge.tenantId,
        userId: challenge.userId,
        permissions: [],
        code,
      });
      return await this.finishLoginChallenge(challenge, method);
    } catch (error) {
      if (error instanceof AccountSecurityError && error.reason === "invalid_mfa_code") {
        const failure = await this.repository.registerMfaFailure?.(
          challenge.tenantId,
          challenge.userId,
          this.clock(),
        );
        if (failure && failure.failedAttempts >= MFA_MAX_FAILED_ATTEMPTS) {
          throw new AccountSecurityError("second_factor_locked", 423);
        }
      }
      throw error;
    }
  }

  // B-SEG-2FA-PASSE (F3) — a conferência do código DENTRO da trava por par (leitura do `locked_until` +
  // conferência + incremento do erro, tudo no `tx` do `runVerifyLoginChallengeAttempt`). DEVOLVE o resultado
  // (nunca lança para o erro controlado): o incremento precisa confirmar antes de virar erro, ou o
  // `$transaction` desfaria o próprio contador. `method: null` com `error` ausente vira
  // `invalid_or_expired_challenge` sem contar erro, como antes.
  private async verifyChallengeCodeAttempt(
    challenge: StoredMfaLoginChallenge,
    code: string,
    ctx: VerifyChallengeAttemptContext,
  ): Promise<VerifyChallengeAttemptResult> {
    const enrollment = ctx.enrollment;
    if (enrollment?.lockedUntil && enrollment.lockedUntil > this.clock()) {
      return { method: null, error: "second_factor_locked" };
    }
    if (!enrollment || enrollment.status !== "active") {
      return { method: null };
    }
    try {
      const method = await this.verifyLoginSecondFactor(
        { tenantId: challenge.tenantId, userId: challenge.userId, permissions: [], code },
        {
          findEnrollment: async () => enrollment,
          consumeTotpStep: ctx.consumeTotpStep,
          consumeRecoveryCode: ctx.consumeRecoveryCode,
        },
      );
      return { method };
    } catch (error) {
      if (error instanceof AccountSecurityError && error.reason === "invalid_mfa_code") {
        const failure = await ctx.registerMfaFailure(this.clock());
        if (failure && failure.failedAttempts >= MFA_MAX_FAILED_ATTEMPTS) {
          return { method: null, error: "second_factor_locked" };
        }
        return { method: null, error: "invalid_mfa_code" };
      }
      throw error;
    }
  }

  private async finishLoginChallenge(
    challenge: StoredMfaLoginChallenge,
    method: Exclude<SecondFactorMethod, "enrollment"> | null,
  ): Promise<{
    readonly challenge: StoredMfaLoginChallenge;
    readonly method: Exclude<SecondFactorMethod, "enrollment">;
    readonly recoveryCodesRemaining: number;
  }> {
    if (!method || !this.repository.consumeLoginChallenge) {
      throw new AccountSecurityError("invalid_or_expired_challenge", 401);
    }
    if (!(await this.repository.consumeLoginChallenge(challenge.tenantId, challenge.id))) {
      throw new AccountSecurityError("invalid_or_expired_challenge", 401);
    }
    await this.repository.clearMfaFailures?.(challenge.tenantId, challenge.userId);
    const recoveryCodesRemaining = this.repository.countRemainingRecoveryCodes
      ? await this.repository.countRemainingRecoveryCodes(challenge.tenantId, challenge.userId)
      : 0;
    return { challenge, method, recoveryCodesRemaining };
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

  async confirmChallengeEnrollment(token: string, code: string): Promise<{
    readonly challenge: StoredMfaLoginChallenge;
    readonly recoveryCodes: readonly string[];
  }> {
    const challenge = await this.inspectLoginChallenge(token, "enroll");
    const result = await this.confirmMfaEnrollment({ tenantId: challenge.tenantId, userId: challenge.userId, code });
    if (!this.repository.consumeLoginChallenge
      || !(await this.repository.consumeLoginChallenge(challenge.tenantId, challenge.id))) {
      throw new AccountSecurityError("invalid_or_expired_challenge", 401);
    }
    await this.repository.clearMfaFailures?.(challenge.tenantId, challenge.userId);
    return { challenge, recoveryCodes: result.recoveryCodes };
  }

  async readLoginPairForChallenge(challenge: StoredMfaLoginChallenge): Promise<SecurityLoginPair> {
    if (!this.repository.readLoginPair) throw new AccountSecurityError("second_factor_check_unavailable", 503);
    const pair = await this.repository.readLoginPair(challenge.tenantId, challenge.userId);
    if (!pair) throw new AccountSecurityError("inactive_account", 401);
    return pair;
  }

  private async consumePassword(
    token: string,
    password: string,
    kind: "invitation" | "recovery",
  ): Promise<PasswordConsumptionResult> {
    const routing = openActionToken(token, this.rootSecret);
    if (!routing) throw new AccountSecurityError("invalid_or_expired_token", 400);
    if (
      password.length < 8
      || password.length > 256
      || password.trim().toLowerCase() === routing.email
    ) {
      throw new AccountSecurityError("invalid_password", 400);
    }
    const passwordHash = await hashPassword(password);
    const input = {
      tenantId: routing.tenantId,
      tokenHash: hashOpaqueValue(token),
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

export function requiresMfaForPermissions(permissions: readonly string[]): boolean {
  return requiresSecondFactorForAccess({ roles: [], permissions });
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
