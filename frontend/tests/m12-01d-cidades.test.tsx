import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";
import { pagedList } from "./helpers/paged-list";

// M12-01d — Cidades atendidas: o que a parte visual do bloco acrescentou à tela já padronizada (sem conexão, recusa do
// servidor, resposta atrasada, busca que sai com um clique, total do servidor e a janela em paisagem).
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();
const React = await import("react");
const { createElement: h, act } = React;
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSessionForEmail } = await import("../src/mocks/auth/context");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { CitiesPage } = await import("../src/modules/registry/cities/pages/CitiesPage");

const session = mockSessionForEmail("gestor.web@techsolutions.example");
const city = (id: string, name: string, uf = "SP") => ({ id, kind: "MUNICIPIO", code: "3550308", name, uf, version: "2024", isAttended: true, createdAt: "2026-06-01T12:00:00.000Z" });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
/** A lista inteira, servida em páginas como no servidor. */
const paged = (url: string, data: readonly unknown[]) => { const { items, pagination } = pagedList(url, data); return json(200, { data: items, pagination }); };
const vilas = (total: number) => Array.from({ length: total }, (_, index) => city(`v${index}`, `Vila ${index}`));
const page = (data: unknown[], total = data.length) => json(200, { data, pagination: { limit: 100, offset: 0, total } });

async function settle() {
  for (let i = 0; i < 8; i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

function setOnline(value: boolean) {
  Object.defineProperty(globalThis.navigator, "onLine", { configurable: true, get: () => value });
}

async function mount(respond: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  setOnline(true);
  const permissions = ["geographic:read", "geographic:manage"];
  dom.storage.clear();
  dom.intervals.length = 0;
  setStoredAuthSession({ ...session, user: { ...session.user, permissions } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-1", tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Gestor Operacional", permissions, enabledModules: ["dashboard"], scope: "tenant" }));
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => respond(String(input), init)) as typeof fetch;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(h(MemoryRouter, { initialEntries: ["/cadastros/cidades"] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(CitiesPage)))))));
  await settle();
  return {
    container,
    tick: async () => { await act(async () => { for (const interval of dom.intervals) interval.fn?.(); }); await settle(); },
    net: async (online: boolean) => {
      setOnline(online);
      await act(async () => { dom.win.dispatchEvent({ type: online ? "online" : "offline" }); });
      await settle();
    },
    unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); setOnline(true); },
  };
}

const byClass = (root: MiniDomNode, cls: string) => elements(root, (el) => (el.getAttribute("class") ?? "").split(/\s+/).includes(cls));
const rows = (root: MiniDomNode) => byClass(root, "pat-ab-row");
const state = (root: MiniDomNode, tone: string) => elements(root, (el) => el.getAttribute("data-state") === tone);
const button = (root: MiniDomNode, label: string) => elements(root, (el) => el.localName === "button" && text(el).trim() === label)[0];
async function press(el: MiniDomElement | undefined) {
  assert.ok(el, "elemento ausente");
  await act(async () => el.click());
  await settle();
}

test("sem conexão: com lista carregada avisa e mantém; sem nada carregado diz sem conexão; ao voltar recarrega", async () => {
  let failing = false;
  let calls = 0;
  const view = await mount(() => { calls += 1; return failing ? json(500, {}) : page([city("c1", "Campinas Teste")]); });
  try {
    await view.net(false);
    assert.equal(state(view.container, "offline").length, 1);
    assert.equal(rows(view.container).length, 1);
    const before = calls;
    await view.net(true);
    assert.ok(calls > before, "voltar a conexão recarrega");
    assert.equal(state(view.container, "offline").length, 0);
  } finally { await view.unmount(); }

  failing = true;
  const empty = await mount(() => json(500, {}));
  try {
    await empty.net(false);
    assert.match(text(empty.container), /Sem conexão/);
    assert.doesNotMatch(text(empty.container), /Não foi possível carregar|Nenhuma cidade atendida/);
  } finally { await empty.unmount(); }
});

test("recusa do servidor é acesso não permitido, não erro nem lista vazia", async () => {
  const view = await mount(() => json(403, { error: { message: "forbidden" } }));
  try {
    assert.equal(state(view.container, "forbidden").length, 1);
    assert.equal(state(view.container, "error").length, 0);
    assert.equal(button(view.container, "Nova cidade"), undefined);
  } finally { await view.unmount(); }
});

test("resposta atrasada de uma consulta antiga não passa por cima da mais nova", async () => {
  const pending: ((response: Response) => void)[] = [];
  let hold = false;
  const view = await mount(() => (hold ? new Promise<Response>((resolve) => pending.push(resolve)) : page([city("c1", "Inicial")])));
  try {
    hold = true;
    await view.tick();
    await view.tick();
    assert.equal(pending.length, 1, "com uma recarga pendente, o relógio não abre outra");
    await view.net(true);
    assert.equal(pending.length, 2, "a volta da conexão consulta de novo, com a antiga ainda no ar");
    await act(async () => pending[1]!(page([city("c2", "Recente")])));
    await settle();
    await act(async () => pending[0]!(page([city("c3", "Antiga")])));
    await settle();
    assert.match(text(view.container), /Recente/);
    assert.doesNotMatch(text(view.container), /Antiga/);
  } finally { await view.unmount(); }
});

test("busca vira filtro que sai com um clique e o cartão Atendidas usa o total do servidor", async () => {
  const view = await mount((url) => paged(url, [city("c1", "Campinas Teste"), ...vilas(148), city("c2", "Santos Teste")]));
  try {
    const atendidas = elements(view.container, (el) => el.localName === "button" && el.getAttribute("aria-label") === "Atendidas")[0];
    assert.match(text(atendidas), /^150/);
    // A busca fica na barra lateral: a tela entrega os itens dela e a escolha aplica o filtro.
    const { findPaletteItems } = await import("../src/components/command-palette/sources");
    const found = await findPaletteItems("Santos");
    assert.deepEqual(found.map((item) => item.id), ["c2"]);
    await act(async () => found[0]!.open());
    await settle();
    assert.equal(rows(view.container).length, 1);
    assert.match(text(view.container), /Filtro: Busca: Santos/);
    await press(elements(view.container, (el) => el.getAttribute("aria-label") === "Limpar filtro")[0]);
    assert.ok(rows(view.container).length > 1, "sem o filtro a lista volta");
  } finally { await view.unmount(); }
});

test("editar abre a janela em paisagem e envia só o que mudou", async () => {
  const sent: unknown[] = [];
  const view = await mount((url, init) => {
    if (init?.method === "PATCH") { sent.push(JSON.parse(String(init.body))); return json(200, { data: city("c1", "Campinas Nova") }); }
    return page([city("c1", "Campinas Teste")]);
  });
  try {
    await press(rows(view.container)[0]);
    await press(button(view.container, "Editar"));
    assert.equal(byClass(view.container, "ui-modal--lg").length, 1);
    assert.equal(byClass(view.container, "cidade-janela").length, 1);
    const name = elements(view.container, (el) => el.localName === "input" && el.getAttribute("id") === "city-field-name")[0]!;
    await act(async () => (propsOf(name).onChange as (event: unknown) => void)({ target: { value: "Campinas Nova" } }));
    await act(async () => (propsOf(byClass(view.container, "cidade-janela")[0]!).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
    await settle();
    assert.deepEqual(sent, [{ name: "Campinas Nova" }]);
  } finally { await view.unmount(); }
});

const estados = (root: MiniDomNode) => elements(root, (el) => el.localName === "button" && el.getAttribute("aria-label") === "Estados")[0];

test("o cartão Estados conta as UFs atendidas e leva ao gráfico, sem filtrar a lista", async () => {
  const view = await mount(() => page([city("c1", "Campinas Teste"), city("c2", "Santos Teste"), city("c3", "Niterói Teste", "RJ")]));
  try {
    assert.match(text(estados(view.container)!), /^2Estados/);
    await press(estados(view.container));
    assert.equal(rows(view.container).length, 3);
    assert.equal(dom.doc.activeElement.getAttribute("data-testid"), "cidades-por-uf");
    assert.equal(estados(view.container)?.getAttribute("aria-pressed"), "false");

    const ufSp = () => elements(view.container, (el) => el.localName === "button" && el.getAttribute("data-alvo") === "SP")[0];
    await press(ufSp());
    assert.equal(estados(view.container)?.getAttribute("aria-pressed"), "true");
    assert.equal(rows(view.container).length, 2);

    await press(ufSp());
    assert.equal(estados(view.container)?.getAttribute("aria-pressed"), "false");
    assert.equal(rows(view.container).length, 3);
  } finally { await view.unmount(); }
});

test("o cartão Estados conta a lista inteira, inclusive a segunda página; se ela falha, não mostra número", async () => {
  const cities = [...vilas(100), city("c2", "Niterói Teste", "RJ")];
  const view = await mount((url) => paged(url, cities));
  try {
    assert.match(text(estados(view.container)!), /^2Estados/);
    assert.doesNotMatch(text(view.container), /lista parcial/);
  } finally { await view.unmount(); }

  const failed = await mount((url) => (url.includes("offset=100") ? json(500, {}) : paged(url, cities)));
  try {
    assert.match(text(estados(failed.container)!), /^—Estados/);
    assert.equal(state(failed.container, "error").length, 1);
    assert.equal(rows(failed.container).length, 0, "a parte lida não passa pela lista inteira");
  } finally { await failed.unmount(); }
});
