import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import test from "node:test";

import express from "express";

import { createAuthRouter } from "../src/modules/auth/routes/auth.routes.js";
import {
  AccountSecurityService,
  type AccountSecurityRepository,
  type StoredMfaEnrollment,
} from "../src/modules/auth/services/account-security.service.js";
import type { AuthSessionService } from "../src/modules/auth/services/auth-session.service.js";
import type { LocalAuthLoginService } from "../src/modules/auth/services/local-auth-login.service.js";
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
    const response = await harness.login("operator");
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
  const loginService = {
    authenticateLocalCredential: async (input: { tenant_id: string }) => ({
      ok: true as const,
      user: { id: USER, tenant_id: input.tenant_id, email: "user@example.test", name: "Usuário", status: "active" },
      tenant: { id: input.tenant_id, name: "Organização" },
      roles: [{ id: "role", key: currentRole, name: currentRole }],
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
  let currentRole = "operator";
  const app = express();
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
    challenge: () => challenge,
    login: (role: string) => {
      currentRole = role;
      return fetch(`http://127.0.0.1:${address.port}/api/v1/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tenantId: TENANT, email: "user@example.test", password: "correct" }),
      });
    },
    close: async () => { server.close(); await once(server, "close"); },
  };
}
