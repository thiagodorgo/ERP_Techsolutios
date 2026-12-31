import assert from "node:assert/strict";
import test from "node:test";
import { elements, installMiniDom } from "./helpers/mini-dom";
import { fixtureMenuResponse } from "./helpers/fixture-menu";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const { act, createElement: h } = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { FinancialClassificationsPage } = await import("../src/modules/registry/financial-classifications/pages/FinancialClassificationsPage");
const { findPaletteItems } = await import("../src/components/command-palette/sources");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider, useTenantContext } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
const { mockSession } = await import("../src/mocks/auth/context");

async function mount(permissions: string[], responseStatus = 200) {
  dom.storage.clear();
  setStoredSessionPermissions(mockSession, permissions);
  dom.win.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify({ tenantId: mockSession.tenant.id, tenantName: "Organização Exemplo", role: "manager", permissions, enabledModules: ["finance", "master_data"], scope: "tenant" }));
  const calls: { url: URL; method: string }[] = [];
  const previous = globalThis.fetch;
  let deferred = false;
  const pending: (() => void)[] = [];
  let switchContext: () => void = () => {};
  function ContextControl() {
    const { activeContext, setActiveContext } = useTenantContext();
    switchContext = () => { if (activeContext) setActiveContext({ ...activeContext, tenantId: "org-next", tenantName: "Outra organização" }); };
    return null;
  }
  globalThis.fetch = (async (input, init) => {
    const menu = fixtureMenuResponse(input, init?.method);
    if (menu) return menu;
    const url = new URL(String(input), "http://teste");
    calls.push({ url, method: init?.method ?? "GET" });
    if (deferred) await new Promise<void>((resolve) => pending.push(resolve));
    if (responseStatus >= 400) return new Response(JSON.stringify({ error: { code: "FORBIDDEN", message: "recusado" } }), { status: responseStatus, headers: { "content-type": "application/json" } });
    const item = { id: "cc-example", name: "Frota Exemplo", description: "Serviços", isActive: true, isGlobal: false, createdAt: "2026-12-30T12:00:00.000Z" };
    const body = url.pathname.endsWith("/usage") ? { data: { months: [], items: [] } } : { items: [item], pagination: { limit: 20, offset: 0, total: 1 } };
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(ContextControl), h(FinancialClassificationsPage)))))));
  return { container, calls, defer() { deferred = true; }, switchContext: () => switchContext(), async close() { await act(async () => { deferred = false; pending.splice(0).forEach((release) => release()); root.unmount(); }); dom.doc.body.removeChild(container); globalThis.fetch = previous; } };
}

test("Classificações: busca lateral usa a consulta existente e abre o detalhe encontrado", async () => {
  const app = await mount(["cost_centers:read", "screen:registry.financialClassifications"]);
  try {
    const tabs = elements(app.container, (el) => el.getAttribute("role") === "tab");
    assert.ok(tabs.length > 0);
    assert.ok(tabs.every((tab) => /\bui-button\b/.test(tab.getAttribute("class") ?? "")), "as abas mantêm o botão do sistema ao receber a classe de altura");
    assert.equal(elements(app.container, (el) => el.localName === "input" && (el.getAttribute("placeholder") ?? "").startsWith("Buscar pelo nome")).length, 0);
    const found = await findPaletteItems("Frota");
    assert.equal(found.length, 1);
    assert.equal(found[0]!.label, "Frota Exemplo");
    await act(async () => found[0]!.open());
    assert.ok(app.calls.some(({ url }) => url.pathname.endsWith("/cost-centers") && url.searchParams.get("search") === "Frota" && url.searchParams.get("offset") === "0"));
    const row = elements(app.container, (el) => el.getAttribute("data-row-key") === "cc-example")[0]!;
    assert.equal(row.getAttribute("aria-expanded"), "true");
    assert.equal(app.calls.filter((call) => call.method !== "GET").length, 0);
  } finally { await app.close(); }
});

test("Classificações: sem a chave da tela a busca não oferece itens nem faz nova consulta", async () => {
  const app = await mount(["cost_centers:read"]);
  try {
    const before = app.calls.length;
    assert.deepEqual(await findPaletteItems("Frota"), []);
    assert.equal(app.calls.length, before);
  } finally { await app.close(); }
});

test("Classificações: recusa do servidor oculta cadastro e mostra a ficha de acesso", async () => {
  const app = await mount(["cost_centers:read", "cost_centers:create", "screen:registry.financialClassifications"], 403);
  try {
    assert.equal(elements(app.container, (el) => el.getAttribute("data-state") === "forbidden").length, 1);
    assert.equal(elements(app.container, (el) => el.hasAttribute("data-row-key")).length, 0);
    assert.equal(elements(app.container, (el) => el.localName === "button" && (el.textContent ?? "").includes("Novo centro de custo")).length, 0);
    assert.deepEqual(await findPaletteItems("Frota"), []);
  } finally { await app.close(); }
});

test("Classificações: troca de organização retira a lista anterior durante a leitura", async () => {
  const app = await mount(["cost_centers:read", "screen:registry.financialClassifications"]);
  try {
    assert.equal(elements(app.container, (el) => el.hasAttribute("data-row-key")).length, 1);
    app.defer();
    await act(async () => app.switchContext());
    assert.equal(elements(app.container, (el) => el.hasAttribute("data-row-key")).length, 0);
  } finally { await app.close(); }
});
