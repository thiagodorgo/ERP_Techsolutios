import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, serialize, type MiniDomElement } from "./helpers/mini-dom";
import { pagedList } from "./helpers/paged-list";

// Tabela de Valores, Tarifas e Orçamentos no padrão: cabeçalho da biblioteca, cartões (e, nos Orçamentos, barras)
// que filtram, linha que abre o detalhe com as ações, os estados e o valor visível na tela estreita.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const { doc, intervals } = installMiniDom();

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const AT = "2026-06-01T12:00:00.000Z";

const TABLES = [
  { id: "tab-1", name: "Tabela Alfa", currency: "BRL", version: 1, status: "published", isActive: true, createdAt: AT, validFrom: AT },
  { id: "tab-2", name: "Tabela Beta", currency: "BRL", version: 2, status: "draft", isActive: true, createdAt: AT },
  { id: "tab-3", name: "Tabela Gama", currency: "BRL", version: 1, status: "archived", isActive: false, createdAt: AT },
];
const TARIFF = { priceTableId: "tab-1", currency: "BRL", origin: "Origem sintética", createdAt: AT, billingMode: "UNIT" };
const TARIFFS = [
  { ...TARIFF, id: "tar-1", unitPrice: 10, serviceCatalogId: "srv-1", isActive: true },
  { ...TARIFF, id: "tar-2", unitPrice: 20, serviceCatalogId: null, appliesToAllServices: false, legacyAllServices: true, isActive: true },
  { ...TARIFF, id: "tar-3", unitPrice: 30, serviceCatalogId: "srv-2", isActive: false },
];
const QUOTE = {
  workOrderId: null, customerId: null, frozenCurrency: "BRL", quantity: 1, priceSource: "manual", isActive: true, createdAt: AT, frozenAt: AT,
  vehiclePlate: "ABC1D23", version: 1, missingFields: [] as string[],
};
const QUOTES = [
  { ...QUOTE, id: "orc-1", serviceCatalogId: "srv-1", frozenUnitPrice: 250, frozenTotal: 250, status: "draft" },
  { ...QUOTE, id: "orc-2", serviceCatalogId: "srv-1", frozenUnitPrice: 100, frozenTotal: 100, status: "approved" },
  { ...QUOTE, id: "orc-3", serviceCatalogId: "srv-2", frozenUnitPrice: 70, frozenTotal: 70, status: "void" },
];

type Screen = "tables" | "tariffs" | "quotes";
const SCREENS = {
  tables: { list: "price-tables", items: TABLES, first: "tab-1", all: ["price_tables:read", "price_tables:create", "price_tables:update"], create: "Nova tabela", url: "/cadastros/tabelas-valores" },
  tariffs: { list: "tariffs", items: TARIFFS, first: "tar-1", all: ["tariffs:read", "tariffs:create", "tariffs:update"], create: "Nova tarifa", url: "/cadastros/tarifas" },
  quotes: { list: "service-quotes", items: QUOTES, first: "orc-1", all: ["service_quotes:read", "service_quotes:create", "service_quotes:update", "service_quotes:approve"], create: "Novo orçamento", url: "/operations/quotes" },
} as const;

type Mode = "ok" | "fail" | "refused";

async function montar(screen: Screen, cenario: { permissions?: readonly string[]; mode?: Mode; items?: readonly unknown[]; total?: number } = {}) {
  const spec = SCREENS[screen];
  const server = { mode: cenario.mode ?? ("ok" as Mode) };
  const items = cenario.items ?? spec.items;
  const page = (list: readonly unknown[], total = list.length) => json({ items: list, pagination: { limit: 100, offset: 0, total } });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost");
    const path = url.pathname.replace("/api/v1/", "");
    if (path === spec.list) {
      if (server.mode === "refused") return json({ error: { message: "sem acesso" } }, 403);
      if (server.mode === "fail") return json({ error: { message: "falhou" } }, 500);
      return cenario.total ? page(items, cenario.total) : json(pagedList(url, items));
    }
    if (path === "service-catalog") return page([{ id: "srv-1", name: "Remoção leve", isActive: true }, { id: "srv-2", name: "Remoção pesada", isActive: true }]);
    return page([]);
  }) as unknown as typeof fetch;

  const React = (await import("react")).default;
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { MemoryRouter } = await import("react-router-dom");
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const Page = screen === "tables"
    ? (await import("../src/modules/registry/price-tables/pages/TabelasValoresPage")).TabelasValoresPage
    : screen === "tariffs"
      ? (await import("../src/modules/registry/tariffs/pages/TarifasPage")).TarifasPage
      : (await import("../src/modules/registry/service-quotes/pages/OrcamentosPage")).OrcamentosPage;

  const permissions = [...(cenario.permissions ?? spec.all)];
  window.localStorage.clear();
  const session = mockSessionForEmail("gestor.web@techsolutions.example");
  setStoredSessionPermissions({ ...session, user: { ...session.user, roles: [] } }, permissions);
  window.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "ten-industrial-01", tenantName: "Organização", tenantStatus: "active", branchId: "fil-sp-01", branchName: "Filial",
    role: "Gestor Operacional", permissions, enabledModules: ["work-orders"], scope: "branch",
  }));

  intervals.length = 0;
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const esperar = async () => {
    for (let i = 0; i < 20; i += 1) await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  };
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[spec.url]}>
        <AuthProvider><TenantProvider><PermissionProvider><Page /></PermissionProvider></TenantProvider></AuthProvider>
      </MemoryRouter>,
    );
  });
  await esperar();

  const all = (match: (el: MiniDomElement) => boolean) => elements(container, match);
  const byClass = (cls: string) => all((el) => (el.getAttribute("class") ?? "").split(" ").includes(cls));
  const rows = () => all((el) => el.getAttribute("data-row-key") !== null);
  const rowKeys = () => rows().map((el) => el.getAttribute("data-row-key")).sort();
  const row = (key: string) => rows().find((el) => el.getAttribute("data-row-key") === key)!;
  const card = (label: string) => byClass("pat-kpi").find((el) => elements(el, (child) => child.getAttribute("class") === "pat-kpi__label")[0]?.textContent === label)!;
  const cardValue = (label: string) => elements(card(label), (el) => el.getAttribute("class") === "pat-kpi__value")[0]!.textContent;
  const state = (name: string) => all((el) => el.getAttribute("data-state") === name).length;
  const detail = () => byClass("pat-ab-detail-row")[0];
  const detailButtons = () => (detail() ? elements(detail()!, (el) => el.localName === "button").map((el) => el.textContent.trim()) : []);
  const clicar = async (alvo: MiniDomElement | undefined) => {
    assert.ok(alvo, "o alvo do clique existe");
    await act(async () => { alvo.click(); });
    await esperar();
  };
  const tecla = async (alvo: MiniDomElement, key: string) => {
    await act(async () => { (propsOf(alvo).onKeyDown as (e: unknown) => void)({ key, preventDefault() {} }); });
    await esperar();
  };
  const segundoPlano = async (mode: Mode) => {
    server.mode = mode;
    await act(async () => { for (const interval of intervals) interval.fn?.(); });
    await esperar();
  };
  const fechar = async () => {
    await act(async () => { root.unmount(); });
    doc.body.removeChild(container);
  };
  const headers = () => all((el) => el.localName === "th").map((el) => el.textContent);
  return { all, byClass, rows, rowKeys, row, card, cardValue, state, detail, detailButtons, clicar, tecla, segundoPlano, fechar, headers, html: () => serialize(container), text: () => container.textContent };
}

for (const screen of ["tables", "tariffs", "quotes"] as const) {
  const spec = SCREENS[screen];

  test(`${screen}: cabeçalho da biblioteca e linha sem botão, que abre um detalhe por clique e por teclado`, async () => {
    const tela = await montar(screen);
    assert.equal(tela.byClass("page-heading").length, 0);
    assert.equal(tela.byClass("pat-page-header").length, 1);
    assert.equal(tela.rows().length, 3);
    assert.ok(tela.rows().every((row) => elements(row, (el) => el.localName === "button").length === 0));
    assert.ok(!tela.headers().includes("Ações"));
    assert.equal(tela.byClass("pat-ab-detail-row").length, 0);
    await tela.clicar(tela.row(spec.first));
    assert.ok(tela.detail(), "o detalhe abre");
    await tela.clicar(tela.row(spec.first));
    assert.equal(tela.byClass("pat-ab-detail-row").length, 0);
    for (const key of ["Enter", " "]) {
      await tela.tecla(tela.row(spec.first), key);
      assert.ok(tela.detail(), key);
      await tela.tecla(tela.row(spec.first), "Escape");
      assert.equal(tela.byClass("pat-ab-detail-row").length, 0);
    }
    for (const id of tela.rowKeys()) await tela.clicar(tela.row(id!));
    assert.equal(tela.byClass("pat-ab-detail-row").length, 1, "um detalhe por vez");
    await tela.fechar();
  });

  test(`${screen}: carregado, vazio, erro, desatualizado e sem acesso`, async () => {
    const vazio = await montar(screen, { items: [] });
    assert.equal(vazio.state("empty"), 1);
    await vazio.fechar();

    const erro = await montar(screen, { mode: "fail" });
    assert.equal(erro.state("error"), 1);
    assert.match(erro.text(), /Tentar de novo/);
    assert.equal(erro.byClass("pat-kpi__value")[0]!.textContent, "—");
    await erro.fechar();

    const velho = await montar(screen);
    await velho.segundoPlano("fail");
    assert.equal(velho.state("stale"), 1);
    assert.equal(velho.rows().length, 3, "a queda mantém os dados");
    await velho.clicar(velho.row(spec.first));
    await velho.segundoPlano("refused");
    assert.equal(velho.state("forbidden"), 1);
    assert.equal(velho.rows().length, 0);
    assert.equal(velho.byClass("pat-kpi").length, 0);
    assert.doesNotMatch(velho.text(), new RegExp(spec.create));
    await velho.segundoPlano("fail");
    assert.equal(velho.rows().length, 0, "a queda depois da recusa não devolve a lista");
    await velho.fechar();
  });

  // Tabelas e tarifas leem uma janela e avisam o corte; os orçamentos são lidos por inteiro, e o aviso não cabe.
  if (screen === "quotes") test("quotes: lista maior que uma página é lida inteira, sem aviso de corte", async () => {
    const items = Array.from({ length: 101 }, (_, index) => ({ ...QUOTES[0], id: `orc-${index + 1}` }));
    const tela = await montar(screen, { items });
    assert.equal(tela.byClass("pat-kpi__value")[0]!.textContent, "101");
    assert.doesNotMatch(tela.text(), /nos primeiros/);
    await tela.fechar();
  });
  else test(`${screen}: lista cortada avisa nos cartões`, async () => {
    const tela = await montar(screen, { total: 250 });
    assert.match(tela.byClass("pat-kpi__hint")[0]!.textContent, /nos primeiros 3/);
    await tela.fechar();
  });
}

test("tabelas de valores: cartão filtra, clicar de novo e o chip tiram; ações do detalhe por permissão", async () => {
  const tela = await montar("tables");
  assert.equal(tela.cardValue("Total de tabelas"), "3");
  for (const [label, key] of [["Publicadas", "tab-1"], ["Rascunho", "tab-2"], ["Arquivadas", "tab-3"]] as const) {
    assert.equal(tela.cardValue(label), "1");
    await tela.clicar(tela.card(label));
    assert.deepEqual(tela.rowKeys(), [key]);
    assert.equal(tela.card(label).getAttribute("aria-pressed"), "true");
    assert.ok(tela.html().includes(`Filtro: ${label}`));
    await tela.clicar(tela.card(label));
    assert.equal(tela.rows().length, 3);
  }
  await tela.clicar(tela.card("Publicadas"));
  await tela.clicar(tela.all((el) => el.getAttribute("aria-label") === "Limpar filtro")[0]);
  assert.equal(tela.rows().length, 3);
  for (const [id, expected] of [["tab-1", ["Editar", "Arquivar"]], ["tab-2", ["Editar", "Publicar", "Arquivar"]], ["tab-3", ["Editar"]]] as const) {
    await tela.clicar(tela.row(id));
    assert.deepEqual(tela.detailButtons(), expected);
  }
  await tela.fechar();
  const leitura = await montar("tables", { permissions: ["price_tables:read"] });
  await leitura.clicar(leitura.row("tab-1"));
  assert.ok(leitura.detail()!.textContent.includes("Tabela Alfa"));
  assert.deepEqual(leitura.detailButtons(), []);
  await leitura.fechar();
});

test("tarifas: cartão filtra, o chip tira, os valores são os do servidor e editar pede a permissão", async () => {
  const tela = await montar("tariffs");
  assert.equal(tela.cardValue("Total de tarifas"), "3");
  for (const [label, keys] of [["Ativas", ["tar-1", "tar-2"]], ["Inativas", ["tar-3"]], ["A completar", ["tar-2"]]] as const) {
    assert.equal(tela.cardValue(label), String(keys.length));
    await tela.clicar(tela.card(label));
    assert.deepEqual(tela.rowKeys(), keys);
    assert.equal(tela.card(label).getAttribute("aria-pressed"), "true");
    assert.ok(tela.html().includes(`Filtro: ${label}`));
    await tela.clicar(tela.card(label));
    assert.equal(tela.rows().length, 3);
  }
  await tela.clicar(tela.card("Inativas"));
  await tela.clicar(tela.all((el) => el.getAttribute("aria-label") === "Limpar filtro")[0]);
  assert.equal(tela.rows().length, 3);
  for (const valor of ["10,00", "20,00", "30,00"]) assert.ok(tela.text().includes(valor), valor);
  await tela.clicar(tela.row("tar-1"));
  assert.deepEqual(tela.detailButtons(), ["Editar"]);
  await tela.fechar();
  const leitura = await montar("tariffs", { permissions: ["tariffs:read"] });
  await leitura.clicar(leitura.row("tar-1"));
  assert.deepEqual(leitura.detailButtons(), []);
  await leitura.fechar();
});

test("orçamentos: cartões, barras e lista nessa ordem; cartão e barra filtram e mostram o chip", async () => {
  const tela = await montar("quotes");
  const html = tela.html();
  assert.ok(html.indexOf("pat-kpi-row") < html.indexOf("ui-proportion-bars"), "cartões antes das barras");
  assert.ok(html.indexOf("ui-proportion-bars") < html.indexOf("pat-ab-table"), "barras antes da lista");
  assert.equal(tela.cardValue("Total de orçamentos"), "3");
  for (const [label, keys] of [["Rascunho", ["orc-1"]], ["Aprovados", ["orc-2"]], ["Recusados", []], ["Anulados", ["orc-3"]]] as const) {
    assert.equal(tela.cardValue(label), String(keys.length));
    await tela.clicar(tela.card(label));
    assert.deepEqual(tela.rowKeys(), keys);
    assert.equal(tela.card(label).getAttribute("aria-pressed"), "true");
    assert.ok(tela.html().includes(`Filtro: ${label}`));
    await tela.clicar(tela.card(label));
    assert.equal(tela.rows().length, 3);
  }
  const barra = () => tela.all((el) => el.getAttribute("data-alvo") === "srv-1")[0]!;
  await tela.clicar(barra());
  assert.deepEqual(tela.rowKeys(), ["orc-1", "orc-2"]);
  assert.equal(barra().getAttribute("aria-pressed"), "true");
  assert.ok(tela.html().includes("Filtro: Serviço Remoção leve"));
  await tela.clicar(tela.all((el) => el.getAttribute("aria-label") === "Limpar filtro")[0]);
  assert.equal(tela.rows().length, 3);
  for (const valor of ["250,00", "100,00", "70,00"]) assert.ok(tela.text().includes(valor), valor);
  await tela.fechar();
});

test("orçamentos: cada ação no detalhe com a mesma permissão de antes", async () => {
  const acoes = async (permissions: readonly string[], id: string) => {
    const tela = await montar("quotes", { permissions });
    await tela.clicar(tela.row(id));
    const botoes = tela.detailButtons();
    await tela.fechar();
    return botoes;
  };
  const todas = SCREENS.quotes.all;
  assert.deepEqual(await acoes(todas, "orc-1"), ["Analisar", "Compartilhar", "Anular"]);
  assert.deepEqual(await acoes(todas, "orc-2"), ["Ver", "Compartilhar", "Anular"]);
  assert.deepEqual(await acoes(todas, "orc-3"), ["Ver"]);
  assert.deepEqual(await acoes(["service_quotes:read"], "orc-1"), []);
  assert.deepEqual(await acoes(["service_quotes:read"], "orc-2"), ["Ver"]);
  const incompleto = [{ ...QUOTES[0], missingFields: ["vehicle_plate"] }];
  const tela = await montar("quotes", { items: incompleto });
  await tela.clicar(tela.row("orc-1"));
  assert.ok(tela.detailButtons().includes("Completar dados"));
  await tela.fechar();
});

test("tela estreita: saem as colunas secundárias e o valor fica", async () => {
  const win = window as unknown as { matchMedia?: unknown };
  const previous = win.matchMedia;
  win.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  try {
    for (const [screen, fica, saem] of [
      ["tariffs", "Valor unitário", ["Origem", "Vigência"]],
      ["quotes", "Total", ["OS", "Placa"]],
      ["tables", "Vigência", ["Moeda", "Versão", "Escopo", "Categoria"]],
    ] as const) {
      const tela = await montar(screen);
      assert.ok(tela.headers().includes(fica), fica);
      for (const coluna of saem) assert.ok(!tela.headers().includes(coluna), coluna);
      await tela.fechar();
    }
  } finally {
    win.matchMedia = previous;
  }
});

for (const [screen, query, id] of [["tables", "Tabela Beta", "tab-2"], ["tariffs", "Origem sintética", "tar-2"], ["quotes", "ABC1D23", "orc-2"]] as const) {
  test("sidebar das ondas: " + screen + " abre o resultado sem campo próprio", async () => {
    const { act } = await import("react");
    const { findPaletteItems } = await import("../src/components/command-palette/sources");
    const tela = await montar(screen);
    try {
      assert.equal(tela.all((el) => el.localName === "input" && (el.getAttribute("placeholder") ?? "").startsWith("Buscar")).length, 0);
      const found = await findPaletteItems(query);
      const target = found.find((item) => item.id === id);
      assert.ok(target, "a busca lateral encontra a linha");
      await act(async () => target.open());
      assert.equal(tela.row(id)?.getAttribute("aria-expanded"), "true");
      assert.ok(tela.byClass("pat-filtro-chip").length > 0);
    } finally { await tela.fechar(); }
    const denied = await montar(screen, { permissions: [] });
    try { assert.deepEqual(await findPaletteItems(query), []); }
    finally { await denied.fechar(); }
  });
}
