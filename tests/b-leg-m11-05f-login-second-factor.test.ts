import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import test from "node:test";

import express from "express";

import { createAuthRouter } from "../src/modules/auth/routes/auth.routes.js";
import { hashOpaqueValue } from "../src/modules/auth/services/account-security.crypto.js";
import {
  AccountSecurityError,
  AccountSecurityService,
  type AccountSecurityRepository,
  type StoredMfaEnrollment,
} from "../src/modules/auth/services/account-security.service.js";
import type { AuthSessionService } from "../src/modules/auth/services/auth-session.service.js";
import type { AnonymousLoginService } from "../src/modules/auth/services/anonymous-login.service.js";
import type { LocalAuthLoginService } from "../src/modules/auth/services/local-auth-login.service.js";
import { signAccessToken as signRealAccessToken } from "../src/modules/auth/services/jwt.service.js";
import {
  requiresSecondFactorForAccess,
  resolveSecondFactorRequirement,
} from "../src/modules/auth/services/second-factor-policy.js";

const TENANT = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const ROOT_SECRET = "test-root-secret-with-at-least-32-characters";

const REQUIRED_GRANTS = [
  "users.manage",
  "charging:settle",
  "charging:reverse_settlement",
  "commissions:approve",
  "financial_period:close",
] as const;

test("T-P1 os quatro papéis nominais exigem segundo fator", () => {
  for (const role of ["platform_admin", "tenant_admin", "manager", "finance"]) {
    assert.equal(requiresSecondFactorForAccess({ roles: [role], permissions: [] }), true, role);
  }
  for (const role of ["operator", "field_dispatcher", "field_technician", "viewer", "auditor"]) {
    assert.equal(requiresSecondFactorForAccess({ roles: [role], permissions: [] }), false, role);
  }
});

for (const permission of REQUIRED_GRANTS) {
  test(`T-P1 concessão individual ${permission} exige segundo fator`, () => {
    assert.equal(requiresSecondFactorForAccess({ roles: ["operator"], permissions: [permission] }), true, permission);
  });
}

for (const permission of ["charging:read", "financial_titles:read", "commissions:read_own"]) {
  test(`T-P1 permissão somente de leitura ${permission} não exige segundo fator`, () => {
    assert.equal(requiresSecondFactorForAccess({ roles: ["operator"], permissions: [permission] }), false, permission);
  });
}

test("cadastro ativo exige confirmação mesmo para papel opcional", () => {
  assert.equal(resolveSecondFactorRequirement({ roles: ["operator"], permissions: [], enrollmentStatus: "active" }), "verify");
  assert.equal(resolveSecondFactorRequirement({ roles: ["tenant_admin"], permissions: [], enrollmentStatus: null }), "enroll");
  assert.equal(resolveSecondFactorRequirement({ roles: ["operator"], permissions: [], enrollmentStatus: null }), "none");
});

test("T-P1 concessão individual é unida às permissões do papel pelo serviço", async () => {
  const repository = {
    findEnrollment: async () => null,
    listIndividualPermissionKeys: async () => ["users.manage"],
  } as unknown as AccountSecurityRepository;
  const security = new AccountSecurityService(
    repository,
    { isAvailable: () => false, deliverInvitation: async () => {}, deliverPasswordRecovery: async () => {} },
    ROOT_SECRET,
  );
  assert.equal(await security.resolveLoginSecondFactor({
    tenantId: TENANT,
    userId: USER,
    roleKeys: ["operator"],
    rolePermissions: ["work_orders:read"],
  }), "enroll");
});

test("T-R1 login com organização e TOTP ativo devolve MFA_REQUIRED sem criar sessão", async () => {
  const harness = await authHarness(activeEnrollment());
  try {
    const response = await harness.login("operator");
    const body = await response.json() as { error: Record<string, unknown> };
    assert.equal(response.status, 401);
    assert.equal(body.error.code, "MFA_REQUIRED");
    assert.equal(body.error.challenge_expires_in, 300);
    assert.equal("access_token" in body.error, false);
    assert.equal(harness.sessions(), 0);
    assert.equal(harness.failureClears(), 0, "senha certa não zera falhas do segundo fator");
  } finally {
    await harness.close();
  }
});

test("T-R2 login sem organização e TOTP ativo devolve MFA_REQUIRED sem criar sessão", async () => {
  const harness = await authHarness(activeEnrollment());
  try {
    const response = await harness.loginAnonymous("operator");
    const body = await response.json() as { error: Record<string, unknown> };
    assert.equal(response.status, 401);
    assert.equal(body.error.code, "MFA_REQUIRED");
    assert.equal(harness.sessions(), 0);
  } finally {
    await harness.close();
  }
});

test("T-R3 papel obrigatório sem cadastro devolve MFA_ENROLLMENT_REQUIRED sem sessão", async () => {
  const harness = await authHarness(null);
  try {
    const response = await harness.login("tenant_admin");
    const body = await response.json() as { error: Record<string, unknown> };
    assert.equal(response.status, 401);
    assert.equal(body.error.code, "MFA_ENROLLMENT_REQUIRED");
    assert.equal(harness.sessions(), 0);
  } finally {
    await harness.close();
  }
});

test("T-R4 papel opcional sem cadastro conserva o corpo de sessão", async () => {
  const harness = await authHarness(null);
  try {
    // O escritório passou a receber no caixa do balcão (charging:settle), chave que exige segundo fator;
    // o papel opcional deste caso é o Estoque.
    const response = await harness.login("inventory");
    const body = await response.json() as { data: Record<string, unknown> };
    assert.equal(response.status, 200);
    assert.equal(body.data.authenticated, true);
    assert.equal(body.data.access_token, "access-test");
    assert.equal(harness.sessions(), 1);
  } finally {
    await harness.close();
  }
});

test("T-R11 falha de leitura do segundo fator responde 503 e nunca cria sessão", async () => {
  const harness = await authHarness(null, true);
  try {
    const response = await harness.login("tenant_admin");
    const body = await response.json() as { error: Record<string, unknown> };
    assert.equal(response.status, 503);
    assert.equal(body.error.reason, "second_factor_check_unavailable");
    assert.equal(harness.sessions(), 0);
  } finally {
    await harness.close();
  }
});

test("T-R11b o 503 de avaliação do segundo fator grava linha de log sem segredo", async () => {
  for (const mode of ["account_unavailable", "raw"] as const) {
    const harness = await authLogHarness(mode);
    try {
      const response = await harness.login();
      const body = await response.json() as { error: Record<string, unknown> };
      assert.equal(response.status, 503, mode);
      assert.equal(body.error.reason, "second_factor_check_unavailable", mode);
      assert.equal(harness.sessions(), 0, mode);
      const lines = harness.lines();
      assert.equal(lines.length, 1, mode);
      assert.equal(lines[0].msg, "Second factor check unavailable.", mode);
      assert.deepEqual(Object.keys(lines[0].obj).sort(), ["errorClass", "reason"], mode);
      assert.equal(lines[0].obj.errorClass, mode === "account_unavailable" ? "AccountSecurityError" : "Error", mode);
      const serialized = JSON.stringify(lines);
      assert.equal(serialized.includes(ROOT_SECRET), false, mode);
      assert.equal(serialized.includes("correct"), false, mode);
    } finally {
      await harness.close();
    }
  }
});

test("T-R5 e T-R6 passe é de uso único, vence e não cruza purpose", async () => {
  const harness = challengeHarness();
  const issued = await harness.service.issueLoginChallenge({
    tenantId: TENANT,
    userId: USER,
    purpose: "verify",
    origin: "login",
  });
  const success = await harness.service.verifyLoginChallenge(issued.challengeToken, "AAAA-BBBB-CCCC-DDDD-EEEE");
  assert.equal(success.method, "recovery_code");
  await assert.rejects(
    harness.service.verifyLoginChallenge(issued.challengeToken, "AAAA-BBBB-CCCC-DDDD-EEEE"),
    (error: unknown) => error instanceof AccountSecurityError && error.reason === "invalid_or_expired_challenge",
  );

  const enroll = await harness.service.issueLoginChallenge({
    tenantId: TENANT,
    userId: USER,
    purpose: "enroll",
    origin: "login",
  });
  await assert.rejects(
    harness.service.verifyLoginChallenge(enroll.challengeToken, "AAAA-BBBB-CCCC-DDDD-EEEE"),
    (error: unknown) => error instanceof AccountSecurityError && error.reason === "invalid_or_expired_challenge",
  );

  const expiring = await harness.service.issueLoginChallenge({
    tenantId: TENANT,
    userId: USER,
    purpose: "verify",
    origin: "login",
  });
  harness.advance(301_000);
  await assert.rejects(
    harness.service.verifyLoginChallenge(expiring.challengeToken, "BBBB-BBBB-BBBB-BBBB-BBBB"),
    (error: unknown) => error instanceof AccountSecurityError && error.reason === "invalid_or_expired_challenge",
  );
});

test("T-R8 quinto erro bloqueia e senha nova não dispensa o bloqueio", async () => {
  const harness = challengeHarness();
  const issued = await harness.service.issueLoginChallenge({
    tenantId: TENANT,
    userId: USER,
    purpose: "verify",
    origin: "login",
  });
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    await assert.rejects(
      harness.service.verifyLoginChallenge(issued.challengeToken, "FFFF-FFFF-FFFF-FFFF-FFFF"),
      (error: unknown) => error instanceof AccountSecurityError && error.reason === "invalid_mfa_code",
    );
  }
  await assert.rejects(
    harness.service.verifyLoginChallenge(issued.challengeToken, "FFFF-FFFF-FFFF-FFFF-FFFF"),
    (error: unknown) => error instanceof AccountSecurityError && error.reason === "second_factor_locked",
  );
  assert.equal(harness.recoveryChecks(), 5);
  await assert.rejects(
    harness.service.verifyLoginChallenge(issued.challengeToken, "AAAA-BBBB-CCCC-DDDD-EEEE"),
    (error: unknown) => error instanceof AccountSecurityError && error.reason === "second_factor_locked",
  );
  assert.equal(harness.recoveryChecks(), 5, "bloqueado não confere o código");
  harness.advance(15 * 60 * 1000 + 1);
  const retried = await harness.service.issueLoginChallenge({
    tenantId: TENANT,
    userId: USER,
    purpose: "verify",
    origin: "login",
  });
  const success = await harness.service.verifyLoginChallenge(retried.challengeToken, "AAAA-BBBB-CCCC-DDDD-EEEE");
  assert.equal(success.method, "recovery_code");
  assert.equal(harness.failedAttempts(), 0);
});

test("T-R12 e T-A1 o par é relido e persistência recebe somente hash e allowlist", async () => {
  const harness = challengeHarness();
  const issued = await harness.service.issueLoginChallenge({
    tenantId: TENANT,
    userId: USER,
    purpose: "verify",
    origin: "login",
    ipAddress: "127.0.0.1",
    userAgent: "teste",
  });
  const result = await harness.service.verifyLoginChallenge(issued.challengeToken, "AAAA-BBBB-CCCC-DDDD-EEEE");
  harness.deactivatePair();
  await assert.rejects(
    harness.service.readLoginPairForChallenge(result.challenge),
    (error: unknown) => error instanceof AccountSecurityError && error.reason === "inactive_account",
  );
  const persisted = harness.persistedJson();
  assert.doesNotMatch(persisted, /AAAA-BBBB-CCCC-DDDD-EEEE/);
  assert.doesNotMatch(persisted, new RegExp(issued.challengeToken.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(persisted, /tokenHash/);
});

test("T-R10 troca de organização exige o fator do destino mesmo com sessão de origem", async () => {
  let createdSessions = 0;
  let challengeOrigin = "";
  const security = {
    resolveLoginSecondFactor: async () => "verify",
    issueLoginChallenge: async (input: { origin: string }) => {
      challengeOrigin = input.origin;
      return { challengeToken: "challenge-destino", expiresIn: 300 };
    },
  } as unknown as AccountSecurityService;
  const sessionService = {
    createSession: async () => {
      createdSessions += 1;
      throw new Error("não deve criar sessão antes do fator");
    },
  } as unknown as AuthSessionService;
  const coreSaas = {
    findMembershipForIdentity: async () => ({
      user: { id: USER, email: "user@example.test", name: "Usuário", roles: ["operator"] },
      tenant: { id: TENANT, name: "Organização destino" },
      mustChangePassword: false,
    }),
    resolveIdentityForUser: async () => null,
  };
  const app = express();
  app.use(express.json());
  app.use("/api/v1/auth", createAuthRouter({
    getSessionService: async () => sessionService,
    getAccountSecurityService: async () => security,
    getCoreSaasService: async () => coreSaas as never,
    loginIpRateLimit: { resolveClientIp: () => "127.0.0.1" },
  }));
  const server = createServer(app);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  try {
    const token = await signRealAccessToken({
      user_id: USER,
      tenant_id: "66666666-6666-4666-8666-666666666666",
      email: "user@example.test",
      roles: ["operator"],
      session_id: "77777777-7777-4777-8777-777777777777",
    });
    const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/auth/active-tenant`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ tenantId: TENANT }),
    });
    const body = await response.json() as { error: Record<string, unknown> };
    assert.equal(response.status, 401);
    assert.equal(body.error.code, "MFA_REQUIRED");
    assert.equal(challengeOrigin, "tenant_switch");
    assert.equal(createdSessions, 0);
  } finally {
    server.close();
    await once(server, "close");
  }
});

test("T-R12 rota relê o par depois do código e não cria sessão para conta inativa", async () => {
  let pairReads = 0;
  let createdSessions = 0;
  const harness = challengeHarness();
  const issued = await harness.service.issueLoginChallenge({ tenantId: TENANT, userId: USER, purpose: "verify", origin: "login" });
  harness.deactivatePair();
  const readPair = harness.service.readLoginPairForChallenge.bind(harness.service);
  harness.service.readLoginPairForChallenge = async (...input) => { pairReads += 1; return readPair(...input); };
  const sessionService = {
    createSession: async () => { createdSessions += 1; throw new Error("sessão indevida"); },
  } as unknown as AuthSessionService;
  const app = express();
  app.use(express.json());
  app.use("/api/v1/auth", createAuthRouter({
    getSessionService: async () => sessionService,
    getAccountSecurityService: async () => harness.service,
    loginIpRateLimit: { resolveClientIp: () => "127.0.0.1" },
  }));
  const server = createServer(app);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/auth/mfa/verify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ challengeToken: issued.challengeToken, code: "AAAA-BBBB-CCCC-DDDD-EEEE" }),
    });
    const body = await response.json() as { error: Record<string, unknown> };
    assert.equal(response.status, 401);
    assert.equal(body.error.reason, "inactive_account");
    assert.equal(pairReads, 1);
    assert.equal(createdSessions, 0);
  } finally {
    server.close();
    await once(server, "close");
  }
});

function activeEnrollment(): StoredMfaEnrollment {
  return {
    id: "33333333-3333-4333-8333-333333333333",
    tenantId: TENANT,
    userId: USER,
    status: "active",
    encrypted: "unused",
    iv: "unused",
    authTag: "unused",
  };
}

async function authHarness(enrollment: StoredMfaEnrollment | null, failRead = false) {
  let createdSessions = 0;
  let clearedMfaFailures = 0;
  let challenge: { tokenHash: string; purpose: "verify" | "enroll" } | undefined;
  const repository = {
    findEnrollment: async () => {
      if (failRead) throw new Error("repository unavailable");
      return enrollment;
    },
    listIndividualPermissionKeys: async () => [],
    replaceLoginChallenge: async (input: { tokenHash: string; purpose: "verify" | "enroll" }) => {
      challenge = input;
    },
    clearMfaFailures: async () => { clearedMfaFailures += 1; },
  } as unknown as AccountSecurityRepository;
  const security = new AccountSecurityService(
    repository,
    {
      isAvailable: () => false,
      deliverInvitation: async () => {},
      deliverPasswordRecovery: async () => {},
    },
    ROOT_SECRET,
  );
  const makeLoginResult = (tenantId: string) => ({
      ok: true as const,
      user: { id: USER, tenant_id: tenantId, email: "user@example.test", name: "Usuário", status: "active" },
      tenant: { id: tenantId, name: "Organização" },
      roles: [{ id: "role", key: currentRole, name: currentRole }],
      mustChangePassword: false,
    });
  const loginService = {
    authenticateLocalCredential: async (input: { tenant_id: string }) => makeLoginResult(input.tenant_id),
  } as unknown as LocalAuthLoginService;
  const sessionService = {
    createSession: async () => {
      createdSessions += 1;
      return {
        sessionId: "44444444-4444-4444-8444-444444444444",
        refreshToken: "refresh-test",
        refreshTokenExpiresAt: new Date("2030-01-01T00:00:00.000Z"),
        refreshTokenExpiresIn: 3600,
      };
    },
  } as unknown as AuthSessionService;
  let currentRole = "operator";
  const app = express();
  app.use(express.json());
  app.use("/api/v1/auth", createAuthRouter({
    getLoginService: async () => loginService,
    getSessionService: async () => sessionService,
    getAccountSecurityService: async () => security,
    getCoreSaasService: async () => ({}) as never,
    getAnonymousLoginService: async () => ({
      attempt: async () => ({ kind: "success", tenantId: TENANT, login: makeLoginResult(TENANT) }),
    }) as unknown as AnonymousLoginService,
    signAccessToken: async () => "access-test",
    getAccessTokenExpiresInSeconds: () => 900,
    loginIpRateLimit: { resolveClientIp: () => "127.0.0.1" },
  }));
  const server: Server = createServer(app);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  return {
    sessions: () => createdSessions,
    failureClears: () => clearedMfaFailures,
    challenge: () => challenge,
    login: (role: string) => {
      currentRole = role;
      return fetch(`http://127.0.0.1:${address.port}/api/v1/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tenantId: TENANT, email: "user@example.test", password: "correct" }),
      });
    },
    loginAnonymous: (role: string) => {
      currentRole = role;
      return fetch(`http://127.0.0.1:${address.port}/api/v1/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "user@example.test", password: "correct" }),
      });
    },
    close: async () => { server.close(); await once(server, "close"); },
  };
}

async function authLogHarness(mode: "account_unavailable" | "raw") {
  const lines: Array<{ obj: Record<string, unknown>; msg: string }> = [];
  let createdSessions = 0;
  const repository = {
    listIndividualPermissionKeys: async () => [],
    replaceLoginChallenge: async () => {
      // "raw" exercita o ramo não-AccountSecurityError da rota: o serviço NÃO embrulha o erro
      // da emissão do passe em AccountSecurityError, então a linha de log vem do ramo antigo.
      if (mode === "raw") throw new Error("repository unavailable");
    },
    clearMfaFailures: async () => {},
    findEnrollment: async () => {
      // "account_unavailable" passa pelo embrulho do resolveLoginSecondFactor e vira um
      // AccountSecurityError(503); sem a guarda nova, esse 503 sairia mudo.
      if (mode === "account_unavailable") throw new Error("repository unavailable");
      return null;
    },
  } as unknown as AccountSecurityRepository;
  const security = new AccountSecurityService(
    repository,
    { isAvailable: () => false, deliverInvitation: async () => {}, deliverPasswordRecovery: async () => {} },
    ROOT_SECRET,
  );
  const loginService = {
    authenticateLocalCredential: async () => ({
      ok: true as const,
      user: { id: USER, tenant_id: TENANT, email: "user@example.test", name: "Usuário", status: "active" },
      tenant: { id: TENANT, name: "Organização" },
      roles: [{ id: "role", key: "tenant_admin", name: "tenant_admin" }],
      mustChangePassword: false,
    }),
  } as unknown as LocalAuthLoginService;
  const sessionService = {
    createSession: async () => {
      createdSessions += 1;
      return {
        sessionId: "44444444-4444-4444-8444-444444444444",
        refreshToken: "refresh-test",
        refreshTokenExpiresAt: new Date("2030-01-01T00:00:00.000Z"),
        refreshTokenExpiresIn: 3600,
      };
    },
  } as unknown as AuthSessionService;
  const app = express();
  app.use((request, _response, next) => {
    (request as unknown as { log: { warn: (obj: Record<string, unknown>, msg: string) => void } }).log = {
      warn: (obj, msg) => { lines.push({ obj, msg }); },
    };
    next();
  });
  app.use(express.json());
  app.use("/api/v1/auth", createAuthRouter({
    getLoginService: async () => loginService,
    getSessionService: async () => sessionService,
    getAccountSecurityService: async () => security,
    signAccessToken: async () => "access-test",
    getAccessTokenExpiresInSeconds: () => 900,
    loginIpRateLimit: { resolveClientIp: () => "127.0.0.1" },
  }));
  const server: Server = createServer(app);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  return {
    sessions: () => createdSessions,
    lines: () => lines,
    login: () => fetch("http://127.0.0.1:" + address.port + "/api/v1/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tenantId: TENANT, email: "user@example.test", password: "correct" }),
    }),
    close: async () => { server.close(); await once(server, "close"); },
  };
}

function challengeHarness() {
  let now = new Date("2026-12-04T12:00:00.000Z");
  let challenge: {
    id: string;
    tenantId: string;
    userId: string;
    tokenHash: string;
    purpose: "verify" | "enroll";
    origin: "login" | "tenant_switch";
    expiresAt: Date;
    consumed: boolean;
  } | null = null;
  let attempts = 0;
  let lockedUntil: Date | null = null;
  let recoveryChecks = 0;
  let recoveryAvailable = true;
  let pairActive = true;
  const persisted: unknown[] = [];
  const repository = {
    findEnrollment: async () => ({ ...activeEnrollment(), failedAttempts: attempts, lockedUntil }),
    replaceLoginChallenge: async (input: {
      tenantId: string;
      userId: string;
      tokenHash: string;
      purpose: "verify" | "enroll";
      origin: "login" | "tenant_switch";
      expiresAt: Date;
    }) => {
      persisted.push(input);
      challenge = { id: "55555555-5555-4555-8555-555555555555", ...input, consumed: false };
    },
    findLoginChallenge: async (_tenantId: string, tokenHash: string) =>
      challenge && !challenge.consumed && challenge.tokenHash === tokenHash ? challenge : null,
    consumeLoginChallenge: async (_tenantId: string, challengeId: string) => {
      if (!challenge || challenge.consumed || challenge.id !== challengeId) return false;
      challenge.consumed = true;
      return true;
    },
    consumeRecoveryCode: async (_tenantId: string, _userId: string, codeHash: string) => {
      recoveryChecks += 1;
      persisted.push({ codeHash });
      if (!recoveryAvailable || codeHash !== hashOpaqueValue("AAAABBBBCCCCDDDDEEEE")) return false;
      recoveryAvailable = false;
      return true;
    },
    registerMfaFailure: async () => {
      attempts += 1;
      if (attempts >= 5) lockedUntil = new Date(now.getTime() + 15 * 60 * 1000);
      return { failedAttempts: attempts, lockedUntil };
    },
    clearMfaFailures: async () => {
      attempts = 0;
      lockedUntil = null;
    },
    countRemainingRecoveryCodes: async () => recoveryAvailable ? 1 : 0,
    readLoginPair: async () => pairActive ? {
      user: { id: USER, tenant_id: TENANT, email: "user@example.test", name: "Usuário", status: "active" },
      tenant: { id: TENANT, name: "Organização" },
      roles: [{ id: "role", key: "operator", name: "operator" }],
      mustChangePassword: false,
    } : null,
  } as unknown as AccountSecurityRepository;
  const service = new AccountSecurityService(
    repository,
    { isAvailable: () => false, deliverInvitation: async () => {}, deliverPasswordRecovery: async () => {} },
    ROOT_SECRET,
    () => now,
  );
  return {
    service,
    advance: (milliseconds: number) => { now = new Date(now.getTime() + milliseconds); },
    deactivatePair: () => { pairActive = false; },
    failedAttempts: () => attempts,
    recoveryChecks: () => recoveryChecks,
    persistedJson: () => JSON.stringify(persisted),
  };
}
