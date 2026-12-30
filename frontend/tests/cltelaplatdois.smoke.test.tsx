import assert from "node:assert/strict";
import test from "node:test";

import React, { type ReactElement } from "react";
import { MemoryRouter } from "react-router-dom";

import { elements, hasClass, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-PADRAO-ONDAS-WEB fatias 3F (resto) e 3G — Plataforma e Configurações no padrão. Telas montadas de verdade,
// provedores reais, dublê só na fronteira HTTP.

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const { createRoot } = await import("react-dom/client");
const { Route, Routes, useNavigate } = await import("react-router-dom");
const { PlatformHealthPage } = await import("../src/modules/platform/pages/PlatformHealthPage");
const { PlatformTenantModulesPage } = await import("../src/modules/platform/pages/PlatformTenantModulesPage");
const { PlatformApisPage } = await import("../src/modules/platform/pages/PlatformApisPage");
const { PlatformAuditPage } = await import("../src/modules/platform/pages/PlatformAuditPage");
const { PlatformPlansModulesPage } = await import("../src/modules/platform/pages/PlatformPlansModulesPage");
const { PlatformSettingsPage } = await import("../src/modules/platform/pages/PlatformSettingsPage");
const { TenantSettingsPage } = await import("../src/modules/settings/pages/TenantSettingsPage");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act = (React as unknown as { act: ActFn }).act;
const settle = async () => { for (let step = 0; step < 8; step += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const ok = (data: unknown) => json(200, { data });

type Fetcher = (url: string, method: string) => Response | Promise<Response>;
let go: (path: string) => void = () => {};
function Probe() {
  go = useNavigate();
  return null;
}

async function mount(path: string, route: string, page: ReactElement, permissions: readonly string[], fetcher: Fetcher, role = "Super Admin") {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: [role], permissions: [...permissions] } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-a", tenantName: "Alfa", tenantStatus: "active", role, permissions, enabledModules: ["tenant-admin"], scope: "tenant" }));
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => fetcher(String(input), init?.method ?? "GET")) as typeof fetch;
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(
    <MemoryRouter initialEntries={[path]}>
      <AuthProvider><TenantProvider><PermissionProvider>
        <Probe />
        <Routes><Route path={route} element={page} /></Routes>
      </PermissionProvider></TenantProvider></AuthProvider>
    </MemoryRouter>,
  ));
  await settle();
  return { container, unmount: async () => { await act(async () => root.unmount()); container.parentNode?.removeChild(container); } };
}

const byClass = (root: MiniDomElement, cls: string) => elements(root, (el) => hasClass(el, cls));
const state = (root: MiniDomElement, tone: string) => elements(root, (el) => el.getAttribute("data-state") === tone);
const button = (root: MiniDomElement, label: string) => elements(root, (el) => el.localName === "button" && text(el).trim() === label)[0];
const press = async (target: MiniDomElement) => { await act(async () => target.click()); await settle(); };
const header = (root: MiniDomElement, title: string) => {
  assert.equal(byClass(root, "pat-page-header").length, 1, "cabeçalho da biblioteca");
  assert.equal(text(byClass(root, "pat-page-header__title")[0]), title);
  assert.equal(byClass(root, "page-heading").length, 0);
};
const tick = async () => {
  const interval = [...dom.intervals].reverse().find((item) => item.fn !== null);
  assert.ok(interval?.fn);
  await act(async () => interval.fn?.());
  await settle();
};

// ── Saúde do Sistema ─────────────────────────────────────────────────────────
const HEALTH = { status: "not_ready", version: "2.1.0", commit: "abc", checks: { postgres: { status: "up", latencyMs: 11 }, redis: { status: "down", latencyMs: 40 }, worker: { status: "healthy", ageSeconds: 3 } } };
const health = (fetcher: Fetcher) => mount("/platform/health", "/platform/health", <PlatformHealthPage />, ["platform:health:read"], fetcher);
const rows = (root: MiniDomElement) => byClass(root, "pat-ab-row");
const cards = (root: MiniDomElement) => byClass(root, "pat-kpi");

test("saúde: cabeçalho, linha sem botão que abre um detalhe por clique e por teclado", async () => {
  const page = await health(() => json(200, HEALTH));
  header(page.container, "Saúde do Sistema");
  assert.equal(rows(page.container).length, 3);
  for (const row of rows(page.container)) assert.equal(elements(row, (el) => el.localName === "button").length, 0);
  assert.doesNotMatch(text(page.container), /Tempo de resposta11 ms/);
  await press(rows(page.container)[0]);
  assert.match(text(page.container), /Tempo de resposta11 ms/);
  const onKeyDown = () => propsOf(rows(page.container)[1]).onKeyDown as (event: unknown) => void;
  for (const key of ["Enter", " "]) {
    const self = rows(page.container)[1];
    await act(async () => onKeyDown()({ key, preventDefault() {}, stopPropagation() {}, target: self, currentTarget: self }));
    await settle();
  }
  assert.equal(byClass(page.container, "pat-ab-detail-grid").length, 0, "Enter abre o segundo (fechando o primeiro) e Espaço fecha");
  await page.unmount();
});

test("saúde: cartão filtra, chip limpa; gráfico entre os cartões e a lista filtra pela barra", async () => {
  const page = await health(() => json(200, HEALTH));
  assert.equal(cards(page.container).length, 3);
  assert.deepEqual(cards(page.container).map((card) => text(byClass(card, "pat-kpi__value")[0])), ["3", "2", "1"]);
  assert.equal(cards(page.container)[0].getAttribute("aria-pressed"), "true");
  await press(cards(page.container)[2]);
  assert.equal(rows(page.container).length, 1);
  assert.match(text(rows(page.container)[0]), /Memória rápida/);
  assert.match(text(page.container), /Filtro: Serviços indisponíveis/);
  await press(elements(page.container, (el) => el.getAttribute("aria-label") === "Limpar filtro")[0]);
  assert.equal(rows(page.container).length, 3);

  const all = elements(page.container, () => true);
  const bars = byClass(page.container, "ui-proportion-bars")[0];
  const at = (el: MiniDomElement) => all.indexOf(el);
  assert.ok(at(byClass(page.container, "pat-kpi-row")[0]) < at(bars) && at(bars) < at(byClass(page.container, "pat-ab-table")[0]), "cartões, gráfico, lista");

  await press(elements(bars, (el) => el.localName === "button")[0]);
  assert.equal(rows(page.container).length, 1);
  assert.match(text(rows(page.container)[0]), /Banco de dados/);
  assert.match(text(page.container), /Filtro: Serviço Banco de dados/);
  await page.unmount();
});

test("saúde: erro com nova tentativa, sem permissão, desatualizado e recusa na releitura", async () => {
  let status = 500;
  const page = await health(() => (status === 200 ? json(200, HEALTH) : json(status, {})));
  assert.equal(state(page.container, "error").length, 1);
  assert.equal(cards(page.container).length, 0, "erro sem dado não mostra número");
  status = 200;
  await press(button(page.container, "Tentar de novo"));
  assert.equal(rows(page.container).length, 3);
  status = 500;
  await tick();
  assert.equal(state(page.container, "stale").length, 1);
  assert.equal(rows(page.container).length, 3);
  status = 403;
  await tick();
  assert.equal(state(page.container, "forbidden").length, 1);
  assert.equal(rows(page.container).length, 0);
  assert.equal(cards(page.container).length, 0);
  await page.unmount();
});

// ── Módulos da Organização ───────────────────────────────────────────────────
const MODULES = [{ key: "vehicles", name: "Frota", description: "Veículos.", category: "Fase 2", status: "disabled", availableInPlan: true }];
const detail = { id: "org-a", name: "Alfa", slug: "alfa", status: "active", createdAt: "2026-12-01T12:00:00.000Z", moduleCount: 0, modules: [], users: [], subscription: null };
const modulesFetch = (override: (url: string) => Response | null = () => null): Fetcher => (url) => {
  const forced = override(url);
  if (forced) return forced;
  if (url.endsWith("/modules")) return ok(MODULES);
  if (url.endsWith("/detail")) return ok(detail);
  return ok({ id: url.split("/").pop(), name: url.endsWith("org-b") ? "Beta" : "Alfa", slug: "x", status: "active", createdAt: "2026-12-01T12:00:00.000Z", system: false, group: null, setup: { complete: true, missing: [] } });
};
const modules = (permissions: readonly string[], fetcher: Fetcher) => mount("/platform/tenants/org-a/modules", "/platform/tenants/:tenantId/modules", <PlatformTenantModulesPage />, permissions, fetcher);
const MANAGE = ["platform:tenants:read", "platform:modules:manage"];

test("módulos: cabeçalho da biblioteca; salvar só com a permissão de administrar módulos", async () => {
  const manager = await modules(MANAGE, modulesFetch());
  header(manager.container, "Módulos da Organização");
  assert.ok(button(manager.container, "Salvar alterações"));
  await manager.unmount();
  const reader = await modules(["platform:tenants:read"], modulesFetch());
  assert.equal(button(reader.container, "Salvar alterações"), undefined);
  await reader.unmount();
});

test("módulos: estados do padrão (vazio, erro, sem permissão, desatualizado)", async () => {
  const empty = await modules(MANAGE, modulesFetch((url) => (url.endsWith("/modules") ? ok([]) : null)));
  assert.equal(state(empty.container, "empty").length, 1);
  await empty.unmount();

  let broken = true;
  const failed = await modules(MANAGE, modulesFetch((url) => (broken && url.endsWith("/modules") ? json(500, {}) : null)));
  assert.equal(state(failed.container, "error").length, 1);
  broken = false;
  await press(button(failed.container, "Tentar de novo"));
  assert.match(text(failed.container), /Frota/);
  await failed.unmount();

  const refused = await modules(MANAGE, modulesFetch((url) => (url.endsWith("/modules") ? json(403, {}) : null)));
  assert.equal(state(refused.container, "forbidden").length, 1);
  await refused.unmount();

  let status = 200;
  const stale = await modules(MANAGE, modulesFetch((url) => (status !== 200 && url.endsWith("/detail") ? json(status, {}) : null)));
  status = 500;
  await tick();
  assert.equal(state(stale.container, "stale").length, 1);
  assert.match(text(stale.container), /Frota/);
  status = 403;
  await tick();
  assert.equal(state(stale.container, "forbidden").length, 1);
  assert.doesNotMatch(text(stale.container), /Frota/);
  await stale.unmount();
});

test("módulos: resposta atrasada de uma organização não aparece na outra", async () => {
  let release: (response: Response) => void = () => {};
  const late = new Promise<Response>((resolve) => { release = resolve; });
  const base = modulesFetch();
  const page = await modules(MANAGE, (url, method) => (url.endsWith("org-a/modules") ? late : base(url, method)));
  await act(async () => go("/platform/tenants/org-b/modules"));
  await settle();
  await act(async () => release(ok([{ ...MODULES[0], name: "Módulo da outra" }])));
  await settle();
  assert.match(text(page.container), /Beta/);
  assert.doesNotMatch(text(page.container), /Módulo da outra/);
  await page.unmount();
});

// ── Configurações da organização ─────────────────────────────────────────────
const SETTINGS = [{ key: "organization.business_name", value: "Alfa Ltda", category: "organization", description: null, updatedAt: null }];
const settings = (permissions: readonly string[], fetcher: Fetcher) => mount("/administrator/settings", "/administrator/settings", <TenantSettingsPage />, permissions, fetcher, "Auditor");
const onlyParams = (status: () => number): Fetcher => (url) => (url.includes("/tenant-settings") ? (status() === 200 ? ok(SETTINGS) : json(status(), {})) : json(500, {}));

test("configurações: cabeçalho, salvar só com a permissão de alterar", async () => {
  const editor = await settings(["tenant_settings:read", "tenant_settings:update"], onlyParams(() => 200));
  header(editor.container, "Configurações");
  assert.ok(button(editor.container, "Salvar"));
  await editor.unmount();
  const reader = await settings(["tenant_settings:read"], onlyParams(() => 200));
  assert.equal(button(reader.container, "Salvar"), undefined);
  assert.match(text(reader.container), /Somente leitura/);
  await reader.unmount();
});

test("configurações: erro, nova tentativa, desatualizado, recusa e vazio", async () => {
  let status = 500;
  const page = await settings(["tenant_settings:read"], onlyParams(() => status));
  assert.equal(state(page.container, "error").length, 1);
  status = 200;
  await press(button(page.container, "Tentar de novo"));
  assert.match(text(page.container), /Razão social/);
  status = 500;
  await tick();
  assert.equal(state(page.container, "stale").length, 1);
  assert.match(text(page.container), /Razão social/);
  status = 403;
  await tick();
  assert.equal(state(page.container, "forbidden").length, 1);
  assert.doesNotMatch(text(page.container), /Razão social/);
  await page.unmount();

  const empty = await settings(["tenant_settings:read"], (url) => (url.includes("/tenant-settings") ? ok([]) : json(500, {})));
  assert.equal(state(empty.container, "empty").length, 1);
  await empty.unmount();
});

// ── Paradas honestas ─────────────────────────────────────────────────────────
test("paradas honestas: cabeçalho da biblioteca e um estado do padrão, sem número", async () => {
  const stops: ReadonlyArray<readonly [ReactElement, string]> = [
    [<PlatformApisPage key="a" />, "APIs e Credenciais"],
    [<PlatformAuditPage key="b" />, "Auditoria da Plataforma"],
    [<PlatformPlansModulesPage key="c" />, "Planos e Módulos"],
    [<PlatformSettingsPage key="d" />, "Configurações da Plataforma"],
  ];
  for (const [element, title] of stops) {
    const page = await mount("/x", "/x", element, [], () => json(500, {}));
    header(page.container, title);
    assert.equal(state(page.container, "empty").length, 1);
    assert.doesNotMatch(text(page.container), /\d/);
    await page.unmount();
  }
});

test("P-RECUSA Configurações preserva texto digitado e avisa", async () => {
  let status = 200;
  const page = await settings(["tenant_settings:read", "tenant_settings:update"], (url) => url.includes("/tenant-settings") ? (status === 200 ? ok([...SETTINGS, { key: "organization.secret", value: "SEGREDO CARREGADO", category: "organization", description: "DESCRIÇÃO CARREGADA", updatedAt: null }]) : json(status, {})) : json(500, {}));
  try {
    const field = elements(page.container, (el) => el.getAttribute("id") === "tenant-setting-organization-business-name")[0];
    assert.ok(field);
    await act(async () => (propsOf(field).onChange as (event: unknown) => void)({ target: { value: "Rascunho preservado" } }));
    status = 403;
    await tick();
    const retained = elements(page.container, (el) => el.getAttribute("id") === "tenant-setting-organization-business-name")[0];
    assert.ok(retained);
    assert.equal(propsOf(retained).value, "Rascunho preservado");
    assert.doesNotMatch(text(page.container), /DESCRIÇÃO CARREGADA|SEGREDO CARREGADO/);
    assert.equal(elements(page.container, (el) => propsOf(el).value === "SEGREDO CARREGADO").length, 0);
    assert.match(text(page.container), /acesso/i);
  } finally { await page.unmount(); }
});

test("J1 G-01: 403 mantém apenas edição local após atualização bem-sucedida", async () => {
  let status = 200;
  let remote = "VALOR ORIGINAL DO SERVIDOR";
  let lastServed = "";
  const page = await settings(["tenant_settings:read", "tenant_settings:update"], (url) => {
    if (!url.includes("/tenant-settings")) return json(500, {});
    if (status === 200) lastServed = remote;
    return status === 200 ? ok([...SETTINGS, { key: "organization.secret", value: remote, category: "organization", description: null, updatedAt: null }]) : json(status, {});
  });
  const byValue = (value: string) => elements(page.container, (el) => propsOf(el).value === value);
  try {
    const field = elements(page.container, (el) => el.getAttribute("id") === "tenant-setting-organization-business-name")[0];
    assert.ok(field);
    assert.equal(byValue(remote).length, 1);
    await act(async () => (propsOf(field).onChange as (event: unknown) => void)({ target: { value: "Rascunho local" } }));
    remote = "NOVO VALOR DO SERVIDOR";
    await tick();
    assert.equal(lastServed, "NOVO VALOR DO SERVIDOR");
    status = 403;
    await tick();
    assert.match(text(page.container), /Acesso recusado/);
    assert.equal(byValue("Rascunho local").length, 1);
    const displayed = byValue("VALOR ORIGINAL DO SERVIDOR").map((el) => propsOf(el).value);
    assert.deepEqual(displayed, []);
  } finally { await page.unmount(); }
});
