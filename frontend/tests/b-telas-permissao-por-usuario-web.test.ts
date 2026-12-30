import assert from "node:assert/strict";
import test from "node:test";

import { canPermission, hasAnyPermission, type PermissionDecisionInput } from "../src/providers/permission-logic";

// B-TELAS-PERMISSAO-POR-USUARIO-b (T-05/T-E6, parte pura) — o predicado único de tela: `screen:*` decide SÓ
// pelo conjunto efetivo vindo do menu (deny já aplicado, derivação incluída), SEM bypass de administrador de
// plataforma. As ações usam as chaves efetivas do login.

const adminInput: PermissionDecisionInput = {
  roles: ["Super Admin"],
  permissions: ["platform:tenants:read"],
  allowedScreenPermissions: new Set<string>(),
};

test("tela derivada no conjunto efetivo abre (manager moderno sem a chave no login)", () => {
  const input: PermissionDecisionInput = {
    roles: ["Gestor Operacional"],
    permissions: ["vehicles:read"], // a chave vem derivada do menu, NÃO do login
    allowedScreenPermissions: new Set(["screen:registry.vehicles"]),
  };
  assert.equal(canPermission("screen:registry.vehicles", input), true);
  assert.equal(canPermission("vehicles:read", input), true);
});

test("deny de tela vence até para administrador de plataforma (sem bypass em screen:*)", () => {
  // A chave NÃO está no conjunto efetivo → negada, mesmo com papel Super Admin e platform:tenants:read.
  assert.equal(canPermission("screen:registry.vehicles", adminInput), false);
  assert.equal(canPermission("screen:impound_settlement", adminInput), false);
});

test("chave legacy de tela respeita o conjunto efetivo (presente → abre, ausente → fecha)", () => {
  const withKey: PermissionDecisionInput = {
    roles: [],
    permissions: [],
    allowedScreenPermissions: new Set(["screen:impound_settlement", "screen:patios.cash"]),
  };
  assert.equal(canPermission("screen:impound_settlement", withKey), true);
  assert.equal(canPermission("screen:patios.cash", withKey), true);
  assert.equal(canPermission("screen:finance.fiscalDocuments", withKey), false);
});

test("tela e ação exigem as chaves efetivas mesmo com papel de plataforma", () => {
  assert.equal(canPermission("financial_entries:read", adminInput), false);
  assert.equal(canPermission("screen:anything", adminInput), false);
  const plain: PermissionDecisionInput = { roles: ["Financeiro"], permissions: [], allowedScreenPermissions: new Set() };
  assert.equal(canPermission("some_unknown_action", plain), false);
});

test("hasAny mistura tela e ação dos respectivos conjuntos efetivos", () => {
  const input: PermissionDecisionInput = {
    roles: ["Financeiro"],
    permissions: ["financial_entries:read"],
    allowedScreenPermissions: new Set(["screen:finance.payouts"]),
  };
  assert.equal(hasAnyPermission(["screen:finance.payouts"], input), true);
  assert.equal(hasAnyPermission(["screen:finance.statement", "financial_entries:read"], input), true);
  assert.equal(hasAnyPermission(["screen:finance.statement"], input), false);
});

test("conjunto efetivo vazio (menu em carregamento ou erro) é fail-closed para toda tela", () => {
  const empty: PermissionDecisionInput = { roles: ["Super Admin"], permissions: ["platform:tenants:read"], allowedScreenPermissions: new Set() };
  assert.equal(hasAnyPermission(["screen:registry.vehicles"], empty), false);
  assert.equal(canPermission("screen:registry.vehicles", empty), false);
});
test("T-AC-AUDITORIA-PLATAFORMA · acesso a organizações não concede auditoria financeira", () => {
  assert.equal(hasAnyPermission(["audit.read"], adminInput), false);
  assert.equal(hasAnyPermission(["audit.read"], {
    ...adminInput,
    permissions: [...adminInput.permissions, "audit.read"],
  }), true);
});

test("T-AC-DESTINOS · menu, busca e rota direta usam a mesma autorização efetiva", async () => {
  const { navigationScreenAllows } = await import("../src/modules/navigation/navigation-screen.access");
  const { canOpenDestination } = await import("../src/components/command-palette/route-access");
  const path = "/work-orders";
  const screenRoutes = [
    { id: "operations.workOrders", paths: [path] },
    { id: "operations.workOrderCreate", paths: [`${path}/new`] },
    { id: "operations.workOrderDetail", paths: [`${path}/:workOrderId`] },
    { id: "finance.dashboard", paths: ["/finance"] },
    { id: "finance.statement", paths: ["/finance?aba=extrato"] },
  ];
  const permissions = ["work_orders:read", "work_orders:create"];
  const menu = {
    items: [{ path }],
    governedPaths: [path],
    enabledModules: ["work_orders"],
    screenRoutes,
    allowedScreenIds: ["operations.workOrderDetail", "finance.dashboard"],
  };
  const can = (permission: string) => permissions.includes(permission);
  assert.equal(navigationScreenAllows(menu, path), false);
  assert.equal(canOpenDestination(path, { can, session: { permissions, menu } }), false);
  assert.equal(navigationScreenAllows(menu, `${path}/new`), false);
  assert.equal(navigationScreenAllows(menu, `${path}/exemplo`), true);
  assert.equal(navigationScreenAllows(menu, "/finance?aba=ext"), false);

  const allowed = { ...menu, allowedScreenIds: [...menu.allowedScreenIds, "operations.workOrders"] };
  assert.equal(navigationScreenAllows(allowed, path), true);
  assert.equal(canOpenDestination(path, { can, session: { permissions, menu: allowed } }), true);
});

test("T-AC-G1 · menu vazio ou sem metadados fecha rota direta, barra lateral e busca", async () => {
  const { navigationScreenAllows } = await import("../src/modules/navigation/navigation-screen.access");
  const { buildSidebarNav } = await import("../src/layouts/appSidebarNav");
  const { buildCommandDestinations, openableNav } = await import("../src/components/command-palette/logic");
  const roles = ["Gestor Operacional"];
  const permissions = ["dashboard:read", "work_orders:read"];
  const can = (permission: string) => permissions.includes(permission);
  const dashboard = { path: "/dashboard", status: "implemented" };
  const empty = { items: [], governedPaths: [], enabledModules: [], allowedScreenIds: [], screenRoutes: [] };
  const menus = [
    empty,
    { ...empty, governedPaths: [dashboard.path], allowedScreenIds: ["dashboard"],
      screenRoutes: [{ id: "dashboard", paths: [dashboard.path] }] },
    { ...empty, items: [dashboard] },
  ];
  for (const menu of menus) {
    const session = { permissions, menu };
    assert.deepEqual({
      route: navigationScreenAllows(menu, dashboard.path),
      sidebar: openableNav(buildSidebarNav(roles, new Set(), null, [], session), can, session),
      search: buildCommandDestinations(roles, can, session),
    }, { route: false, sidebar: [], search: [] });
  }
  assert.equal(navigationScreenAllows({ ...empty, items: [dashboard], governedPaths: [dashboard.path] }, dashboard.path), true);
});
