import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, serialize, type MiniDomElement } from "./helpers/mini-dom";

// B-PADRAO-ONDAS-WEB 1B — Viaturas e Profissionais no padrão: cabeçalho da biblioteca, cartões que filtram,
// gráfico que filtra, linha que abre o detalhe (sem botão na linha) e os estados. DOM antes do react-dom.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const { doc, intervals } = installMiniDom();

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const lista = (items: unknown[], total = items.length) => ({ items, pagination: { limit: 100, offset: 0, total } });

const todaySp = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const dayFrom = (offset: number) => new Date(Date.parse(`${todaySp}T00:00:00Z`) + offset * 86_400_000).toISOString();

const yards = [{ id: "yard-1", name: "Pátio Central", address: "Endereço sintético", active: true, createdAt: "2026-12-24T00:00:00.000Z" }];
const base = { status: "active", isActive: true, createdAt: "2026-12-24T00:00:00.000Z", updatedAt: "2026-12-24T00:00:00.000Z" };
const vehicles = [
  { ...base, id: "veh-1", plate: "AAA0001", model: "Guincho sem base", type: null, year: 2020, notes: "Observação sintética", baseYardId: null },
  { ...base, id: "veh-2", plate: "BBB0002", model: "Guincho com base", type: "Plataforma", year: 2021, baseYardId: "yard-1" },
  { ...base, id: "veh-3", plate: "CCC0003", model: "Guincho parado", type: "Plataforma", year: 2019, isActive: false, baseYardId: "yard-1" },
];

const person = { userId: "550e8400-e29b-41d4-a716-446655440000", trackingConsent: true, trackingConsentAt: "2026-06-01T00:00:00.000Z", isActive: true, createdAt: "2026-06-01T00:00:00.000Z" };
const profiles = [
  { ...person, id: "op-1", fullName: "Alfa Sintético", hasCnh: true, cnhCategory: "D", cnhExpiresAt: dayFrom(0) },
  { ...person, id: "op-2", fullName: "Beta Sintético", hasCnh: true, cnhCategory: "E", cnhExpiresAt: dayFrom(-1), trackingConsent: false, trackingConsentAt: null },
  { ...person, id: "op-3", fullName: null, hasCnh: false, cnhCategory: null, cnhExpiresAt: null, isActive: false },
];
const CNH_NUMBER = "98765432100";

type Cenario = { permissions?: readonly string[]; fail?: boolean; empty?: boolean; hang?: boolean; yardsFail?: boolean; total?: number };
type Qual = "viaturas" | "profissionais";

const ALL = ["vehicles:read", "vehicles:create", "vehicles:update", "yard:read", "operator_profiles:read", "operator_profiles:create", "operator_profiles:update"];

async function montar(qual: Qual, cenario: Cenario = {}) {
  const pedidos: string[] = [];
  const escritas: string[] = [];
  const estado = { fail: cenario.fail ?? false };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    pedidos.push(`${method} ${url}`);
    if (method !== "GET") {
      escritas.push(`${method} ${url}`);
      return json({ data: vehicles[1] });
    }
    if (url.startsWith("/api/v1/yards")) return cenario.yardsFail ? json({ error: { message: "falhou" } }, 500) : json(lista(yards));
    if (url.startsWith("/api/v1/vehicles") || url.startsWith("/api/v1/operator-profiles?")) {
      if (cenario.hang) return new Promise<Response>(() => {});
      if (estado.fail) return json({ error: { message: "falhou" } }, 500);
      const items: unknown[] = cenario.empty ? [] : url.startsWith("/api/v1/vehicles") ? vehicles : profiles;
      return json(lista(items, cenario.total ?? items.length));
    }
    if (url.startsWith("/api/v1/operator-profiles/")) return json({ data: { ...profiles[0], cnhNumber: CNH_NUMBER } });
    return json({ error: { message: "rota não prevista" } }, 404);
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
  const Page = qual === "viaturas"
    ? (await import("../src/modules/registry/vehicles/pages/ViaturasPage")).ViaturasPage
    : (await import("../src/modules/registry/operator-profiles/pages/ProfissionaisPage")).ProfissionaisPage;

  const permissions = [...(cenario.permissions ?? ALL)];
  window.localStorage.clear();
  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  window.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "ten-industrial-01", tenantName: "Organização", tenantStatus: "active", branchId: "fil-sp-01", branchName: "Filial",
    role: "Gestor Operacional", permissions, enabledModules: ["dashboard", "work-orders"], scope: "branch",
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
      <MemoryRouter initialEntries={[`/cadastros/${qual}`]}>
        <AuthProvider><TenantProvider><PermissionProvider><Page /></PermissionProvider></TenantProvider></AuthProvider>
      </MemoryRouter>,
    );
  });
  await esperar();

  const all = (match: (el: MiniDomElement) => boolean) => elements(container, match);
  const byClass = (cls: string) => all((el) => (el.getAttribute("class") ?? "").split(" ").includes(cls));
  const botao = (texto: string) => all((el) => el.localName === "button" && el.textContent.includes(texto))[0];
  const rows = () => all((el) => el.getAttribute("data-row-key") !== null);
  const rowKeys = () => rows().map((el) => el.getAttribute("data-row-key"));
  const card = (label: string) => byClass("pat-kpi").find((el) => elements(el, (child) => child.getAttribute("class") === "pat-kpi__label")[0]?.textContent === label)!;
  const cardValue = (label: string) => elements(card(label), (el) => el.getAttribute("class") === "pat-kpi__value")[0]!.textContent;
  const bar = (key: string) => all((el) => el.getAttribute("data-alvo") === key)[0]!;
  const detail = () => byClass("pat-ab-detail-row")[0];
  const clicar = async (alvo: MiniDomElement) => {
    await act(async () => { alvo.click(); });
    await esperar();
  };
  const tecla = async (alvo: MiniDomElement, key: string) => {
    await act(async () => { (propsOf(alvo).onKeyDown as (e: unknown) => void)({ key, preventDefault() {} }); });
    await esperar();
  };
  const atualizarEmSegundoPlano = async (fail: boolean) => {
    estado.fail = fail;
    await act(async () => { for (const interval of intervals) interval.fn?.(); });
    await esperar();
  };
  const html = () => serialize(container);
  const fechar = async () => {
    await act(async () => { root.unmount(); });
    doc.body.removeChild(container);
  };
  return { all, byClass, botao, rows, rowKeys, card, cardValue, bar, detail, clicar, tecla, atualizarEmSegundoPlano, html, fechar, pedidos, escritas };
}

const rowButtons = (row: MiniDomElement) => elements(row, (el) => el.localName === "button");

for (const [qual, first, title] of [["viaturas", "veh-1", "Viaturas"], ["profissionais", "op-3", "Profissionais"]] as const) {
  test(`${qual}: cabeçalho da biblioteca, linha sem botão que abre o detalhe por clique e teclado`, async () => {
    const tela = await montar(qual);
    assert.equal(tela.byClass("page-heading").length, 0);
    assert.ok(tela.html().includes(title));
    assert.equal(tela.rows().length, 3);
    assert.ok(tela.rows().every((row) => rowButtons(row).length === 0));
    assert.equal(tela.detail(), undefined);
    const row = () => tela.rows().find((el) => el.getAttribute("data-row-key") === first)!;
    await tela.clicar(row());
    assert.ok(tela.detail());
    await tela.clicar(row());
    assert.equal(tela.detail(), undefined);
    await tela.tecla(row(), "Enter");
    assert.ok(tela.detail());
    await tela.tecla(row(), "Escape");
    assert.equal(tela.detail(), undefined);
    await tela.tecla(row(), " ");
    assert.ok(tela.detail());
    // Um detalhe aberto por vez.
    await tela.clicar(tela.rows().find((el) => el.getAttribute("data-row-key") !== first)!);
    assert.equal(tela.byClass("pat-ab-detail-row").length, 1);
    await tela.fechar();
  });

  test(`${qual}: estados de carregando, vazio, erro, sem permissão e dados desatualizados`, async () => {
    const carregando = await montar(qual, { hang: true });
    assert.ok(carregando.byClass("pat-kpi__value").every((el) => el.textContent === "—"));
    assert.equal(carregando.rows().length, 0);
    assert.equal(carregando.all((el) => el.getAttribute("data-state") !== null).length, 0);
    await carregando.fechar();

    const vazio = await montar(qual, { empty: true });
    assert.equal(vazio.all((el) => el.getAttribute("data-state") === "empty").length, 1);
    await vazio.fechar();

    const erro = await montar(qual, { fail: true });
    assert.equal(erro.all((el) => el.getAttribute("data-state") === "error").length, 1);
    assert.ok(erro.byClass("pat-kpi__value").every((el) => el.textContent === "—"));
    await erro.atualizarEmSegundoPlano(true);
    assert.equal(erro.all((el) => el.getAttribute("data-state") === "empty").length, 0);
    await erro.atualizarEmSegundoPlano(false);
    assert.equal(erro.rows().length, 3);
    await erro.fechar();

    const velho = await montar(qual);
    await velho.atualizarEmSegundoPlano(true);
    assert.equal(velho.all((el) => el.getAttribute("data-state") === "stale").length, 1);
    assert.equal(velho.rows().length, 3);
    await velho.atualizarEmSegundoPlano(true);
    assert.equal(velho.rows().length, 3);
    assert.ok(velho.botao("Tentar novamente"));
    await velho.fechar();

    const negado = await montar(qual, { permissions: ["yard:read"] });
    assert.equal(negado.all((el) => el.getAttribute("data-state") === "forbidden").length, 1);
    assert.equal(negado.rows().length, 0);
    await negado.fechar();
  });

  test(`${qual}: lista cortada diz "nos primeiros N"`, async () => {
    const tela = await montar(qual, { total: 240 });
    assert.match(tela.html(), /nos primeiros 3 de 240/);
    assert.ok(tela.byClass("pat-kpi__hint").every((el) => el.textContent === "nos primeiros 3"));
    await tela.fechar();
  });
}

test("viaturas: cartões filtram, o chip limpa e a barra do pátio filtra", async () => {
  const tela = await montar("viaturas");
  assert.equal(tela.byClass("pat-kpi-row--4").length, 1);
  assert.deepEqual(["Ativas", "Inativas", "Sem pátio de base", "Sem tipo"].map(tela.cardValue), ["2", "1", "1", "1"]);
  assert.equal(tela.card("Ativas").getAttribute("aria-pressed"), "false");

  await tela.clicar(tela.card("Sem pátio de base"));
  assert.equal(tela.card("Sem pátio de base").getAttribute("aria-pressed"), "true");
  assert.match(tela.card("Sem pátio de base").textContent, /Filtro ligado/);
  assert.deepEqual(tela.rowKeys(), ["veh-1"]);
  await tela.clicar(tela.card("Sem pátio de base"));
  assert.equal(tela.rows().length, 3);

  await tela.clicar(tela.card("Ativas"));
  assert.equal(tela.card("Ativas").getAttribute("aria-pressed"), "true");
  assert.deepEqual(tela.rowKeys(), ["veh-1", "veh-2"]);
  await tela.clicar(tela.all((el) => el.getAttribute("aria-label") === "Limpar filtro")[0]!);
  assert.equal(tela.rows().length, 3);

  await tela.clicar(tela.bar("yard-1"));
  assert.deepEqual(tela.rowKeys(), ["veh-2", "veh-3"]);
  assert.match(tela.html(), /Filtro: Pátio Central/);
  await tela.clicar(tela.bar("yard-1"));
  assert.equal(tela.rows().length, 3);

  // Cartões antes do gráfico, gráfico antes da lista.
  const html = tela.html();
  assert.ok(html.indexOf("pat-kpi-row") < html.indexOf("ui-proportion-bars"));
  assert.ok(html.indexOf("ui-proportion-bars") < html.indexOf("pat-ab-table"));
  await tela.fechar();
});

test("viaturas: sem os pátios, o gráfico avisa e não mostra número interno", async () => {
  const tela = await montar("viaturas", { yardsFail: true });
  assert.match(tela.html(), /Não foi possível carregar os pátios/);
  assert.equal(tela.byClass("ui-proportion-bars").length, 0);
  assert.doesNotMatch(tela.byClass("pat-ab-table")[0]!.textContent, /yard-1/);
  await tela.fechar();
});

test("viaturas: o detalhe traz as propriedades e as ações seguem com a mesma permissão", async () => {
  const tela = await montar("viaturas");
  assert.ok(tela.botao("Nova viatura"));
  await tela.clicar(tela.rows()[0]!);
  const texto = tela.detail()!.textContent;
  for (const esperado of ["Ano2020", "Estado operacionalEm operação", "ObservaçõesObservação sintética", "Cadastrada em"]) assert.ok(texto.includes(esperado), esperado);
  assert.ok(tela.botao("Editar"));
  await tela.clicar(tela.botao("Desativar")!);
  assert.deepEqual(tela.escritas, ["PATCH /api/v1/vehicles/veh-1"]);
  await tela.clicar(tela.rows()[2]!);
  assert.ok(tela.botao("Reativar"));
  await tela.fechar();

  const leitura = await montar("viaturas", { permissions: ["vehicles:read", "yard:read"] });
  assert.equal(leitura.botao("Nova viatura"), undefined);
  await leitura.clicar(leitura.rows()[0]!);
  assert.ok(leitura.detail());
  assert.equal(leitura.botao("Editar"), undefined);
  assert.equal(leitura.botao("Desativar"), undefined);
  await leitura.fechar();
});

test("profissionais: cartões (vence hoje não é vencida), chip e barra da categoria", async () => {
  const tela = await montar("profissionais");
  assert.deepEqual(
    ["Ativos", "Sem habilitação", "Habilitação vencida", "Sem consentimento de rastreamento"].map(tela.cardValue),
    ["2", "1", "1", "1"],
  );
  await tela.clicar(tela.card("Habilitação vencida"));
  assert.equal(tela.card("Habilitação vencida").getAttribute("aria-pressed"), "true");
  assert.match(tela.card("Habilitação vencida").textContent, /Filtro ligado/);
  assert.deepEqual(tela.rowKeys(), ["op-2"]);
  await tela.clicar(tela.all((el) => el.getAttribute("aria-label") === "Limpar filtro")[0]!);
  assert.equal(tela.rows().length, 3);

  await tela.clicar(tela.bar("D"));
  assert.deepEqual(tela.rowKeys(), ["op-1"]);
  assert.match(tela.html(), /Filtro: Categoria D/);
  await tela.clicar(tela.bar("D"));
  assert.equal(tela.rows().length, 3);

  // O filtro de consentimento continua consultando o servidor.
  await tela.clicar(tela.botao("Consentiram")!);
  assert.ok(tela.pedidos.some((pedido) => pedido.includes("has_consent=true")));
  await tela.fechar();
});

test("profissionais: código do usuário só no detalhe sem nome; número da habilitação nunca aparece nem é pedido", async () => {
  const tela = await montar("profissionais");
  assert.doesNotMatch(tela.byClass("pat-ab-table")[0]!.textContent, /550e8400/);
  await tela.clicar(tela.rows().find((el) => el.getAttribute("data-row-key") === "op-1")!);
  assert.doesNotMatch(tela.detail()!.textContent, /550e8400/);
  await tela.clicar(tela.rows().find((el) => el.getAttribute("data-row-key") === "op-3")!);
  assert.match(tela.detail()!.textContent, /550e8400/);
  await tela.clicar(tela.rows().find((el) => el.getAttribute("data-row-key") === "op-1")!);
  assert.doesNotMatch(tela.html(), new RegExp(CNH_NUMBER));
  assert.ok(!tela.pedidos.some((pedido) => pedido.includes("/operator-profiles/")));

  // Editar continua lendo o detalhe antes de abrir.
  await tela.clicar(tela.botao("Editar")!);
  assert.ok(tela.pedidos.some((pedido) => pedido.endsWith("/operator-profiles/op-1")));
  await tela.fechar();

  const leitura = await montar("profissionais", { permissions: ["operator_profiles:read"] });
  assert.equal(leitura.botao("Novo profissional"), undefined);
  await leitura.clicar(leitura.rows()[0]!);
  assert.ok(leitura.detail());
  assert.equal(leitura.botao("Editar"), undefined);
  await leitura.fechar();
});

test("sidebar das ondas: profissionais abre o resultado sem campo próprio", async () => {
  const { act } = await import("react");
  const { findPaletteItems } = await import("../src/components/command-palette/sources");
  const tela = await montar("profissionais");
  try {
    assert.equal(tela.all((el) => el.localName === "input" && (el.getAttribute("placeholder") ?? "").startsWith("Buscar")).length, 0);
    const found = await findPaletteItems("Beta");
    assert.deepEqual(found.map((item) => item.id), ["op-2"]);
    await act(async () => found[0]!.open());
    assert.equal(tela.rows().find((row) => row.getAttribute("data-row-key") === "op-2")?.getAttribute("aria-expanded"), "true");
    assert.ok(tela.byClass("pat-filtro-chip").length > 0);
  } finally { await tela.fechar(); }
  const denied = await montar("profissionais", { permissions: [] });
  try { assert.deepEqual(await findPaletteItems("Beta"), []); }
  finally { await denied.fechar(); }
});
