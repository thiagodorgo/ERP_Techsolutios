import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, serialize, type MiniDomElement } from "./helpers/mini-dom";
import { pagedList } from "./helpers/paged-list";

// B-PADRAO-ONDAS-WEB 1D — Abastecimento no padrão: cabeçalho da biblioteca, cartões que filtram, gráficos que filtram,
// linha que abre o detalhe (sem botão na linha) e os estados. DOM antes do react-dom.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const { doc, intervals } = installMiniDom();
const { act } = await import("react");

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const vehicles = [
  { id: "veh-1", plate: "AAA0001", model: "Guincho um", isActive: true },
  { id: "veh-2", plate: "BBB0002", model: "Guincho dois", isActive: true },
];
const base = { fueledAt: "2026-12-20T12:00:00.000Z", stationType: "internal", isActive: true, createdAt: "2026-12-20T12:00:00.000Z", updatedAt: "2026-12-20T12:00:00.000Z" };
const logs = [
  { ...base, id: "fl-1", vehicleId: "veh-1", fueledAt: "2026-12-22T12:00:00.000Z", fuelType: "diesel", liters: 50, totalValue: 300, odometer: 1500, kmPerLiter: 10, distanceKm: 500, station: "Bomba um", notes: "Observação sintética" },
  { ...base, id: "fl-2", vehicleId: "veh-1", fueledAt: "2026-12-21T12:00:00.000Z", fuelType: "diesel", liters: 30, totalValue: 0, odometer: 1000, kmPerLiter: null, distanceKm: null },
  { ...base, id: "fl-3", vehicleId: "veh-2", fuelType: "gasolina", liters: 20, totalValue: 120.5, odometer: 900, kmPerLiter: null, distanceKm: null, isActive: false },
];

type Cenario = { holdWrite?: boolean; permissions?: readonly string[]; fail?: boolean; empty?: boolean; hang?: boolean; items?: typeof logs };
const ALL = ["fuel_logs:read", "fuel_logs:create", "fuel_logs:update"];

async function montar(cenario: Cenario = {}) {
  const pedidos: string[] = [];
  const escritas: string[] = [];
  const estado = { fail: cenario.fail ?? false };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    pedidos.push(`${method} ${url}`);
    if (method !== "GET") {
      escritas.push(`${method} ${url} ${String(init?.body)}`);
      if (cenario.holdWrite) return new Promise<Response>(() => {});
      return json({ data: { ...logs[0], ...(JSON.parse(String(init?.body)) as object) } });
    }
    if (url.startsWith("/api/v1/vehicles")) return json({ items: vehicles, pagination: { total: vehicles.length } });
    if (url === "/api/v1/fuel-logs/fl-1") return json({ data: logs[0] });
    if (url.startsWith("/api/v1/fuel-logs")) {
      if (cenario.hang) return new Promise<Response>(() => {});
      if (estado.fail) return json({ error: { message: "falhou" } }, 500);
      return json(pagedList(url, cenario.empty ? [] : cenario.items ?? logs));
    }
    return json({ items: [] });
  }) as unknown as typeof fetch;

  const React = (await import("react")).default;
  const { createRoot } = await import("react-dom/client");
  const { MemoryRouter } = await import("react-router-dom");
  const { mockSessionForEmail } = await import("../src/mocks/auth/context");
  const { setStoredSessionPermissions } = await import("./helpers/session-permissions");
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionProvider } = await import("../src/providers/PermissionProvider");
  const { AbastecimentoPage } = await import("../src/modules/fleet/fuel/pages/AbastecimentoPage");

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
      <MemoryRouter initialEntries={["/fleet/fuel"]}>
        <AuthProvider><TenantProvider><PermissionProvider><AbastecimentoPage /></PermissionProvider></TenantProvider></AuthProvider>
      </MemoryRouter>,
    );
  });
  await esperar();

  const all = (match: (el: MiniDomElement) => boolean) => elements(container, match);
  const byClass = (cls: string) => all((el) => (el.getAttribute("class") ?? "").split(" ").includes(cls));
  const botao = (texto: string) => all((el) => el.localName === "button" && el.textContent.includes(texto))[0];
  const rows = () => all((el) => el.getAttribute("data-row-key") !== null);
  const rowKeys = () => rows().map((el) => el.getAttribute("data-row-key"));
  const row = (key: string) => rows().find((el) => el.getAttribute("data-row-key") === key)!;
  const card = (label: string) => byClass("pat-kpi").find((el) => elements(el, (child) => child.getAttribute("class") === "pat-kpi__label")[0]?.textContent === label)!;
  const cardValue = (label: string) => elements(card(label), (el) => el.getAttribute("class") === "pat-kpi__value")[0]!.textContent.replace(/\s/g, " ");
  const bar = (key: string) => all((el) => el.getAttribute("data-alvo") === key)[0]!;
  const detail = () => byClass("pat-ab-detail-row")[0];
  const state = (name: string) => all((el) => el.getAttribute("data-state") === name);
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
  return { all, byClass, botao, rows, rowKeys, row, card, cardValue, bar, detail, state, clicar, tecla, atualizarEmSegundoPlano, estado, html, fechar, pedidos, escritas };
}

const LABELS = ["Lançamentos na janela", "Total de litros", "Total em R$", "km/L médio da frota"] as const;

test("abastecimento: cabeçalho da biblioteca, linha sem botão que abre um detalhe por clique e teclado", async () => {
  const tela = await montar();
  assert.equal(tela.byClass("page-heading").length, 0);
  assert.equal(tela.byClass("pat-page-header").length, 1);
  assert.deepEqual(tela.rowKeys(), ["fl-1", "fl-2", "fl-3"]);
  assert.ok(tela.rows().every((row) => elements(row, (el) => el.localName === "button" || el.localName === "a").length === 0));
  assert.equal(tela.detail(), undefined);
  await tela.clicar(tela.row("fl-1"));
  assert.ok(tela.detail());
  await tela.clicar(tela.row("fl-1"));
  assert.equal(tela.detail(), undefined);
  await tela.tecla(tela.row("fl-1"), "Enter");
  assert.ok(tela.detail());
  await tela.tecla(tela.row("fl-1"), "Escape");
  assert.equal(tela.detail(), undefined);
  await tela.tecla(tela.row("fl-1"), " ");
  assert.ok(tela.detail());
  await tela.clicar(tela.row("fl-2"));
  assert.equal(tela.byClass("pat-ab-detail-row").length, 1);
  await tela.clicar(tela.row("fl-1"));
  const texto = tela.detail()!.textContent;
  for (const esperado of ["Identificação do postoBomba um", "Observação sintética", "Odômetro1.500 km", "Consumo (km/L)10,00", "SituaçãoAtivo", "Fornecedor—"]) assert.ok(texto.includes(esperado), esperado);
  await tela.fechar();
});

test("abastecimento: somas iguais, cartões filtram, o chip limpa, barras filtram e a ordem é cartões, gráficos, lista", async () => {
  const tela = await montar();
  const somas = () => LABELS.map(tela.cardValue);
  assert.deepEqual(somas(), ["3", "100,00 L", "R$ 420,50", "10,00"]);
  assert.equal(tela.card(LABELS[0]).getAttribute("aria-pressed"), "true");

  await tela.clicar(tela.card("Total em R$"));
  assert.equal(tela.card("Total em R$").getAttribute("aria-pressed"), "true");
  assert.equal(tela.card(LABELS[0]).getAttribute("aria-pressed"), "false");
  assert.match(tela.card("Total em R$").textContent, /Filtro ligado/);
  assert.deepEqual(tela.rowKeys(), ["fl-1", "fl-3"]);
  assert.deepEqual(somas(), ["3", "100,00 L", "R$ 420,50", "10,00"]);
  await tela.clicar(tela.card("Total em R$"));
  assert.equal(tela.rows().length, 3);

  await tela.clicar(tela.card("km/L médio da frota"));
  assert.deepEqual(tela.rowKeys(), ["fl-1"]);
  await tela.clicar(tela.card("Lançamentos na janela"));
  assert.equal(tela.rows().length, 3);
  await tela.clicar(tela.card("Total de litros"));
  await tela.clicar(tela.all((el) => el.getAttribute("aria-label") === "Limpar filtro")[0]!);
  assert.equal(tela.card(LABELS[0]).getAttribute("aria-pressed"), "true");

  await tela.clicar(tela.bar("veh-2"));
  assert.deepEqual(tela.rowKeys(), ["fl-3"]);
  assert.match(tela.html(), /Filtro: BBB0002/);
  await tela.clicar(tela.bar("veh-2"));
  await tela.clicar(tela.bar("diesel"));
  assert.deepEqual(tela.rowKeys(), ["fl-1", "fl-2"]);
  assert.match(tela.html(), /Filtro: Diesel/);
  // O filtro do cartão e das barras não vai à consulta.
  assert.ok(!tela.pedidos.some((pedido) => pedido.includes("vehicle_id")));

  const html = tela.html();
  assert.ok(html.indexOf("pat-kpi-row") < html.indexOf("ui-proportion-bars"));
  assert.ok(html.indexOf("ui-proportion-bars") < html.indexOf("pat-ab-table"));
  await tela.fechar();
});

test("abastecimento: ações seguem com a mesma permissão", async () => {
  const tela = await montar();
  assert.ok(tela.botao("Novo lançamento"));
  await tela.clicar(tela.row("fl-1"));
  assert.ok(tela.botao("Editar"));
  await tela.clicar(tela.botao("Desativar")!);
  assert.deepEqual(tela.escritas, ['PATCH /api/v1/fuel-logs/fl-1 {"isActive":false}']);
  await tela.clicar(tela.row("fl-3"));
  assert.ok(tela.botao("Reativar"));
  await tela.fechar();

  const leitura = await montar({ permissions: ["fuel_logs:read"] });
  assert.equal(leitura.botao("Novo lançamento"), undefined);
  await leitura.clicar(leitura.row("fl-1"));
  assert.ok(leitura.detail());
  assert.equal(leitura.botao("Editar"), undefined);
  assert.equal(leitura.botao("Desativar"), undefined);
  await leitura.fechar();
});

test("abastecimento: gravou e a recarga falhou, a próxima ação parte do registro devolvido", async () => {
  const tela = await montar();
  await tela.clicar(tela.row("fl-1"));
  tela.estado.fail = true;
  await tela.clicar(tela.botao("Desativar")!);
  assert.equal(tela.state("stale").length, 1);
  assert.equal(tela.rows().length, 3);
  assert.match(tela.detail()!.textContent, /SituaçãoInativo/);
  assert.equal(tela.botao("Desativar"), undefined);
  await tela.clicar(tela.botao("Reativar")!);
  assert.ok(tela.escritas[1]!.endsWith('{"isActive":true}'));
  await tela.fechar();
});

test("abastecimento: a janela trava os campos desde o envio", async () => {
  const tela = await montar({ holdWrite: true });
  await tela.clicar(tela.row("fl-1"));
  await tela.clicar(tela.botao("Editar")!);
  const um = (nome: string) => tela.all((el) => el.localName === nome)[0]!;
  assert.equal(propsOf(um("fieldset")).disabled, false);
  await act(async () => {
    (propsOf(um("textarea")).onChange as (event: unknown) => void)({ target: { value: "Observação revisada" } });
  });
  await act(async () => { void (propsOf(um("form")).onSubmit as (e: unknown) => unknown)({ preventDefault() {} }); });
  assert.equal(tela.escritas.length, 1);
  assert.equal(propsOf(um("fieldset")).disabled, true);
  await tela.fechar();
});

test("abastecimento: carregando, vazio, erro, sem permissão, dados desatualizados e lista de várias páginas", async () => {
  const carregando = await montar({ hang: true });
  assert.ok(carregando.byClass("pat-kpi__value").every((el) => el.textContent === "—"));
  assert.equal(carregando.rows().length, 0);
  assert.equal(carregando.all((el) => el.getAttribute("data-state") !== null).length, 0);
  await carregando.fechar();

  const vazio = await montar({ empty: true });
  assert.equal(vazio.state("empty").length, 1);
  await vazio.atualizarEmSegundoPlano(true);
  assert.equal(vazio.state("stale").length, 1);
  assert.equal(vazio.state("error").length, 0);
  await vazio.fechar();

  const erro = await montar({ fail: true });
  assert.equal(erro.state("error").length, 1);
  assert.equal(erro.state("empty").length, 0);
  assert.ok(erro.byClass("pat-kpi__value").every((el) => el.textContent === "—"));
  assert.ok(erro.botao("Tentar de novo"));
  await erro.atualizarEmSegundoPlano(false);
  assert.equal(erro.rows().length, 3);
  await erro.fechar();

  const velho = await montar();
  await velho.atualizarEmSegundoPlano(true);
  await velho.atualizarEmSegundoPlano(true);
  assert.equal(velho.state("stale").length, 1);
  assert.equal(velho.rows().length, 3);
  assert.deepEqual(LABELS.map(velho.cardValue), ["3", "100,00 L", "R$ 420,50", "10,00"]);
  await velho.fechar();

  const negado = await montar({ permissions: ["vehicles:read"] });
  assert.equal(negado.state("forbidden").length, 1);
  assert.equal(negado.rows().length, 0);
  await negado.fechar();

  const longa = await montar({ items: Array.from({ length: 240 }, (_, index) => ({ ...logs[0]!, id: `fl-${index}` })) });
  assert.equal(longa.cardValue(LABELS[0]!), "240");
  assert.doesNotMatch(longa.html(), /nos primeiros/);
  await longa.fechar();
});
