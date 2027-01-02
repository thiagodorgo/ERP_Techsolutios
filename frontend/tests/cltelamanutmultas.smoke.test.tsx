import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, serialize, type MiniDomElement } from "./helpers/mini-dom";
import { pagedList } from "./helpers/paged-list";

// B-PADRAO-ONDAS-WEB 1D — Manutenção e Multas no padrão: cabeçalho da biblioteca, cartões e gráficos que filtram, linha
// que abre o detalhe com as ações (a mesma permissão de antes), os estados e a recusa do servidor. DOM antes do react-dom.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const { doc, intervals } = installMiniDom();
const { act } = await import("react");
const { summarizeFines } = await import("../../src/modules/fines/fine.summary");

// Com mensagem própria: sem ela o assert relê o arquivo inteiro para montar o texto do erro, e a falha leva minutos.
function confere(value: unknown, message = "a condição do teste vale"): asserts value {
  assert.ok(value, message);
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
/** Uma lista de várias páginas, com ids próprios. */
const repetidas = (items: readonly Row[], total: number): Row[] => Array.from({ length: total }, (_, index) => (items[index] ?? { ...items[index % items.length]!, id: `rep-${index}` }));
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString();
const AT = "2026-06-01T12:00:00.000Z";
const month = (iso: string) => `${new Date(iso).getFullYear()}-${String(new Date(iso).getMonth() + 1).padStart(2, "0")}`;

const vehicles = [
  { id: "veh-1", plate: "AAA0001", model: "Guincho um", isActive: true, createdAt: AT, updatedAt: AT },
  { id: "veh-2", plate: "BBB0002", model: "Guincho dois", isActive: true, createdAt: AT, updatedAt: AT },
];

type Row = { readonly id: string } & Record<string, unknown>;
const order = { vehicleId: "veh-1", type: "preventiva", status: "agendada", scheduledFor: day(40), completedAt: null, cost: null, supplier: null, supplierId: null, odometer: null, nextDueAt: null, nextDueOdometer: null, description: "Troca de óleo", isActive: true, itemCount: 0, itemsTotal: 0, createdAt: AT };
const ORDERS: Row[] = [
  { ...order, id: "mo-1", supplier: "Oficina Um", odometer: 1500, itemCount: 2, itemsTotal: 350.5, description: "Troca de óleo e filtros" },
  { ...order, id: "mo-2", vehicleId: "veh-2", scheduledFor: day(-40) },
  { ...order, id: "mo-3", status: "em_execucao", scheduledFor: day(-40), isActive: false },
  { ...order, id: "mo-4", type: "corretiva", description: "Freio" },
  { ...order, id: "mo-5", type: "corretiva", status: "concluida", completedAt: day(-5), cost: 900, description: "Embreagem" },
  { ...order, id: "mo-6", status: "cancelada", description: "Pneu" },
];

const fine = { vehicleId: "veh-1", driverId: null, responsibleOperatorProfileId: null, disposition: "none", dataInfracao: AT, orgao: "Órgão Um", descricao: null, valor: 100, pontos: 3, prazoRecurso: null, prazoPagamento: null, status: "recebida", isActive: true, createdAt: AT };
const FINES: Row[] = [
  { ...fine, id: "fi-1", numeroAuto: "AUTO-1", dataInfracao: day(-10), valor: 300, prazoRecurso: day(3), prazoPagamento: day(30), descricao: "Estacionou em local proibido" },
  { ...fine, id: "fi-2", numeroAuto: "AUTO-2", dataInfracao: day(-20), orgao: "órgão um ", status: "em_recurso", prazoPagamento: day(-2), isActive: false },
  { ...fine, id: "fi-3", numeroAuto: "AUTO-3", dataInfracao: day(-30), orgao: "Órgão Dois", valor: 50.5, status: "paga", prazoPagamento: day(-2), vehicleId: "veh-2" },
  { ...fine, id: "fi-4", numeroAuto: "AUTO-4", dataInfracao: day(-40), orgao: "Órgão Dois", valor: 0, status: "indeferida", prazoPagamento: day(60) },
];

type Mode = "ok" | "fail" | "hang" | "refused" | "withdrawn";
type Screen = "maintenance" | "fines";
type Cenario = { permissions?: readonly string[]; mode?: Mode; items?: readonly Row[]; url?: string; admin?: boolean; summary?: unknown };

const SCREENS = {
  maintenance: { url: "/fleet/maintenance", api: "maintenance-orders", key: "maintenance_orders", items: ORDERS, create: "Nova manutenção" },
  fines: { url: "/fleet/fines", api: "fines", key: "fines", items: FINES, create: "Nova multa" },
} as const;

async function montar(screen: Screen, cenario: Cenario = {}) {
  const alvo = SCREENS[screen];
  const server = { mode: cenario.mode ?? ("ok" as Mode), refusal: 403, items: cenario.items ?? alvo.items, writes: [] as string[], reads: [] as string[] };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    // O 401 só encerra a sessão quando a renovação também é recusada; renovação fora do ar mantém a sessão.
    if (url.includes("/auth/refresh")) return json({ error: { message: "sessão encerrada" } }, 401);
    if (method !== "GET") {
      if (server.mode === "withdrawn") return json({ error: { code: "MAINTENANCE_CONFLICT", reason: "expense_withdrawn", message: "Recusado." } }, 409);
      const id = url.split("/").pop()!;
      server.writes.push(`${method} ${id} ${String(init?.body)}`);
      // Como o servidor: a gravação devolve o registro sem a contagem nem o total dos itens.
      const { itemCount: _count, itemsTotal: _total, ...saved } = { ...server.items.find((item) => item.id === id)!, ...(JSON.parse(String(init?.body)) as object) } as Row;
      server.items = server.items.map((item) => (item.id === id ? { ...item, ...saved } : item));
      return json({ data: saved });
    }
    server.reads.push(url);
    if (url.startsWith("/api/v1/vehicles")) return json({ items: vehicles, pagination: { limit: 100, offset: 0, total: vehicles.length } });
    if (new RegExp(`/api/v1/${alvo.api}(\\?|$)`).test(url)) {
      if (server.mode === "hang") return new Promise<Response>(() => {});
      if (server.mode === "refused") return json({ error: { message: "sem acesso" } }, server.refusal);
      if (server.mode === "fail") return json({ error: { message: "falhou" } }, 500);
      const search = new URL(url, "http://example.invalid").searchParams.get("search")?.toLowerCase();
      const candidates = screen === "fines" ? server.items.filter(item => (!new URL(url, "http://example.invalid").searchParams.get("vehicle_id") || item.vehicleId === new URL(url,"http://example.invalid").searchParams.get("vehicle_id")) && (!new URL(url,"http://example.invalid").searchParams.has("is_active") || item.isActive === (new URL(url,"http://example.invalid").searchParams.get("is_active") === "true"))) : server.items;
      const selected = screen === "fines" && search ? candidates.filter((item) =>
        Object.values(item).some((value) => String(value).toLowerCase().includes(search)) || (search === "zzz9" && item.id === "fi-101"),
      ) : candidates;
      return json({ summary: screen === "fines" ? cenario.summary ?? summarizeFines(selected.map(f => ({valor: f.valor, status: String(f.status), orgao: String(f.orgao), prazo_recurso: f.prazoRecurso ? new Date(String(f.prazoRecurso)) : null, prazo_pagamento: f.prazoPagamento ? new Date(String(f.prazoPagamento)) : null}))) : undefined, ...pagedList(url, selected) });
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
  const { ManutencaoPage } = await import("../src/modules/fleet/maintenance/pages/ManutencaoPage");
  const { MultasPage } = await import("../src/modules/fleet/fines/pages/MultasPage");
  const Page = screen === "maintenance" ? ManutencaoPage : MultasPage;

  const permissions = [...(cenario.permissions ?? [`${alvo.key}:read`, `${alvo.key}:create`, `${alvo.key}:update`, "vehicles:read"])];
  window.localStorage.clear();
  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  window.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "ten-industrial-01", tenantName: "Organização", tenantStatus: "active", branchId: "fil-sp-01", branchName: "Filial",
    role: cenario.admin ? "Administrador" : "Gestor Operacional", permissions, enabledModules: ["dashboard", "work-orders"], scope: "branch",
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
      <MemoryRouter initialEntries={[cenario.url ?? alvo.url]}>
        <AuthProvider><TenantProvider><PermissionProvider><Page /></PermissionProvider></TenantProvider></AuthProvider>
      </MemoryRouter>,
    );
  });
  await esperar();

  const all = (match: (el: MiniDomElement) => boolean) => elements(container, match);
  const byClass = (cls: string) => all((el) => (el.getAttribute("class") ?? "").split(" ").includes(cls));
  const botao = (texto: string) => all((el) => el.localName === "button" && el.textContent.trim() === texto)[0];
  const rows = () => all((el) => el.getAttribute("data-row-key") !== null);
  const rowKeys = () => rows().map((el) => el.getAttribute("data-row-key")).sort();
  const row = (key: string) => rows().find((el) => el.getAttribute("data-row-key") === key)!;
  const card = (label: string) => byClass("pat-kpi").find((el) => elements(el, (child) => child.getAttribute("class") === "pat-kpi__label")[0]?.textContent === label)!;
  const cardValue = (label: string) => elements(card(label), (el) => el.getAttribute("class") === "pat-kpi__value")[0]!.textContent.replace(/\s/g, " ");
  const bar = (key: string) => all((el) => el.getAttribute("data-alvo") === key)[0]!;
  const detail = () => byClass("pat-ab-detail-row")[0];
  const state = (name: string) => all((el) => el.getAttribute("data-state") === name).length;
  const forms = () => all((el) => el.localName === "form").length;
  const clicar = async (el: MiniDomElement | undefined) => {
    confere(el, "o alvo do clique existe");
    await act(async () => { el.click(); });
    await esperar();
  };
  const tecla = async (el: MiniDomElement, key: string) => {
    await act(async () => { (propsOf(el).onKeyDown as (e: unknown) => void)({ key, preventDefault() {} }); });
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
  const html = () => serialize(container);
  return { all, byClass, botao, rows, rowKeys, row, card, cardValue, bar, detail, state, forms, clicar, tecla, segundoPlano, fechar, html, server };
}

const CASOS = [
  { screen: "maintenance", nome: "manutenção", linha: "mo-1", outra: "mo-2", visiveis: 3, detalhe: ["Oficina Um", "Odômetro1.500 km", "Itens2", "350,50", "TipoPreventiva", "AAA0001", "Troca de óleo e filtros", "RegistroAtivo"], segredo: /Troca de óleo|AAA0001|Nova manutenção/ },
  { screen: "fines", nome: "multas", linha: "fi-1", outra: "fi-2", visiveis: 4, detalhe: ["AUTO-1", "ÓrgãoÓrgão Um", "Pontos3", "300,00", "Vence em 3 dia(s)", "AAA0001", "Estacionou em local proibido", "RegistroAtivo"], segredo: /AUTO-1|Órgão Um|Nova multa/ },
] as const;

for (const caso of CASOS) {
  const { screen, nome, linha, outra, visiveis } = caso;

  test(`${nome}: cabeçalho da biblioteca, linha sem botão que abre um detalhe por clique e teclado`, async () => {
    const tela = await montar(screen);
    assert.equal(tela.byClass("page-heading").length, 0);
    assert.equal(tela.byClass("pat-page-header").length, 1);
    assert.equal(tela.rows().length, visiveis);
    confere(tela.rows().every((row) => elements(row, (el) => el.localName === "button" || el.localName === "a").length === 0));
    assert.doesNotMatch(tela.byClass("pat-ab-table")[0]!.textContent, /Ações/);
    confere(!tela.detail());
    await tela.clicar(tela.row(linha));
    for (const esperado of caso.detalhe) confere(tela.detail()!.textContent.includes(esperado), esperado);
    await tela.clicar(tela.row(linha));
    confere(!tela.detail());
    await tela.tecla(tela.row(linha), "Enter");
    confere(tela.detail());
    await tela.tecla(tela.row(linha), "Escape");
    confere(!tela.detail());
    await tela.tecla(tela.row(linha), " ");
    confere(tela.detail());
    await tela.clicar(tela.row(outra));
    assert.equal(tela.byClass("pat-ab-detail-row").length, 1);
    await tela.fechar();
  });

  test(`${nome}: cartões em cima, gráficos no meio, lista embaixo`, async () => {
    const tela = await montar(screen);
    const html = tela.html();
    confere(html.indexOf("pat-kpi-row") > 0);
    confere(html.indexOf("pat-kpi-row") < html.indexOf("ui-proportion-bars"));
    confere(html.lastIndexOf("ui-proportion-bars") < html.indexOf("pat-ab-table"));
    await tela.fechar();
  });

  test(`${nome}: carregando, vazio, erro, sem permissão, dados desatualizados e lista de várias páginas`, async () => {
    const semNumero = (tela: { byClass: (cls: string) => MiniDomElement[] }) => {
      const valores = tela.byClass("pat-kpi__value");
      confere(valores.length > 0 && valores.every((el) => el.textContent === "—"));
    };
    const carregando = await montar(screen, { mode: "hang" });
    semNumero(carregando);
    assert.equal(carregando.all((el) => el.getAttribute("data-state") !== null).length, 0);
    await carregando.fechar();

    const vazio = await montar(screen, { items: [] });
    assert.equal(vazio.state("empty"), 1);
    assert.equal(vazio.byClass("ui-proportion-bars").length, 0);
    await vazio.fechar();

    const erro = await montar(screen, { mode: "fail" });
    assert.equal(erro.state("error"), 1);
    assert.equal(erro.state("empty"), 0);
    semNumero(erro);
    erro.server.mode = "ok";
    await erro.clicar(erro.botao("Tentar de novo"));
    assert.equal(erro.rows().length, visiveis);
    await erro.fechar();

    const negado = await montar(screen, { permissions: ["vehicles:read"] });
    assert.equal(negado.state("forbidden"), 1);
    assert.equal(negado.rows().length, 0);
    confere(!negado.botao(SCREENS[screen].create));
    await negado.fechar();

    // Mais de uma página: a tela lê todas, e nem cartão, nem gráfico, nem lista fala em "nos primeiros N".
    const longa = await montar(screen, { items: repetidas(SCREENS[screen].items, 240) });
    assert.doesNotMatch(longa.html(), /nos primeiros/);
    assert.ok(longa.server.reads.some((url) => url.includes(SCREENS[screen].api) && url.includes("offset=200")), "a última página é lida");
    if (screen === "fines") assert.equal(longa.cardValue("Total de multas"), "240");
    if (screen === "fines") assert.deepEqual(longa.byClass("pat-kpi__hint").map(el=>el.textContent), ["todas as situações", "soma das multas listadas", "recurso ou pagamento, já vencidos incluídos"]);
    await longa.fechar();
  });

  test(`${nome}: queda mantém os dados com o aviso; 401 e 403 tiram lista, números, detalhe e janela`, async () => {
    const tela = await montar(screen);
    for (const refusal of [403, 401]) {
      await tela.clicar(tela.row(linha));
      await tela.clicar(tela.botao("Editar"));
      confere(tela.forms() > 0);

      await tela.segundoPlano("fail");
      assert.equal(tela.state("stale"), 1);
      assert.equal(tela.state("forbidden"), 0);
      assert.equal(tela.rows().length, visiveis);
      confere(tela.detail());
      confere(tela.forms() > 0);

      tela.server.refusal = refusal;
      // Uma queda de rede depois da recusa não traz a lista de volta.
      for (const mode of ["refused", "fail"] as const) {
        await tela.segundoPlano(mode);
        assert.equal(tela.state("forbidden"), 1);
        assert.equal(tela.state("stale"), 0);
        assert.equal(tela.rows().length + tela.byClass("pat-kpi").length + tela.byClass("ui-proportion-bars").length + tela.forms(), 0);
        assert.doesNotMatch(tela.html(), caso.segredo);
      }

      await tela.segundoPlano("ok");
      if (refusal === 401) {
        // O cliente HTTP encerra a sessão no 401: nesta tela a lista não volta, só com nova entrada.
        assert.equal(tela.state("forbidden"), 1);
        assert.equal(tela.rows().length, 0);
        break;
      }
      assert.equal(tela.rows().length, visiveis);
      confere(!tela.detail());
      assert.equal(tela.forms(), 0);
    }
    await tela.fechar();
  });

  test(`${nome}: só quem lê não vê nenhuma ação`, async () => {
    const tela = await montar(screen, { permissions: [`${SCREENS[screen].key}:read`, "vehicles:read"] });
    confere(!tela.botao(SCREENS[screen].create));
    await tela.clicar(tela.row(linha));
    confere(tela.detail());
    assert.equal(elements(tela.detail()!, (el) => el.localName === "button").length, 0);
    await tela.fechar();
  });

  test(`${nome}: gravou e a recarga falhou, a tela mostra o registro devolvido`, async () => {
    const tela = await montar(screen);
    await tela.clicar(tela.row(linha));
    tela.server.mode = "fail";
    await tela.clicar(tela.botao("Desativar"));
    assert.equal(tela.state("stale"), 1);
    assert.match(tela.detail()!.textContent, /RegistroInativo/);
    if (screen === "maintenance") assert.match(tela.detail()!.textContent, /Itens2.*350,50/);
    await tela.clicar(tela.botao("Reativar"));
    assert.deepEqual(tela.server.writes, [`PATCH ${linha} {"isActive":false}`, `PATCH ${linha} {"isActive":true}`]);
    await tela.fechar();
  });
}

const LATE = "Agendadas em atraso";

test("manutenção: cada cartão filtra o número que mostra; clicar de novo e o chip tiram", async () => {
  const tela = await montar("maintenance");
  assert.equal(tela.cardValue("Manutenções na aba"), "3");
  assert.equal(tela.card("Manutenções na aba").getAttribute("aria-pressed"), "true");
  for (const [label, keys] of [["Agendadas", ["mo-1", "mo-2"]], ["Em execução", ["mo-3"]], [LATE, ["mo-2"]]] as const) {
    assert.equal(tela.cardValue(label), String(keys.length));
    await tela.clicar(tela.card(label));
    assert.deepEqual(tela.rowKeys(), keys);
    assert.equal(tela.card(label).getAttribute("aria-pressed"), "true");
    assert.equal(tela.card("Manutenções na aba").getAttribute("aria-pressed"), "false");
    assert.equal(tela.cardValue("Manutenções na aba"), "3");
    confere(tela.html().includes(`Filtro: ${label}`));
    await tela.clicar(tela.card(label));
    assert.equal(tela.rows().length, 3);
  }
  await tela.clicar(tela.card(LATE));
  await tela.clicar(tela.all((el) => el.getAttribute("aria-label") === "Limpar filtro")[0]);
  assert.equal(tela.rows().length, 3);
  await tela.fechar();
});

test("manutenção: barras de viatura e de mês filtram; trocar de aba tira o filtro e muda os cartões", async () => {
  const tela = await montar("maintenance");
  await tela.clicar(tela.bar("veh-2"));
  assert.deepEqual(tela.rowKeys(), ["mo-2"]);
  assert.match(tela.html(), /Filtro: BBB0002/);
  await tela.clicar(tela.bar("veh-2"));
  assert.equal(tela.rows().length, 3);
  await tela.clicar(tela.bar(month(day(-40))));
  assert.deepEqual(tela.rowKeys(), ["mo-2", "mo-3"]);

  await tela.clicar(tela.botao("Histórico"));
  assert.deepEqual(tela.rowKeys(), ["mo-5", "mo-6"]);
  assert.doesNotMatch(tela.html(), /Filtro: /);
  assert.equal(tela.cardValue("Concluídas"), "1");
  await tela.clicar(tela.card("Canceladas"));
  assert.deepEqual(tela.rowKeys(), ["mo-6"]);
  await tela.clicar(tela.botao("Corretivas"));
  assert.deepEqual(tela.rowKeys(), ["mo-4"]);
  await tela.fechar();

  const endereco = await montar("maintenance", { url: "/fleet/maintenance?tab=historico&vehicle=veh-1" });
  assert.deepEqual(endereco.rowKeys(), ["mo-5", "mo-6"]);
  await endereco.fechar();
});

test("manutenção: reativar o que nasceu de gasto retirado diz para lançar o gasto de novo", async () => {
  const tela = await montar("maintenance", { items: [{ ...order, id: "mo-9", isActive: false }] });
  tela.server.mode = "withdrawn";
  await tela.clicar(tela.row("mo-9"));
  await tela.clicar(tela.botao("Reativar"));
  assert.match(tela.html(), /O autor retirou este gasto do relatório de despesas\. Para voltar a contar, lance o gasto de novo\./);
  assert.doesNotMatch(tela.html(), /Tente novamente/);
  await tela.fechar();
});

test("manutenção: cada ação de antes, no detalhe, com a mesma chamada", async () => {
  const tela = await montar("maintenance");
  confere(tela.botao("Nova manutenção"));
  await tela.clicar(tela.row("mo-1"));
  await tela.clicar(tela.botao("Avançar situação"));
  confere(tela.botao("Cancelar"));
  await tela.clicar(tela.botao("Iniciar"));
  assert.deepEqual(tela.server.writes, ['PATCH mo-1 {"status":"em_execucao"}']);
  // Concluir pede custo e data numa janela; nada vai ao servidor antes dela.
  await tela.clicar(tela.botao("Avançar situação"));
  await tela.clicar(tela.botao("Concluir"));
  confere(tela.forms() > 0);
  assert.equal(tela.server.writes.length, 1);
  await tela.fechar();

  const encerrada = await montar("maintenance", { url: "/fleet/maintenance?tab=historico" });
  await encerrada.clicar(encerrada.row("mo-5"));
  confere(!encerrada.botao("Avançar situação"));
  confere(encerrada.botao("Editar"));
  await encerrada.fechar();
});

const DUE = "A vencer (≤7 dias)";

test("multas: somas iguais às de antes; cartões filtram e o chip limpa", async () => {
  const tela = await montar("fines");
  const somas = () => ["Total de multas", "Valor total", DUE].map(tela.cardValue);
  assert.deepEqual(somas(), ["4", "R$ 450,50", "2"]);
  assert.equal(tela.card("Total de multas").getAttribute("aria-pressed"), "true");
  for (const [label, chip, keys] of [["Valor total", "Com valor na soma", ["fi-1", "fi-2", "fi-3"]], [DUE, DUE, ["fi-1", "fi-2"]]] as const) {
    await tela.clicar(tela.card(label));
    assert.deepEqual(tela.rowKeys(), keys);
    assert.equal(tela.card(label).getAttribute("aria-pressed"), "true");
    confere(tela.html().includes(`Filtro: ${chip}`));
    assert.deepEqual(somas(), ["4", "R$ 450,50", "2"]);
    await tela.clicar(tela.card(label));
    assert.equal(tela.rows().length, 4);
  }
  await tela.clicar(tela.card(DUE));
  await tela.clicar(tela.all((el) => el.getAttribute("aria-label") === "Limpar filtro")[0]);
  assert.equal(tela.rows().length, 4);
  await tela.fechar();

  const viatura = await montar("fines", { url: "/fleet/fines?vehicle=veh-2" });
  assert.equal(viatura.cardValue("Valor total"), "R$ 50,50");
  await viatura.fechar();
});

test("multas: barras de situação e de órgão filtram; o endereço com filtro abre já filtrado", async () => {
  const tela = await montar("fines");
  await tela.clicar(tela.bar("recebida"));
  assert.deepEqual(tela.rowKeys(), ["fi-1"]);
  assert.match(tela.html(), /Filtro: Recebida/);
  await tela.clicar(tela.bar("recebida"));
  assert.equal(tela.rows().length, 4);
  // O mesmo órgão com caixa e espaço diferentes é uma barra só, com a soma das duas multas.
  assert.match(tela.bar("órgão um").textContent.replace(/\s/g, " "), /Órgão Um.*R\$ 400,00/);
  await tela.clicar(tela.bar("órgão um"));
  assert.deepEqual(tela.rowKeys(), ["fi-1", "fi-2"]);
  await tela.clicar(tela.botao("Paga"));
  assert.deepEqual(tela.rowKeys(), ["fi-3"]);
  await tela.clicar(tela.botao("Todas"));
  assert.equal(tela.rows().length, 4);
  await tela.fechar();

  const endereco = await montar("fines", { url: "/fleet/fines?situacao=em_recurso&prazo=7d" });
  assert.deepEqual(endereco.rowKeys(), ["fi-2"]);
  assert.equal(endereco.card(DUE).getAttribute("aria-pressed"), "true");
  await endereco.fechar();
});

test("multas: cada ação de antes, no detalhe; cancelar só para administrador", async () => {
  const tela = await montar("fines");
  confere(tela.botao("Nova multa"));
  await tela.clicar(tela.row("fi-1"));
  await tela.clicar(tela.botao("Avançar situação"));
  confere(tela.botao("Registrar pagamento"));
  confere(!tela.botao("Cancelar multa"));
  await tela.clicar(tela.botao("Entrar com recurso"));
  assert.deepEqual(tela.server.writes, ['PATCH fi-1 {"status":"em_recurso"}']);
  await tela.fechar();

  const admin = await montar("fines", { admin: true });
  await admin.clicar(admin.row("fi-1"));
  await admin.clicar(admin.botao("Avançar situação"));
  await admin.clicar(admin.botao("Cancelar multa"));
  assert.deepEqual(admin.server.writes, ['PATCH fi-1 {"status":"cancelada"}']);
  await admin.fechar();
});

test("manutenção: uma fileira de abas só; o registro ativo ou inativo vira filtro", async () => {
  const tela = await montar("maintenance");
  assert.equal(tela.all((el) => el.getAttribute("role") === "tablist").length, 1);
  const registro = tela.all((el) => el.localName === "select").find((el) => el.textContent.startsWith("Todos"));
  confere(registro, "o filtro Registro existe");
  await act(async () => { (propsOf(registro).onChange as (e: unknown) => void)({ target: { value: "inactive" } }); });
  for (let i = 0; i < 20; i += 1) await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  assert.deepEqual(tela.rowKeys(), ["mo-3"]);
  await tela.fechar();
});

test("manutenção: o item não tem botão na linha; a linha abre Editar e Excluir", async () => {
  const React = (await import("react")).default;
  const { createRoot } = await import("react-dom/client");
  const { MaintenanceItemsSection } = await import("../src/modules/fleet/maintenance/components/MaintenanceItemsSection");
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const edited: string[] = [];
  await act(async () => {
    root.render(
      <MaintenanceItemsSection
        items={[{ id: "it-1", itemType: "service", description: "Troca", unitValue: 10, quantity: 1, lineTotal: 10, notes: null }]}
        totals={{ totalServices: 10, totalProducts: 0, total: 10, itemCount: 1 }}
        canEdit
        onAdd={() => {}}
        onEditItem={(item) => edited.push(item.id)}
        onRemoveItem={() => {}}
        onPrint={() => {}}
      />,
    );
  });
  const linha = elements(container, (el) => el.getAttribute("data-row-key") === "it-1")[0]!;
  const editar = () => elements(container, (el) => el.getAttribute("aria-label") === "Editar item Troca")[0];
  assert.equal(elements(linha, (el) => el.localName === "button").length, 0);
  confere(!editar());
  await act(async () => { linha.click(); });
  confere(editar(), "Editar aparece no detalhe");
  await act(async () => { editar()!.click(); });
  assert.deepEqual(edited, ["it-1"]);
  await act(async () => { root.unmount(); });
  doc.body.removeChild(container);
});

test("multas: uma fileira de abas só; o registro ativo ou inativo vira filtro", async () => {
  const tela = await montar("fines");
  assert.equal(tela.all((el) => el.getAttribute("role") === "tablist").length, 1);
  const registro = tela.all((el) => el.localName === "select").find((el) => el.textContent.startsWith("Todos"));
  confere(registro, "o filtro Registro existe");
  await act(async () => { (propsOf(registro).onChange as (e: unknown) => void)({ target: { value: "inactive" } }); });
  for (let i = 0; i < 20; i += 1) await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
  assert.deepEqual(tela.rowKeys(), ["fi-2"]);
  await tela.fechar();
});

for (const { screen, term, id } of [
  { screen: "maintenance", term: "filtros", id: "mo-1" },
  { screen: "fines", term: "AUTO-1", id: "fi-1" },
] as const) {
  test(`P-FROTA-BUSCA-CABECALHO (${screen}): a busca lateral abre a linha`, async () => {
    const { findPaletteItems } = await import("../src/components/command-palette/sources");
    const tela = await montar(screen);
    try {
      if (screen === "maintenance") assert.deepEqual(await findPaletteItems("Embreagem"), []);
      const results = await findPaletteItems(term);
      assert.deepEqual(results.map((entry) => entry.id), [id]);
      await act(async () => results[0]?.open());
      assert.deepEqual(tela.rowKeys(), [id]);
      assert.equal(tela.row(id)?.getAttribute("aria-expanded"), "true");
      assert.equal(tela.byClass("ui-search").length, 0);
      await tela.clicar(tela.all((el) => el.getAttribute("aria-label") === "Limpar filtro")[0]);
      assert.equal(tela.rowKeys().length > 1, true);
      await tela.segundoPlano("refused");
      assert.deepEqual(await findPaletteItems(term), []);
    } finally {
      await tela.fechar();
    }
  });
}


test("T-MULTA-WEB-BUSCA a busca lateral encontra fora das primeiras 100 e abre o recorte do servidor", async () => {
  const { findPaletteItems } = await import("../src/components/command-palette/sources");
  const tela = await montar("fines", { items: repetidas(FINES, 101) });
  try {
    tela.server.items = [{ ...fine, id: "fi-101", numeroAuto: "AUTO-101", vehicleId: "veh-101", driverId: "condutor-101" }];
    const found = await findPaletteItems("ZZZ9");
    assert.equal(found.length, 1);
    assert.match(found[0].label, /Multas/);
    assert.ok(tela.server.reads.some((url) => /\/fines\?.*search=ZZZ9/.test(url)));
    await act(async () => found[0].open());
    for (let i = 0; i < 20; i += 1) await act(async () => { await new Promise((resolve) => setImmediate(resolve)); });
    assert.deepEqual(tela.rowKeys(), ["fi-101"], "a placa ou o condutor não precisam estar nos seletores locais");
    assert.match(tela.html(), /ZZZ9/);
  } finally { await tela.fechar(); }
});


test("T-MULTA-TOTAIS-SERVIDOR o cartão não soma a janela nem arredonda o decimal do servidor", async () => {
 const tela = await montar("fines", { items: repetidas(FINES, 101), summary: { count: 101, totalValor: "90071992547409.93", dueSoonCount: 85, byStatus: [{status: "recebida", count: 101}], byAgency: [{key: "orgao um", label: "Órgão Um", amount: "90071992547409.93"}] } });
 try {
  assert.equal(tela.cardValue("Total de multas"), "101");
  assert.match(tela.cardValue("Valor total"), /90\.071\.992\.547\.409,93/);
  assert.equal(tela.cardValue(DUE), "85");
 } finally { await tela.fechar(); }
});


test("T-MULTA-RESUMO-QUEDA mantém resumo na queda do mesmo recorte e o apaga na recusa", async()=>{
 const tela=await montar("fines");
 try {
  const before=tela.cardValue("Valor total");
  await tela.segundoPlano("fail");
  assert.equal(tela.cardValue("Valor total"),before);
  await tela.segundoPlano("refused");
  assert.equal(tela.card("Valor total"),undefined);
 } finally {await tela.fechar();}
});
