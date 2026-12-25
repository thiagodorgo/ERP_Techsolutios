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
} from "../services/account-security.service.js";
import { lockPasswordFamily, passwordFamilyLockKey, readActorPasswordFamily } from "../services/password-family.js";
import { AuthSessionRepository } from "./auth-session.repository.js";
import { revokeOpenLoginChallengesForPairs } from "./mfa-login-challenge-revocation.js";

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
      const own: RecoveryPair = { tenantId: input.tenantId, userId: input.userId };
      const family = await readFamilyPairs(tx, own);
      await lockOpenLinks(tx, family, ["invitation"]);
      await tx.userInvitation.updateMany({
        where: { tenant_id: input.tenantId, user_id: input.userId, used_at: null, revoked_at: null },
        data: { revoked_at: new Date(), updated_by: input.actorUserId },
      });
      // CA-02 (L2) — reenviar convite revoga os convites abertos das contas irmãs, não os de outra pessoa.
      await revokeOpenLinks(tx, own, family, ["invitation"]);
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
      // Lê o par pelo link, SEM travar a linha dele: as travas vêm antes. A validade (uso único, revogação, expiração,
      // conta ativa) fica toda com o UPDATE de consumo, abaixo.
      const pending = await tx.$queryRaw<Array<{ user_id: string }>>`
        SELECT user_id FROM user_invitations
        WHERE tenant_id = ${input.tenantId}::uuid AND token_hash = ${input.tokenHash}
      `;
      if (!pending[0]) return null;
      const own: RecoveryPair = { tenantId: input.tenantId, userId: pending[0].user_id };
      const { family, credentials } = await lockPersonPasswordFlow(tx, own);
      // SÓ o convite exige senha ainda provisória: quem já escolheu a própria senha não é rebaixado pelo link. Vem
      // antes do consumo: o convite recusado não fica marcado como usado (CA-18).
      if (credentials.some((row) => !row.must_change_password)) return null;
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
      return applyPersonPassword(tx, input, own, family, row.email, "auth.invitation.accepted");
    });
  }

  // Pedidos simultâneos da mesma pessoa: as travas `recovery` de TODOS os pares da família, em ordem fixa, e as
  // gravações de `work` numa transação só. O último pedido a gravar derruba os anteriores por inteiro, e o link dele
  // é o único que vale.
  runPasswordRecoveryUnit<R>(
    pairs: readonly RecoveryPair[],
    work: (repository: AccountSecurityRepository) => Promise<R>,
  ): Promise<R> {
    return withTenantRls(this.client, pairs[0]!.tenantId, async (tx) => {
      await lockOpenLinks(tx, pairs, ["recovery"]);
      return work(new PrismaAccountSecurityRepository(joinedTo(tx)));
    });
  }

  replacePasswordRecovery(input: Parameters<AccountSecurityRepository["replacePasswordRecovery"]>[0]): Promise<void> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      const own: RecoveryPair = { tenantId: input.tenantId, userId: input.userId };
      const family = await readFamilyPairs(tx, own);
      await lockOpenLinks(tx, family, ["recovery"]);
      await tx.passwordRecoveryChallenge.updateMany({
        where: { tenant_id: input.tenantId, user_id: input.userId, used_at: null, revoked_at: null },
        data: { revoked_at: new Date() },
      });
      // CA-02 (L2) — pedir revoga as recuperações abertas das contas irmãs; os convites ficam.
      await revokeOpenLinks(tx, own, family, ["recovery"]);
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
      // Lê o par pelo link, SEM travar a linha dele: as travas vêm antes. A validade (uso único, revogação, expiração,
      // conta ativa) fica toda com o UPDATE de consumo, abaixo.
      const pending = await tx.$queryRaw<Array<{ user_id: string }>>`
        SELECT user_id FROM password_recovery_challenges
        WHERE tenant_id = ${input.tenantId}::uuid AND token_hash = ${input.tokenHash}
      `;
      if (!pending[0]) return null;
      const own: RecoveryPair = { tenantId: input.tenantId, userId: pending[0].user_id };
      const { family } = await lockPersonPasswordFlow(tx, own);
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
      return applyPersonPassword(tx, input, own, family, row.email, "auth.password.recovered");
    });
  }

  // B-FECHA-M11-05R — a família de senha de um par, lida sob o GUC de organização DELE e o de identidade do par
  // (o leitor da troca de senha). Usada só para mandar um link por família no "esqueci a senha".
  familyPairsOf(tenantId: string, userId: string): Promise<readonly RecoveryPair[]> {
    return withTenantRls(this.client, tenantId, (tx) => readFamilyPairs(tx, { tenantId, userId }));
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

  // B-SEG-2FA-PASSE (F3) — a unidade travada do 2º fator: sob as travas `mfa` e `mfa-login` do par (a mesma ordem
  // da revogação), tudo o que `work` fizer pelo repositório recebido roda nesta ÚNICA transação — reconferir o
  // passe, gastar código, consumir o passe, ativar, zerar falhas e abrir a sessão (pelo `tx` entregue) valem juntos ou não valem.
  runSecondFactorUnit<R>(
    tenantId: string,
    userId: string,
    work: (repository: AccountSecurityRepository, tx: Prisma.TransactionClient) => Promise<R>,
  ): Promise<R> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      await lockUserSecurityFlow(tx, tenantId, userId, "mfa");
      await lockUserSecurityFlow(tx, tenantId, userId, "mfa-login");
      return work(new PrismaAccountSecurityRepository(joinedTo(tx)), tx);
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

  // B-SEG-2FA-ANDAMENTO-SENHA — a conclusão do 2º fator reconfere a senha NA MESMA transação que abre a sessão e
  // sob a MESMA trava da família de senha que a redefinição toma primeiro: `pg_try_advisory_xact_lock` não espera —
  // se a redefinição de senha já segura a trava, devolve `false` (401 uniforme na conclusão) sem impasse. Com a
  // trava na mão, relê a credencial e confirma que `password_updated_at` não passou de `sinceMs`.
  async recheckPasswordUnchanged(tenantId: string, userId: string, sinceMs: number): Promise<boolean> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const key = await passwordFamilyLockKey(tx, tenantId, userId);
      const [row] = await tx.$queryRaw<Array<{ locked: boolean }>>`
        SELECT pg_try_advisory_xact_lock(hashtext(${key})) AS locked
      `;
      if (row?.locked !== true) return false;
      const user = await tx.user.findFirst({
        where: { id: userId, tenant_id: tenantId },
        include: { local_auth_credentials: { select: { password_updated_at: true }, take: 1 } },
      });
      const updatedAt = user?.local_auth_credentials[0]?.password_updated_at ?? null;
      return !(updatedAt && updatedAt.getTime() > sinceMs);
    });
  }

  readLoginPair(tenantId: string, userId: string) {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const user = await tx.user.findFirst({
        where: { id: userId, tenant_id: tenantId, status: "active", tenant: { status: "active" } },
        include: {
          tenant: { select: { id: true, name: true } },
          role_assignments: { include: { role: { select: { id: true, key: true, name: true } } } },
          local_auth_credentials: { select: { must_change_password: true, password_updated_at: true }, take: 1 },
        },
      });
      if (!user) return null;
      return {
        user: { id: user.id, tenant_id: user.tenant_id, email: user.email, name: user.name, status: user.status },
        tenant: user.tenant,
        roles: user.role_assignments.map((assignment) => assignment.role),
        mustChangePassword: user.local_auth_credentials[0]?.must_change_password ?? false,
        passwordUpdatedAt: user.local_auth_credentials[0]?.password_updated_at ?? null,
      };
    });
  }
}

// Um cliente que não abre transação: tudo roda na `tx` dada.
function joinedTo(tx: Prisma.TransactionClient): PrismaClient {
  return {
    $transaction: <T>(inner: (client: Prisma.TransactionClient) => Promise<T>) => inner(tx),
  } as unknown as PrismaClient;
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

async function readFamilyPairs(tx: Prisma.TransactionClient, own: RecoveryPair): Promise<readonly RecoveryPair[]> {
  return (await readActorPasswordFamily(tx, own)).map((link) => ({ tenantId: link.tenant_id, userId: link.user_id }));
}

const samePair = (a: RecoveryPair, b: RecoveryPair): boolean => a.tenantId === b.tenantId && a.userId === b.userId;

type OpenLinkKind = "invitation" | "recovery";

// As travas dos links abertos de TODOS os pares da família, numa ordem só: primeiro as de convite, depois as de
// recuperação, cada grupo por `tenantId:userId`. Pedido, reenvio e conclusão passam por aqui ANTES de tocar em linha
// de link; sem a ordem única, dois deles pela mesma pessoa se esperariam.
async function lockOpenLinks(
  tx: Prisma.TransactionClient,
  pairs: readonly RecoveryPair[],
  kinds: readonly OpenLinkKind[],
): Promise<void> {
  const ordered = [...pairs].sort((a, b) => `${a.tenantId}:${a.userId}`.localeCompare(`${b.tenantId}:${b.userId}`));
  for (const kind of ["invitation", "recovery"] as const) {
    if (!kinds.includes(kind)) continue;
    for (const pair of ordered) await lockUserSecurityFlow(tx, pair.tenantId, pair.userId, kind);
  }
}

// B-SENHA-CONVITE (CA-05) — as travas das duas conclusões (convite e recuperação), nesta ordem: a da FAMÍLIA de senha
// (a mesma da troca, do reset e do login), as dos links abertos e as das credenciais. A família é lida depois da
// primeira trava.
async function lockPersonPasswordFlow(tx: Prisma.TransactionClient, own: RecoveryPair) {
  await lockPasswordFamily(tx, own.tenantId, own.userId);
  const family = await readFamilyPairs(tx, own);
  await lockOpenLinks(tx, family, ["invitation", "recovery"]);
  const credentials = await lockFamilyCredentials(tx, own, family);
  return { family, credentials };
}

// CA-05 — trava as CREDENCIAIS da família em ordem fixa (a família já vem ordenada de `readActorPasswordFamily`),
// antes de qualquer escrita. `FOR UPDATE` sem linha é normal: o convite pode não ter credencial ainda.
async function lockFamilyCredentials(
  tx: Prisma.TransactionClient,
  own: RecoveryPair,
  family: readonly RecoveryPair[],
): Promise<readonly { must_change_password: boolean }[]> {
  const credentials: { must_change_password: boolean }[] = [];
  try {
    for (const pair of family) {
      await setTenantRlsContext(tx, pair.tenantId);
      const rows = await tx.$queryRaw<Array<{ must_change_password: boolean }>>`
        SELECT must_change_password FROM local_auth_credentials
        WHERE tenant_id = ${pair.tenantId}::uuid AND user_id = ${pair.userId}::uuid
        FOR UPDATE /* pessoa-credenciais */
      `;
      credentials.push(...rows);
    }
  } finally {
    await setTenantRlsContext(tx, own.tenantId);
  }
  return credentials;
}

// CA-02/CA-03 — revoga os links abertos (não usados, não revogados) da FAMÍLIA inteira, sob o GUC de organização de
// cada par e com as travas de TODOS os pares. Só marca `revoked_at`; em outra organização não grava `updated_by` (o
// ator não pertence a ela).
async function revokeOpenLinks(
  tx: Prisma.TransactionClient,
  own: RecoveryPair,
  family: readonly RecoveryPair[],
  kinds: readonly OpenLinkKind[],
): Promise<void> {
  await lockOpenLinks(tx, family, kinds);
  try {
    for (const pair of family) {
      await setTenantRlsContext(tx, pair.tenantId);
      const revoked_at = new Date();
      if (kinds.includes("invitation")) {
        await tx.userInvitation.updateMany({
          where: { tenant_id: pair.tenantId, user_id: pair.userId, used_at: null, revoked_at: null },
          data: { revoked_at },
        });
      }
      if (kinds.includes("recovery")) {
        await tx.passwordRecoveryChallenge.updateMany({
          where: { tenant_id: pair.tenantId, user_id: pair.userId, used_at: null, revoked_at: null },
          data: { revoked_at },
        });
      }
    }
  } finally {
    await setTenantRlsContext(tx, own.tenantId);
  }
}

// CA-04/CA-03/CA-20 — a CONCLUSÃO de qualquer link (convite ou recuperação) grava a MESMA senha em todos os pátios da
// família e revoga os links abertos (convite E recuperação), numa transação só.
// B-SEG-2FA-PASSE (F2) — as travas do 2º fator da família vêm ANTES de derrubar qualquer sessão: a etapa em andamento
// ou termina antes (e a sessão dela cai aqui) ou encontra o passe fechado.
async function applyPersonPassword(
  tx: Prisma.TransactionClient,
  input: PasswordConsumptionInput,
  own: RecoveryPair,
  family: readonly RecoveryPair[],
  email: string,
  action: string,
) {
  await revokeOpenLoginChallengesForPairs(tx, family, input.now);
  await setTenantRlsContext(tx, own.tenantId);
  const result = await setPasswordAndRevoke(tx, input, own.userId, email, action);
  const written = await writeRecoveredPasswordToFamily(tx, own, input);
  await revokeOpenLinks(tx, own, written, ["invitation", "recovery"]);
  return result;
}

// B-FECHA-M11-05R + CA-20 — os irmãos da família recebem o mesmo hash na MESMA transação, sob o GUC de organização de
// cada um, e perdem as sessões ativas. Par `religacao` e par de outra identidade não são família. Um irmão SEM
// credencial recebe a credencial nova. A família é relida até não aparecer par novo (concessão em voo). Devolve os
// pares gravados, o do link incluído.
async function writeRecoveredPasswordToFamily(
  tx: Prisma.TransactionClient,
  own: RecoveryPair,
  input: PasswordConsumptionInput,
): Promise<readonly RecoveryPair[]> {
  const written: RecoveryPair[] = [own];
  let pending: RecoveryPair[];

  try {
    do {
      pending = (await readFamilyPairs(tx, own)).filter((pair) => !written.some((done) => samePair(done, pair)));

      for (const pair of pending) {
        await setTenantRlsContext(tx, pair.tenantId);
        const account = await tx.user.findFirstOrThrow({ where: { tenant_id: pair.tenantId, id: pair.userId }, select: { email: true } });
        await upsertPairPassword(tx, input, pair, account.email);
      }

      written.push(...pending);
    } while (pending.length > 0);
    // Todos os pares gravados, inclusive o que só apareceu na releitura: passes fechados e, DEPOIS das travas do 2º
    // fator, as sessões. A que uma etapa em andamento abriu durante a espera já está visível e cai junto.
    await revokeOpenLoginChallengesForPairs(tx, written, input.now);
    for (const pair of written) {
      await setTenantRlsContext(tx, pair.tenantId);
      await new AuthSessionRepository(tx).revokeAllActiveByUserForTenant(pair.userId, pair.tenantId);
    }
  } finally {
    await setTenantRlsContext(tx, own.tenantId);
  }
  return written;
}

// A escrita de credencial ÚNICA dos dois caminhos: o par do link e os irmãos da família. O `upsert` cria a credencial
// que falta (CA-20) e zera falhas e trava.
async function upsertPairPassword(
  tx: Prisma.TransactionClient,
  input: PasswordConsumptionInput,
  pair: RecoveryPair,
  email: string,
): Promise<void> {
  await tx.localAuthCredential.upsert({
    where: { tenant_id_user_id: { tenant_id: pair.tenantId, user_id: pair.userId } },
    create: {
      tenant_id: pair.tenantId,
      user_id: pair.userId,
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
}

async function setPasswordAndRevoke(
  tx: Prisma.TransactionClient,
  input: PasswordConsumptionInput,
  userId: string,
  email: string,
  action: string,
) {
  await upsertPairPassword(tx, input, { tenantId: input.tenantId, userId }, email);
  const revoked = await tx.authSession.updateMany({
    where: { tenant_id: input.tenantId, user_id: userId, revoked_at: null },
    data: { revoked_at: input.now },
  });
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
