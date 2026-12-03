import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";

import {
  AccountSecurityError,
  AccountSecurityService,
  type AccountSecurityDelivery,
  type AccountSecurityRepository,
  type SecurityUser,
  type StoredMfaEnrollment,
} from "../src/modules/auth/services/account-security.service.js";
import { generateTotp, hashOpaqueValue } from "../src/modules/auth/services/account-security.crypto.js";

const TENANT = "10000000-0000-4000-8000-000000000001";
const USER = "20000000-0000-4000-8000-000000000001";
const ACTOR = "20000000-0000-4000-8000-000000000002";
const ROOT_SECRET = "m11-test-root-secret-with-more-than-32-characters";
const NOW = new Date("2026-12-02T12:00:00.000Z");

class MemoryDelivery implements AccountSecurityDelivery {
  available = true;
  invitations: Array<{ email: string; token: string; expiresAt: Date }> = [];
  recoveries: Array<{ email: string; token: string; expiresAt: Date }> = [];
  isAvailable = () => this.available;
  deliverInvitation = async (input: { email: string; token: string; expiresAt: Date }) => { this.invitations.push(input); };
  deliverPasswordRecovery = async (input: { email: string; token: string; expiresAt: Date }) => { this.recoveries.push(input); };
}

class MemoryRepository implements AccountSecurityRepository {
  users = new Map<string, SecurityUser>();
  invitation: { tenantId: string; userId: string; tokenHash: string; expiresAt: Date; used: boolean } | null = null;
  recovery: { tenantId: string; userId: string; tokenHash: string; expiresAt: Date; used: boolean } | null = null;
  enrollment: StoredMfaEnrollment | null = null;
  recoveryCodes = new Set<string>();
  usedRecoveryCodes = new Set<string>();
  lastStep: bigint | null = null;
  revokedSessions = 3;
  invitationWrites = 0;
  recoveryWrites = 0;

  findSecurityUserByEmail = async (tenantId: string, email: string) =>
    [...this.users.values()].find((user) => user.tenantId === tenantId && user.email === email) ?? null;
  findSecurityUserById = async (tenantId: string, userId: string) => this.users.get(`${tenantId}:${userId}`) ?? null;
  replaceInvitation = async (input: Parameters<AccountSecurityRepository["replaceInvitation"]>[0]) => {
    this.invitationWrites += 1;
    this.invitation = { ...input, used: false };
  };
  consumeInvitationAndSetPassword = async (input: Parameters<AccountSecurityRepository["consumeInvitationAndSetPassword"]>[0]) => {
    const value = this.invitation;
    if (!value || value.used || value.tenantId !== input.tenantId || value.tokenHash !== input.tokenHash || value.expiresAt <= input.now) return null;
    value.used = true;
    return { tenantId: value.tenantId, userId: value.userId, revokedSessions: this.revokedSessions };
  };
  replacePasswordRecovery = async (input: Parameters<AccountSecurityRepository["replacePasswordRecovery"]>[0]) => {
    this.recoveryWrites += 1;
    this.recovery = { ...input, used: false };
  };
  consumePasswordRecoveryAndSetPassword = async (input: Parameters<AccountSecurityRepository["consumePasswordRecoveryAndSetPassword"]>[0]) => {
    const value = this.recovery;
    if (!value || value.used || value.tenantId !== input.tenantId || value.tokenHash !== input.tokenHash || value.expiresAt <= input.now) return null;
    value.used = true;
    return { tenantId: value.tenantId, userId: value.userId, revokedSessions: this.revokedSessions };
  };
  savePendingEnrollment = async (input: Parameters<AccountSecurityRepository["savePendingEnrollment"]>[0]) => {
    if (this.enrollment?.status === "active") return false;
    this.enrollment = {
      id: "30000000-0000-4000-8000-000000000001",
      tenantId: input.tenantId,
      userId: input.userId,
      status: "pending",
      ...input.secret,
    };
    return true;
  };
  findEnrollment = async (tenantId: string, userId: string) =>
    this.enrollment?.tenantId === tenantId && this.enrollment.userId === userId ? this.enrollment : null;
  activateEnrollment = async (input: Parameters<AccountSecurityRepository["activateEnrollment"]>[0]) => {
    if (!this.enrollment || this.enrollment.status !== "pending") return false;
    this.enrollment = { ...this.enrollment, status: "active" };
    input.codeHashes.forEach((hash) => this.recoveryCodes.add(hash));
    return true;
  };
  consumeTotpStep = async (_tenantId: string, _userId: string, step: bigint) => {
    if (this.lastStep !== null && step <= this.lastStep) return false;
    this.lastStep = step;
    return true;
  };
  consumeRecoveryCode = async (_tenantId: string, _userId: string, codeHash: string) => {
    if (!this.recoveryCodes.has(codeHash) || this.usedRecoveryCodes.has(codeHash)) return false;
    this.usedRecoveryCodes.add(codeHash);
    return true;
  };
}

function fixture(status = "active", tenantStatus = "active") {
  const repository = new MemoryRepository();
  repository.users.set(`${TENANT}:${USER}`, {
    tenantId: TENANT,
    userId: USER,
    email: "usuario@example.test",
    name: "Usuário de Teste",
    userStatus: status,
    tenantStatus,
  });
  const delivery = new MemoryDelivery();
  const service = new AccountSecurityService(repository, delivery, ROOT_SECRET, () => NOW);
  return { repository, delivery, service };
}

test("B-LEG-M11-05: recuperação não enumera conta e organização/conta inativa não recebe desafio", async () => {
  const active = fixture();
  await active.service.requestPasswordRecovery(TENANT, "usuario@example.test", "request-a");
  assert.equal(active.delivery.recoveries.length, 1);
  assert.equal(active.repository.recoveryWrites, 1);

  await active.service.requestPasswordRecovery(TENANT, "ausente@example.test", "request-b");
  assert.equal(active.delivery.recoveries.length, 1);
  assert.equal(active.repository.recoveryWrites, 1);

  const inactive = fixture("inactive");
  await inactive.service.requestPasswordRecovery(TENANT, "usuario@example.test", "request-c");
  assert.equal(inactive.delivery.recoveries.length, 0);
  assert.equal(inactive.repository.recoveryWrites, 0);
});

test("B-LEG-M11-05: recuperação expira, não aceita replay e concorrência tem um vencedor", async () => {
  const { repository, delivery, service } = fixture();
  await service.requestPasswordRecovery(TENANT, "usuario@example.test");
  const token = delivery.recoveries[0]!.token;
  await assert.rejects(
    () => service.completePasswordRecovery(token, "curta"),
    (error: unknown) => error instanceof AccountSecurityError && error.reason === "invalid_password",
  );
  await assert.rejects(
    () => service.completePasswordRecovery(token, "usuario@example.test"),
    (error: unknown) => error instanceof AccountSecurityError && error.reason === "invalid_password",
  );
  const results = await Promise.allSettled([
    service.completePasswordRecovery(token, "senha-nova-123"),
    service.completePasswordRecovery(token, "senha-nova-123"),
  ]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.filter((result) => result.status === "rejected").length, 1);
  const success = results.find((result): result is PromiseFulfilledResult<Awaited<ReturnType<typeof service.completePasswordRecovery>>> => result.status === "fulfilled");
  assert.equal(success?.value.revokedSessions, 3);

  await service.requestPasswordRecovery(TENANT, "usuario@example.test");
  const expired = delivery.recoveries.at(-1)!.token;
  repository.recovery!.expiresAt = NOW;
  await assert.rejects(() => service.completePasswordRecovery(expired, "senha-nova-123"), AccountSecurityError);
});

test("B-LEG-M11-05: convite substitui o anterior, é uso único e falha fechado sem entrega", async () => {
  const { repository, delivery, service } = fixture();
  await service.issueInvitation(TENANT, USER, ACTOR);
  const first = delivery.invitations[0]!.token;
  await service.issueInvitation(TENANT, USER, ACTOR);
  const second = delivery.invitations[1]!.token;
  assert.equal(repository.invitationWrites, 2);
  await assert.rejects(() => service.acceptInvitation(first, "senha-nova-123"), AccountSecurityError);
  await service.acceptInvitation(second, "senha-nova-123");
  await assert.rejects(() => service.acceptInvitation(second, "senha-nova-123"), AccountSecurityError);

  delivery.available = false;
  await assert.rejects(() => service.issueInvitation(TENANT, USER, ACTOR), (error: unknown) =>
    error instanceof AccountSecurityError && error.reason === "delivery_unavailable");
  assert.equal(repository.invitationWrites, 2);
});

test("B-LEG-M11-05: MFA obrigatório não pula; TOTP e código de recuperação não aceitam replay", async () => {
  const { service } = fixture();
  await assert.rejects(
    () => service.verifyLoginSecondFactor({ tenantId: TENANT, userId: USER, permissions: ["users.manage"] }),
    (error: unknown) => error instanceof AccountSecurityError && error.reason === "mfa_enrollment_required",
  );

  const enrollment = await service.startMfaEnrollment({ tenantId: TENANT, userId: USER, email: "usuario@example.test" });
  const code = generateTotp(enrollment.secret, NOW).code;
  const confirmed = await service.confirmMfaEnrollment({ tenantId: TENANT, userId: USER, code });
  assert.equal(confirmed.recoveryCodes.length, 10);

  await service.verifyLoginSecondFactor({ tenantId: TENANT, userId: USER, permissions: ["users.manage"], code });
  await assert.rejects(
    () => service.verifyLoginSecondFactor({ tenantId: TENANT, userId: USER, permissions: ["users.manage"], code }),
    AccountSecurityError,
  );

  const recoveryCode = confirmed.recoveryCodes[0]!;
  await service.verifyLoginSecondFactor({ tenantId: TENANT, userId: USER, permissions: ["users.manage"], code: recoveryCode });
  await assert.rejects(
    () => service.verifyLoginSecondFactor({ tenantId: TENANT, userId: USER, permissions: ["users.manage"], code: recoveryCode }),
    AccountSecurityError,
  );
  assert.ok(hashOpaqueValue(recoveryCode.replaceAll("-", "")));
});

test("B-LEG-M11-05: POST /auth/login não cria sessão quando o segundo fator obrigatório falta", async () => {
  process.env.JWT_SECRET = ROOT_SECRET;
  process.env.JWT_EXPIRES_IN = "15m";
  const [{ default: express }, { createAuthRouter }] = await Promise.all([
    import("express"),
    import("../src/modules/auth/routes/auth.routes.js"),
  ]);
  let sessionsCreated = 0;
  const app = express();
  app.use(express.json());
  app.use("/api/v1/auth", createAuthRouter({
    getLoginService: async () => ({
      authenticateLocalCredential: async () => ({
        ok: true,
        user: { id: USER, tenant_id: TENANT, email: "usuario@example.test", name: "Usuário", status: "active" },
        tenant: { id: TENANT, name: "Organização" },
        roles: [{ id: "40000000-0000-4000-8000-000000000001", key: "tenant_admin", name: "Administrador" }],
        mustChangePassword: false,
      }),
    } as never),
    getAccountSecurityService: async () => ({
      verifyLoginSecondFactor: async () => { throw new AccountSecurityError("mfa_enrollment_required", 403); },
    } as never),
    getSessionService: async () => ({
      createSession: async () => { sessionsCreated += 1; throw new Error("session_must_not_be_created"); },
    } as never),
  }));
  const server = app.listen(0);
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const port = (server.address() as AddressInfo).port;
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tenantId: TENANT, email: "usuario@example.test", password: "senha-correta" }),
    });
    const body = await response.json() as { error: { reason: string } };
    assert.equal(response.status, 403);
    assert.equal(body.error.reason, "mfa_enrollment_required");
    assert.equal(sessionsCreated, 0);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("B-LEG-M11-05: recuperação pública limita a sexta tentativa sem expor existência", async () => {
  process.env.JWT_SECRET = ROOT_SECRET;
  const [{ default: express }, { createAuthRouter }] = await Promise.all([
    import("express"),
    import("../src/modules/auth/routes/auth.routes.js"),
  ]);
  let requests = 0;
  const app = express();
  app.use(express.json());
  app.use("/api/v1/auth", createAuthRouter({
    getAccountSecurityService: async () => ({
      requestPasswordRecovery: async () => { requests += 1; },
    } as never),
  }));
  const server = app.listen(0);
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const port = (server.address() as AddressInfo).port;
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const response = await fetch(`http://127.0.0.1:${port}/api/v1/auth/password-recovery/request`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tenantId: TENANT, email: "usuario@example.test" }),
      });
      statuses.push(response.status);
    }
    assert.deepEqual(statuses, [202, 202, 202, 202, 202, 429]);
    assert.equal(requests, 5);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
