import { grantEndedByGroupExit } from "../../core-saas/services/grant-group-guard.js";
import type { Prisma, PrismaClient } from "@prisma/client";

import {
  LOGIN_LOCKOUT_MAX_FAILED_ATTEMPTS,
  LOGIN_LOCKOUT_MINUTES,
} from "../anonymous-login.constants.js";
import { tryAcquireNamedLockExclusive } from "../../../database/financial-period-lock.js";
import { setTenantRlsContext, withTenantRls } from "../../../database/rls.js";
import { assertWriterSeesTarget, readWriterAndTargetReach, writerManagesTarget } from "../../core-saas/access-scope/effective-reach.js";
import { targetNotManageableError } from "../../core-saas/services/tenant-admin-guard.js";
import { EnterpriseAuditLogService } from "../../core-saas/audit/audit-log.service.js";
import { AuditLogRepository } from "../../core-saas/repositories/audit-log.repository.js";
import {
  AccountSecurityError,
  type AccountSecurityRepository,
  type RecoveryPair,
  type SecurityUser,
  type StoredMfaEnrollment,
  type StoredMfaLoginChallenge,
} from "../services/account-security.service.js";
import { lockPasswordFamily, passwordFamilyLockKey, sameCredentialEmail } from "../services/password-family.js";
import { recordLoginSuccess, type LoginSuccessAudit } from "../services/local-auth-login.service.js";
import { AuthSessionRepository } from "./auth-session.repository.js";
import { revokeOpenLoginChallengesForPairs } from "./mfa-login-challenge-revocation.js";
import { lockOpenLinks, lockUserSecurityFlow, readFamilyPairs, revokeOpenLinks } from "./open-link-revocation.js";

type PasswordConsumptionInput = Parameters<AccountSecurityRepository["consumePasswordRecoveryAndSetPassword"]>[0];
const EXPIRED_LOGIN_CHALLENGE_BATCH_SIZE = 100;

export class PrismaAccountSecurityRepository implements AccountSecurityRepository {
  constructor(private readonly client: PrismaClient) {}

  within(tx: Prisma.TransactionClient): PrismaAccountSecurityRepository {
    return new PrismaAccountSecurityRepository(joinedTo(tx));
  }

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

  runInvitationUnit<R>(
    input: { tenantId: string; actorUserId: string; targetUserId: string },
    work: (repository: AccountSecurityRepository, tx: Prisma.TransactionClient, audit: AuditLogRepository) => Promise<R>,
  ): Promise<R> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      // O alcance pode mudar entre a consulta da rota e a abertura da transação.
      const reach = await readWriterAndTargetReach(tx, input);
      assertWriterSeesTarget(reach, input.targetUserId);
      if (!writerManagesTarget(reach)) throw targetNotManageableError();
      return work(this.within(tx), tx, new AuditLogRepository(tx));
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
      const eligible = await eligiblePasswordPairs(tx, own, family, input.provenEmail);
      const eligibleCredentials = credentials.filter(({ pair }) => eligible.includes(pair));
      // SÓ o convite exige senha ainda provisória: quem já escolheu a própria senha não é rebaixado pelo link. Vem
      // antes do consumo: o convite recusado não fica marcado como usado (CA-18).
      if (eligibleCredentials.some((row) => !row.must_change_password)) return null;
      const rows = await tx.$queryRaw<Array<{ user_id: string; email: string }>>`
        UPDATE user_invitations
        SET used_at = ${input.now}, updated_at = ${input.now}
        WHERE tenant_id = ${input.tenantId}::uuid
          AND token_hash = ${input.tokenHash}
          AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ${input.now}
          AND lower(btrim(user_invitations.email)) = ${input.provenEmail}
          AND EXISTS (
            SELECT 1
            FROM users account
            JOIN tenants organization ON organization.id = account.tenant_id
            WHERE account.tenant_id = user_invitations.tenant_id
              AND account.id = user_invitations.user_id
              AND account.status = 'active'
              AND organization.status = 'active'
              AND lower(btrim(account.email)) = ${input.provenEmail}
          )
        RETURNING user_id, email
      `;
      const row = rows[0];
      if (!row) return null;
      return applyPersonPassword(tx, input, own, family, eligible, row.email, "auth.invitation.accepted");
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
          recipient_email: input.recipientEmail,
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
      const eligible = await eligiblePasswordPairs(tx, own, family, input.provenEmail);
      const rows = await tx.$queryRaw<Array<{ user_id: string; email: string }>>`
        UPDATE password_recovery_challenges challenge
        SET used_at = ${input.now}, updated_at = ${input.now}
        FROM users account
        WHERE challenge.tenant_id = ${input.tenantId}::uuid
          AND challenge.token_hash = ${input.tokenHash}
          AND challenge.used_at IS NULL AND challenge.revoked_at IS NULL AND challenge.expires_at > ${input.now}
          AND (challenge.recipient_email IS NULL OR challenge.recipient_email = ${input.provenEmail})
          AND account.tenant_id = challenge.tenant_id AND account.id = challenge.user_id
          AND account.status = 'active'
          AND lower(btrim(account.email)) = ${input.provenEmail}
          AND EXISTS (
            SELECT 1 FROM tenants organization
            WHERE organization.id = challenge.tenant_id AND organization.status = 'active'
          )
        RETURNING challenge.user_id, account.email
      `;
      const row = rows[0];
      if (!row) return null;
      return applyPersonPassword(tx, input, own, family, eligible, row.email, "auth.password.recovered");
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

  // A família vem primeiro, como na troca e na recuperação de senha. Depois tomamos `mfa` e `mfa-login`,
  // na ordem da revogação. Reconferir, consumir, ativar e abrir sessão usam esta ÚNICA transação.
  async runSecondFactorUnit<R>(
    tenantId: string,
    userId: string,
    work: (repository: AccountSecurityRepository, tx: Prisma.TransactionClient) => Promise<R>,
  ): Promise<R> {
    const ended = Symbol("group-exit");
    const result = await withTenantRls(this.client, tenantId, async (tx): Promise<R | typeof ended> => {
      await lockPasswordFamily(tx, tenantId, userId);
      await lockUserSecurityFlow(tx, tenantId, userId, "mfa");
      await lockUserSecurityFlow(tx, tenantId, userId, "mfa-login");
      // Confirme a saída antes de consumir o desafio ou ativar o fator. Lançar aqui desfaria a baixa.
      if (await grantEndedByGroupExit(tx, { tenantId, userId })) return ended;
      return work(this.within(tx), tx);
    });
    if (result === ended) throw new AccountSecurityError("invalid_or_expired_challenge", 401);
    return result;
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
      if (input.codeHashes.length > 0) await tx.mfaRecoveryCode.createMany({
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

  replaceMfaRecoveryCodes(input: Parameters<NonNullable<AccountSecurityRepository["replaceMfaRecoveryCodes"]>>[0]): Promise<boolean> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      const enrollment = await tx.mfaEnrollment.findUnique({
        where: { tenant_id_user_id: { tenant_id: input.tenantId, user_id: input.userId } },
        select: { id: true, status: true },
      });
      if (!enrollment || enrollment.status !== "active") return false;
      await tx.mfaRecoveryCode.deleteMany({ where: { tenant_id: input.tenantId, enrollment_id: enrollment.id } });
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
        action: "auth.mfa.recovery_codes.created",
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
      const now = new Date();
      await tx.mfaLoginChallenge.deleteMany({
        where: { tenant_id: input.tenantId, expires_at: { lte: now } },
        limit: EXPIRED_LOGIN_CHALLENGE_BATCH_SIZE,
      });
      await tx.mfaLoginChallenge.updateMany({
        where: { tenant_id: input.tenantId, user_id: input.userId, consumed_at: null, revoked_at: null },
        data: { revoked_at: now },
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
        metadata: { purpose: input.purpose, origin: input.origin, loginAudit: input.loginAudit },
      });
    });
  }

  recordCompletedLogin(challenge: StoredMfaLoginChallenge): Promise<void> {
    return withTenantRls(this.client, challenge.tenantId, async (tx) => {
      const requiredEvent = await tx.auditLog.findFirst({
        where: {
          tenant_id: challenge.tenantId,
          actor_user_id: challenge.userId,
          action: "auth.login.second_factor_required",
          entity: "mfa_login_challenge",
          entity_id: challenge.id,
        },
        select: { metadata: true },
      });
      const metadata = requiredEvent?.metadata;
      const audit = metadata && typeof metadata === "object" && !Array.isArray(metadata)
        ? metadata.loginAudit
        : undefined;
      // Um passe emitido antes deste código já teve sucesso auditado no acerto da senha.
      if (!audit || typeof audit !== "object" || Array.isArray(audit)) return;
      if (typeof audit.email !== "string" || typeof audit.actorEmail !== "string" || typeof audit.roleCount !== "number") {
        throw new Error("Invalid deferred login audit.");
      }
      await recordLoginSuccess(new AuditLogRepository(tx), {
        tenantId: challenge.tenantId,
        userId: challenge.userId,
        email: audit.email,
        actorEmail: audit.actorEmail,
        roleCount: audit.roleCount,
        loginMode: audit.loginMode === "without_org" ? audit.loginMode : undefined,
        requestId: typeof audit.requestId === "string" ? audit.requestId : undefined,
        correlationId: typeof audit.correlationId === "string" ? audit.correlationId : undefined,
        ipAddress: typeof audit.ipAddress === "string" ? audit.ipAddress : undefined,
        userAgent: typeof audit.userAgent === "string" ? audit.userAgent : undefined,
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

  // A conclusão relê a credencial na transação que abre a sessão. A unidade já tomou a trava da família
  // antes das travas do fator; o try-lock também preserva a falha fechada se este método for usado isoladamente.
  async recheckPasswordUnchanged(tenantId: string, userId: string, sinceMs: number): Promise<boolean> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const key = await passwordFamilyLockKey(tx, tenantId, userId);
      if (!(await tryAcquireNamedLockExclusive(tx, key))) return false;
      const user = await tx.user.findFirst({
        where: { id: userId, tenant_id: tenantId },
        include: { local_auth_credentials: { select: { password_updated_at: true }, take: 1 } },
      });
      const updatedAt = user?.local_auth_credentials[0]?.password_updated_at ?? null;
      return !(updatedAt && updatedAt.getTime() > sinceMs);
    });
  }

  // B-MFA-CONFIAR-30 — criar e usar a confiança prendem a organização e depois a pessoa, compartilhando: quem suspende,
  // desativa ou encerra acessos espera; outra entrada não. O estado vale DEPOIS da espera.
  lockActivePairForTrust(tenantId: string, userId: string): Promise<boolean> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const tenants = await tx.$queryRaw<Array<{ status: string }>>`
        SELECT status::text AS status FROM tenants WHERE id = ${tenantId}::uuid FOR SHARE`;
      const users = await tx.$queryRaw<Array<{ status: string }>>`
        SELECT status::text AS status FROM users WHERE tenant_id = ${tenantId}::uuid AND id = ${userId}::uuid FOR SHARE`;
      return tenants[0]?.status === "active" && users[0]?.status === "active";
    });
  }

  createTrustedBrowser(input: Parameters<NonNullable<AccountSecurityRepository["createTrustedBrowser"]>>[0]): Promise<void> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      const audit = (action: string, entityId: string, metadata: Prisma.InputJsonObject) => tx.auditLog.create({
        data: { tenant_id: input.tenantId, actor_user_id: input.userId, action, entity: "trusted_browser", entity_id: entityId, metadata },
      });
      if (input.previousTokenHash) {
        const previous = await tx.trustedBrowser.findFirst({
          where: { tenant_id: input.tenantId, user_id: input.userId, token_hash: input.previousTokenHash, revoked_at: null },
          select: { id: true },
        });
        if (previous) {
          const { count } = await tx.trustedBrowser.updateMany({
            where: { tenant_id: input.tenantId, id: previous.id, revoked_at: null },
            data: { revoked_at: input.createdAt, revoked_reason: "replaced" },
          });
          if (count > 0) await audit("auth.trusted_browser.revoked", previous.id, { reason: "replaced", count });
        }
      }
      const created = await tx.trustedBrowser.create({
        data: {
          tenant_id: input.tenantId,
          user_id: input.userId,
          token_hash: input.tokenHash,
          created_at: input.createdAt,
          expires_at: input.expiresAt,
        },
        select: { id: true },
      });
      await audit("auth.trusted_browser.created", created.id, { expiresAt: input.expiresAt.toISOString() });
    });
  }

  // UMA instrução confere tudo e prende a linha até o fim da transação: quem revoga espera e então alcança a sessão nova.
  // Nunca muda `expires_at`.
  useTrustedBrowser(tenantId: string, userId: string, tokenHash: string, now: Date): Promise<boolean> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const used = await tx.$queryRaw<Array<{ id: string }>>`
        UPDATE trusted_browsers AS t
        SET last_used_at = ${now}::timestamptz
        FROM mfa_enrollments AS e
        WHERE t.tenant_id = ${tenantId}::uuid
          AND t.user_id = ${userId}::uuid
          AND t.token_hash = ${tokenHash}
          AND t.revoked_at IS NULL
          AND t.expires_at > ${now}::timestamptz
          AND e.tenant_id = t.tenant_id
          AND e.user_id = t.user_id
          AND e.status = 'active'
          AND (e.locked_until IS NULL OR e.locked_until <= ${now}::timestamptz)
          AND e.verified_at <= t.created_at
          AND NOT EXISTS (
            SELECT 1 FROM local_auth_credentials AS c
            WHERE c.tenant_id = t.tenant_id AND c.user_id = t.user_id AND c.password_updated_at > t.created_at
          )
        RETURNING t.id`;
      const id = used[0]?.id;
      if (!id) return false;
      await tx.auditLog.create({
        data: { tenant_id: tenantId, actor_user_id: userId, action: "auth.trusted_browser.used", entity: "trusted_browser", entity_id: id, metadata: {} },
      });
      return true;
    });
  }

  recordTrustedLogin(audit: LoginSuccessAudit): Promise<void> {
    return withTenantRls(this.client, audit.tenantId, async (tx) => {
      await recordLoginSuccess(new AuditLogRepository(tx), audit);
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

// lockUserSecurityFlow mora em open-link-revocation.js (módulo leve compartilhado com a troca de e-mail).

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
    SET failed_attempts = CASE
          WHEN locked_until <= ${now}::timestamptz THEN 1
          ELSE failed_attempts + 1
        END,
        locked_until = CASE
          WHEN locked_until <= ${now}::timestamptz THEN NULL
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

// readFamilyPairs, lockOpenLinks e revokeOpenLinks moram em open-link-revocation.js (módulo leve compartilhado
// com a troca de e-mail); o código e a ordem das travas são os mesmos.

const samePair = (a: RecoveryPair, b: RecoveryPair): boolean => a.tenantId === b.tenantId && a.userId === b.userId;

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
): Promise<readonly { pair: RecoveryPair; must_change_password: boolean }[]> {
  const credentials: { pair: RecoveryPair; must_change_password: boolean }[] = [];
  try {
    for (const pair of family) {
      await setTenantRlsContext(tx, pair.tenantId);
      const rows = await tx.$queryRaw<Array<{ must_change_password: boolean }>>`
        SELECT must_change_password FROM local_auth_credentials
        WHERE tenant_id = ${pair.tenantId}::uuid AND user_id = ${pair.userId}::uuid
        FOR UPDATE /* pessoa-credenciais */
      `;
      for (const row of rows) credentials.push({ pair, must_change_password: row.must_change_password });
    }
  } finally {
    await setTenantRlsContext(tx, own.tenantId);
  }
  return credentials;
}

async function eligiblePasswordPairs(
  tx: Prisma.TransactionClient,
  own: RecoveryPair,
  pairs: readonly RecoveryPair[],
  provenEmail: string,
): Promise<RecoveryPair[]> {
  const eligible: RecoveryPair[] = [];
  try {
    for (const pair of pairs) {
      if (!samePair(own, pair)) {
        await setTenantRlsContext(tx, pair.tenantId);
        const account = await tx.user.findFirstOrThrow({
          where: { tenant_id: pair.tenantId, id: pair.userId },
          select: { email: true },
        });
        if (!sameCredentialEmail(account.email, provenEmail)) continue;
      }
      eligible.push(pair);
    }
  } finally {
    await setTenantRlsContext(tx, own.tenantId);
  }
  return eligible;
}

// A revogação de links usa o helper compartilhado com a troca de e-mail.

// A conclusão grava a senha e revoga os links abertos dos pares da caixa comprovada, numa transação só.
// B-SEG-2FA-PASSE (F2) — as travas do 2º fator dos pares gravados vêm ANTES de derrubar suas sessões: a etapa em andamento
// ou termina antes (e a sessão dela cai aqui) ou encontra o passe fechado.
async function applyPersonPassword(
  tx: Prisma.TransactionClient,
  input: PasswordConsumptionInput,
  own: RecoveryPair,
  family: readonly RecoveryPair[],
  eligible: readonly RecoveryPair[],
  email: string,
  action: "auth.invitation.accepted" | "auth.password.recovered",
) {
  await revokeOpenLoginChallengesForPairs(tx, eligible, input.now);
  await setTenantRlsContext(tx, own.tenantId);
  const result = await setPasswordAndRevoke(tx, input, own.userId, email, action);
  const written = await writeRecoveredPasswordToFamily(tx, own, input, family, eligible, action === "auth.invitation.accepted");
  await revokeOpenLinks(tx, own, written, ["invitation", "recovery"]);
  return result;
}

// B-FECHA-M11-05R + CA-20 — a caixa comprovada também vale para par sem credencial e concessão em voo.
// A releitura ignora todos os pares já examinados, inclusive os que não receberam a senha.
async function writeRecoveredPasswordToFamily(
  tx: Prisma.TransactionClient,
  own: RecoveryPair,
  input: PasswordConsumptionInput,
  family: readonly RecoveryPair[],
  eligible: readonly RecoveryPair[],
  invitation: boolean,
): Promise<readonly RecoveryPair[]> {
  const written: RecoveryPair[] = [own];
  const seen = [...family];
  let pending = eligible.filter((pair) => !samePair(pair, own));
  let newPairs: RecoveryPair[];

  try {
    do {
      for (const pair of pending) {
        await setTenantRlsContext(tx, pair.tenantId);
        await upsertPairPassword(tx, input, pair, input.provenEmail);
        written.push(pair);
      }

      newPairs = (await readFamilyPairs(tx, own)).filter((pair) => !seen.some((done) => samePair(done, pair)));
      seen.push(...newPairs);
      pending = await eligiblePasswordPairs(tx, own, newPairs, input.provenEmail);
      if (invitation) {
        for (const pair of pending) {
          await setTenantRlsContext(tx, pair.tenantId);
          const credential = await tx.localAuthCredential.findFirst({
            where: { tenant_id: pair.tenantId, user_id: pair.userId },
            select: { must_change_password: true },
          });
          // Desfaz o consumo se uma concessão em voo trouxe uma senha definitiva da mesma caixa.
          if (credential?.must_change_password === false) {
            throw new AccountSecurityError("invalid_or_expired_token", 400);
          }
        }
      }
    } while (newPairs.length > 0);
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
