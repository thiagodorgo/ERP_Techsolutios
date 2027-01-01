import assert from "node:assert/strict";
import test from "node:test";
import { elements, installMiniDom, MiniDomElement, propsOf, text } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: MiniDomElement });
const React = await import("react");
(globalThis as { React?: typeof React }).React = React;
const { createRoot } = await import("react-dom/client");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider, PermissionSnapshotProvider, usePermissions } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

for (const mode of ["view", "use"] as const) {
  test(`C01-1 · tela aberta pelo perfil permite conceder ${mode}`, async () => {
    const { UserScreenAccessDialog } = await import("../src/modules/users/components/UserScreenAccessDialog");
    const posts: Record<string, unknown>[] = [];
    globalThis.fetch = async (_input, init) => {
      if (init?.method === "POST") posts.push(JSON.parse(String(init.body)));
      return Response.json({ data: { target: { state: "active" }, modules: [], screens: [{
        screenId: "telemetry.rastreamento", label: "Rastreamento", moduleLabel: "Telemetria",
        adjustable: true, default: "open", result: "open", adjustment: "none", adjustmentId: null,
        adjustmentExpiresAt: null, blockedByAction: false, canGrantView: true, canGrantUse: true,
        canBlock: true, canRestore: true, requiresExpiration: false,
      }] } });
    };
    const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
    const root = createRoot(container as unknown as Element);
    const find = (predicate: (el: MiniDomElement) => boolean) => elements(container, predicate)[0];
    try {
      await React.act(async () => root.render(React.createElement(UserScreenAccessDialog, {
        user: { id: "target", name: "Operador", email: "operator@example.test", roles: ["operator"], status: "active", createdAt: "2027-01-01T00:00:00Z" },
        context: { tenantId: "organization" }, canAdjust: true, onClose: () => undefined,
      })));
      const row = find((el) => el.localName === "tr" && el.getAttribute("aria-label")?.startsWith("Rastreamento ·") === true);
      assert.ok(row);
      await React.act(async () => row.click());
      const action = find((el) => el.localName === "select" && elements(el, (option) => option.localName === "option" && propsOf(option).value === "allow").length > 0);
      assert.ok(action, "tela já aberta precisa oferecer liberação Ver/Usar além de bloquear");
      await React.act(async () => (propsOf(action).onChange as (event: unknown) => void)({ target: { value: "allow" } }));
      const access = find((el) => el.localName === "select" && elements(el, (option) => option.localName === "option" && propsOf(option).value === mode).length > 0);
      assert.ok(access, "escolha de modalidade alcançável");
      await React.act(async () => (propsOf(access).onChange as (event: unknown) => void)({ target: { value: mode } }));
      const reason = find((el) => el.localName === "input" && (propsOf(el).type ?? "text") === "text");
      await React.act(async () => (propsOf(reason).onChange as (event: unknown) => void)({ target: { value: "Ajuste individual do trabalho" } }));
      const form = find((el) => el.localName === "form");
      await React.act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
      const confirm = find((el) => el.localName === "button" && text(el) === "Confirmar");
      assert.ok(confirm);
      await React.act(async () => confirm.click());
      assert.equal(posts.length, 1);
      assert.equal(posts[0].permission, "screen:telemetry.rastreamento");
      assert.equal(posts[0].effect, "allow");
      assert.equal(posts[0].accessMode, mode);
      assert.equal(posts[0].expiresAt, null);
    } finally {
      await React.act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    }
  });
}

function Decision() {
  const { can } = usePermissions();
  return React.createElement("span", null, `${can("inventory_items:read") ? "VER" : "SEM LEITURA"} / ${can("inventory_items:create") ? "GRAVAR" : "SEM ESCRITA"}`);
}

test("T-WEB-3 · mudança de ações na mesma credencial relê o menu efetivo", async () => {
  dom.storage.clear();
  const session = { ...mockSession, tenant: { id: "organization", name: "Organização" }, user: { ...mockSession.user,
    roles: ["Operador Logistico" as const], backendRoles: ["operator"], permissions: ["inventory_items:create"] } };
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "organization", tenantName: "Organização", role: "Operador Logistico" }));
  setStoredAuthSession(session);
  let calls = 0;
  let effectivePermissions = ["inventory_items:read"];
  globalThis.fetch = async () => {
    calls += 1;
    return Response.json({ data: [], metadata: { effectivePermissions, allowedScreenPermissions: [] } });
  };
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  try {
    await React.act(async () => root.render(React.createElement(AuthProvider, null,
      React.createElement(TenantProvider, null, React.createElement(PermissionProvider, null, React.createElement(Decision))))));
    assert.equal(calls, 1);
    assert.equal(text(container), "VER / SEM ESCRITA");
    effectivePermissions = [];
    await React.act(async () => setStoredAuthSession({ ...session, user: { ...session.user, permissions: [] } }));
    assert.equal(calls, 2);
    assert.equal(text(container), "SEM LEITURA / SEM ESCRITA");
  } finally {
    await React.act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  }
});

test("T-WEB-4 · plataforma mantém ação nominal do login sem contexto organizacional", async () => {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["Super Admin"], backendRoles: ["platform_admin"], permissions: ["inventory_items:read"] } });
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  try {
    await React.act(async () => root.render(React.createElement(AuthProvider, null,
      React.createElement(TenantProvider, null, React.createElement(PermissionProvider, null, React.createElement(Decision))))));
    assert.equal(text(container), "VER / SEM ESCRITA");
  } finally {
    await React.act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  }
});

test("T-WEB-1 · ações efetivas da navegação substituem ações antigas do login", async () => {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["Operador Logistico"], backendRoles: ["operator"], permissions: ["inventory_items:create"] } });
  globalThis.fetch = async () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } });
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const render = async (effectivePermissions?: string[], loading = false) => {
    await React.act(async () => root.render(React.createElement(AuthProvider, null,
      React.createElement(TenantProvider, null, React.createElement(PermissionSnapshotProvider, {
        navigation: { effectivePermissions, allowedScreenPermissions: [], loading, error: null, refetch: async () => undefined },
        children: React.createElement(Decision),
      })))));
  };
  try {
    await render(["inventory_items:read"]);
    assert.equal(text(container), "VER / SEM ESCRITA");
    await render([]);
    assert.equal(text(container), "SEM LEITURA / SEM ESCRITA");
    await render(undefined);
    assert.equal(text(container), "SEM LEITURA / GRAVAR", "sem a decisão do servidor valem as ações do login, nunca mais que elas");
    await render(["inventory_items:read", "inventory_items:create"], true);
    assert.equal(text(container), "SEM LEITURA / GRAVAR", "decisão ainda carregando não libera nada além do login");
  } finally {
    await React.act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  }
});

test("T-WEB-2 · diálogo existente envia Ver/Usar e módulo, sem prazo fora de dinheiro", async () => {
  const { UserScreenAccessDialog } = await import("../src/modules/users/components/UserScreenAccessDialog");
  const posts: Record<string, unknown>[] = [];
  globalThis.fetch = async (_input, init) => {
    if (init?.method === "POST") posts.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify({ data: { target: { state: "active" },
      modules: [{ key: "telemetry", label: "Telemetria", canGrantView: true, canGrantUse: true, requiresExpiration: false }],
      screens: [{ screenId: "telemetry.rastreamento", label: "Telemetria", moduleLabel: "Telemetria", moduleKeys: ["telemetry"],
        adjustable: true, default: "closed", adjustment: "none", adjustmentId: null, adjustmentExpiresAt: null,
        result: "closed", blockedByAction: false, canGrantView: true, canGrantUse: true, canBlock: true,
        canRestore: true, requiresExpiration: false }],
    } }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  try {
    await React.act(async () => root.render(React.createElement(UserScreenAccessDialog, {
      user: { id: "target", name: "Operador", email: "operator@example.test", roles: ["operator"], status: "active", createdAt: "2027-01-01T00:00:00Z" },
      context: { tenantId: "organization" }, canAdjust: true, onClose: () => undefined,
    })));
    const find = (predicate: (el: MiniDomElement) => boolean) => elements(container, predicate)[0];
    const row = find((el) => el.localName === "tr" && el.getAttribute("aria-label")?.startsWith("Telemetria ·") === true);
    assert.ok(row);
    await React.act(async () => row.click());
    const mode = find((el) => el.localName === "select" && elements(el, (option) => option.localName === "option" && propsOf(option).value === "use").length > 0);
    assert.ok(mode, "escolha Ver/Usar");
    await React.act(async () => (propsOf(mode).onChange as (event: unknown) => void)({ target: { value: "use" } }));
    const scope = find((el) => el.localName === "select" && elements(el, (option) => option.localName === "option" && propsOf(option).value === "telemetry").length > 0);
    assert.ok(scope, "módulo inteiro na tela existente");
    await React.act(async () => (propsOf(scope).onChange as (event: unknown) => void)({ target: { value: "telemetry" } }));
    const reason = find((el) => el.localName === "input" && (propsOf(el).type ?? "text") === "text");
    assert.ok(reason);
    await React.act(async () => (propsOf(reason).onChange as (event: unknown) => void)({ target: { value: "Acesso para trabalho" } }));
    const form = find((el) => el.localName === "form");
    assert.ok(form);
    await React.act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
    const confirm = find((el) => el.localName === "button" && text(el) === "Confirmar");
    assert.ok(confirm, "prazo não financeiro é opcional");
    await React.act(async () => confirm.click());
    assert.equal(posts.length, 1);
    assert.equal(posts[0].accessMode, "use");
    assert.equal(posts[0].moduleKey, "telemetry");
    assert.equal(posts[0].expiresAt, null);
  } finally {
    await React.act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  }
});

test("T-WEB-5 · capacidade individual do gestor vale com alcance geral não gerenciável", async () => {
  globalThis.fetch = async () => Response.json({ data: { target: { state: "active" }, modules: [], screens: [{
    screenId: "telemetry.rastreamento", label: "Rastreamento", moduleLabel: "Telemetria", moduleKeys: ["telemetry"],
    adjustable: true, default: "closed", adjustment: "none", adjustmentId: null, adjustmentExpiresAt: null,
    result: "closed", blockedByAction: false, canGrantView: true, canGrantUse: true, canBlock: true,
    canRestore: true, requiresExpiration: false,
  }] } });
  const { UserScreenAccessDialog } = await import("../src/modules/users/components/UserScreenAccessDialog");
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  try {
    await React.act(async () => root.render(React.createElement(UserScreenAccessDialog, {
      user: { id: "manager", name: "Gestor do grupo", email: "manager@example.test", roles: ["tenant_admin"], status: "active", createdAt: "2027-01-01T00:00:00Z" },
      context: { tenantId: "organization" }, canAdjust: false, onClose: () => undefined,
    })));
    const row = elements(container, (el) => el.localName === "tr" && el.getAttribute("aria-label")?.startsWith("Rastreamento ·") === true)[0];
    assert.ok(row);
    await React.act(async () => row.click());
    assert.equal(elements(container, (el) => el.localName === "form").length, 1, "a capacidade calculada pelo servidor autoriza o formulário");
    assert.doesNotMatch(text(container), /Seu perfil só consulta/);
  } finally {
    await React.act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  }
});

test("T-WEB-6 · endereço da plataforma espera os acessos antes de desviar a pessoa da organização", async () => {
  const { MemoryRouter, Route, Routes } = await import("react-router-dom");
  const { PlatformGuard } = await import("../src/guards/PlatformGuard");
  dom.storage.clear();
  const session = { ...mockSession, tenant: { id: "organization", name: "Organização" }, user: { ...mockSession.user,
    roles: ["Admin Tenant" as const], backendRoles: ["tenant_admin"], permissions: ["dashboard:read"] } };
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "organization", tenantName: "Organização", role: "Admin Tenant" }));
  setStoredAuthSession(session);
  let answer: (response: Response) => void = () => undefined;
  globalThis.fetch = () => new Promise<Response>((resolve) => { answer = resolve; });
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const h = React.createElement;
  try {
    await React.act(async () => root.render(h(MemoryRouter, { initialEntries: ["/platform/tenants"] },
      h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(Routes, null,
        h(Route, { path: "/platform/tenants", element: h(PlatformGuard, null, "CONSOLE") }),
        h(Route, { path: "/dashboard", element: "INICIO" }),
        h(Route, { path: "/select-context", element: "ESCOLHA" }),
      )))))));
    assert.equal(text(container), "", "enquanto os acessos carregam, nem console nem desvio");
    await React.act(async () => answer(Response.json({ data: [], metadata: { effectivePermissions: ["dashboard:read"], allowedScreenPermissions: [] } })));
    assert.equal(text(container), "INICIO");
  } finally {
    await React.act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  }
});
