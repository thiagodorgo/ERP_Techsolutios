// B-GRAVE-M11-2FA-RESET (N-1, §3.1 do plano) — contrato da rota
// POST /api/v1/auth/users/:userId/reset-second-factor, SEM banco: o serviço de identidade é um DUBLÊ
// injetado por `createAuthRouter({ getIdentityLinkService })`; o roteador e a cadeia de middleware são
// os REAIS (a mesma cadeia do reset de senha: attachAuthenticatedActor → guarda 401 inline →
// tenantContextMiddleware → createPersistentRbacContextMiddleware → requirePermission("users.manage")).
//
// O que este arquivo prova:
//   T-01 — 200 com corpo vazio, `Cache-Control: no-store`, chaves exatas de `data` e nenhum segredo na
//          resposta; uuid inválido 400; corpo não vazio 400.
//   T-02 — 401 sem token; 403 sem `users.manage`; os SEIS reasons da lista fechada com o mesmo status do
//          reset de senha; erro desconhecido 503 `reset_unavailable` sem ecoar mensagem crua (UEM-03).
//
// Vermelho-controle: na ref sem o bloco (origin/main f4eac8332) a rota não existe — o POST devolve 404 e
// nenhuma asserção de 200/400/401/403/503 se sustenta.
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.LOG_LEVEL = "silent";
process.env.JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-me";
process.env.JWT_EXPIRES_IN = "15m";

const TENANT_ID = "3f2b7a1e-6c4d-4a5b-9e11-2b7c8d9e0f10";
const ACTOR_USER_ID = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const TARGET_USER_ID = "9f8e7d6c-5b4a-4321-8765-4321fedcba98";

const routeOf = (userId: string): string => `/api/v1/auth/users/${userId}/reset-second-factor`;

// Lista FECHADA reusada do reset de senha (`RESET_DOMAIN_REASONS` de auth.routes.ts): o reset do 2º fator
// NÃO cria reason novo (§3.1 do plano).
const DOMAIN_REASONS: ReadonlyArray<{ readonly reason: string; readonly status: number; readonly code: string }> = [
  { reason: "user_not_found", status: 404, code: "NOT_FOUND" },
  { reason: "user_inactive", status: 409, code: "CONFLICT" },
  { reason: "cannot_reset_self", status: 409, code: "CONFLICT" },
  { reason: "identity_linked_elsewhere", status: 409, code: "CONFLICT" },
  { reason: "target_not_manageable", status: 403, code: "FORBIDDEN" },
  { reason: "reset_unavailable", status: 503, code: "SERVICE_UNAVAILABLE" },
];

type IdentityDouble = {
  resetSecondFactorByAdmin(actor: unknown, targetUserId: string): Promise<unknown>;
};

type Gate = { readonly roles: readonly string[]; readonly permissions: readonly string[] };

type RecordedCall = { readonly actor: any; readonly targetUserId: string };

const MANAGE_GATE: Gate = { roles: ["tenant_admin"], permissions: ["users.manage"] };
const READ_ONLY_GATE: Gate = { roles: ["viewer"], permissions: ["users.read"] };

async function modules() {
  const [expressModule, routerModule, jwtModule, serviceModule] = await Promise.all([
    import("express"),
    import("../src/modules/auth/routes/auth.routes.js"),
    import("../src/modules/auth/services/jwt.service.js"),
    import("../src/modules/auth/services/identity-link.service.js"),
  ]);

  return {
    express: expressModule.default,
    createAuthRouter: routerModule.createAuthRouter,
    signAccessToken: jwtModule.signAccessToken,
    identityLinkError: serviceModule.identityLinkError,
  };
}

async function startRouter(double: IdentityDouble, gate: Gate): Promise<{ baseUrl: string; server: Server }> {
  const { express, createAuthRouter } = await modules();
  const app = express();

  app.use(express.json());
  app.use(
    "/api/v1/auth",
    createAuthRouter({
      getIdentityLinkService: async () => double as never,
      // O RBAC PERSISTENTE decide a permissão; sem ele o gate leria o catálogo em código (verde-cego).
      resolvePersistentAuthorization: async () =>
        ({
          roles: gate.roles,
          permissions: gate.permissions,
          source: "persistent_rbac",
        }) as never,
    }),
  );

  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));

  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

const closeServer = (server: Server): Promise<void> =>
  new Promise<void>((resolve) => server.close(() => resolve()));

async function bearerToken(roles: readonly string[]): Promise<string> {
  const { signAccessToken } = await modules();

  return signAccessToken({
    user_id: ACTOR_USER_ID,
    tenant_id: TENANT_ID,
    email: "administrador@example.test",
    roles,
  });
}

async function post(
  baseUrl: string,
  path: string,
  init: {
    readonly headers?: Record<string, string>;
    readonly body?: unknown;
    readonly sendBody?: boolean;
  } = {},
) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
    ...(init.sendBody === false ? {} : { body: JSON.stringify(init.body ?? {}) }),
  });
  const text = await response.text();
  let body: Record<string, any> = {};

  try {
    body = (text ? JSON.parse(text) : {}) as Record<string, any>;
  } catch {
    body = {};
  }

  return { status: response.status, cacheControl: response.headers.get("cache-control"), text, body };
}

const successDouble = (calls: RecordedCall[]): IdentityDouble => ({
  async resetSecondFactorByAdmin(actor, targetUserId) {
    calls.push({ actor: actor as any, targetUserId });

    return { userId: targetUserId, revokedEnrollments: 1, revokedSessions: 2, affectedPatios: 1 };
  },
});

const throwingDouble = (failure: () => unknown): IdentityDouble => ({
  async resetSecondFactorByAdmin() {
    throw failure();
  },
});

test("T-01 rota reset-second-factor: 200 com corpo vazio e no-store; uuid invalido 400; corpo nao vazio 400", async () => {
  const calls: RecordedCall[] = [];
  const { baseUrl, server } = await startRouter(successDouble(calls), MANAGE_GATE);

  try {
    const authorization = `Bearer ${await bearerToken(["tenant_admin"])}`;

    const ok = await post(baseUrl, routeOf(TARGET_USER_ID), { headers: { authorization }, body: {} });

    assert.equal(ok.status, 200, `esperava 200 no caso feliz, veio ${ok.status}: ${ok.text}`);
    assert.equal(ok.cacheControl, "no-store", "a resposta do reset nao pode ser guardada em cache");
    assert.deepEqual(Object.keys(ok.body.data).sort(), [
      "affected_patios",
      "revoked_enrollments",
      "revoked_sessions",
      "user_id",
    ]);
    assert.deepEqual(ok.body.data, {
      user_id: TARGET_USER_ID,
      revoked_enrollments: 1,
      revoked_sessions: 2,
      affected_patios: 1,
    });
    assert.equal(calls.length, 1, "o servico foi chamado uma unica vez");
    assert.equal(calls[0].targetUserId, TARGET_USER_ID);
    assert.equal(calls[0].actor.tenantId, TENANT_ID, "a organizacao vem do JWT, nunca do corpo");
    assert.equal(calls[0].actor.userId, ACTOR_USER_ID);

    // Allowlist (§2 regra 8): nenhum segredo do 2º fator sai na resposta.
    const payload = JSON.stringify(ok.body).toLowerCase();
    for (const word of ["secret", "totp", "recovery", "password", "token"]) {
      assert.equal(payload.includes(word), false, `a resposta nao pode carregar "${word}"`);
    }

    // Corpo ausente (nem `{}`) também é corpo vazio.
    const withoutBody = await post(baseUrl, routeOf(TARGET_USER_ID), {
      headers: { authorization },
      sendBody: false,
    });
    assert.equal(withoutBody.status, 200, `corpo ausente deve ser aceito, veio ${withoutBody.status}: ${withoutBody.text}`);

    const invalidUuid = await post(baseUrl, routeOf("nao-e-uuid"), { headers: { authorization }, body: {} });
    assert.equal(invalidUuid.status, 400, `uuid invalido deve dar 400, veio ${invalidUuid.status}`);
    assert.equal(invalidUuid.body.error.reason, "invalid_request");

    const nonEmptyBody = await post(baseUrl, routeOf(TARGET_USER_ID), {
      headers: { authorization },
      body: { motivo: "perdi o aparelho" },
    });
    assert.equal(nonEmptyBody.status, 400, `corpo nao vazio deve dar 400, veio ${nonEmptyBody.status}`);
    assert.equal(nonEmptyBody.body.error.reason, "invalid_request");
    assert.equal(calls.length, 2, "as duas recusas 400 nao chamam o servico");
  } finally {
    await closeServer(server);
  }
});

test("T-02 rota reset-second-factor: 401 sem token, 403 sem users.manage, mapa dos 6 reasons e 503 para erro desconhecido", async () => {
  const calls: RecordedCall[] = [];
  const { identityLinkError } = await modules();

  // 401 sem token — a guarda inline vem ANTES do RBAC.
  const unauthenticated = await startRouter(successDouble(calls), MANAGE_GATE);
  try {
    const missing = await post(unauthenticated.baseUrl, routeOf(TARGET_USER_ID), { body: {} });
    assert.equal(missing.status, 401, `sem token deve dar 401, veio ${missing.status}: ${missing.text}`);
    assert.equal(missing.body.error.reason, "jwt_required");

    const garbage = await post(unauthenticated.baseUrl, routeOf(TARGET_USER_ID), {
      headers: { authorization: "Bearer nao-e-jwt" },
      body: {},
    });
    assert.equal(garbage.status, 401, `token invalido deve dar 401, veio ${garbage.status}`);
  } finally {
    await closeServer(unauthenticated.server);
  }

  // 403 sem `users.manage`: quem só lê usuários não redefine o 2º fator de ninguém.
  const readOnly = await startRouter(successDouble(calls), READ_ONLY_GATE);
  try {
    const forbidden = await post(readOnly.baseUrl, routeOf(TARGET_USER_ID), {
      headers: { authorization: `Bearer ${await bearerToken(["viewer"])}` },
      body: {},
    });
    assert.equal(forbidden.status, 403, `sem users.manage deve dar 403, veio ${forbidden.status}: ${forbidden.text}`);
    assert.equal(forbidden.body.error.reason, "permission_required");
  } finally {
    await closeServer(readOnly.server);
  }

  assert.equal(calls.length, 0, "nenhuma recusa de gate chega ao servico");

  // Os SEIS reasons da lista fechada, com o mesmo status do reset de senha.
  for (const domain of DOMAIN_REASONS) {
    const { baseUrl, server } = await startRouter(
      throwingDouble(() => identityLinkError(domain.status, domain.code, domain.reason, "mensagem fixa do motivo")),
      MANAGE_GATE,
    );

    try {
      const response = await post(baseUrl, routeOf(TARGET_USER_ID), {
        headers: { authorization: `Bearer ${await bearerToken(["tenant_admin"])}` },
        body: {},
      });

      assert.equal(response.status, domain.status, `reason ${domain.reason}: status errado (${response.text})`);
      assert.equal(response.body.error.reason, domain.reason);
      assert.equal(response.body.error.code, domain.code);
      assert.equal(response.cacheControl, "no-store", `a resposta de erro ${domain.reason} tambem e no-store`);
    } finally {
      await closeServer(server);
    }
  }

  // Erro desconhecido: 503 fixo, sem ecoar a mensagem crua (UEM-03).
  const rawFailure = "conexao recusada: a senha do banco eh s3cr3t4";
  const unknown = await startRouter(
    throwingDouble(() => new Error(rawFailure)),
    MANAGE_GATE,
  );
  try {
    const response = await post(unknown.baseUrl, routeOf(TARGET_USER_ID), {
      headers: { authorization: `Bearer ${await bearerToken(["tenant_admin"])}` },
      body: {},
    });

    assert.equal(response.status, 503, `erro desconhecido deve dar 503, veio ${response.status}`);
    assert.equal(response.body.error.reason, "reset_unavailable");
    assert.equal(response.text.includes("s3cr3t4"), false, "a mensagem crua nao pode vazar na resposta");
  } finally {
    await closeServer(unknown.server);
  }
});