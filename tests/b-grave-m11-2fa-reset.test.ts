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
// ---------------------------------------------------------------------------------------------------
// VOLTA A-952-01 (em-2fa-952-fb-954 + replano verif-volta952-2fa-bk + D-DONO-0912-HIERARQUIA-3-SIM)
// — funções puras da régua nova e o censo da lista fechada de permissões de gestão de acesso.
// ---------------------------------------------------------------------------------------------------

test("T-31 mem funcoes puras da regua: resetTargetRank mede o PODER (catalogo, role_permissions nao — chave fora da forma exata vale 0) e minActorRoleRank da degrau 1 ao Gestor de unidade e 11 a todo outro legado", async () => {
  const servico = (await import("../src/modules/auth/services/identity-link.service.js")) as Partial<{
    resetTargetRank(roleKeys: readonly string[], heldPermissionKeys: readonly string[]): number;
    minActorRoleRank(roles: readonly string[]): number;
    ACCESS_MANAGEMENT_PERMISSIONS: readonly string[];
  }>;
  // Vermelho-controle no head 173538304: as funções não existem (import falha).
  assert.ok(servico.resetTargetRank, "resetTargetRank exportada");
  assert.ok(servico.minActorRoleRank, "minActorRoleRank exportada");
  assert.ok(servico.ACCESS_MANAGEMENT_PERMISSIONS, "ACCESS_MANAGEMENT_PERMISSIONS exportada");

  const { resetTargetRank, minActorRoleRank, ACCESS_MANAGEMENT_PERMISSIONS } = servico;

  const { ROLE_PERMISSIONS, TENANT_ASSIGNABLE_ROLES } = await import("../src/modules/core-saas/permissions/catalog.js");
  const { LEGACY_ACCESS_ROLE_KEYS } = await import("../src/modules/core-saas/permissions/legacy-access.catalog.js");

  const lista = new Set<string>(ACCESS_MANAGEMENT_PERMISSIONS);

  // (1) GERADO do catálogo: TODO papel de tenant com permissão da lista fecha vale 0.
  const comPoder = TENANT_ASSIGNABLE_ROLES.filter((role) =>
    ROLE_PERMISSIONS[role].some((permission) => lista.has(permission)),
  );
  for (const esperado of ["tenant_admin", "legacy_unit_manager", "legacy_unit_authority_manager", "legacy_complement_manage_users"]) {
    assert.ok(comPoder.includes(esperado as never), `a lista GERADA contém ${esperado}`);
  }
  for (const role of comPoder) {
    assert.equal(resetTargetRank([role], []), 0, `resetTargetRank(["${role}"], []) pelo catálogo`);
  }

  // (2) o MAIS ALTO do conjunto decide, nas duas ordens de inserção (N-952-02).
  assert.equal(resetTargetRank(["viewer", "manager"], []), 1);
  assert.equal(resetTargetRank(["manager", "viewer"], []), 1);

  // (3) R1 — chave fora da FORMA EXATA vale desconhecida: no ALVO, degrau 0, sem lançar.
  for (const roleKeys of [["Manager"], [" PLATFORM_ADMIN "], ["viewer", " tenant_admin "], ["papel_inventado"]]) {
    const rank = resetTargetRank(roleKeys, []);
    assert.equal(rank, 0, `resetTargetRank(${JSON.stringify(roleKeys)}, []) → 0`);
    assert.ok(Number.isInteger(rank), `resetTargetRank(${JSON.stringify(roleKeys)}) nunca é NaN`);
  }

  // (4) conjunto vazio: fail-closed no degrau mais baixo.
  assert.equal(resetTargetRank([], []), 11);

  // (5) cada uma das SEIS chaves da lista em heldPermissionKeys vale 0.
  assert.equal(ACCESS_MANAGEMENT_PERMISSIONS.length, 6, "a lista é fechada com seis chaves");
  for (const key of ACCESS_MANAGEMENT_PERMISSIONS) {
    assert.equal(resetTargetRank(["viewer"], [key]), 0, `heldPermissionKeys com "${key}" → 0`);
  }

  // (6) os 6 legados principais SEM poder nos degraus da tabela do §2 da emenda; os 2 gestores de
  // unidade valem 0 (poder no catálogo, cobertos no (1)); os 9 complementos sem poder em 11.
  const legadosSemPoder: ReadonlyArray<readonly [string, number]> = [
    ["legacy_yard_supervisor", 2],
    ["legacy_finance", 3],
    ["legacy_release_operator", 4],
    ["legacy_yard_operator", 5],
    ["legacy_management_consultation", 8],
    ["legacy_consultation", 9],
  ];
  for (const [role, rank] of legadosSemPoder) {
    assert.equal(resetTargetRank([role], []), rank, `resetTargetRank(["${role}"], [])`);
  }
  const complementos = TENANT_ASSIGNABLE_ROLES.filter(
    (role) => role.startsWith("legacy_complement_") && role !== "legacy_complement_manage_users",
  );
  assert.equal(complementos.length, 9, "nove complementos sem poder de gestão de acesso");
  for (const role of complementos) {
    assert.equal(resetTargetRank([role], []), 11, `resetTargetRank(["${role}"], [])`);
  }

  // (7) minActorRoleRank — D1/D2: os dois gestores de unidade entram na régua com degrau 1.
  assert.equal(minActorRoleRank(["legacy_unit_manager"]), 1);
  assert.equal(minActorRoleRank(["legacy_unit_authority_manager"]), 1);
  assert.equal(minActorRoleRank(["legacy_unit_manager", "operator"]), 1, "o mais alto do conjunto (D3; era 2 na emenda)");

  // (8) TODO outro legado segue sem alcance (11) — gerado do catálogo, nunca escrito à mão.
  const alcance = new Set<string>(["legacy_unit_manager", "legacy_unit_authority_manager"]);
  const outros = LEGACY_ACCESS_ROLE_KEYS.filter((role) => !alcance.has(role));
  assert.equal(outros.length, 16, "dezesseis chaves legadas fora da lista de alcance");
  for (const role of outros) {
    assert.equal(minActorRoleRank([role]), 11, `minActorRoleRank(["${role}"])`);
  }

  // (9) R1 — chave fora da forma exata no ATOR vale 11, nunca NaN. DIVERGÊNCIA DECLARADA (§A6): o R1
  // listou minActorRoleRank(["MANAGER", "viewer"]) → 9, mas o desenho do R1 (return imediato na 1ª
  // linha do laço) e a tabela do D1 ("chave fora da forma exata | 11 | ninguém") dão 11 — fail-closed
  // prevalece; registrado no diário.
  assert.equal(minActorRoleRank(["Legacy_Unit_Manager"]), 11);
  assert.equal(minActorRoleRank(["Manager"]), 11);
  assert.equal(minActorRoleRank(["MANAGER", "viewer"]), 11);
  assert.equal(minActorRoleRank([]), 11);
  for (const roles of [["legacy_unit_manager"], ["viewer"], ["Manager"], ["MANAGER", "viewer"], []]) {
    assert.ok(Number.isInteger(minActorRoleRank(roles)), `minActorRoleRank(${JSON.stringify(roles)}) é inteiro`);
  }

  // (10) canônicos sem poder mantêm o degrau da tabela como ator e como alvo (controle do R1).
  assert.equal(minActorRoleRank(["finance"]), 3);
  assert.equal(minActorRoleRank(["viewer"]), 9);
  assert.equal(minActorRoleRank(["tenant_admin"]), 0);
  assert.equal(resetTargetRank(["viewer"], []), 9, "controle: viewer sem poder vale o degrau da tabela");
});

test("T-32 mem censo da lista fechada: toda chave do catalogo que casa a rede de gestao de acesso esta na lista OU no mapa 'nao concede acesso', com motivo por chave", async () => {
  const servico = (await import("../src/modules/auth/services/identity-link.service.js")) as Partial<{
    ACCESS_MANAGEMENT_PERMISSIONS: readonly string[];
  }>;
  const { PERMISSION_CATALOG } = await import("../src/modules/core-saas/permissions/catalog.js");

  const lista = servico.ACCESS_MANAGEMENT_PERMISSIONS;

  // Vermelho-controle no head 173538304: a lista não existe (import falha).
  assert.ok(lista, "ACCESS_MANAGEMENT_PERMISSIONS exportada");

  // S-6 do replano: cada `screen:*` que a rede pega entra com o motivo "tela, não ação". DIVERGÊNCIA
  // declarada (§A6): a S-6 dava `platform:vehicle-identity-unmerge:manage` como fora da rede, mas ela
  // CASA (contém "identity") — medida no catálogo; entra no mapa com o motivo próprio.
  // `platform:tenants:suspend` não casa a rede e fica fora do mapa.
  const NAO_CONCEDE_ACESSO: ReadonlyMap<string, string> = new Map([
    ["legacy_archive:read_access_log", "leitura de log arquivado; não concede nem administra acesso"],
    ["users.read", "leitura de usuários; não administra acesso"],
    ["users:grant_organization_view", "dá e tira só a Visão da organização, leitura sem chave nenhuma; não dá permissão nem mexe em conta"],
    ["users:read", "leitura de usuários (forma legada); não administra acesso"],
    ["vehicle_identity:merge", "vínculo de identidade de VEÍCULO; não é acesso de conta"],
    ["sessions:read", "leitura de sessões; não as revoga nem administra acesso"],
    ["platform:vehicle-identity-unmerge:manage", "desvinculação de veículo na plataforma; não concede acesso a contas do pátio"],
    ["mobile:tow:access", "acesso à operação de guincho no app; não é gestão de acesso"],
    ["late_entry:grant", "concessão de entrada tardia (negócio de pátio); não é permissão de conta"],
    ["screen:tenant.users", "tela, não ação"],
    ["screen:tenant.usersWeb", "tela, não ação"],
    ["screen:tenant.userAccess", "tela, não ação"],
    ["screen:tenant.userSessions", "tela, não ação"],
    ["screen:tenant.userLogs", "tela, não ação"],
    ["screen:tenant.legacyArchiveAccessLog", "tela, não ação"],
    ["screen:tenant.accessProfiles", "tela, não ação"],
    ["screen:registry.authorityCredentials", "tela, não ação"],
  ]);

  const rede = /user|role|session|credential|grant|password|mfa|identity|access|tenant\.manage/i;

  // Chave NOVA do catálogo sem classificação deixa o teste vermelho (ratchet da lista fechada).
  const semClassificacao = PERMISSION_CATALOG.filter(
    (key) => rede.test(key) && !lista.includes(key) && !NAO_CONCEDE_ACESSO.has(key),
  );
  assert.deepEqual(semClassificacao, [], "toda chave que casa a rede está na lista ou classificada");

  // Integridade do próprio censo: nada classificado como "não concede" que esteja na lista, e nenhuma
  // entrada do mapa fora do catálogo (chave removida não pode ficar classificada para sempre).
  for (const key of NAO_CONCEDE_ACESSO.keys()) {
    assert.equal(lista.includes(key), false, `"${key}" não pode estar na lista e no mapa ao mesmo tempo`);
    assert.ok(
      (PERMISSION_CATALOG as readonly string[]).includes(key),
      `"${key}" pertence ao catálogo (senão a classificação morreu com a chave)`,
    );
  }

  // Toda chave da lista casa a rede — a lista inteira é alcançável pelo censo.
  for (const key of lista) {
    assert.ok(rede.test(key), `"${key}" casa a rede de gestão de acesso`);
  }
});
