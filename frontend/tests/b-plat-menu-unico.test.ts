import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { Activity, Cloud, LayoutDashboard, Receipt, Server } from "lucide-react";

import { elements, installMiniDom, text, type MiniDomElement } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();
const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => consoleErrors.push(args.map(String).join(" "));
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, []);
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Route, Routes } = await import("react-router-dom");
const { PermissionGuard } = await import("../src/guards/PermissionGuard");
const { PlatformLayout } = await import("../src/layouts/PlatformLayout");
const { platformMenuGroups } = await import("../src/navigation/platformNavigation");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { PermissionProvider, usePermissions } = await import("../src/providers/PermissionProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act = (React as unknown as { act: ActFn }).act;
const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, "../src");

const FULL_PLATFORM_ACCESS = {
  roles: ["Super Admin"],
  permissions: [
    "platform:health:read",
    "platform:tenants:read",
    "platform:cloud-cost-allocation:read",
    "platform:billing:read",
  ],
} as const;

function seed(permissions: readonly string[], roles: readonly string[] = ["Super Admin"]) {
  dom.storage.clear();
  setStoredAuthSession({
    ...mockSession,
    user: { ...mockSession.user, permissions: [...permissions], roles: [...roles] },
  });
}

function providers(child: unknown, path = "/platform/overview") {
  return h(MemoryRouter, { initialEntries: [path] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, child as never))));
}

async function mount(node: unknown) {
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(node as never));
  return {
    container: container as MiniDomElement,
    unmount: async () => {
      await act(async () => root.unmount());
      container.parentNode?.removeChild(container);
    },
  };
}

function layoutTree(child: unknown, path = "/platform/overview") {
  return providers(h(Routes, null, h(Route, { element: h(PlatformLayout) }, h(Route, { path, element: child as never }))), path);
}

test("B-PLAT-MENU-UNICO T-01 o PlatformLayout não declara itens de menu", () => {
  const layout = readFileSync(resolve(SRC, "layouts/PlatformLayout.tsx"), "utf8");
  assert.equal(layout.match(/path: "\/platform\//g)?.length ?? 0, 0);
  assert.match(layout, /platformMenuGroups/);
});

test("B-PLAT-MENU-UNICO T-02 o menu derivado é o de produção", () => {
  const groups = platformMenuGroups(FULL_PLATFORM_ACCESS);
  assert.deepEqual(groups.map((group) => [group.label, group.items.map((item) => item.id)]), [
    ["PRINCIPAL", ["platform-overview", "platform-tenants", "platform-cloud-billing", "platform-billing"]],
    ["PLATAFORMA", ["platform-health"]],
  ]);
  assert.deepEqual(groups.flatMap((group) => group.items.map((item) => item.iconComponent)), [LayoutDashboard, Server, Cloud, Receipt, Activity]);
});

test("B-PLAT-MENU-UNICO T-03 o PlatformLayout montado mostra os 5 itens em ordem", async () => {
  seed(FULL_PLATFORM_ACCESS.permissions);
  const mounted = await mount(layoutTree(h("div", null, "pagina")));
  try {
    // Só o menu: a engrenagem do cartão ("Minhas configurações") não é item de menu.
    const links = elements(mounted.container, (element) => element.localName === "nav").flatMap((nav) => elements(nav, (element) => element.localName === "a"));
    assert.deepEqual(links.map((link) => [text(link).trim(), link.getAttribute("href")]), [
      ["Visão Geral", "/platform/overview"],
      ["Organizações", "/platform/tenants"],
      ["Custo da nuvem", "/platform/cloud-billing"],
      ["Cobrança", "/platform/billing"],
      ["Saúde do Sistema", "/platform/health"],
    ]);
    assert.match(text(mounted.container), /Visão Geral/);
  } finally {
    await mounted.unmount();
  }
});

test("B-PLAT-MENU-UNICO T-04 item visível e rota pedem as mesmas chaves", () => {
  const app = readFileSync(resolve(SRC, "App.tsx"), "utf8");
  for (const item of platformMenuGroups(FULL_PLATFORM_ACCESS).flatMap((group) => group.items)) {
    const start = app.indexOf(`path="${item.path}"`);
    assert.notEqual(start, -1, `rota de ${item.id}`);
    const next = app.indexOf("<Route", start + 1);
    const route = app.slice(start, next === -1 ? undefined : next);
    const routePermissions = [...route.matchAll(/"(platform:[^"]+)"/g)].map((match) => match[1]);
    assert.deepEqual(routePermissions, item.requiredPermissions, item.id);
  }
});

test("B-PLAT-MENU-UNICO T-07 sem a chave no efetivo o item some do menu", async () => {
  const partial = { roles: ["Super Admin"], permissions: ["platform:health:read", "platform:tenants:read"] } as const;
  assert.deepEqual(platformMenuGroups(partial).flatMap((group) => group.items.map((item) => item.id)), ["platform-overview", "platform-tenants", "platform-health"]);
  assert.deepEqual(platformMenuGroups({ roles: [], permissions: FULL_PLATFORM_ACCESS.permissions }), []);
  assert.deepEqual(platformMenuGroups({ roles: ["Super Admin"], permissions: [] }), []);

  seed(partial.permissions);
  const mounted = await mount(layoutTree(h("div", null, "pagina")));
  try {
    const body = text(mounted.container);
    assert.doesNotMatch(body, /Custo da nuvem/);
    assert.doesNotMatch(body, /Cobrança/);
  } finally {
    await mounted.unmount();
  }
});

test("B-PLAT-MENU-UNICO T-08 sem a chave a rota do console nega", async () => {
  const page = h(PermissionGuard, { permissions: ["platform:billing:read"] }, h("div", null, "pagina"));
  seed(["platform:health:read"]);
  const denied = await mount(layoutTree(page));
  try {
    assert.match(text(denied.container), /Acesso não autorizado/);
    assert.doesNotMatch(text(denied.container), /pagina/);
  } finally {
    await denied.unmount();
  }

  seed(["platform:health:read", "platform:billing:read"]);
  const allowed = await mount(layoutTree(page));
  try {
    assert.match(text(allowed.container), /pagina/);
  } finally {
    await allowed.unmount();
  }

  seed(["platform:health:read"]);
  const outside = await mount(providers(page));
  try {
    // Fora do console também vale a chave da sessão, como no servidor: ser da plataforma não abre a rota sozinho.
    assert.match(text(outside.container), /Acesso não autorizado/);
    assert.doesNotMatch(text(outside.container), /pagina/);
  } finally {
    await outside.unmount();
  }
});

test("B-PLAT-MENU-UNICO T-09 dentro do console can() segue o efetivo", async () => {
  function Probe() {
    const { can } = usePermissions();
    return h("div", null, can("platform:tenants:suspend") ? "pode" : "nega");
  }
  seed(["platform:health:read"]);
  const denied = await mount(layoutTree(h(Probe)));
  try {
    assert.match(text(denied.container), /nega/);
  } finally {
    await denied.unmount();
  }
  seed(["platform:health:read", "platform:tenants:suspend"]);
  const allowed = await mount(layoutTree(h(Probe)));
  try {
    assert.match(text(allowed.container), /pode/);
  } finally {
    await allowed.unmount();
  }
});
