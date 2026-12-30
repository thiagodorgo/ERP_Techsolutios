// B-TELAS-PERMISSAO-POR-USUARIO-a — fatia a (CA-01/CA-02): catálogo + padrão DERIVADO de tela
// (`screen:*`) para papéis modernos, sem o N:1 do gate de operação (M-02/CA-02 full: BLOQUEADO por
// PERGUNTA-DONO). Três camadas do mesmo mecanismo, na ordem da C4:
//   T-01 (CA-01): derivação unitária (`deriveScreenPermissions`) + resolvedor persistente
//                 (6º parâmetro injetado) + rota de menu HTTP (fuso do `navigation.routes.ts`).
//   T-02 (CA-02, SEM N:1): deny vence, allow de tela não concede ação, revogado/expirado restaura
//                 o padrão derivado — tudo no resolvedor persistente.
// A Errata-1 (crit-telas-app-qc3-1250, linha 51) está aplicada em todos os casos: tela
// só-de-módulo (`actionPermissions` vazio) deriva pelo módulo sozinho (ex.: registry.customers).
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import express from "express";

import { attachAuthenticatedActor } from "../src/modules/auth/middleware/authenticated-actor.middleware.js";
import { signAccessToken } from "../src/modules/auth/services/jwt.service.js";
import { createPersistentRbacContextMiddleware, type PersistentAuthorizationResolver } from "../src/modules/core-saas/middleware/persistent-rbac-context.middleware.js";
import { getRolePermissions, isValidPermission, type Permission } from "../src/modules/core-saas/permissions/catalog.js";
import type { ICoreSaasService } from "../src/modules/core-saas/services/core-saas-service.interface.js";
import { PersistentAuthorizationService } from "../src/modules/core-saas/services/persistent-authorization.service.js";
import { createLegacyRollbackRouter } from "../src/modules/legacy-import/rollback.routes.js";
import { createNavigationRouter } from "../src/modules/navigation/navigation.routes.js";
import { getMenuForCurrentUser } from "../src/modules/navigation/navigation.service.js";
import { deriveScreenPermissions, SCREEN_ACCESS_CATALOG } from "../src/modules/navigation/screen-access.registry.js";

const TENANT_ID = "22222222-2222-4222-8222-222222222222";

// -----------------------------------------------------------------------------------------------
// T-01 (CA-01) · camada 1 — derivação unitária sobre o catálogo.
// -----------------------------------------------------------------------------------------------
test("T-01 (CA-01) deriveScreenPermissions: módulo ativo + ação presente deriva o screen key; Errata-1 deriva tela só-de-módulo pelo módulo", () => {
  // financeiras: módulo patios + ação financial_institutions:read -> screen:registry.financialInstitutions
  const financeiras = deriveScreenPermissions(["financial_institutions:read"], ["patios"]);
  assert.ok(
    financeiras.includes("screen:registry.financialInstitutions"),
    "módulo patios + ação financial_institutions:read deriva a tela de financeiras",
  );

  // Errata-1: registry.customers tem requiredPermissions: [] (só módulo customers) — deriva SEM ação.
  const clientes = deriveScreenPermissions([], ["customers"]);
  assert.ok(
    clientes.includes("screen:registry.customers"),
    "Errata-1: tela só-de-módulo (customers) deriva pelo módulo sozinho",
  );

  // Módulo inativo nunca deriva (default negar).
  const semModulo = deriveScreenPermissions(["financial_institutions:read"], []);
  assert.ok(!semModulo.includes("screen:registry.financialInstitutions"));

  // Ação ausente nunca deriva (módulo sem a ação da tela não basta quando a tela tem ação).
  const semAcao = deriveScreenPermissions([], ["patios"]);
  assert.ok(!semAcao.includes("screen:registry.financialInstitutions"), "sem a ação, a tela com ação exigida não deriva");

  // Nenhuma tela de plataforma entra no padrão derivado de tenant.
  const derivado = deriveScreenPermissions(["financial_institutions:read", "platform:health:read"], ["patios"]);
  assert.ok(!derivado.some((key) => key.startsWith("screen:platform.")), "plataforma não sai da derivação de tenant");
});

test("T-01 (CA-01) o catálogo nomeia a fonte do módulo ativo e toda chave derivada é chave de tela válida", () => {
  const moduleOnlyScreens = SCREEN_ACCESS_CATALOG.filter(
    (entry) => !entry.id.startsWith("platform.") && entry.actionPermissions.length === 0 && entry.modules.length > 0,
  );
  assert.ok(moduleOnlyScreens.length >= 1, "há ao menos uma tela só-de-módulo (controle da Errata-1)");
  assert.ok(moduleOnlyScreens.some((entry) => entry.id === "registry.customers"));

  // Toda gateKey é chave de tela VÁLIDA (registrada como Permission no catálogo RBAC). Cada entrada
  // usa a própria `screen:${id}` como porta (uma chave governa a tela), então a âncora é
  // `isValidPermission`, não a lista.
  for (const entry of SCREEN_ACCESS_CATALOG) {
    for (const gateKey of entry.gatePermissions) {
      assert.ok(
        gateKey.startsWith("screen:") && (gateKey.startsWith("screen:platform.") || isValidPermission(gateKey)),
        `gatePermission ${gateKey} de ${entry.id} é chave de tela válida (platform ou Permission registrada)`,
      );
    }
  }
});

test("T-01 volta da virada exige leitura, tela e alcance da organização", () => {
  const path = "/legacy-import/rollback";
  const item = (roles: readonly string[], permissions: readonly string[], organizationWide: boolean) =>
    getMenuForCurrentUser({ tenantId: TENANT_ID, roles, permissions, organizationWide, enabledModules: [] })
      .find((entry) => entry.path === path);

  for (const role of ["tenant_admin", "finance"] as const) {
    const permissions = getRolePermissions(role);
    assert.equal(item([role], permissions, true)?.id, "tenant.legacyRollback");
    assert.equal(item([role], permissions, false), undefined);
    assert.equal(item([role], permissions.filter((key) => key !== "screen:tenant.legacyRollback"), true), undefined);
    assert.equal(item([role], permissions.filter((key) => key !== "legacy_import:read"), true), undefined);
  }
  const legacy = getRolePermissions("legacy_yard_operator");
  assert.equal(item(["legacy_yard_operator"], legacy, true), undefined);
  assert.equal(item(["legacy_yard_operator", "finance"], [...legacy, ...getRolePermissions("finance")], true)?.id, "tenant.legacyRollback");
});

test("T-01 API da volta recusa Financeiro com leitura mas sem chave de tela", async () => {
  const app = express();
  let resolves = 0;
  app.use(attachAuthenticatedActor(), createLegacyRollbackRouter(async () => {
    resolves += 1;
    return {
      async readState() { throw new Error("não usada pela consulta atual"); },
      async executeBeforeOpen() { throw new Error("não usada pela consulta atual"); },
    };
  }, {
    resolveAuthorization: async () => ({
      roles: ["finance"], permissions: ["legacy_import:read"], source: "persistent_rbac",
    }),
  }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const token = await signAccessToken({
      user_id: `usr-${TENANT_ID}`, tenant_id: TENANT_ID, email: "finance@example.invalid", roles: ["finance"],
    });
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/legacy-import/rollback/current`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(response.status, 403);
    assert.equal(resolves, 0);
    await response.json();
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

// -----------------------------------------------------------------------------------------------
// T-01 (CA-01) · camada 2 — resolvedor persistente com a fonte de módulos injetada (6º parâmetro).
// -----------------------------------------------------------------------------------------------
test("T-01 (CA-01) resolvedor persistente: manager moderno deriva screen:registry.financialInstitutions com módulo patios", async () => {
  const tenantId = "t-01";
  const userId = "u-01";
  const managerRoleId = "role-manager";

  const service = new PersistentAuthorizationService(
    { listByUserForTenant: async () => [{ role: { id: managerRoleId, key: "manager" } }] },
    {
      listPermissionsByRoleId: async (roleId) =>
        roleId === managerRoleId
          ? getRolePermissions("manager").map((key) => ({ permission: { key } }))
          : [],
    },
    { findStatusForTenant: async () => ({ status: "active" }) },
    { listByUserForTenant: async () => [] },
    () => new Date("2026-12-16T12:00:00Z"),
    async () => ["patios"],
  );

  const result = await service.resolveForActor({ tenantId, userId });

  assert.ok(getRolePermissions("manager").includes("financial_institutions:read" as Permission), "pré-condição: a ação existe no papel");
  assert.ok(!getRolePermissions("manager").includes("screen:registry.financialInstitutions" as Permission), "pré-condição: o papel moderno NÃO tem a chave de tela por SQL");
  assert.ok(result.permissions.includes("screen:registry.financialInstitutions"), "derivação junta a chave de tela ao efetivo");
});

test("T-01 (CA-01) resolvedor persistente: field_technician moderno também deriva screen:registry.financialInstitutions com módulo patios", async () => {
  const tenantId = "t-01-ft";
  const userId = "u-01-ft";
  const roleId = "role-field-technician";

  const service = new PersistentAuthorizationService(
    { listByUserForTenant: async () => [{ role: { id: roleId, key: "field_technician" } }] },
    {
      listPermissionsByRoleId: async (assignedRoleId) =>
        assignedRoleId === roleId
          ? getRolePermissions("field_technician").map((key) => ({ permission: { key } }))
          : [],
    },
    { findStatusForTenant: async () => ({ status: "active" }) },
    { listByUserForTenant: async () => [] },
    () => new Date("2026-12-16T12:00:00Z"),
    async () => ["patios"],
  );

  const result = await service.resolveForActor({ tenantId, userId });

  assert.ok(getRolePermissions("field_technician").includes("financial_institutions:read" as Permission), "pré-condição: a ação existe no papel de campo");
  assert.ok(!getRolePermissions("field_technician").includes("screen:registry.financialInstitutions" as Permission), "pré-condição: o papel de campo NÃO tem a chave de tela web por SQL");
  assert.ok(result.permissions.includes("screen:registry.financialInstitutions"), "derivação junta a chave de tela ao efetivo do field_technician");
});

// -----------------------------------------------------------------------------------------------
// T-01 (CA-01) · camada 3 — rota de menu HTTP (a fusão do navigation.routes.ts em produção).
// -----------------------------------------------------------------------------------------------
test("T-01 (CA-01) menu HTTP: manager moderno vê financeiras por derivação; tela só-de-módulo aparece por módulo; controle nega sem módulo", async () => {
  const cleanup: Array<() => Promise<void>> = [];
  try {
    // manager com a AÇÃO mas sem a CHAVE de tela (o estado real do papel moderno por SQL).
    const managerResolver: PersistentAuthorizationResolver = async () => ({
      roles: ["manager"],
      permissions: ["financial_institutions:read"],
      source: "persistent_rbac",
    });

    const patiosService = fakeCoreSaasService(["patios"]);
    const customersService = fakeCoreSaasService(["customers"]);
    const emptyService = fakeCoreSaasService([]);

    const patiosBase = await withNavigationApiForService(patiosService, managerResolver, async (baseUrl) => {
      const response = await requestMenu(baseUrl, "tenant");
      assert.equal(response.status, 200);
      assert.deepEqual(
        response.body.data.map((item: { id: string }) => item.id).filter((id: string) => id === "registry.financialInstitutions"),
        ["registry.financialInstitutions"],
        "módulo patios + ação deriva a chave de tela e o item entra no menu",
      );
    });
    void patiosBase;

    // Segundo papel moderno exigido pelo T-01 (CA-01): field_technician tem a AÇÃO
    // `financial_institutions:read` mas nunca recebeu a chave web por SQL — passa pela rota HTTP
    // do menu só pela derivação (mesmo contrato do manager, sem grant web explícito).
    const fieldTechnicianResolver: PersistentAuthorizationResolver = async () => ({
      roles: ["field_technician"],
      permissions: ["financial_institutions:read"],
      source: "persistent_rbac",
    });
    await withNavigationApiForService(patiosService, fieldTechnicianResolver, async (baseUrl) => {
      const response = await requestMenu(baseUrl, "tenant");
      assert.equal(response.status, 200);
      assert.equal(
        response.body.data.some((item: { id: string }) => item.id === "registry.financialInstitutions"),
        true,
        "field_technician moderno (sem chave de tela por SQL) vê financeiras pela derivação",
      );
    });

    // Controle: sem módulo, a tela não entra (derivação exige módulo ativo).
    await withNavigationApiForService(emptyService, managerResolver, async (baseUrl) => {
      const response = await requestMenu(baseUrl, "tenant");
      assert.equal(response.status, 200);
      assert.equal(
        response.body.data.some((item: { id: string }) => item.id === "registry.financialInstitutions"),
        false,
        "sem o módulo patios, financeiras não entra no menu",
      );
    });

    // Errata-1 end-to-end: papel sem ação ALGUMA ainda vê a tela só-de-módulo (customers).
    const moduleOnlyResolver: PersistentAuthorizationResolver = async () => ({
      roles: ["manager"],
      permissions: [],
      source: "persistent_rbac",
    });
    await withNavigationApiForService(customersService, moduleOnlyResolver, async (baseUrl) => {
      const response = await requestMenu(baseUrl, "tenant");
      assert.equal(response.status, 200);
      assert.equal(
        response.body.data.some((item: { id: string }) => item.id === "registry.customers"),
        true,
        "Errata-1: tela só-de-módulo (customers) deriva pelo módulo sozinho no menu",
      );
    });
  } finally {
    for (const close of cleanup) await close();
  }
});

// -----------------------------------------------------------------------------------------------
// T-02 (CA-02, SEM N:1) — deny vence; allow de tela não concede ação; revogado/expirado restaura.
// -----------------------------------------------------------------------------------------------
test("T-02 (CA-02) deny de tela vence a derivação para qualquer papel (incl. tenant_admin)", async () => {
  const tenantId = "t-02";
  const now = new Date("2026-12-16T12:00:00Z");
  const adminRoleId = "role-tenant-admin";

  // tenant_admin é liberado do born-block e recebe a ação; mesmo assim o deny individual vence a tela derivada.
  const service = new PersistentAuthorizationService(
    { listByUserForTenant: async () => [{ role: { id: adminRoleId, key: "tenant_admin" } }] },
    {
      listPermissionsByRoleId: async (roleId) =>
        roleId === adminRoleId ? ["financial_institutions:read"].map((key) => ({ permission: { key } })) : [],
    },
    { findStatusForTenant: async () => ({ status: "active" }) },
    {
      listByUserForTenant: async () => [
        grant("deny", "screen:registry.financialInstitutions", now),
      ],
    },
    () => now,
    async () => ["patios"],
  );

  const result = await service.resolveForActor({ tenantId, userId: "u-admin" });

  assert.ok(!result.permissions.includes("screen:registry.financialInstitutions"), "deny de tela derruba a chave derivada");
  assert.ok(result.deniedPermissions?.includes("screen:registry.financialInstitutions" as Permission), "a negação vigente sai em deniedPermissions");
});

test("T-02 (CA-02) allow de tela NÃO concede a ação da tela", async () => {
  const tenantId = "t-02b";
  const now = new Date("2026-12-16T12:00:00Z");
  const viewerRoleId = "role-viewer";

  const service = new PersistentAuthorizationService(
    { listByUserForTenant: async () => [{ role: { id: viewerRoleId, key: "viewer" } }] },
    { listPermissionsByRoleId: async () => [] },
    { findStatusForTenant: async () => ({ status: "active" }) },
    {
      listByUserForTenant: async () => [
        // allow de tela concedido individualmente (com expiração, como o validador exige).
        { effect: "allow", starts_at: now, expires_at: new Date("2027-01-01T00:00:00Z"), revoked_at: null, permission: { key: "screen:registry.financialInstitutions" } },
      ],
    },
    () => now,
    async () => ["patios"],
  );

  const result = await service.resolveForActor({ tenantId, userId: "u-viewer" });

  assert.ok(result.permissions.includes("screen:registry.financialInstitutions"), "o allow individual concede a chave de tela");
  assert.ok(!result.permissions.includes("financial_institutions:read"), "a ação NÃO é concedida por derivação nem pelo allow de tela");
});

test("T-02 (CA-02) revogado/expirado restaura o padrão derivado", async () => {
  const tenantId = "t-02c";
  const now = new Date("2026-12-16T12:00:00Z");
  const managerRoleId = "role-manager";

  const base = () => ({
    userRoles: { listByUserForTenant: async () => [{ role: { id: managerRoleId, key: "manager" } }] },
    roles: {
      listPermissionsByRoleId: async (roleId: string) =>
        roleId === managerRoleId ? ["financial_institutions:read"].map((key) => ({ permission: { key } })) : [],
    },
    users: { findStatusForTenant: async () => ({ status: "active" }) },
    now: () => now,
    modules: async () => ["patios"],
  });

  // deny REVOGADO (revoked_at não-nulo) — não conta, e a derivação devolve a chave.
  const revokedService = new PersistentAuthorizationService(
    base().userRoles,
    base().roles,
    base().users,
    {
      listByUserForTenant: async () => [
        { effect: "deny", starts_at: now, expires_at: null, revoked_at: new Date("2026-12-16T11:00:00Z"), permission: { key: "screen:registry.financialInstitutions" } },
      ],
    },
    base().now,
    base().modules,
  );
  const revoked = await revokedService.resolveForActor({ tenantId, userId: "u-revoked" });
  assert.ok(revoked.permissions.includes("screen:registry.financialInstitutions"), "deny revogado não trava a derivação");

  // deny EXPIRADO (expires_at no passado) — idem.
  const expiredService = new PersistentAuthorizationService(
    base().userRoles,
    base().roles,
    base().users,
    {
      listByUserForTenant: async () => [
        { effect: "deny", starts_at: new Date("2026-12-01T00:00:00Z"), expires_at: new Date("2026-12-02T00:00:00Z"), revoked_at: null, permission: { key: "screen:registry.financialInstitutions" } },
      ],
    },
    base().now,
    base().modules,
  );
  const expired = await expiredService.resolveForActor({ tenantId, userId: "u-expired" });
  assert.ok(expired.permissions.includes("screen:registry.financialInstitutions"), "deny expirado não trava a derivação");
});

// -----------------------------------------------------------------------------------------------
// P925-01 (CA-01/CA-02) — uma chave governa a tela; negação individual derruba SÓ a tela correspondente.
// -----------------------------------------------------------------------------------------------
test("P925-01 (CA-01/CA-02) negar a chave individual remove a tela do efetivo e do menu — toda tela multi-caminho, enumerada por código", () => {
  // Enumera POR CÓDIGO (não à mão) toda tela de tenant cujo gate diverge da própria chave
  // `screen:${id}` — a tela alcançável por mais de uma chave.
  const divergentes = SCREEN_ACCESS_CATALOG.filter(
    (entry) =>
      !entry.id.startsWith("platform.") &&
      (entry.gatePermissions.length !== 1 || entry.gatePermissions[0] !== entry.permission),
  );

  // Sonda da conferência: para cada tela divergente, negue SÓ a chave individual e prove que a tela
  // correspondente desaparece do efetivo e do menu — sem esconder a vizinha que compartilhava o gate.
  for (const target of divergentes) {
    // Vizinhas = telas de tenant que compartilham AO MENOS um gate com a alvo.
    const group = SCREEN_ACCESS_CATALOG.filter(
      (entry) =>
        !entry.id.startsWith("platform.") &&
        entry.gatePermissions.some((gate) => target.gatePermissions.includes(gate)),
    );
    const allActions = [...new Set(group.flatMap((entry) => entry.actionPermissions))];
    const allModules = [...new Set(group.flatMap((entry) => entry.modules))];

    const derived = deriveScreenPermissions(allActions, allModules);
    assert.ok(
      derived.includes(target.permission),
      `${target.id}: a derivação emite a chave individual screen:${target.id} (não uma chave compartilhada)`,
    );

    // deny da chave individual: a chave some do efetivo...
    const effective = derived.filter((key) => key !== target.permission);
    assert.ok(
      !effective.includes(target.permission),
      `${target.id}: negar a chave individual remove a chave do efetivo`,
    );

    // ...e a tela some do menu (sonda getMenuForCurrentUser).
    const menu = getMenuForCurrentUser({
      userId: "u-p925",
      tenantId: "t-p925",
      roles: ["manager"],
      permissions: [...allActions, ...effective],
      enabledModules: allModules,
    });
    assert.ok(
      !menu.some((item) => item.path === target.path),
      `${target.id}: negar a chave individual remove a tela do menu`,
    );

    // Isolamento: a vizinha que compartilhava o gate permanece visível (a negação não vaza).
    for (const neighbor of group) {
      if (neighbor.id === target.id) continue;
      assert.ok(
        menu.some((item) => item.path === neighbor.path),
        `${neighbor.id}: permanece no menu após negar ${target.id} (negação individual não vaza)`,
      );
    }
  }

  // Invariante do conserto: nenhuma tela de tenant pode declarar gate diferente da própria chave.
  assert.deepEqual(
    divergentes.map((entry) => entry.id),
    [],
    "P925-01: nenhuma tela pode ter gate diferente da própria screen:${id} (uma chave governa a tela)",
  );
});

// -----------------------------------------------------------------------------------------------
// Arnês local.
// -----------------------------------------------------------------------------------------------
function grant(effect: "allow" | "deny", key: string, now: Date) {
  return {
    effect,
    starts_at: now,
    expires_at: effect === "allow" ? new Date("2027-01-01T00:00:00Z") : null,
    revoked_at: null,
    permission: { key },
  };
}

function fakeCoreSaasService(modules: readonly string[]): ICoreSaasService {
  return {
    getTenantForActor: async () => ({
      id: TENANT_ID,
      name: "fixture",
      status: "active",
      modules,
      createdAt: new Date("2026-12-01T00:00:00Z"),
    }),
  } as unknown as ICoreSaasService;
}

async function withNavigationApiForService(
  service: ICoreSaasService,
  resolveAuthorization: PersistentAuthorizationResolver,
  callback: (baseUrl: string) => Promise<unknown>,
): Promise<Server> {
  const app = express();
  app.use(
    "/api/v1/navigation",
    attachAuthenticatedActor(),
    createNavigationRouter(service, { resolveAuthorization }),
  );
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    await callback(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
  return server;
}

async function requestMenu(baseUrl: string, scope: string) {
  const token = await signAccessToken({
    user_id: `usr-${TENANT_ID}`,
    tenant_id: TENANT_ID,
    email: "manager@example.com",
    roles: ["manager"],
  });
  const response = await fetch(`${baseUrl}/api/v1/navigation/menu?scope=${scope}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  return { status: response.status, body: (await response.json()) as { data: unknown[] } };
}