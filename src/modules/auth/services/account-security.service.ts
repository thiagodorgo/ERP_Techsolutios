import { hashPassword } from "./password.service.js";
import {
  createOpaqueToken,
  createRecoveryCode,
  createTotpSecret,
  decryptTotpSecret,
  encryptTotpSecret,
  formatRecoveryCode,
  hashOpaqueValue,
  openActionToken,
  sealActionToken,
  verifyTotp,
  type EncryptedSecret,
} from "./account-security.crypto.js";

export const PASSWORD_RECOVERY_TTL_MS = 30 * 60 * 1000;
export const INVITATION_TTL_MS = 24 * 60 * 60 * 1000;
export const MFA_RECOVERY_CODE_COUNT = 10;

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
};

export interface AccountSecurityRepository {
  findSecurityUserByEmail(tenantId: string, normalizedEmail: string): Promise<SecurityUser | null>;
  findSecurityUserById(tenantId: string, userId: string): Promise<SecurityUser | null>;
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
}

export type AccountSecurityDelivery = {
  isAvailable(): boolean;
  deliverInvitation(input: { readonly email: string; readonly token: string; readonly expiresAt: Date }): Promise<void>;
  deliverPasswordRecovery(input: { readonly email: string; readonly token: string; readonly expiresAt: Date }): Promise<void>;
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
      | "mfa_enrollment_required"
      | "mfa_already_active"
      | "inactive_account"
      | "delivery_unavailable",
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
  ) {}

  async issueInvitation(tenantId: string, userId: string, actorUserId: string): Promise<void> {
    if (!this.delivery.isAvailable()) throw new AccountSecurityError("delivery_unavailable", 503);
    const user = await this.repository.findSecurityUserById(tenantId, userId);
    assertEligible(user);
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
      await this.delivery.deliverInvitation({ email: user.email, token, expiresAt });
    } catch {
      throw new AccountSecurityError("delivery_unavailable", 503);
    }
  }

  async acceptInvitation(token: string, password: string): Promise<PasswordConsumptionResult> {
    return this.consumePassword(token, password, "invitation");
  }

  async requestPasswordRecovery(
    tenantId: string,
    email: string,
    requestFingerprint?: string,
  ): Promise<void> {
    const normalizedEmail = normalizeEmail(email);
    if (!this.delivery.isAvailable()) return;
    const user = await this.repository.findSecurityUserByEmail(tenantId, normalizedEmail);
    // Anti-enumeração: inexistente, usuário inativo e organização inativa produzem exatamente o
    // mesmo retorno público e não chamam a entrega.
    if (!isEligible(user)) return;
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
      await this.delivery.deliverPasswordRecovery({ email: user.email, token, expiresAt });
    } catch {
      // O endpoint público continua uniforme; a indisponibilidade deve ser observada internamente
      // pelo adaptador de entrega, nunca exposta como prova de que a conta existe.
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

  async verifyLoginSecondFactor(input: {
    tenantId: string;
    userId: string;
    permissions: readonly string[];
    code?: string;
  }): Promise<void> {
    const enrollment = await this.repository.findEnrollment(input.tenantId, input.userId);
    const requiredByPolicy = requiresMfaForPermissions(input.permissions);
    if (!enrollment || enrollment.status !== "active") {
      if (requiredByPolicy) throw new AccountSecurityError("mfa_enrollment_required", 403);
      return;
    }
    if (!input.code) throw new AccountSecurityError("invalid_mfa_code", 401);
    const normalizedRecovery = formatRecoveryCode(input.code);
    if (/^[A-F0-9]{20}$/.test(normalizedRecovery)) {
      const consumed = await this.repository.consumeRecoveryCode(
        input.tenantId,
        input.userId,
        hashOpaqueValue(normalizedRecovery),
      );
      if (consumed) return;
      throw new AccountSecurityError("invalid_mfa_code", 401);
    }
    const secret = decryptTotpSecret(enrollment, this.rootSecret);
    const verification = verifyTotp(secret, input.code, this.clock());
    if (!verification.valid || verification.step === undefined) {
      throw new AccountSecurityError("invalid_mfa_code", 401);
    }
    if (!(await this.repository.consumeTotpStep(input.tenantId, input.userId, verification.step))) {
      throw new AccountSecurityError("invalid_mfa_code", 401);
    }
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
  return permissions.includes("users.manage") || permissions.some((permission) =>
    /^(financial_|charging:|cloud:billing|commissions:)/.test(permission));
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
