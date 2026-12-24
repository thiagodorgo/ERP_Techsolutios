import type { Prisma, PrismaClient } from "@prisma/client";

import {
  LOGIN_LOCKOUT_MAX_FAILED_ATTEMPTS,
  LOGIN_LOCKOUT_MINUTES,
} from "../anonymous-login.constants.js";
import { acquireNamedLockExclusive } from "../../../database/financial-period-lock.js";
import { setTenantRlsContext, withTenantRls } from "../../../database/rls.js";
import { EnterpriseAuditLogService } from "../../core-saas/audit/audit-log.service.js";
import { AuditLogRepository } from "../../core-saas/repositories/audit-log.repository.js";
import type {
  AccountSecurityRepository,
  RecoveryPair,
  SecurityUser,
  StoredMfaEnrollment,
  VerifyChallengeAttemptContext,
} from "../services/account-security.service.js";
import { readActorPasswordFamily } from "../services/password-family.js";
import { AuthSessionRepository } from "./auth-session.repository.js";
import { LocalAuthCredentialRepository } from "./local-auth-credential.repository.js";
import { revokeOpenLoginChallenges, revokeOpenLoginChallengesForPairs } from "./mfa-login-challenge-revocation.js";

type PasswordConsumptionInput = Parameters<AccountSecurityRepository["consumePasswordRecoveryAndSetPassword"]>[0];

export class PrismaAccountSecurityRepository implements AccountSecurityRepository {
  constructor(private readonly client: PrismaClient) {}

  findSecurityUserByEmail(tenantId: string, normalizedEmail: string): Promise<SecurityUser | null> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const user = await tx.user.findFirst({
        where: { tenant_id: tenantId, email: normalizedEmail },
        include: { tenant: { select: { status: true } } },
      });
      return user ? toSecurityUser(user) : null;
    });
  }

  findSecurityUserById(tenantId: string, userId: string): Promise<SecurityUser | null> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const user = await tx.user.findFirst({
        where: { tenant_id: tenantId, id: userId },
        include: { tenant: { select: { status: true } } },
      });
      return user ? toSecurityUser(user) : null;
    });
  }

  readPasswordSetupState(tenantId: string, userId: string): Promise<"none" | "provisional" | "own"> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const credential = await tx.localAuthCredential.findFirst({
        where: { tenant_id: tenantId, user_id: userId },
        select: { must_change_password: true },
      });
      if (!credential) return "none";
      return credential.must_change_password ? "provisional" : "own";
    });
  }

  replaceInvitation(input: Parameters<AccountSecurityRepository["replaceInvitation"]>[0]): Promise<void> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      await lockUserSecurityFlow(tx, input.tenantId, input.userId, "invitation");
      await tx.userInvitation.updateMany({
        where: { tenant_id: input.tenantId, user_id: input.userId, used_at: null, revoked_at: null },
        data: { revoked_at: new Date(), updated_by: input.actorUserId },
      });
      const created = await tx.userInvitation.create({
        data: {
          tenant_id: input.tenantId,
          user_id: input.userId,
          email: input.email.trim().toLowerCase(),
          token_hash: input.tokenHash,
          expires_at: input.expiresAt,
          created_by: input.actorUserId,
          updated_by: input.actorUserId,
        },
        select: { id: true },
      });
      await new AuditLogRepository(tx).create({
        tenant_id: input.tenantId,
        actor_user_id: input.actorUserId,
        action: "auth.invitation.issued",
        entity: "user_invitation",
        entity_id: created.id,
        metadata: { userId: input.userId, expiresAt: input.expiresAt.toISOString() },
      });
    });
  }

  // B-EMAIL-SES — auditoria `critical` da falha de envio, na organização do usuário (sob RLS). A `metadata` é a
  // allowlist EXATA `{ purpose, failureClass, provider }`: nada de e-mail, token, link, id de mensagem nem texto de erro.
  recordEmailDeliveryFailure(input: Parameters<NonNullable<AccountSecurityRepository["recordEmailDeliveryFailure"]>>[0]): Promise<void> {
    return withTenantRls(this.client, input.tenantId, async (tx) => { // email-delivery-audit
      await new EnterpriseAuditLogService(new AuditLogRepository(tx), { publishEvent: false }).record({
        tenantId: input.tenantId,
        actorId: input.actorUserId,
        action: "auth.email.delivery_failed",
        resourceType: "user",
        resourceId: input.userId,
        outcome: "failure",
        severity: "critical",
        metadata: { purpose: input.purpose, failureClass: input.failureClass, provider: "ses" },
      });
    });
  }

  consumeInvitationAndSetPassword(input: PasswordConsumptionInput) {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ user_id: string; email: string }>>`
        UPDATE user_invitations
        SET used_at = ${input.now}, updated_at = ${input.now}
        WHERE tenant_id = ${input.tenantId}::uuid
          AND token_hash = ${input.tokenHash}
          AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ${input.now}
          AND EXISTS (
            SELECT 1
            FROM users account
            JOIN tenants organization ON organization.id = account.tenant_id
            WHERE account.tenant_id = user_invitations.tenant_id
              AND account.id = user_invitations.user_id
              AND account.status = 'active'
              AND organization.status = 'active'
          )
        RETURNING user_id, email
      `;
      const row = rows[0];
      if (!row) return null;
      return setPasswordAndRevoke(tx, input, row.user_id, row.email, "auth.invitation.accepted");
    });
  }

  replacePasswordRecovery(input: Parameters<AccountSecurityRepository["replacePasswordRecovery"]>[0]): Promise<void> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      await lockUserSecurityFlow(tx, input.tenantId, input.userId, "recovery");
      await tx.passwordRecoveryChallenge.updateMany({
        where: { tenant_id: input.tenantId, user_id: input.userId, used_at: null, revoked_at: null },
        data: { revoked_at: new Date() },
      });
      await tx.passwordRecoveryChallenge.create({
        data: {
          tenant_id: input.tenantId,
          user_id: input.userId,
          token_hash: input.tokenHash,
          request_hash: input.requestHash,
          expires_at: input.expiresAt,
        },
      });
    });
  }

  consumePasswordRecoveryAndSetPassword(input: PasswordConsumptionInput) {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ user_id: string; email: string }>>`
        UPDATE password_recovery_challenges challenge
        SET used_at = ${input.now}, updated_at = ${input.now}
        FROM users account
        WHERE challenge.tenant_id = ${input.tenantId}::uuid
          AND challenge.token_hash = ${input.tokenHash}
          AND challenge.used_at IS NULL AND challenge.revoked_at IS NULL AND challenge.expires_at > ${input.now}
          AND account.tenant_id = challenge.tenant_id AND account.id = challenge.user_id
          AND account.status = 'active'
          AND EXISTS (
            SELECT 1 FROM tenants organization
            WHERE organization.id = challenge.tenant_id AND organization.status = 'active'
          )
        RETURNING challenge.user_id, account.email
      `;
      const row = rows[0];
      if (!row) return null;
      const result = await setPasswordAndRevoke(tx, input, row.user_id, row.email, "auth.password.recovered");
      // B-FECHA-M11-05R — a senha recuperada vale na FAMÍLIA inteira do par do token (um login e uma senha em
      // todos os pátios), na MESMA transação: ou todos os pares mudam, ou nenhum. O convite não muda.
      await writeRecoveredPasswordToFamily(tx, { tenantId: input.tenantId, userId: row.user_id }, { password_hash: input.passwordHash, password_algorithm: input.passwordAlgorithm }, input.now);
      return result;
    });
  }

  // B-FECHA-M11-05R — a família de senha de um par, lida sob o GUC de organização DELE e o de identidade do par
  // (o leitor da troca de senha). Usada só para mandar um link por família no "esqueci a senha".
  familyPairsOf(tenantId: string, userId: string): Promise<readonly RecoveryPair[]> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const pair: RecoveryPair = { tenantId, userId };
      const family = await readActorPasswordFamily(tx, pair);
      return family.map((link) => ({ tenantId: link.tenant_id, userId: link.user_id }));
    });
  }

  savePendingEnrollment(input: Parameters<AccountSecurityRepository["savePendingEnrollment"]>[0]): Promise<boolean> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      await lockUserSecurityFlow(tx, input.tenantId, input.userId, "mfa");
      const current = await tx.mfaEnrollment.findUnique({
        where: { tenant_id_user_id: { tenant_id: input.tenantId, user_id: input.userId } },
      });
      if (current?.status === "active") return false;
      if (current) {
        await tx.mfaRecoveryCode.deleteMany({ where: { tenant_id: input.tenantId, enrollment_id: current.id } });
      }
      await tx.mfaEnrollment.upsert({
        where: { tenant_id_user_id: { tenant_id: input.tenantId, user_id: input.userId } },
        create: {
          tenant_id: input.tenantId,
          user_id: input.userId,
          encrypted_secret: input.secret.encrypted,
          secret_iv: input.secret.iv,
          secret_auth_tag: input.secret.authTag,
          created_by: input.actorUserId,
          updated_by: input.actorUserId,
        },
        update: {
          encrypted_secret: input.secret.encrypted,
          secret_iv: input.secret.iv,
          secret_auth_tag: input.secret.authTag,
          status: "pending",
          verified_at: null,
          revoked_at: null,
          last_totp_step: null,
          updated_by: input.actorUserId,
        },
      });
      return true;
    });
  }

  findEnrollment(tenantId: string, userId: string): Promise<StoredMfaEnrollment | null> {
    return withTenantRls(this.client, tenantId, async (tx) => readEnrollmentRow(tx, tenantId, userId));
  }

  // B-SEG-2FA-PASSE (F3) — confere o código do desafio sob a TRAVA `mfa` do par, numa transação só: a leitura de
  // `locked_until`, a conferência do código e o incremento do erro ficam atômicos (a corrida em que N pedidos
  // paralelos leem a trava solta e todos conferem morre aqui). O `attempt` recebe um contexto com as operações
  // presas ao `tx`; ele devolve o resultado e qualquer erro sobe com a transação desfeita.
  async runVerifyLoginChallengeAttempt<R>(
    tenantId: string,
    userId: string,
    attempt: (ctx: VerifyChallengeAttemptContext) => Promise<R>,
  ): Promise<R> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      await acquireNamedLockExclusive(tx, `account_security:${tenantId}:${userId}:mfa`);
      const enrollment = await readEnrollmentRow(tx, tenantId, userId);
      return attempt({
        enrollment,
        consumeTotpStep: (step) => tx.mfaEnrollment.updateMany({
          where: {
            tenant_id: tenantId,
            user_id: userId,
            status: "active",
            OR: [{ last_totp_step: null }, { last_totp_step: { lt: step } }],
          },
          data: { last_totp_step: step },
        }).then((result) => result.count === 1),
        consumeRecoveryCode: (codeHash) => tx.mfaRecoveryCode.updateMany({
          where: { tenant_id: tenantId, user_id: userId, code_hash: codeHash, used_at: null },
          data: { used_at: new Date() },
        }).then((result) => result.count === 1),
        registerMfaFailure: (now) => registerMfaFailureInTx(tx, tenantId, userId, now),
        clearMfaFailures: () => tx.mfaEnrollment.updateMany({
          where: { tenant_id: tenantId, user_id: userId },
          data: { failed_attempts: 0, locked_until: null },
        }).then(() => undefined),
      });
    });
  }

  activateEnrollment(input: Parameters<AccountSecurityRepository["activateEnrollment"]>[0]): Promise<boolean> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      const updated = await tx.mfaEnrollment.updateMany({
        where: { tenant_id: input.tenantId, user_id: input.userId, status: "pending" },
        data: { status: "active", verified_at: new Date(), updated_by: input.actorUserId },
      });
      if (updated.count !== 1) return false;
      const enrollment = await tx.mfaEnrollment.findUniqueOrThrow({
        where: { tenant_id_user_id: { tenant_id: input.tenantId, user_id: input.userId } },
        select: { id: true },
      });
      await tx.mfaRecoveryCode.createMany({
        data: input.codeHashes.map((codeHash) => ({
          tenant_id: input.tenantId,
          user_id: input.userId,
          enrollment_id: enrollment.id,
          code_hash: codeHash,
          created_by: input.actorUserId,
          updated_by: input.actorUserId,
        })),
      });
      await new AuditLogRepository(tx).create({
        tenant_id: input.tenantId,
        actor_user_id: input.actorUserId,
        action: "auth.mfa.activated",
        entity: "mfa_enrollment",
        entity_id: enrollment.id,
        metadata: { recoveryCodeCount: input.codeHashes.length },
      });
      return true;
    });
  }

  consumeTotpStep(tenantId: string, userId: string, step: bigint): Promise<boolean> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const result = await tx.mfaEnrollment.updateMany({
        where: {
          tenant_id: tenantId,
          user_id: userId,
          status: "active",
          OR: [{ last_totp_step: null }, { last_totp_step: { lt: step } }],
        },
        data: { last_totp_step: step },
      });
      return result.count === 1;
    });
  }

  consumeRecoveryCode(tenantId: string, userId: string, codeHash: string): Promise<boolean> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const result = await tx.mfaRecoveryCode.updateMany({
        where: { tenant_id: tenantId, user_id: userId, code_hash: codeHash, used_at: null },
        data: { used_at: new Date() },
      });
      return result.count === 1;
    });
  }

  listIndividualPermissionKeys(tenantId: string, userId: string): Promise<readonly string[]> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const now = new Date();
      const grants = await tx.userPermissionGrant.findMany({
        where: {
          tenant_id: tenantId,
          user_id: userId,
          revoked_at: null,
          starts_at: { lte: now },
          OR: [{ expires_at: null }, { expires_at: { gt: now } }],
        },
        select: { effect: true, permission: { select: { key: true } } },
      });
      const denied = new Set(grants.filter((grant) => grant.effect === "deny").map((grant) => grant.permission.key));
      return grants
        .filter((grant) => grant.effect === "allow" && !denied.has(grant.permission.key))
        .map((grant) => grant.permission.key);
    });
  }

  replaceLoginChallenge(input: Parameters<NonNullable<AccountSecurityRepository["replaceLoginChallenge"]>>[0]): Promise<void> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      await lockUserSecurityFlow(tx, input.tenantId, input.userId, "mfa-login");
      await tx.mfaLoginChallenge.updateMany({
        where: { tenant_id: input.tenantId, user_id: input.userId, consumed_at: null, revoked_at: null },
        data: { revoked_at: new Date() },
      });
      const created = await tx.mfaLoginChallenge.create({
        data: {
          tenant_id: input.tenantId,
          user_id: input.userId,
          token_hash: input.tokenHash,
          purpose: input.purpose,
          origin: input.origin,
          expires_at: input.expiresAt,
          ip_address: input.ipAddress,
          user_agent: input.userAgent,
        },
        select: { id: true },
      });
      await new AuditLogRepository(tx).create({
        tenant_id: input.tenantId,
        actor_user_id: input.userId,
        action: "auth.login.second_factor_required",
        entity: "mfa_login_challenge",
        entity_id: created.id,
        metadata: { purpose: input.purpose, origin: input.origin },
      });
    });
  }

  findLoginChallenge(tenantId: string, tokenHash: string) {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const value = await tx.mfaLoginChallenge.findFirst({
        where: {
          tenant_id: tenantId,
          token_hash: tokenHash,
          consumed_at: null,
          revoked_at: null,
          expires_at: { gt: new Date() },
        },
      });
      if (!value || (value.purpose !== "verify" && value.purpose !== "enroll")
        || (value.origin !== "login" && value.origin !== "tenant_switch")) return null;
      return {
        id: value.id,
        tenantId: value.tenant_id,
        userId: value.user_id,
        purpose: value.purpose as "verify" | "enroll",
        origin: value.origin as "login" | "tenant_switch",
        expiresAt: value.expires_at,
      };
    });
  }

  consumeLoginChallenge(tenantId: string, challengeId: string): Promise<boolean> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const result = await tx.mfaLoginChallenge.updateMany({
        where: {
          tenant_id: tenantId,
          id: challengeId,
          consumed_at: null,
          revoked_at: null,
          expires_at: { gt: new Date() },
        },
        data: { consumed_at: new Date() },
      });
      return result.count === 1;
    });
  }

  registerMfaFailure(tenantId: string, userId: string, now: Date) {
    return withTenantRls(this.client, tenantId, async (tx) => registerMfaFailureInTx(tx, tenantId, userId, now));
  }

  clearMfaFailures(tenantId: string, userId: string): Promise<void> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      await tx.mfaEnrollment.updateMany({
        where: { tenant_id: tenantId, user_id: userId },
        data: { failed_attempts: 0, locked_until: null },
      });
    });
  }

  countRemainingRecoveryCodes(tenantId: string, userId: string): Promise<number> {
    return withTenantRls(this.client, tenantId, (tx) => tx.mfaRecoveryCode.count({
      where: { tenant_id: tenantId, user_id: userId, used_at: null },
    }));
  }

  readLoginPair(tenantId: string, userId: string) {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const user = await tx.user.findFirst({
        where: { id: userId, tenant_id: tenantId, status: "active", tenant: { status: "active" } },
        include: {
          tenant: { select: { id: true, name: true } },
          role_assignments: { include: { role: { select: { id: true, key: true, name: true } } } },
          local_auth_credentials: { select: { must_change_password: true }, take: 1 },
        },
      });
      if (!user) return null;
      return {
        user: { id: user.id, tenant_id: user.tenant_id, email: user.email, name: user.name, status: user.status },
        tenant: user.tenant,
        roles: user.role_assignments.map((assignment) => assignment.role),
        mustChangePassword: user.local_auth_credentials[0]?.must_change_password ?? false,
      };
    });
  }
}

async function lockUserSecurityFlow(
  tx: Prisma.TransactionClient,
  tenantId: string,
  userId: string,
  flow: string,
): Promise<void> {
  await acquireNamedLockExclusive(tx, `account_security:${tenantId}:${userId}:${flow}`);
}

async function readEnrollmentRow(
  tx: Prisma.TransactionClient,
  tenantId: string,
  userId: string,
): Promise<StoredMfaEnrollment | null> {
  const value = await tx.mfaEnrollment.findUnique({
    where: { tenant_id_user_id: { tenant_id: tenantId, user_id: userId } },
  });
  if (!value || !isEnrollmentStatus(value.status)) return null;
  return {
    id: value.id,
    tenantId: value.tenant_id,
    userId: value.user_id,
    status: value.status,
    encrypted: value.encrypted_secret,
    iv: value.secret_iv,
    authTag: value.secret_auth_tag,
    failedAttempts: value.failed_attempts,
    lockedUntil: value.locked_until,
  };
}

async function registerMfaFailureInTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  userId: string,
  now: Date,
): Promise<{ failedAttempts: number; lockedUntil: Date | null }> {
  const rows = await tx.$queryRaw<Array<{ failed_attempts: number; locked_until: Date | null }>>`
    UPDATE mfa_enrollments
    SET failed_attempts = failed_attempts + 1,
        locked_until = CASE
          WHEN failed_attempts + 1 >= ${LOGIN_LOCKOUT_MAX_FAILED_ATTEMPTS}
            THEN ${now}::timestamptz + make_interval(mins => ${LOGIN_LOCKOUT_MINUTES})
          ELSE locked_until
        END,
        updated_at = ${now}
    WHERE tenant_id = ${tenantId}::uuid AND user_id = ${userId}::uuid AND status = 'active'
    RETURNING failed_attempts, locked_until
  `;
  const row = rows[0];
  return row
    ? { failedAttempts: row.failed_attempts, lockedUntil: row.locked_until }
    : { failedAttempts: 0, lockedUntil: null };
}

// B-FECHA-M11-05R — o laço de `writePasswordToFamily` (identity-link.service.ts), para a recuperação: o par do token
// já foi gravado por `setPasswordAndRevoke`; os outros pares da família recebem o mesmo hash, sob o GUC de
// organização de cada um, e perdem as sessões ativas. Par `religacao` e par de outra identidade não são família
// (`passwordFamilyOf`). O canário de identidade (`IdentityRowsLeakError`) não é capturado. O GUC volta ao pátio do
// token no fim, aconteça o que acontecer.
async function writeRecoveredPasswordToFamily(
  tx: Prisma.TransactionClient,
  own: RecoveryPair,
  newPassword: { readonly password_hash: string; readonly password_algorithm: string },
  now: Date,
): Promise<void> {
  const written: RecoveryPair[] = [own];
  let pending: RecoveryPair[];

  try {
    do {
      const family = await readActorPasswordFamily(tx, own);
      pending = family
        .map((link) => ({ tenantId: link.tenant_id, userId: link.user_id }))
        .filter((pair) => !written.some((done) => done.tenantId === pair.tenantId && done.userId === pair.userId));

      for (const pair of pending) {
        await setTenantRlsContext(tx, pair.tenantId);
        await new LocalAuthCredentialRepository(tx).updatePassword(pair.userId, pair.tenantId, newPassword);
        await new AuthSessionRepository(tx).revokeAllActiveByUserForTenant(pair.userId, pair.tenantId);
      }

      written.push(...pending);
    } while (pending.length > 0);
    // B-SEG-2FA-PASSE (F2) — a senha recuperada vale na FAMÍLIA inteira: fecha os desafios abertos de
    // todos os pares que receberam a senha nova, para o passe antigo não completar `mfa/verify`.
    await revokeOpenLoginChallengesForPairs(tx, written, now);
  } finally {
    await setTenantRlsContext(tx, own.tenantId);
  }
}

async function setPasswordAndRevoke(
  tx: Prisma.TransactionClient,
  input: PasswordConsumptionInput,
  userId: string,
  email: string,
  action: string,
) {
  await tx.localAuthCredential.upsert({
    where: { tenant_id_user_id: { tenant_id: input.tenantId, user_id: userId } },
    create: {
      tenant_id: input.tenantId,
      user_id: userId,
      email: email.trim().toLowerCase(),
      password_hash: input.passwordHash,
      password_algorithm: input.passwordAlgorithm,
      password_updated_at: input.now,
      must_change_password: false,
    },
    update: {
      password_hash: input.passwordHash,
      password_algorithm: input.passwordAlgorithm,
      password_updated_at: input.now,
      must_change_password: false,
      failed_attempts: 0,
      locked_until: null,
    },
  });
  const revoked = await tx.authSession.updateMany({
    where: { tenant_id: input.tenantId, user_id: userId, revoked_at: null },
    data: { revoked_at: input.now },
  });
  // B-SEG-2FA-PASSE (F2) — o passe de 5 min emitido ANTES da troca/redefinição de senha não pode
  // completar `POST /auth/mfa/verify` depois: fecha os desafios abertos do par na MESMA transação.
  await revokeOpenLoginChallenges(tx, input.tenantId, userId, input.now);
  await new AuditLogRepository(tx).create({
    tenant_id: input.tenantId,
    actor_user_id: userId,
    action,
    entity: "user",
    entity_id: userId,
    metadata: { revokedSessions: revoked.count },
  });
  return { tenantId: input.tenantId, userId, revokedSessions: revoked.count };
}

function toSecurityUser(value: {
  id: string;
  tenant_id: string;
  email: string;
  name: string;
  status: string;
  tenant: { status: string };
}): SecurityUser {
  return {
    tenantId: value.tenant_id,
    userId: value.id,
    email: value.email,
    name: value.name,
    userStatus: value.status,
    tenantStatus: value.tenant.status,
  };
}

function isEnrollmentStatus(value: string): value is StoredMfaEnrollment["status"] {
  return value === "pending" || value === "active" || value === "revoked";
}
