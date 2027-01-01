import assert from "node:assert/strict";
import test from "node:test";

import React, { Suspense, type ReactElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";

// D-DONO-2912-BUSCA-SO-O-QUE-ENXERGA — para cada papel do catálogo, com as permissões reais e os módulos ligados e
// desligados, a busca oferece EXATAMENTE os itens do menu da pessoa cuja rota abre. "Abre" é medido renderizando o
// elemento de cada rota do App.tsx real (com as guardas dele), não por uma segunda tabela escrita no teste.

process.env.VITE_USE_MOCKS = "false";

const storage = new Map<string, string>();
const localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => void storage.set(key, value),
  removeItem: (key: string) => void storage.delete(key),
};
Object.assign(globalThis, {
  localStorage,
  window: {
    localStorage,
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => true,
    location: { pathname: "/", search: "" },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  },
});

const { MemoryRouter, Outlet, Route, Routes } = await import("react-router-dom");
const { App } = await import("../src/App");
const { buildCommandDestinations, filterDestinations, openableNav } = await import("../src/components/command-palette/logic");
const { canOpenDestination, platformDestinations } = await import("../src/components/command-palette/route-access");
const { MODULE_NAV, buildSidebarNav, computeHiddenNavPaths, MVP_NAV_PATHS } = await import("../src/layouts/appSidebarNav");
const { platformMenuGroups } = await import("../src/navigation/platformNavigation");
const { canPermission } = await import("../src/providers/permission-logic");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { PermissionSnapshotProvider, PlatformPermissionScope } = await import("../src/providers/PermissionProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { resolveFrontendRoles } = await import("../src/modules/auth/auth.adapter");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { getGovernedNavigationPaths, getMenuForCurrentUser } = await import("../../src/modules/navigation/navigation.service");
const { composeEffectiveScreenPermissions } = await import("../../src/modules/navigation/screen-access.registry");
const { NAVIGATION_REGISTRY } = await import("../../src/modules/navigation/navigation.registry");
const { DEFAULT_ROLES, ROLE_PERMISSIONS } = await import("../../src/modules/core-saas/permissions/catalog");
// Relatórios que se guardam dentro da própria página (a rota não tem guarda): a tela é montada de verdade.
const { StockCustodyPage } = await import("../src/modules/stock-custody/pages/StockCustodyPage");
const { BillingReportPage } = await import("../src/modules/billing-report/BillingReportPage");
const { NotificationEdictPage } = await import("../src/modules/notification-edict/pages/NotificationEdictPage");

const h = React.createElement;

// ── Rotas do App.tsx real ──
const routes = new Map<string, ReactElement>();
function collect(node: ReactNode): void {
  React.Children.forEach(node, (child) => {
    if (!React.isValidElement(child)) return;
    const props = child.props as { path?: string; element?: ReactElement; children?: ReactNode };
    if (child.type === Route && props.path && props.element) routes.set(props.path, props.element);
    collect(props.children);
  });
}
collect(App());
routes.set("/relatorios/estoque", h(StockCustodyPage));
routes.set("/relatorios/faturamento", h(BillingReportPage));
routes.set("/relatorios/edital-notificacao", h(NotificationEdictPage));

const SELF_GUARDED = new Set(["/relatorios/estoque", "/relatorios/faturamento", "/relatorios/edital-notificacao"]);

type Session = {
  readonly role: string;
  readonly roles: ReturnType<typeof resolveFrontendRoles>;
  readonly permissions: readonly string[];
};

function sessionOf(role: string): Session {
  return { role, roles: resolveFrontendRoles([role]), permissions: [...(ROLE_PERMISSIONS as Record<string, readonly string[]>)[role]!] };
}

const MODULES = [...new Set(NAVIGATION_REGISTRY.flatMap((item) => item.requiredModules ?? []))].sort();
const VARIANTS: readonly (readonly [string, readonly string[]])[] = [
  ["todos ligados", MODULES],
  ["todos desligados", []],
  ...MODULES.map((off) => [`sem ${off}`, MODULES.filter((key) => key !== off)] as const),
];

function menuOf(session: Session, enabledModules: readonly string[]) {
  const permissions = composeEffectiveScreenPermissions(session.permissions, enabledModules);
  const items = getMenuForCurrentUser({ userId: "u-sintetico", tenantId: "org-sintetica", roles: [session.role], permissions, enabledModules });
  return { items, governedPaths: getGovernedNavigationPaths(), enabledModules, permissions };
}

function permissionSnapshot(menu: ReturnType<typeof menuOf>) {
  return { effectivePermissions: [...menu.permissions], allowedScreenPermissions: menu.permissions.filter((key) => key.startsWith("screen:")), loading: false, error: null, refetch: async () => {} };
}

function open(path: string, session: Session, menu: ReturnType<typeof menuOf>, platform: boolean): boolean {
  const route = path.split("?")[0]!;
  const element = routes.get(route);
  assert.ok(element, `rota ${route} não existe no App.tsx`);
  storage.clear();
  setStoredAuthSession({
    ...mockSession,
    user: { ...mockSession.user, roles: session.roles, backendRoles: [session.role], permissions: [...session.permissions] } as typeof mockSession.user,
  });
  const reportSession = { backendRoles: [session.role], permissions: menu.permissions, menu };
  const page = h(Suspense, { fallback: "ABRIU" }, element);
  const html = renderToString(
    h(AuthProvider, null, h(TenantProvider, null, h(PermissionSnapshotProvider, { navigation: permissionSnapshot(menu) },
      h(MemoryRouter, { initialEntries: [path] },
        h(Routes, null,
          h(Route, { element: h(Outlet, { context: { reportSession, navigationLoading: false } }) },
            h(Route, { path: "*", element: platform ? h(PlatformPermissionScope, null, page) : page }))))))),
  );
  // A guarda diz "Acesso não autorizado". As três telas de relatório se guardam por dentro, com "Acesso não permitido"
  // (nas outras, essa frase pode ser só de um bloco da tela, como no Dashboard).
  return !html.includes("Acesso não autorizado") && !(SELF_GUARDED.has(route) && html.includes("Acesso não permitido"));
}

function canOf(session: Session, menu: ReturnType<typeof menuOf>) {
  const allowedScreenPermissions = new Set(permissionSnapshot(menu).allowedScreenPermissions);
  return (permission: string) => canPermission(permission, { roles: session.roles, permissions: menu.permissions, allowedScreenPermissions });
}

function menuPaths(session: Session, menu: ReturnType<typeof menuOf>, groupPanel: number) {
  const reportSession = { backendRoles: [session.role], permissions: menu.permissions, menu };
  const hidden = computeHiddenNavPaths(menu.items, menu.governedPaths, menu.permissions, [session.role]);
  return buildSidebarNav(session.roles, hidden, groupPanel, Object.keys(MODULE_NAV), reportSession).flatMap((group) => group.items.map((item) => item.path));
}

test("o controle: a medição enxerga a guarda negando e abrindo", () => {
  const none: Session = { role: "viewer", roles: [], permissions: [] };
  const all = sessionOf("tenant_admin");
  assert.equal(open("/finance", none, menuOf(none, MODULES), false), false);
  assert.equal(open("/finance", all, menuOf(all, MODULES), false), true);
  assert.equal(open("/relatorios/estoque", none, menuOf(none, MODULES), false), false);
});

test("ERP: para cada papel e cada combinação de módulos, a busca = itens do menu cuja rota abre", () => {
  const divergences = new Set<string>();
  let offered = 0;
  const cache = new Map<string, boolean>();
  for (const role of DEFAULT_ROLES) {
    const session = sessionOf(role);
    for (const [variant, modules] of VARIANTS) {
      const menu = menuOf(session, modules);
      const reportSession = { backendRoles: [role], permissions: menu.permissions, menu };
      const inMenu = [...new Set(menuPaths(session, menu, 2))];
      const expected = inMenu.filter((path) => {
        const key = `${role}|${path}|${variant}`;
        if (!cache.has(key)) cache.set(key, open(path, session, menu, false));
        if (!cache.get(key)) divergences.add(`${path} × ${role}`);
        return cache.get(key);
      });
      const palette = buildCommandDestinations(session.roles, canOf(session, menu), reportSession, 2).map((item) => item.path);
      assert.deepEqual([...palette].sort(), [...expected].sort(), `${role} (${variant})`);
      offered += palette.length;
    }
  }
  assert.ok(offered > 1000, `a varredura ofereceu destinos de verdade (${offered})`);
  console.log(`# destinos conferidos: ${offered}; papéis: ${DEFAULT_ROLES.length}; combinações de módulos: ${VARIANTS.length}`);
  console.log(`# no menu e a rota nega (ficam fora da busca): ${[...divergences].sort().join(" | ") || "nenhum"}`);
});

test("Plataforma: a busca = itens do menu do console cuja rota abre", () => {
  const divergences: string[] = [];
  let offered = 0;
  for (const role of DEFAULT_ROLES) {
    const session = sessionOf(role);
    const access = { roles: [...session.roles], permissions: [...session.permissions] };
    const groups = platformMenuGroups(access);
    const menu = menuOf(session, MODULES);
    const expected = groups.flatMap((group) => group.items.map((item) => item.path)).filter((path) => {
      const opens = open(path, session, menu, true);
      if (!opens) divergences.push(`${path} × ${role}`);
      return opens;
    });
    assert.deepEqual(platformDestinations(groups, access).map((item) => item.path), expected, role);
    offered += expected.length;
  }
  assert.ok(offered > 0);
  console.log(`# console: ${offered} destinos; no menu e a rota nega: ${divergences.join(" | ") || "nenhum"}`);
});

test("destino sem regra conhecida não é oferecido; todo caminho do menu tem rota", () => {
  assert.equal(canOpenDestination("/destino-novo-sem-regra", { can: () => true }), false);
  assert.equal(canOpenDestination("/toString", { can: () => true }), false);
  for (const path of MVP_NAV_PATHS) assert.ok(routes.has(path.split("?")[0]!), `menu sem rota: ${path}`);
});

test("operador de pátio procurando o financeiro só acha o que ele abre", () => {
  const session = sessionOf("legacy_yard_operator");
  const menu = menuOf(session, MODULES);
  const reportSession = { backendRoles: [session.role], permissions: menu.permissions, menu };
  const palette = buildCommandDestinations(session.roles, canOf(session, menu), reportSession, 2);
  const found: Record<string, string[]> = {};
  for (const query of ["financeiro", "contas", "caixa", "títulos"]) {
    const results = filterDestinations(palette, query);
    for (const result of results) assert.equal(open(result.path, session, menu, false), true, `${query}: ${result.path}`);
    found[query] = results.map((result) => result.path);
  }
  const paths = palette.map((item) => item.path);
  assert.equal(session.permissions.includes("financial_entries:read"), false, "o caso só vale com um operador sem o financeiro");
  for (const path of ["/finance", "/finance?aba=rec", "/finance?aba=pag", "/finance/cheques", "/finance/fechamento", "/finance/repasses", "/relatorios/financeiro", "/relatorios/recebimentos", "/relatorios/faturamento"]) {
    assert.equal(paths.includes(path), false, path);
  }
  assert.deepEqual(found["financeiro"], []);
  assert.deepEqual(found["títulos"], []);
  console.log(`# operador de pátio: ${JSON.stringify(found)}`);
});

test("menu lateral: para cada perfil, só os itens cuja rota abre, pela mesma decisão da busca", () => {
  let removed = 0;
  for (const role of DEFAULT_ROLES) {
    const session = sessionOf(role);
    const menu = menuOf(session, MODULES);
    const reportSession = { backendRoles: [role], permissions: menu.permissions, menu };
    const hidden = computeHiddenNavPaths(menu.items, menu.governedPaths, menu.permissions, [role]);
    const before = buildSidebarNav(session.roles, hidden, 2, Object.keys(MODULE_NAV), reportSession);
    const after = openableNav(before, canOf(session, menu), reportSession);
    const paths = after.flatMap((group) => group.items.map((item) => item.path));
    removed += before.flatMap((group) => group.items).length - paths.length;
    for (const path of paths) assert.equal(open(path, session, menu, false), true, `${role}: ${path} está no menu e a rota nega`);
    assert.ok(after.every((group) => group.items.length > 0), `${role}: grupo vazio no menu`);
    assert.deepEqual(
      [...new Set(paths)].sort(),
      buildCommandDestinations(session.roles, canOf(session, menu), reportSession, 2).map((item) => item.path).sort(),
      `${role}: menu e busca`,
    );
  }
  assert.ok(removed > 0, "o caso só vale se o filtro tirar algum item que a rota nega");
});

test("relatórios governados desaparecem da busca e dos atalhos quando a URL fecha", () => {
  const session = sessionOf("tenant_admin");
  const all = menuOf(session, MODULES);
  const fallback: ReturnType<typeof menuOf> = {
    ...all, items: [], governedPaths: [], enabledModules: [],
    permissions: session.permissions.filter((key) => !key.startsWith("screen:")),
  };
  for (const [path, moduleKey] of [
    ["/relatorios/financeiro", "finance"],
    ["/relatorios/recebimentos", "finance"],
    ["/relatorios/autoridade-mensal", "finance"],
    ["/relatorios/remocoes", "patios"],
  ] as const) {
    const disabled = menuOf(session, MODULES.filter((key) => key !== moduleKey));
    for (const [menu, expected] of [
      [all, true],
      [disabled, false],
      [fallback, false],
    ] as const) {
      const reportSession = { backendRoles: [session.role], permissions: menu.permissions, menu };
      const can = canOf(session, menu);
      assert.equal(open(path, session, menu, false), expected, `URL ${path}`);
      assert.equal(canOpenDestination(path, { can, session: reportSession }), expected, `atalho ${path}`);
      const offered = buildCommandDestinations(session.roles, can, reportSession).some((item) => item.path === path);
      assert.equal(offered, expected, `busca ${path}`);
    }
  }
});

test("Recebimentos e distribuição: menu, rota e busca abrem só com reports:read e reports:money:read", () => {
  const path = "/relatorios/recebimentos";
  const key = "screen:reports.paymentReceipts";
  const seen = (session: Session, enabledModules: readonly string[] = MODULES, denied: readonly string[] = []) => {
    const permissions = composeEffectiveScreenPermissions(session.permissions, enabledModules, denied);
    const items = getMenuForCurrentUser({ userId: "u-sintetico", tenantId: "org-sintetica", roles: [session.role], permissions, enabledModules, deniedPermissions: denied });
    const menu = { items, governedPaths: getGovernedNavigationPaths(), enabledModules, permissions };
    const reportSession = { backendRoles: [session.role], permissions, menu };
    return [
      items.some((item) => item.path === path),
      menuPaths(session, menu, 2).includes(path),
      open(path, session, menu, false),
      buildCommandDestinations(session.roles, canOf(session, menu), reportSession, 2).some((item) => item.path === path),
    ];
  };
  const with_ = (permissions: readonly string[]): Session => ({ ...sessionOf("manager"), permissions });
  const yes = [true, true, true, true];
  const no = [false, false, false, false];
  assert.deepEqual(seen(with_(["reports:read", "reports:money:read"])), yes, "com as duas");
  assert.deepEqual(seen(with_(["reports:read"])), no, "sem valores");
  assert.deepEqual(seen(with_(["reports:money:read"])), no, "sem relatórios");
  assert.deepEqual(seen(with_([])), no, "sem nenhuma");
  assert.deepEqual(seen(with_([key])), no, "a chave de tela sozinha não abre nada");
  assert.deepEqual(seen(with_(["reports:read", "reports:money:read"]), MODULES.filter((item) => item !== "finance")), no, "sem o módulo Financeiro");
  assert.deepEqual(seen(with_(["reports:read", "reports:money:read"]), MODULES, [key]), no, "a chave negada à pessoa fecha a tela");

  const opened: string[] = [];
  for (const role of DEFAULT_ROLES) {
    const session = sessionOf(role);
    assert.equal(session.permissions.includes(key), false, `${role} não recebe a chave`);
    const both = ["reports:read", "reports:money:read"].every((permission) => session.permissions.includes(permission));
    const [server, , route] = seen(session);
    if (server || route) { assert.ok(both, `${role} abriu sem as duas leituras`); opened.push(role); }
  }
  console.log(`# recebimentos abre para: ${opened.sort().join(" ")}`);
  assert.ok(opened.length > 0);
});
