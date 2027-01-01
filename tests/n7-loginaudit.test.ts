import assert from "node:assert/strict";
import { once } from "node:events";
import test, { type TestContext } from "node:test";

import express from "express";

import { JobQueue } from "../src/infra/jobs/job.queue.js";
import { createAuthRouter } from "../src/modules/auth/routes/auth.routes.js";
import { hashOpaqueValue } from "../src/modules/auth/services/account-security.crypto.js";
import {
  AccountSecurityService,
  type AccountSecurityRepository,
  type StoredMfaLoginChallenge,
} from "../src/modules/auth/services/account-security.service.js";
import { AuthSessionService } from "../src/modules/auth/services/auth-session.service.js";
import { LocalAuthLoginService, recordLoginSuccess, type LoginSuccessAuditDetails } from "../src/modules/auth/services/local-auth-login.service.js";
import { hashPassword } from "../src/modules/auth/services/password.service.js";
import type { AuditLogWriter } from "../src/modules/core-saas/audit/audit-log.service.js";
import type { ICoreSaasService } from "../src/modules/core-saas/services/core-saas-service.interface.js";

const tenant = { id: "11111111-1111-4111-8111-111111111111", name: "Audit test", status: "active" };
const user = {
  id: "22222222-2222-4222-8222-222222222222",
  tenant_id: tenant.id,
  email: "audit@example.test",
  name: "Audit user",
  status: "active",
};
// O operador recebe no caixa desde D-DONO-0101 e exige MFA. Este cenário cobre um papel sem ato sensível.
const role = { id: "dispatcher-role", key: "field_dispatcher", name: "Dispatcher" };
const password = "AuditFixturePassword!";
const recoveryCode = "AAAABBBBCCCCDDDDEEEE";
const root = "test-root-secret-with-at-least-32-characters";
const successAction = "auth.login.success";
const requiredAction = "auth.login.second_factor_required";

for (const loginMode of ["with_org", "without_org"] as const) {
  test(`T-N7-OPERATOR ${loginMode}: operador do caixa precisa cadastrar MFA antes de entrar`, async (t) => {
    const harness = await startHarness(t, false, false, false, true, {
      id: "operator-role", key: "operator", name: "Operator",
    });
    const login = await harness.login(loginMode);
    assert.equal(login.status, 401);
    assert.equal(login.body.error.code, "MFA_ENROLLMENT_REQUIRED");
    assert.ok(login.body.error.challenge_token);
    assert.equal(harness.sessions(), 0);
    assert.equal(harness.events.filter((event) => event.action === successAction).length, 0);
  });

  test(`T-N7-NONE ${loginMode}: senha sem MFA grava um sucesso`, async (t) => {
    const harness = await startHarness(t, false);
    const login = await harness.login(loginMode);
    assert.equal(login.status, 200);
    assert.equal(harness.passwordClears(), 1);
    assertSuccess(harness.events, loginMode);
    assert.equal(harness.events.filter((event) => event.action === requiredAction).length, 0);
    assert.deepEqual(harness.published, [
      { action: "auth.session.created", committedSessions: 1 },
      { action: successAction, committedSessions: 1 },
    ]);
  });

  test(`T-N9-SESSION-FAIL ${loginMode}: falha de sessão não registra sucesso`, async (t) => {
    const harness = await startHarness(t, false, false, true);
    const login = await harness.login(loginMode);
    assert.equal(login.status, 500);
    assert.equal(login.body.data, undefined);
    assert.equal(harness.sessions(), 0);
    assert.equal(harness.events.filter((event) => event.action === successAction).length, 0);
    assertAnonymousFailure(harness.events);
    assert.deepEqual(harness.published, [{ action: "auth.login.failed", committedSessions: 0 }]);
  });

  test(`T-N9-AUDIT-FAIL ${loginMode}: falha da auditoria reverte a sessão`, async (t) => {
    const harness = await startHarness(t, false, true);
    const login = await harness.login(loginMode);
    assert.equal(login.status, 500);
    assert.equal(login.body.error.code, "INTERNAL_SERVER_ERROR");
    assert.equal(login.body.data, undefined);
    assert.equal(harness.sessions(), 0);
    assert.equal(harness.events.filter((event) => event.action === successAction).length, 0);
    assertAnonymousFailure(harness.events);
    assert.deepEqual(harness.published, [{ action: "auth.login.failed", committedSessions: 0 }]);
  });

  test(`T-N9-MEMORY ${loginMode}: entrada sem serviço MFA preserva sessão e resposta`, async (t) => {
    const harness = await startHarness(t, false, false, false, false);
    const login = await harness.login(loginMode);
    assert.equal(login.status, 200);
    assert.equal(login.body.data.access_token, "access");
    assert.ok(login.body.data.refresh_token);
    assert.equal(harness.sessions(), 1);
    assertSuccess(harness.events, loginMode);
  });

  test(`T-N7-WRONG ${loginMode}: senha certa e segundo fator errado gravam só o desafio`, async (t) => {
    const harness = await startHarness(t, true);
    const login = await harness.login(loginMode);
    assert.equal(login.status, 401);
    assert.equal(login.body.error.code, "MFA_REQUIRED");
    const wrong = await harness.verify(login.body.error.challenge_token, "FFFFBBBBCCCCDDDDEEEE");
    assert.equal(wrong.status, 401);
    assert.equal(harness.passwordClears(), 1);
    assert.equal(harness.sessions(), 0);
    assert.deepEqual(harness.events.map((event) => event.action), [requiredAction]);
  });

  test(`T-N7-COMPLETE ${loginMode}: segundo fator aceito grava exatamente um sucesso`, async (t) => {
    const harness = await startHarness(t, true);
    const login = await harness.login(loginMode);
    assert.equal(login.status, 401);
    const challenge = login.body.error.challenge_token;
    const accepted = await harness.verify(challenge, recoveryCode);
    assert.equal(accepted.status, 200);
    assert.equal(harness.sessions(), 1);
    assert.equal(harness.passwordClears(), 1);
    assert.deepEqual(harness.events.map((event) => event.action), [requiredAction, successAction]);
    assertSuccess(harness.events, loginMode);
    const replay = await harness.verify(challenge, recoveryCode);
    assert.equal(replay.status, 401);
    assertSuccess(harness.events, loginMode);
  });
}

test("T-N7-MFA-WRITE-FAILURE: erro na auditoria após MFA não abre sessão", async (t) => {
  const harness = await startHarness(t, true, true);
  const login = await harness.login("with_org");
  assert.equal(login.status, 401);
  const verify = await harness.verify(login.body.error.challenge_token, recoveryCode);
  assert.equal(verify.status, 500);
  assert.equal(verify.body.error.code, "INTERNAL_SERVER_ERROR");
  assert.equal(harness.sessions(), 0);
  assert.deepEqual(harness.events.map((event) => event.action), [requiredAction]);
});

type AuditEntry = Parameters<AuditLogWriter["create"]>[0];

function assertAnonymousFailure(events: AuditEntry[]): void {
  const failures = events.filter((event) => event.action === "auth.login.failed");
  assert.equal(failures.length, 1);
  assert.equal(failures[0].actor_user_id, null);
  assert.equal(failures[0].entity_id, null);
  const serialized = JSON.stringify(failures[0]);
  for (const value of [user.email, user.id, user.name, "127.0.0.1", "initial-browser"]) {
    assert.equal(serialized.includes(value), false);
  }
}

function assertSuccess(events: AuditEntry[], loginMode: "with_org" | "without_org"): void {
  const successes = events.filter((event) => event.action === successAction);
  assert.equal(successes.length, 1);
  const [event] = successes;
  assert.equal(event.tenant_id, tenant.id);
  assert.equal(event.actor_user_id, user.id);
  assert.equal(event.entity, "auth_session");
  assert.equal(event.entity_id, user.id);
  const metadata = event.metadata as Record<string, unknown>;
  assert.equal(metadata.email, user.email);
  assert.equal(metadata.roleCount, 1);
  assert.equal(metadata.loginMode, loginMode === "without_org" ? loginMode : undefined);
  assert.equal(metadata.ipAddress, "127.0.0.1");
  assert.equal(metadata.userAgent, "initial-browser");
}

async function startHarness(t: TestContext, mfa: boolean, failAudit = false, failSession = false, withSecurity = true, loginRole = role) {
  const events: AuditEntry[] = [];
  let passwordClears = 0;
  let sessions = 0;
  const published: { action: string; committedSessions: number }[] = [];
  t.mock.method(JobQueue.prototype, "enqueue", async (name: string, payload: { event: { payload: { action: string } } }) => {
    if (name === "audit-log-fanout") published.push({ action: payload.event.payload.action, committedSessions: sessions });
    return { id: "audit-job" };
  });
  let challenge: (StoredMfaLoginChallenge & { tokenHash: string }) | undefined;
  const { password_hash } = await hashPassword(password);
  const pair = { user, tenant, roles: [loginRole], mustChangePassword: false };
  const auditLogs: AuditLogWriter = {
    create: async (event) => {
      if (failAudit && event.action === successAction) throw new Error("audit unavailable");
      events.push(event);
      return { ...event, actor_user_id: event.actor_user_id ?? null, entity_id: event.entity_id ?? null,
        metadata: null, id: "audit", created_at: new Date() };
    },
  };
  const deferredAudit = new Map<string, LoginSuccessAuditDetails>();
  const loginService = new LocalAuthLoginService(
    {
      findByEmailForTenant: async () => ({
        id: "credential", tenant_id: tenant.id, user_id: user.id, email: user.email,
        password_hash, locked_until: null, must_change_password: false, password_updated_at: new Date(),
      }),
      incrementFailedAttempts: async () => {},
      markSuccessfulLogin: async () => { passwordClears += 1; },
    },
    { findById: async () => tenant },
    { findByIdForTenant: async () => user },
    { listByUserForTenant: async () => [{ role: loginRole }] },
    auditLogs,
  );
  const repository: Partial<AccountSecurityRepository> = {
    findEnrollment: async () => mfa ? { status: "active" } as Awaited<ReturnType<AccountSecurityRepository["findEnrollment"]>> : null,
    replaceLoginChallenge: async (input) => {
      challenge = { ...input, id: "challenge" };
      if (input.loginAudit) deferredAudit.set(challenge.id, input.loginAudit);
      events.push({ tenant_id: input.tenantId, actor_user_id: input.userId, action: requiredAction, entity: "mfa_login_challenge" });
    },
    findLoginChallenge: async (tenantId, tokenHash) =>
      challenge && challenge.tenantId === tenantId && challenge.tokenHash === tokenHash ? challenge : null,
    consumeLoginChallenge: async () => {
      challenge = undefined;
      return true;
    },
    consumeRecoveryCode: async (_tenantId, _userId, codeHash) => codeHash === hashOpaqueValue(recoveryCode),
    readLoginPair: async () => pair,
    recordCompletedLogin: async (completed) => {
      const audit = deferredAudit.get(completed.id);
      if (audit) await recordLoginSuccess(auditLogs, { ...audit, tenantId: completed.tenantId, userId: completed.userId });
    },
  };
  const security = new AccountSecurityService(
    repository as AccountSecurityRepository,
    { isAvailable: () => false, deliverInvitation: async () => {}, deliverPasswordRecovery: async () => {} },
    root,
  );
  const sessionService = new AuthSessionService(async (_tenantId, work) => {
    let pendingSessions = 0;
    const tx = {
      authSession: {
        create: async () => {
          pendingSessions += 1;
          if (failSession) throw new Error("session unavailable");
        },
      },
    };
    const result = await work(tx as never);
    sessions += pendingSessions;
    return result;
  }, () => ({
    create: async (entry) => ({
      id: "session-audit", tenant_id: entry.tenant_id, actor_user_id: entry.actor_user_id ?? null,
      action: entry.action, entity: entry.entity, entity_id: entry.entity_id ?? null, metadata: null, created_at: new Date(),
    }),
  }));
  const app = express();
  app.use(express.json());
  app.use(createAuthRouter({
    getLoginService: async () => loginService,
    getCoreSaasService: async () => ({
      listLoginCandidates: async () => [{ tenantId: tenant.id, userId: user.id }],
      resolveIdentityForUser: async () => null,
    }) as unknown as ICoreSaasService,
    ...(withSecurity ? { getAccountSecurityService: async () => security } : {}),
    getSessionService: async () => sessionService,
    signAccessToken: async () => {
      assert.equal(sessions, 1);
      return "access";
    },
  }));
  const server = app.listen(0, "127.0.0.1");
  t.after(async () => { server.close(); await once(server, "close"); });
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const baseUrl = `http://127.0.0.1:${address.port}`;

  async function post(path: string, body: object, userAgent: string) {
    const response = await fetch(baseUrl + path, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": userAgent },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }

  return {
    events,
    published,
    passwordClears: () => passwordClears,
    sessions: () => sessions,
    login: (mode: "with_org" | "without_org") => post("/login", {
      email: user.email, password, ...(mode === "with_org" ? { tenantId: tenant.id } : {}),
    }, "initial-browser"),
    verify: (challengeToken: string, code: string) => post("/mfa/verify", { challengeToken, code }, "confirmation-browser"),
  };
}
