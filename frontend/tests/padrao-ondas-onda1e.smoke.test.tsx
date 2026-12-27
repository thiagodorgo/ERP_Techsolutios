import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, serialize, type MiniDomElement } from "./helpers/mini-dom";

// B-PADRAO-ONDAS-WEB 1E — Seguros no padrão: cabeçalho da biblioteca, cartões e gráficos que filtram (e o endereço
// que os guarda), linha que abre o detalhe com as ações, os estados, e o que se salvou que não se desfaz na tela.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const { doc, intervals } = installMiniDom();

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString();
const AT = "2026-06-01T12:00:00.000Z";
const vehicles = [
  { id: "veh-1", plate: "AAA0001", model: "Guincho leve", status: "active", isActive: true, createdAt: AT, updatedAt: AT },
  { id: "veh-2", plate: "BBB0002", model: "Guincho pesado", status: "active", isActive: true, createdAt: AT, updatedAt: AT },
];
const base = { vehicleId: "veh-1", vigenciaInicio: day(-100), cobertura: "Cobertura sintética completa", isActive: true, createdAt: AT, updatedAt: AT };
const POLICIES = [
  { ...base, id: "pol-1", seguradora: "Seguradora Alfa", numeroApolice: "N-001", vigenciaFim: day(200), valor: 1000, status: "vigente" },
  { ...base, id: "pol-2", seguradora: "seguradora alfa ", numeroApolice: "N-002", vigenciaFim: day(10), valor: 500, status: "vigente", vehicleId: "veh-2" },
  { ...base, id: "pol-3", seguradora: "Seguradora Alfa", numeroApolice: "N-003", vigenciaFim: day(-10), valor: 7000, status: "vencida" },
  { ...base, id: "pol-4", seguradora: "Seguradora Beta", numeroApolice: "N-004", vigenciaFim: day(100), valor: 300, status: "vigente" },
  { ...base, id: "pol-5", seguradora: "Seguradora Beta", numeroApolice: "N-005", vigenciaFim: day(50), valor: 9000, status: "cancelada", isActive: false },
];
type Policy = (typeof POLICIES)[number];

const ALL = ["insurance_policies:read", "insurance_policies:create", "insurance_policies:update", "vehicles:read"];
type Mode = "ok" | "fail" | "hang" | "refused";
type Cenario = { permissions?: readonly string[]; mode?: Mode; items?: Policy[]; total?: number; url?: string };

async function montar(cenario: Cenario = {}) {
  const server = {
    mode: cenario.mode ?? ("ok" as Mode),
    items: cenario.items ?? POLICIES,
    writes: [] as { url: string; method: string; body: Record<string, unknown> }[],
    write: null as null | ((body: Record<string, unknown>) => Response),
    held: null as null | Promise<void>,
  };
  const list = () => json({ items: server.items, pagination: { limit: 100, offset: 0, total: cenario.total ?? server.items.length } });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method !== "GET") {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      server.writes.push({ url, method, body });
      if (server.write) return server.write(body);
      const id = url.split("/").pop();
      const next = { ...(server.items.find((item) => item.id === id) ?? POLICIES[0]), ...body, updatedAt: new Date().toISOString() } as Policy;
      server.items = server.items.map((item) => (item.id === id ? next : item));
      return json({ data: next });
    }
    if (url.startsWith("/api/v1/vehicles")) return json({ items: vehicles, pagination: { limit: 100, offset: 0, total: vehicles.length } });
    if (/\/api\/v1\/insurance-policies(\?|$)/.test(url)) {
      if (server.mode === "hang") return new Promise<Response>(() => {});
      if (server.mode === "refused") return json({ error: { message: "sem acesso" } }, 403);
      if (server.mode === "fail") return json({ error: { message: "falhou" } }, 500);
      const response = list(); // a foto da lista é a do momento do pedido
      if (server.held) await server.held;
      return response;
    }
    return json({ data: null });
  }) as unknown as typeof fetch;

  const React = (await import("react")).default;
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { MemoryRouter, useLocation } = await import("react-router-dom");
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { SegurosPage } = await import("../src/modules/fleet/insurance/pages/SegurosPage");

  const permissions = [...(cenario.permissions ?? ALL)];
  window.localStorage.clear();
  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  window.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "ten-industrial-01", tenantName: "Organização", tenantStatus: "active", branchId: "fil-sp-01", branchName: "Filial",
    role: "Gestor Operacional", permissions, enabledModules: ["dashboard", "work-orders"], scope: "branch",
  }));

  let search = "";
  function Endereco() {
    search = useLocation().search;
    return null;
  }

  intervals.length = 0;
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const esperar = async () => {
    for (let i = 0; i < 20; i += 1) await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  };
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[cenario.url ?? "/fleet/insurance"]}>
        <AuthProvider><TenantProvider><PermissionProvider><SegurosPage /><Endereco /></PermissionProvider></TenantProvider></AuthProvider>
      </MemoryRouter>,
    );
  });
  await esperar();

  const all = (match: (el: MiniDomElement) => boolean) => elements(container, match);
  const byClass = (cls: string) => all((el) => (el.getAttribute("class") ?? "").split(" ").includes(cls));
  const botao = (texto: string) => all((el) => el.localName === "button" && el.textContent.includes(texto))[0];
  const rows = () => all((el) => el.getAttribute("data-row-key") !== null);
  const rowKeys = () => rows().map((el) => el.getAttribute("data-row-key")).sort();
  const row = (key: string) => rows().find((el) => el.getAttribute("data-row-key") === key)!;
  const card = (label: string) => byClass("pat-kpi").find((el) => elements(el, (child) => child.getAttribute("class") === "pat-kpi__label")[0]?.textContent === label)!;
  const cardValue = (label: string) => elements(card(label), (el) => el.getAttribute("class") === "pat-kpi__value")[0]!.textContent;
  const bars = () => all((el) => el.getAttribute("data-alvo") !== null);
  const slice = (label: string) => byClass("ui-category-donut__item").find((el) => el.textContent.startsWith(label))!;
  const state = (name: string) => all((el) => el.getAttribute("data-state") === name).length;
  const detail = () => byClass("pat-ab-detail-row")[0];
  const clicar = async (alvo: MiniDomElement | undefined) => {
    assert.ok(alvo, "o alvo do clique existe");
    await act(async () => { alvo.click(); });
    await esperar();
  };
  const tecla = async (alvo: MiniDomElement, key: string) => {
    await act(async () => { (propsOf(alvo).onKeyDown as (e: unknown) => void)({ key, preventDefault() {} }); });
    await esperar();
  };
  const tick = () => act(async () => { for (const interval of intervals) interval.fn?.(); });
  const segundoPlano = async (mode: Mode) => {
    server.mode = mode;
    await tick();
    await esperar();
  };
  const digitar = async (id: string, value: string) => {
    const input = all((el) => el.getAttribute("id") === id)[0]!;
    await act(async () => { (propsOf(input).onChange as (e: unknown) => void)({ target: { value } }); });
  };
  const enviar = async () => {
    const form = all((el) => el.localName === "form" && typeof propsOf(el).onSubmit === "function")[0]!;
    await act(async () => { (propsOf(form).onSubmit as (e: unknown) => void)({ preventDefault() {} }); });
    await esperar();
  };
  const fechar = async () => {
    await act(async () => { root.unmount(); });
    doc.body.removeChild(container);
  };
  return { all, byClass, botao, rows, rowKeys, row, card, cardValue, bars, slice, state, detail, clicar, tecla, tick, esperar, segundoPlano, digitar, enviar, fechar, server, html: () => serialize(container), search: () => new URLSearchParams(search) };
}

const VENCER = "A vencer (≤30 dias)";

test("seguros: cabeçalho da biblioteca, linha sem botão que abre o detalhe por clique e teclado", async () => {
  const tela = await montar();
  assert.equal(tela.byClass("page-heading").length, 0);
  assert.equal(tela.byClass("work-orders-kpi").length, 0);
  assert.equal(tela.rows().length, 5);
  assert.ok(tela.rows().every((row) => elements(row, (el) => el.localName === "button" || el.localName === "a").length === 0));
  assert.doesNotMatch(tela.byClass("pat-ab-table")[0]!.textContent, /Ações|Cobertura/);
  assert.equal(tela.detail(), undefined);
  await tela.clicar(tela.row("pol-1"));
  for (const esperado of ["Seguradora Alfa", "N-001", "AAA0001", "Cobertura sintética completa", "RegistroAtivo", "Vence em", "Cadastrada em01/06/2026"]) {
    assert.ok(tela.detail()!.textContent.includes(esperado), esperado);
  }
  await tela.clicar(tela.row("pol-1"));
  assert.equal(tela.detail(), undefined);
  await tela.tecla(tela.row("pol-1"), "Enter");
  assert.ok(tela.detail());
  await tela.tecla(tela.row("pol-1"), "Escape");
  assert.equal(tela.detail(), undefined);
  await tela.tecla(tela.row("pol-1"), " ");
  assert.ok(tela.detail());
  await tela.clicar(tela.row("pol-4"));
  assert.equal(tela.byClass("pat-ab-detail-row").length, 1);
  await tela.fechar();
});

test("seguros: cada cartão filtra o número que mostra, clicar de novo e o chip tiram", async () => {
  const tela = await montar();
  assert.equal(tela.byClass("pat-kpi-row--4").length, 1);
  assert.equal(tela.card("Total de apólices").getAttribute("aria-pressed"), "true");
  for (const [label, keys] of [["Vigentes", ["pol-1", "pol-2", "pol-4"]], [VENCER, ["pol-2"]], ["Vencidas", ["pol-3"]]] as const) {
    assert.equal(tela.cardValue(label), String(keys.length));
    await tela.clicar(tela.card(label));
    assert.deepEqual(tela.rowKeys(), keys);
    assert.equal(tela.card(label).getAttribute("aria-pressed"), "true");
    assert.match(tela.card(label).textContent, /Filtro ligado/);
    assert.equal(tela.card("Total de apólices").getAttribute("aria-pressed"), "false");
    assert.equal(tela.cardValue("Total de apólices"), "5", "o filtro do cartão não muda a conta dos cartões");
    assert.ok(tela.html().includes(`Filtro: ${label}`));
    await tela.clicar(tela.card(label));
    assert.equal(tela.rows().length, 5);
  }
  await tela.clicar(tela.card("Vencidas"));
  await tela.clicar(tela.all((el) => el.getAttribute("aria-label") === "Limpar filtro")[0]);
  assert.equal(tela.rows().length, 5);
  await tela.clicar(tela.card("Vencidas"));
  await tela.clicar(tela.card("Total de apólices"));
  assert.equal(tela.rows().length, 5);
  // Um filtro por vez, guardado no endereço com os nomes de sempre.
  await tela.clicar(tela.card("Vigentes"));
  assert.equal(tela.search().get("situacao"), "vigente");
  await tela.clicar(tela.card(VENCER));
  assert.equal(tela.search().get("vencimento"), "30d");
  assert.equal(tela.search().get("situacao"), null);
  await tela.clicar(tela.botao("Canceladas"));
  assert.deepEqual(tela.rowKeys(), ["pol-5"]);
  await tela.fechar();
});

test("seguros: o endereço com filtro abre já filtrado", async () => {
  const situacao = await montar({ url: "/fleet/insurance?situacao=vencida" });
  assert.deepEqual(situacao.rowKeys(), ["pol-3"]);
  assert.equal(situacao.card("Vencidas").getAttribute("aria-pressed"), "true");
  await situacao.fechar();
  const vencimento = await montar({ url: "/fleet/insurance?vencimento=30d&vehicle=veh-2" });
  assert.deepEqual(vencimento.rowKeys(), ["pol-2"]);
  assert.equal(vencimento.cardValue("Total de apólices"), "1");
  await vencimento.fechar();
});

test("seguros: gráficos entre os cartões e a lista; situação filtra e a seguradora soma só as vigentes", async () => {
  const tela = await montar();
  const html = tela.html();
  assert.ok(html.indexOf("pat-kpi-row") < html.indexOf("ui-category-donut"));
  assert.ok(html.indexOf("ui-category-donut") < html.indexOf("pat-ab-table"));
  assert.ok(html.indexOf("ui-proportion-bars") < html.indexOf("pat-ab-table"));

  await tela.clicar(tela.slice("Canceladas"));
  assert.deepEqual(tela.rowKeys(), ["pol-5"]);
  assert.match(tela.html(), /Filtro: Canceladas/);
  await tela.clicar(tela.slice("Canceladas"));
  assert.equal(tela.rows().length, 5);

  assert.match(tela.html(), /Valor das apólices vigentes por seguradora/);
  const texto = tela.bars().map((bar) => bar.textContent.replace(/\s/g, " "));
  assert.equal(texto.length, 2, "a mesma seguradora com caixa e espaço diferentes é uma barra só");
  assert.match(texto[0]!, /Seguradora Alfa.*1\.500,00/);
  assert.match(texto[1]!, /Seguradora Beta.*300,00/);
  await tela.clicar(tela.bars()[0]);
  assert.deepEqual(tela.rowKeys(), ["pol-1", "pol-2"]);
  assert.match(tela.html(), /Filtro: Vigentes de Seguradora Alfa/);
  await tela.clicar(tela.bars()[0]);
  assert.equal(tela.rows().length, 5);
  await tela.fechar();
});

test("seguros: estados de carregando, vazio, erro, sem permissão e dados desatualizados", async () => {
  const carregando = await montar({ mode: "hang" });
  assert.ok(carregando.byClass("pat-kpi__value").every((el) => el.textContent === "—"));
  assert.equal(carregando.all((el) => el.getAttribute("data-state") !== null).length, 0);
  await carregando.fechar();

  const vazio = await montar({ items: [] });
  assert.equal(vazio.state("empty"), 1);
  await vazio.fechar();

  const erro = await montar({ mode: "fail" });
  assert.equal(erro.state("error"), 1);
  assert.equal(erro.state("empty"), 0);
  assert.ok(erro.byClass("pat-kpi__value").every((el) => el.textContent === "—"));
  erro.server.mode = "ok";
  await erro.clicar(erro.botao("Tentar de novo"));
  assert.equal(erro.rows().length, 5);
  await erro.fechar();

  const velho = await montar();
  await velho.segundoPlano("fail");
  assert.equal(velho.state("stale"), 1);
  assert.equal(velho.rows().length, 5);
  await velho.segundoPlano("fail");
  assert.equal(velho.rows().length, 5);
  await velho.fechar();

  const negado = await montar({ permissions: ["vehicles:read"] });
  assert.equal(negado.state("forbidden"), 1);
  assert.equal(negado.rows().length, 0);
  assert.equal(negado.botao("Nova apólice"), undefined);
  await negado.fechar();
});

// G-01 — perdeu o acesso: nada do que já estava na tela continua à vista.
test("seguros: 403 na recarga tira a lista, os números, o detalhe e a janela; 500 mantém os dados com o aviso", async () => {
  const tela = await montar();
  await tela.clicar(tela.row("pol-1"));
  await tela.clicar(tela.botao("Editar"));
  assert.equal(tela.all((el) => el.localName === "form").length, 1);

  await tela.segundoPlano("fail");
  assert.equal(tela.state("stale"), 1);
  assert.equal(tela.state("forbidden"), 0);
  assert.equal(tela.rows().length, 5);
  assert.ok(tela.detail());
  assert.equal(tela.all((el) => el.localName === "form").length, 1);

  const semNada = () => {
    assert.equal(tela.state("forbidden"), 1);
    assert.equal(tela.state("stale"), 0);
    assert.equal(tela.rows().length, 0);
    assert.equal(tela.byClass("pat-kpi").length, 0);
    assert.equal(tela.bars().length, 0);
    assert.equal(tela.detail(), undefined);
    assert.equal(tela.all((el) => el.localName === "form").length, 0);
    assert.doesNotMatch(tela.html(), /Seguradora Alfa|N-001|Nova apólice/);
  };
  await tela.segundoPlano("refused");
  semNada();
  // Uma queda de rede depois da recusa não traz a lista de volta.
  await tela.segundoPlano("fail");
  semNada();

  // O acesso voltou: a lista volta, com detalhe e janela fechados.
  await tela.segundoPlano("ok");
  assert.equal(tela.rows().length, 5);
  assert.equal(tela.detail(), undefined);
  assert.equal(tela.all((el) => el.localName === "form").length, 0);
  await tela.fechar();
});

test('seguros: lista cortada diz "nos primeiros N" nos cartões, nos dois gráficos e na lista', async () => {
  const tela = await montar({ total: 240 });
  assert.ok(tela.byClass("pat-kpi__hint").every((el) => el.textContent === "nos primeiros 5"));
  assert.equal(tela.html().split("nos primeiros 5 de 240").length - 1, 3);
  await tela.fechar();
});

test("seguros: cada ação de antes, no detalhe, com a permissão de antes", async () => {
  const tela = await montar();
  assert.ok(tela.botao("Nova apólice"));
  await tela.clicar(tela.row("pol-1"));
  await tela.clicar(tela.botao("Cancelar apólice"));
  await tela.clicar(tela.botao("Reativar apólice"));
  await tela.clicar(tela.botao("Desativar registro"));
  await tela.clicar(tela.botao("Reativar registro"));
  assert.deepEqual(tela.server.writes.map((write) => [write.method, write.url, write.body]), [
    ["PATCH", "/api/v1/insurance-policies/pol-1", { status: "cancelada" }],
    ["PATCH", "/api/v1/insurance-policies/pol-1", { status: "vigente" }],
    ["PATCH", "/api/v1/insurance-policies/pol-1", { isActive: false }],
    ["PATCH", "/api/v1/insurance-policies/pol-1", { isActive: true }],
  ]);
  await tela.clicar(tela.botao("Editar"));
  assert.ok(tela.html().includes("Editar apólice"));
  await tela.fechar();

  const leitura = await montar({ permissions: ["insurance_policies:read", "vehicles:read"] });
  assert.equal(leitura.botao("Nova apólice"), undefined);
  await leitura.clicar(leitura.row("pol-1"));
  assert.ok(leitura.detail());
  for (const acao of ["Editar", "Cancelar apólice", "Desativar registro"]) assert.equal(leitura.botao(acao), undefined, acao);
  await leitura.fechar();
});

test("seguros: a recarga que falha depois de salvar não desfaz a edição, e a próxima parte dela", async () => {
  const tela = await montar();
  await tela.clicar(tela.row("pol-1"));
  await tela.clicar(tela.botao("Editar"));
  await tela.digitar("insurance-field-seguradora", "Seguradora Revisada");
  tela.server.mode = "fail";
  await tela.enviar();
  assert.equal(tela.state("stale"), 1);
  assert.match(tela.row("pol-1").textContent, /Seguradora Revisada/);
  await tela.clicar(tela.botao("Editar"));
  await tela.digitar("insurance-field-numero-apolice", "N-999");
  await tela.enviar();
  assert.equal(tela.server.writes[1]!.body.seguradora, "Seguradora Revisada");
  assert.match(tela.row("pol-1").textContent, /Seguradora Revisada.*N-999/);
  await tela.fechar();
});

test("seguros: a lista pedida antes de salvar e que chega depois não desfaz a edição", async () => {
  const tela = await montar();
  let soltar = () => {};
  tela.server.held = new Promise<void>((resolve) => { soltar = resolve; });
  await tela.tick(); // sai com a foto antiga e fica presa
  tela.server.held = null;
  await tela.clicar(tela.row("pol-1"));
  await tela.clicar(tela.botao("Editar"));
  await tela.digitar("insurance-field-seguradora", "Seguradora Revisada");
  await tela.enviar();
  soltar();
  await tela.esperar();
  assert.match(tela.row("pol-1").textContent, /Seguradora Revisada/);
  // A versão mais nova do servidor vence a que ficou guardada.
  tela.server.items = tela.server.items.map((item) => (item.id === "pol-1" ? { ...item, seguradora: "Seguradora Nova", updatedAt: day(1) } : item));
  await tela.segundoPlano("ok");
  assert.match(tela.row("pol-1").textContent, /Seguradora Nova/);
  await tela.fechar();
});

test("seguros: resposta perdida ao cadastrar — o reenvio é recusado pelo número repetido e a apólice aparece uma vez", async () => {
  const tela = await montar();
  await tela.clicar(tela.botao("Nova apólice"));
  for (const [campo, valor] of [["vehicle", "veh-1"], ["seguradora", "Seguradora Gama"], ["numero-apolice", "N-100"], ["valor", "250,00"], ["vigencia-inicio", "2026-12-01"], ["vigencia-fim", "2027-12-01"], ["cobertura", "Casco e terceiros"]] as const) {
    await tela.digitar(`insurance-field-${campo}`, valor);
  }
  tela.server.write = (body) => {
    if (tela.server.items.some((item) => item.numeroApolice === body.numeroApolice)) return json({ error: { reason: "duplicate_numero_apolice", message: "repetido" } }, 409);
    tela.server.items = [...tela.server.items, { ...POLICIES[0]!, ...body, id: "pol-6", status: "vigente" } as Policy];
    throw new TypeError("resposta perdida");
  };
  await tela.enviar();
  await tela.enviar();
  assert.match(tela.html(), /Já existe uma apólice com este número/);
  await tela.clicar(tela.all((el) => el.localName === "button" && el.textContent.trim() === "Cancelar")[0]);
  assert.equal(tela.rowKeys().filter((key) => key === "pol-6").length, 1);
  await tela.fechar();
});
