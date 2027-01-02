import assert from "node:assert/strict";
import test, { afterEach } from "node:test";

import { elements, installMiniDom, propsOf, serialize, type MiniDomElement } from "./helpers/mini-dom";

// B-PADRAO-ONDAS-WEB 3D — Perfis, Liberações, Painel gerencial e Remunerações no padrão, montados de verdade: cabeçalho da
// biblioteca, cartões e gráficos que filtram, linha que abre o detalhe com as ações, os cinco estados e as permissões.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const { doc, intervals } = installMiniDom();
/** As telas ainda montadas: o caso que falha no meio não chega ao `fechar`, e a tela dele sujaria os casos seguintes. */
const abertas = new Set<() => Promise<void>>();
afterEach(async () => {
  for (const fechar of [...abertas]) await fechar();
});
/** Com mensagem própria: sem ela o node relê o arquivo inteiro para montar o texto do erro, e a falha leva minutos. */
function ok(value: unknown, message = "esperava verdadeiro"): asserts value {
  assert.equal(Boolean(value), true, message);
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

type Mode = "ok" | "fail" | "hang" | "refused";
type Tela = "perfis" | "liberacoes" | "painel" | "remuneracoes";
type Call = { readonly url: string; readonly method: string; readonly body?: Record<string, unknown> };
type Reply = (call: Call) => unknown;

const PAGES = {
  perfis: async () => (await import("../src/modules/patios/profiles/pages/PerfisPage")).PerfisPage,
  liberacoes: async () => (await import("../src/modules/patios/release/pages/LiberacoesPage")).LiberacoesPage,
  painel: async () => (await import("../src/modules/patios/dashboard/pages/PainelPatiosPage")).PainelPatiosPage,
  remuneracoes: async () => (await import("../src/modules/finance/commissions/pages/RemuneracoesPage")).RemuneracoesPage,
} as const;
/** A consulta principal de cada tela: é nela que valem os modos de falha. */
const MAIN: Record<Tela, RegExp> = {
  perfis: /\/jurisdiction-profiles(\?|$)/,
  liberacoes: /\/impound-processes(\?|$)/,
  painel: /\/patios\/dashboard\/summary/,
  remuneracoes: /\/commissions\/statements\//,
};

const AT = "2026-06-01T12:00:00.000Z";
const PROFILES = [
  { id: "p1", name: "Convênio Alfa", scope: "PUBLIC_AGREEMENT", dailyModel: "ROLLING_24H", dailyCap: "SIX_MONTHS", active: true, createdAt: AT, appliesToAllYards: true, yardIds: [] },
  { id: "p2", name: "Convênio Beta", scope: "PUBLIC_AGREEMENT", dailyModel: "CALENDAR", dailyCap: "SIX_MONTHS", active: false, createdAt: AT, appliesToAllYards: true, yardIds: [] },
  { id: "p3", name: "Contrato Gama", scope: "PRIVATE_CONTRACT", dailyModel: "ROLLING_24H", dailyCap: "UNLIMITED", active: true, createdAt: AT, appliesToAllYards: true, yardIds: [] },
];
const impound = (id: string, status: string, plate: string, yardId: string, originAuthority: string, extra: object = {}) => ({
  id, status, vehiclePlate: plate, vehicleBrand: "Marca", vehicleModel: "Modelo", vehicleColor: "Prata", ownerDisplayName: "P••• S•••", removalDocumentNumber: `REM-${id}`,
  sealNumber: `LAC-${id}`, yardId, originAuthority, enteredAt: AT, createdAt: AT, restrictionAlerts: [], ...extra,
});
const PROCESSES = [
  impound("i1", "RELEASE_IN_PROGRESS", "AAA1A11", "y1", "Autoridade Municipal", { restrictionAlerts: [{ type: "JUDICIAL", typeLabel: "Judicial", reason: "sintética" }] }),
  impound("i2", "RELEASED_FOR_REPAIR", "BBB2B22", "y1", "Autoridade Estadual"),
  impound("i3", "RELEASE_IN_PROGRESS", "CCC3C33", "y2", "Autoridade Municipal"),
  impound("i4", "ACTIVE_CUSTODY", "DDD4D44", "y2", "Autoridade Municipal"),
];
const SUMMARY = {
  occupancy: [{ yardId: "y1", yardName: "Pátio Central", totalSpots: 100, occupiedSpots: 62, freeSpots: 34, blockedSpots: 4 }],
  totalProcesses: 82, processesByPhase: { RECEPTION: 5, CUSTODY: 60, RELEASE: 10, AUCTION: 5, CLOSED: 2 }, overdueNotifications: 7, releaseQueueDepth: 12, openLots: 3,
  auctionRevenue: { currentMonthTotal: "18500.00", grandTotal: "203400.50", byBeneficiary: [{ beneficiaryKind: "REMOVAL_STORAGE", totalAmount: "9000.00" }] },
  deadlineAlerts: [{ processId: "proc-1", kind: "OWNER_INITIAL", dueAt: "2026-06-01" }],
};
const vehicle = (processId: string, plate: string, entryDate: string) => ({ processId, plate, entryDate, exitDate: null, debts: "10.00", blockCode: null, autoCount: null, theftFlag: false, renajudFlag: false, financingFlag: false, status: "ACTIVE_CUSTODY", vehicleType: "Automóvel", removalReason: null });
const statistics = (url: string) => {
  const query = new URL(url, "http://local").searchParams;
  const list = [vehicle("v1", "NOV1A11", "2026-11-03"), vehicle("v2", "NOV2B22", "2026-11-15"), vehicle("v3", "DEZ3C33", "2026-12-02")];
  return {
    periodStart: query.get("startDate"), periodEnd: query.get("endDate"),
    indicators: [["apprehended", "Apreendidos", 3], ["released", "Liberados", 1], ["renajud", "Renajud", 0], ["theft", "Furto/Roubo", 0], ["financial_pending", "Pendências Financeiras", 0]].map(([key, label, count]) => ({ key, label, count, percent: "0.00", enabled: true })),
    analyticalList: query.get("indicator") === "released" ? [list[0]] : list,
    monthlySeries: [{ month: "2026-11", entries: 2, releases: 1 }, { month: "2026-12", entries: 1, releases: 0 }],
  };
};
const PAYEES = { items: [{ payee_id: "u-1", total: 300, count: 2 }, { payee_id: "u-2", total: 120, count: 1 }, { payee_id: "u-3", total: 0, count: 0 }], total: 420, from: "2026-12-01", to: "2026-12-31" };
const CALCULATIONS = [
  { id: "c1", payeeId: "u-1", amount: 200, status: "calculated", sourceType: "work_order", sourceId: "os-1", settledAt: null, createdAt: AT },
  { id: "c2", payeeId: "u-1", amount: 100, status: "calculated", sourceType: "work_order", sourceId: "os-2", settledAt: AT, createdAt: AT },
];

// Responde como o servidor: um pedido só, com o recorte da fila, os filtros e os totais por situação da fila inteira.
const filaDoServidor: Reply = ({ url }) => {
  const query = new URL(url, "http://local").searchParams;
  const statuses = ["RELEASE_IN_PROGRESS", "RELEASED_FOR_REPAIR", ...(query.get("include_eligible") === "true" ? ["ACTIVE_CUSTODY"] : [])];
  const fila = PROCESSES.filter((item) => query.get("release_queue") !== "true" || statuses.includes(item.status));
  const data = fila.filter((item) => (!query.get("status") || item.status === query.get("status"))
    && (!query.get("yard_id") || item.yardId === query.get("yard_id"))
    && (!query.get("authority") || item.originAuthority === query.get("authority"))
    && (!query.get("restriction_type") || item.restrictionAlerts.length > 0)
    && (!query.get("search") || item.vehiclePlate.includes(query.get("search")!.toUpperCase())));
  const contar = (rows: typeof fila, field: "yardId" | "originAuthority") =>
    [...new Set(rows.map((item) => item[field]))].map((key) => ({ [field]: key, count: rows.filter((item) => item[field] === key).length }));
  return {
    data, pagination: { limit: 100, offset: 0, total: data.length },
    ...(query.get("queue_totals") === "true" ? { queueTotals: statuses.map((status) => {
      const rows = fila.filter((item) => item.status === status);
      return { status, total: rows.length, withRestriction: rows.filter((item) => item.restrictionAlerts.length > 0).length, byYard: contar(rows, "yardId"), byAuthority: contar(rows, "originAuthority") };
    }) } : {}),
  };
};

type Cenario = { readonly tela: Tela; readonly permissions?: readonly string[]; readonly mode?: Mode; readonly main?: Reply; readonly write?: Reply; readonly url?: string };

const ALL: Record<Tela, readonly string[]> = {
  perfis: ["jurisdiction:read", "jurisdiction:create", "jurisdiction:update"],
  liberacoes: ["impound:read"],
  painel: ["impound:read", "reports:export"],
  remuneracoes: ["commissions:read", "commissions:settle", "commissions:manage_policy", "users:read"],
};
const DEFAULT: Record<Tela, Reply> = {
  perfis: () => ({ data: PROFILES, pagination: { limit: 100, offset: 0, total: PROFILES.length } }),
  liberacoes: filaDoServidor,
  painel: ({ url }) => ({ data: url.includes("startDate") ? { ...SUMMARY, statistics: statistics(url) } : SUMMARY }),
  remuneracoes: () => ({ data: PAYEES }),
};

async function montar(cenario: Cenario) {
  const { tela } = cenario;
  const server = { mode: cenario.mode ?? ("ok" as Mode), main: cenario.main ?? DEFAULT[tela], calls: [] as Call[], held: null as null | Promise<void> };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const call: Call = { url, method, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined };
    server.calls.push(call);
    if (method !== "GET") {
      if (server.held) await server.held;
      return json(cenario.write?.(call) ?? { data: {} });
    }
    if (MAIN[tela].test(url)) {
      if (server.mode === "hang") return new Promise<Response>(() => {});
      if (server.mode === "refused") return json({ error: { message: "sem acesso" } }, 403);
      if (server.mode === "fail") return json({ error: { message: "falhou" } }, 500);
      return json(server.main(call));
    }
    if (/\/jurisdiction-profiles\/p\d/.test(url)) {
      if (server.held) await server.held;
      return json({ data: { ...PROFILES.find((item) => url.endsWith(item.id)), ownerNotifDays: 10, noticeEdictDay: 30, auctionEligibleDay: 60, auctionEdictBusinessDays: 15, releaseRequirements: [], notes: null } });
    }
    if (/\/yards(\?|$)/.test(url)) return json({ data: [{ id: "y1", name: "Pátio Central", isActive: true }, { id: "y2", name: "Pátio Sul", isActive: true }], pagination: { limit: 100, offset: 0, total: 2 } });
    if (/\/commissions\/calculations/.test(url)) return json({ items: CALCULATIONS, pagination: { limit: 100, offset: 0, total: CALCULATIONS.length } });
    if (/\/operator-profiles/.test(url)) return json({ data: [{ id: "op-1", userId: "u-1", fullName: "Maria Souza", isActive: true, createdAt: AT, updatedAt: AT }], pagination: { limit: 100, offset: 0, total: 1 } });
    if (/\/users/.test(url)) return json({ data: [{ id: "u-1", name: "Maria Souza" }, { id: "u-2", name: "João Lima" }] });
    return json({ data: [] });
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
  const Page = await PAGES[tela]();

  const permissions = [...(cenario.permissions ?? ALL[tela])];
  window.localStorage.clear();
  setStoredSessionPermissions(mockSessionForEmail("gestor.web@techsolutions.example"), permissions);
  window.localStorage.setItem("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "ten-industrial-01", tenantName: "Organização", tenantStatus: "active", branchId: "fil-sp-01", branchName: "Filial",
    role: "Gestor Operacional", permissions, enabledModules: ["dashboard", "work-orders"], scope: "branch",
  }));

  let endereco = "";
  function Endereco() {
    const location = useLocation();
    endereco = `${location.pathname}${location.search}`;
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
      <MemoryRouter initialEntries={[cenario.url ?? "/tela"]}>
        <AuthProvider><TenantProvider><PermissionProvider><Page /><Endereco /></PermissionProvider></TenantProvider></AuthProvider>
      </MemoryRouter>,
    );
  });
  await esperar();

  // As janelas abrem no `body`: a busca é no documento inteiro.
  const all = (match: (el: MiniDomElement) => boolean) => elements(doc.body, match);
  const byClass = (cls: string) => all((el) => (el.getAttribute("class") ?? "").split(" ").includes(cls));
  const botao = (texto: string) => all((el) => el.localName === "button" && el.textContent.includes(texto))[0];
  const link = (texto: string) => all((el) => el.localName === "a" && el.textContent.includes(texto))[0];
  const rotulo = (texto: string) => all((el) => el.getAttribute("aria-label") === texto)[0];
  const rows = () => all((el) => el.getAttribute("data-row-key") !== null);
  const rowKeys = () => rows().map((el) => el.getAttribute("data-row-key")).sort();
  const row = (key: string) => rows().find((el) => el.getAttribute("data-row-key") === key)!;
  const card = (label: string) => byClass("pat-kpi").find((el) => elements(el, (child) => child.getAttribute("class") === "pat-kpi__label")[0]?.textContent === label)!;
  const cardValue = (label: string) => elements(card(label), (el) => el.getAttribute("class") === "pat-kpi__value")[0]!.textContent.replace(/\s/g, " ");
  const bar = (key: string) => all((el) => el.getAttribute("data-alvo") === key)[0];
  const state = (name: string) => all((el) => el.getAttribute("data-state") === name).length;
  const detail = () => byClass("pat-ab-detail-row")[0];
  const clicar = async (alvo: MiniDomElement | undefined) => {
    ok(alvo, "o alvo do clique existe");
    await act(async () => { alvo.click(); });
    await esperar();
  };
  const duasVezes = async (alvo: MiniDomElement | undefined) => {
    ok(alvo, "o alvo do clique existe");
    await act(async () => { alvo.click(); alvo.click(); });
    await esperar();
  };
  const tecla = async (alvo: MiniDomElement, key: string) => {
    await act(async () => { (propsOf(alvo).onKeyDown as (e: unknown) => void)({ key, preventDefault() {} }); });
    await esperar();
  };
  const mudar = async (alvo: MiniDomElement | undefined, target: object) => {
    ok(alvo, "o campo existe");
    await act(async () => { (propsOf(alvo).onChange as (e: unknown) => void)({ target, currentTarget: target }); });
    await esperar();
  };
  const segundoPlano = async (mode: Mode) => {
    server.mode = mode;
    await act(async () => { for (const interval of [...intervals]) interval.fn?.(); });
    await esperar();
  };
  const fechar = async () => {
    if (!abertas.delete(fechar)) return;
    await act(async () => { root.unmount(); });
    doc.body.removeChild(container);
  };
  abertas.add(fechar);
  // Remunerações abre com a janela do filtro (decisão do dono); os testes do resumo a fecham.
  if (tela === "remuneracoes" && botao("Voltar")) await clicar(botao("Voltar"));
  return { all, byClass, botao, link, rotulo, rows, rowKeys, row, card, cardValue, bar, state, detail, clicar, duasVezes, tecla, mudar, segundoPlano, esperar, fechar, server, endereco: () => endereco, html: () => serialize(doc.body) };
}
type Montada = Awaited<ReturnType<typeof montar>>;

const valores = (tela: Montada) => tela.byClass("pat-kpi__value").map((el) => el.textContent);

/** Cabeçalho da biblioteca, linha sem botão, e o detalhe por clique, Enter, Espaço e Escape, um por vez. */
async function linhaAbreDetalhe(tela: Montada, title: string, [first, second]: readonly [string, string], esperados: readonly string[]) {
  assert.equal(tela.byClass("page-heading").length, 0);
  assert.equal(tela.byClass("pat-page-header__title")[0]?.textContent, title);
  assert.equal(tela.byClass("work-orders-kpi").length, 0);
  ok(tela.rows().length > 0);
  ok(tela.rows().every((row) => elements(row, (el) => el.localName === "button" || el.localName === "a").length === 0), "linha sem botão nem link");
  assert.equal(tela.detail(), undefined);
  await tela.clicar(tela.row(first));
  for (const esperado of esperados) ok(tela.detail()!.textContent.replace(/\s/g, " ").includes(esperado), esperado);
  await tela.clicar(tela.row(first));
  assert.equal(tela.detail(), undefined);
  for (const key of ["Enter", " "]) {
    await tela.tecla(tela.row(first), key);
    ok(tela.detail(), key);
    await tela.tecla(tela.row(first), "Escape");
    assert.equal(tela.detail(), undefined);
  }
  await tela.clicar(tela.row(first));
  await tela.clicar(tela.row(second));
  assert.equal(tela.byClass("pat-ab-detail-row").length, 1, "um detalhe por vez");
}

/** Cartão ou barra que filtra: mostra o chip, clicar de novo tira, e o botão do chip também tira. */
async function filtra(tela: Montada, alvo: () => MiniDomElement | undefined, chip: string, keys: readonly string[]) {
  const antes = tela.rowKeys();
  const numeros = valores(tela);
  await tela.clicar(alvo());
  assert.deepEqual(tela.rowKeys(), keys, chip);
  assert.equal(alvo()!.getAttribute("aria-pressed"), "true", chip);
  ok(tela.html().includes(`Filtro: ${chip}`), chip);
  assert.deepEqual(valores(tela), numeros, "o filtro não muda a conta dos cartões");
  await tela.clicar(alvo());
  assert.deepEqual(tela.rowKeys(), antes);
  ok(!tela.html().includes("Filtro: "));
  await tela.clicar(alvo());
  await tela.clicar(tela.rotulo("Limpar filtro"));
  assert.deepEqual(tela.rowKeys(), antes);
}

function ordem(tela: Montada, grafico = "ui-proportion-bars") {
  const html = tela.html();
  const [cartoes, barras, lista] = [html.indexOf("pat-kpi-row"), html.indexOf(grafico), html.indexOf("pat-ab-table")];
  ok(cartoes >= 0 && cartoes < barras && barras < lista, `cartões ${cartoes}, gráfico ${barras}, lista ${lista}`);
}

/** Carregando, vazio, erro com "Tentar de novo", desatualizado, recusa que tira tudo e que uma queda não desfaz. */
async function cincoEstados(tela: Tela, vazio: Reply, semPermissao: readonly string[], segredo: RegExp) {
  const carregando = await montar({ tela, mode: "hang" });
  assert.equal(carregando.all((el) => el.getAttribute("data-state") !== null).length, 0);
  ok(valores(carregando).every((value) => value === "—"), "carregando não mostra zero");
  ok(carregando.byClass("ui-skeleton").length > 0);
  await carregando.fechar();

  const semLinhas = await montar({ tela, main: vazio });
  ok(semLinhas.state("empty") >= 1);
  assert.equal(semLinhas.state("error"), 0);
  await semLinhas.fechar();

  const erro = await montar({ tela, mode: "fail" });
  ok(erro.state("error") >= 1);
  assert.equal(erro.state("empty"), 0);
  ok(valores(erro).every((value) => value === "—"), "erro não mostra zero");
  erro.server.mode = "ok";
  for (let i = 0; i < 3 && erro.botao("Tentar de novo"); i += 1) await erro.clicar(erro.botao("Tentar de novo"));
  ok(erro.rows().length > 0);
  await erro.fechar();

  const velho = await montar({ tela });
  const antes = velho.rowKeys();
  for (let i = 0; i < 2; i += 1) {
    await velho.segundoPlano("fail");
    assert.equal(velho.state("stale"), 1);
    assert.deepEqual(velho.rowKeys(), antes);
  }
  await velho.clicar(velho.row(antes[0]!));
  ok(velho.detail());
  const nada = (motivo: string) => {
    ok(velho.state("forbidden") >= 1, motivo);
    assert.equal(velho.state("stale"), 0, motivo);
    assert.equal(velho.rows().length + velho.byClass("pat-kpi").length + velho.all((el) => el.getAttribute("data-alvo") !== null).length, 0, motivo);
    assert.equal(velho.all((el) => el.getAttribute("role") === "dialog").length, 0, motivo);
    assert.doesNotMatch(velho.html(), segredo, motivo);
  };
  await velho.segundoPlano("refused");
  nada("recusa");
  await velho.segundoPlano("fail");
  nada("queda depois da recusa");
  await velho.fechar();

  const negado = await montar({ tela, permissions: semPermissao });
  ok(negado.state("forbidden") >= 1);
  assert.equal(negado.rows().length + negado.byClass("pat-kpi").length, 0);
  await negado.fechar();
}

// =============================== Perfis Normativos ===============================

test("perfis: cabeçalho, linha que abre o detalhe, cartões, gráficos e ordem", async () => {
  const tela = await montar({ tela: "perfis" });
  await linhaAbreDetalhe(tela, "Perfis Normativos", ["p1", "p3"], ["Convênio Alfa", "Convênio público", "Todos os pátios", "24 horas corridas", "Cadastrado em01/06/2026"]);
  ordem(tela);
  assert.deepEqual(["Perfis na lista", "Ativos", "Convênio público", "Contrato privado"].map(tela.cardValue), ["3", "2", "2", "1"]);
  await filtra(tela, () => tela.card("Ativos"), "Ativos", ["p1", "p3"]);
  await filtra(tela, () => tela.card("Convênio público"), "Convênio público", ["p1", "p2"]);
  await filtra(tela, () => tela.card("Contrato privado"), "Contrato privado", ["p3"]);
  await filtra(tela, () => tela.bar("CALENDAR"), tela.bar("CALENDAR")!.getAttribute("title")!.split(":")[0]!, ["p2"]);
  await filtra(tela, () => tela.bar("SIX_MONTHS"), tela.bar("SIX_MONTHS")!.getAttribute("title")!.split(":")[0]!, ["p1", "p2"]);
  // Situação e escopo somam, como antes.
  await tela.clicar(tela.botao("Inativos"));
  await tela.clicar(tela.card("Convênio público"));
  assert.deepEqual(tela.rowKeys(), ["p2"]);
  await tela.clicar(tela.card("Perfis na lista"));
  assert.equal(tela.rows().length, 3);
  await tela.fechar();
});

test("perfis: os cinco estados, e a recusa fecha a janela", async () => {
  await cincoEstados("perfis", () => ({ data: [], pagination: { limit: 100, offset: 0, total: 0 } }), ["jurisdiction:create"], /Convênio Alfa|Novo perfil/);
  const tela = await montar({ tela: "perfis" });
  await tela.clicar(tela.botao("Novo perfil"));
  assert.equal(tela.all((el) => el.getAttribute("role") === "dialog").length, 1);
  await tela.segundoPlano("refused");
  assert.equal(tela.all((el) => el.getAttribute("role") === "dialog").length, 0);
  await tela.segundoPlano("ok");
  assert.equal(tela.rows().length, 3);
  assert.equal(tela.all((el) => el.getAttribute("role") === "dialog").length, 0);
  await tela.fechar();
});

test("perfis: Novo perfil e Editar com a permissão de antes; dois cliques abrem um perfil só; lista cortada", async () => {
  const tela = await montar({ tela: "perfis", main: () => ({ data: PROFILES, pagination: { limit: 100, offset: 0, total: 240 } }) });
  ok(tela.byClass("pat-kpi__hint").every((el) => el.textContent === "nos primeiros 3"));
  assert.match(tela.html(), /nos primeiros 3 de 240/);
  ok(tela.botao("Novo perfil"));
  await tela.clicar(tela.row("p1"));
  await tela.duasVezes(tela.botao("Editar"));
  assert.equal(tela.all((el) => el.getAttribute("role") === "dialog").length, 1);
  assert.match(tela.html(), /Editar perfil/);
  await tela.fechar();

  // A leitura do perfil que chega depois da recusa não abre a janela.
  const tarde = await montar({ tela: "perfis" });
  let soltar = () => {};
  tarde.server.held = new Promise<void>((resolve) => { soltar = resolve; });
  await tarde.clicar(tarde.row("p1"));
  await tarde.clicar(tarde.botao("Editar"));
  await tarde.segundoPlano("refused");
  soltar();
  await tarde.esperar();
  assert.equal(tarde.all((el) => el.getAttribute("role") === "dialog").length, 0);
  await tarde.fechar();

  const leitura = await montar({ tela: "perfis", permissions: ["jurisdiction:read"] });
  assert.equal(leitura.botao("Novo perfil"), undefined);
  await leitura.clicar(leitura.row("p1"));
  ok(leitura.detail());
  assert.equal(leitura.botao("Editar"), undefined);
  await leitura.fechar();
});

// =============================== Liberações ===============================

test("liberações: cabeçalho, detalhe com o dossiê, cartões, gráficos e ordem", async () => {
  const tela = await montar({ tela: "liberacoes" });
  assert.deepEqual(tela.rowKeys(), ["i1", "i2", "i3"], "o elegível só entra com a caixa marcada");
  await linhaAbreDetalhe(tela, "Liberações", ["i1", "i2"], ["AAA1A11", "LAC-i1", "P••• S•••", "REM-i1", "Pátio Central", "Autoridade Municipal", "Judicial"]);
  assert.equal(elements(tela.detail()!, (el) => el.localName === "a")[0]!.getAttribute("href"), "/patios/processos/i2");
  ordem(tela);
  assert.deepEqual(["Na fila", "Liberação em andamento", "Liberado para reparo", "Com restrição ativa"].map(tela.cardValue), ["3", "2", "1", "1"]);
  await filtra(tela, () => tela.card("Liberação em andamento"), "Liberação em andamento", ["i1", "i3"]);
  await filtra(tela, () => tela.card("Liberado para reparo"), "Liberado para reparo", ["i2"]);
  await filtra(tela, () => tela.card("Com restrição ativa"), "Com restrição ativa", ["i1"]);
  await filtra(tela, () => tela.bar("y1"), "Pátio Central", ["i1", "i2"]);
  await filtra(tela, () => tela.bar("Autoridade Estadual"), "Autoridade Estadual", ["i2"]);
  const caixa = tela.all((el) => el.localName === "input" && propsOf(el).type === "checkbox")[0];
  await tela.mudar(caixa, { checked: true });
  assert.deepEqual(tela.rowKeys(), ["i1", "i2", "i3", "i4"]);
  assert.equal(tela.cardValue("Na fila"), "4");
  await tela.fechar();
});

test("liberações: os cinco estados", async () => {
  await cincoEstados("liberacoes", () => ({ data: [], pagination: { limit: 100, offset: 0, total: 0 }, queueTotals: [] }), ["reports:export"], /AAA1A11|REM-i1/);
  // A página traz 3 linhas de uma fila de 901: os cartões e a contagem são do servidor, não das linhas lidas.
  const totais = (status: string, total: number) => ({ status, total, withRestriction: 0, byYard: [{ yardId: "y1", count: total }], byAuthority: [{ originAuthority: "Autoridade Municipal", count: total }] });
  const longa = await montar({ tela: "liberacoes", main: (call) => ({
    ...(filaDoServidor(call) as object), pagination: { limit: 100, offset: 0, total: 901 }, queueTotals: [totais("RELEASE_IN_PROGRESS", 900), totais("RELEASED_FOR_REPAIR", 1)],
  }) });
  assert.deepEqual(["Na fila", "Liberação em andamento", "Liberado para reparo", "Com restrição ativa"].map(longa.cardValue), ["901", "900", "1", "0"]);
  assert.deepEqual(longa.byClass("pat-kpi__hint").map((el) => el.textContent), ["restituições e reparos", "restituição definitiva", "saída para reparo", "restrição registrada no processo"]);
  assert.match(longa.html(), /901 registros/);
  assert.doesNotMatch(longa.html(), /nos primeiros/);
  await longa.fechar();
});

// =============================== Painel gerencial ===============================

test("painel: cabeçalho, linha que abre o detalhe, números do servidor, cartões que levam à lista e ordem", async () => {
  const tela = await montar({ tela: "painel" });
  await linhaAbreDetalhe(tela, "Painel gerencial", ["v1", "v3"], ["NOV1A11", "03/11/2026", "Automóvel", "ainda no pátio"]);
  ordem(tela);
  assert.deepEqual(["Ocupação", "Processos ativos", "Fila de liberação", "Prazos vencidos", "Lotes abertos"].map(tela.cardValue), ["62%", "80", "12", "7", "3"]);
  assert.match(tela.cardValue("Arrecadação do mês"), /18\.500,00/);
  assert.match(tela.card("Arrecadação do mês").textContent, /203\.400,50/);
  await tela.clicar(tela.row("proc-1-OWNER_INITIAL"));
  assert.match(tela.byClass("pat-ab-detail-row")[0]!.textContent, /Vencido/);
  assert.equal(tela.link("Abrir o processo")!.getAttribute("href"), "/patios/processos/proc-1");
  for (const [label, destino] of [["Ocupação", "/patios/patios"], ["Processos ativos", "/patios/processos"], ["Fila de liberação", "/patios/liberacoes"], ["Prazos vencidos", "/patios/processos"], ["Lotes abertos", "/patios/leiloes"], ["Arrecadação do mês", "/patios/leiloes"]] as const) {
    await tela.clicar(tela.card(label));
    assert.equal(tela.endereco(), destino, label);
  }
  await tela.clicar(tela.bar("y1"));
  assert.equal(tela.endereco(), "/patios/patios/y1");
  await tela.fechar();
});

test("painel: o indicador e o mês do gráfico filtram a lista, com chip que limpa", async () => {
  const tela = await montar({ tela: "painel" });
  const veiculos = () => tela.rowKeys().filter((key) => key!.startsWith("v"));
  assert.deepEqual(veiculos(), ["v1", "v2", "v3"]);
  await tela.clicar(tela.card("Liberados"));
  assert.deepEqual(veiculos(), ["v1"]);
  assert.equal(tela.card("Liberados").getAttribute("aria-pressed"), "true");
  assert.match(tela.html(), /Filtro: Liberados/);
  await tela.clicar(tela.rotulo("Limpar filtro"));
  assert.deepEqual(veiculos(), ["v1", "v2", "v3"]);
  assert.equal(tela.card("Liberados").getAttribute("aria-pressed"), "false");

  const mes = () => tela.all((el) => el.getAttribute("data-mes") === "2026-11")[0]!;
  await tela.tecla(mes(), "Enter");
  assert.deepEqual(veiculos(), ["v1", "v2"]);
  assert.match(tela.html(), /Filtro: Entradas de nov\/26/);
  await tela.tecla(mes(), "Enter");
  assert.deepEqual(veiculos(), ["v1", "v2", "v3"]);
  await tela.tecla(mes(), "Enter");
  await tela.clicar(tela.rotulo("Limpar filtro"));
  assert.deepEqual(veiculos(), ["v1", "v2", "v3"]);

  // O pedido novo que falha não deixa à vista a lista do antigo, como se fosse dele.
  tela.server.mode = "fail";
  await tela.clicar(tela.card("Liberados"));
  assert.deepEqual(veiculos(), []);
  assert.equal(tela.state("error"), 1);
  await tela.fechar();
});

test("painel: os cinco estados", async () => {
  await cincoEstados(
    "painel",
    ({ url }) => ({ data: { ...SUMMARY, occupancy: [], deadlineAlerts: [], ...(url.includes("startDate") ? { statistics: { ...statistics(url), analyticalList: [] } } : {}) } }),
    ["reports:export"],
    /Pátio Central|NOV1A11|18\.500/,
  );
});

test("painel: exportar só com a permissão de antes, e dois cliques pedem um arquivo só", async () => {
  const tela = await montar({ tela: "painel" });
  ok(tela.botao("Exportar XLSX"));
  await tela.duasVezes(tela.botao("Exportar CSV"));
  assert.equal(tela.server.calls.filter((call) => call.url.includes("format=csv")).length, 1);
  await tela.fechar();
  const leitura = await montar({ tela: "painel", permissions: ["impound:read"] });
  assert.equal(leitura.botao("Exportar"), undefined);
  ok(leitura.rows().length > 0);
  await leitura.fechar();
});

// =============================== Remunerações ===============================

test("remunerações: cabeçalho, detalhe com as ações, somas de antes, cartões, gráfico e ordem", async () => {
  const tela = await montar({ tela: "remuneracoes" });
  await linhaAbreDetalhe(tela, "Remunerações", ["u-1", "u-2"], ["Maria Souza", "R$ 300,00", "Comissões2"]);
  assert.equal(tela.link("João Lima")!.getAttribute("href"), "/users");
  ordem(tela);
  assert.deepEqual(["Total geral", "Operadores", "Comissões"].map(tela.cardValue), ["R$ 420,00", "3", "3"]);
  await filtra(tela, () => tela.card("Total geral"), "Com valor no total", ["u-1", "u-2"]);
  await filtra(tela, () => tela.card("Comissões"), "Com comissões", ["u-1", "u-2"]);
  await filtra(tela, () => tela.bar("u-2"), "João Lima", ["u-2"]);
  await tela.clicar(tela.row("u-1"));
  await tela.clicar(tela.botao("Detalhar"));
  assert.match(tela.html(), /Detalhamento por OS/);
  await tela.fechar();
});

test("remunerações: os cinco estados, e a recusa fecha a janela do detalhamento", async () => {
  await cincoEstados("remuneracoes", () => ({ data: { items: [], total: 0 } }), ["finance:read"], /Maria Souza|420,00|Conferir remunerações/);
  const tela = await montar({ tela: "remuneracoes" });
  await tela.clicar(tela.row("u-1"));
  await tela.clicar(tela.botao("Detalhar"));
  assert.match(tela.html(), /Detalhamento por OS/);
  await tela.segundoPlano("refused");
  assert.doesNotMatch(tela.html(), /Detalhamento por OS|Maria Souza/);
  await tela.segundoPlano("ok");
  assert.equal(tela.rows().length, 3);
  assert.doesNotMatch(tela.html(), /Detalhamento por OS/);
  await tela.fechar();
});

async function conferir(permissions?: readonly string[], write?: Reply) {
  const tela = await montar({ tela: "remuneracoes", permissions, write });
  await tela.clicar(tela.botao("Conferir remunerações"));
  await tela.mudar(tela.rotulo("Selecionar profissional"), { value: "op-1" });
  await tela.clicar(tela.all((el) => el.localName === "button" && el.textContent === "Confirmar")[0]);
  assert.match(tela.html(), /Conferência — Maria Souza/);
  return tela;
}

test("remunerações: a conferência filtra, abre o detalhe e liquida uma vez só, com a permissão de antes", async () => {
  const tela = await conferir();
  assert.deepEqual(["Total a pagar", "Liquidado", "Serviços"].map(tela.cardValue), ["R$ 200,00", "R$ 100,00", "2"]);
  await filtra(tela, () => tela.card("Total a pagar"), "Total a pagar", ["c1"]);
  await filtra(tela, () => tela.card("Liquidado"), "Liquidado", ["c2"]);
  await tela.clicar(tela.row("c2"));
  ok(tela.link("Ver no extrato"));
  await tela.clicar(tela.row("c1"));
  assert.equal(tela.link("Ver no extrato"), undefined);
  // A seleção é só do que está à vista: trocar o filtro a limpa.
  await tela.mudar(tela.rotulo("Selecionar todas as remunerações"), { checked: true });
  assert.match(tela.html(), /2 selecionada\(s\)/);
  await tela.clicar(tela.card("Total a pagar"));
  assert.doesNotMatch(tela.html(), /selecionada\(s\)/);
  await tela.mudar(tela.rotulo("Selecionar todas as remunerações"), { checked: true });
  await tela.clicar(tela.rotulo("Liquidar remunerações selecionadas"));
  let soltar = () => {};
  tela.server.held = new Promise<void>((resolve) => { soltar = resolve; });
  await tela.duasVezes(tela.botao("Confirmar liquidação"));
  soltar();
  await tela.esperar();
  const envios = tela.server.calls.filter((call) => call.method === "POST");
  assert.equal(envios.length, 1, "dois cliques, um envio");
  assert.deepEqual(envios[0]!.body!.calculationIds, ["c1"]);
  await tela.fechar();

  const leitura = await conferir(["commissions:read", "operator_profiles:read"]);
  assert.equal(leitura.rotulo("Liquidar remunerações selecionadas"), undefined);
  ok(leitura.botao("Exportar CSV"));
  await leitura.fechar();
});

test("remunerações: a política e o próprio extrato com a permissão de antes", async () => {
  const tela = await montar({ tela: "remuneracoes" });
  ok(tela.botao("Nova política de comissão"));
  await tela.fechar();
  const leitura = await montar({ tela: "remuneracoes", permissions: ["commissions:read"] });
  assert.equal(leitura.botao("Nova política de comissão"), undefined);
  ok(leitura.botao("Conferir remunerações"));
  await leitura.fechar();
  const proprio = await montar({ tela: "remuneracoes", permissions: ["commissions:read_own"], main: () => ({ data: { items: [PAYEES.items[0]], total: 300 } }) });
  assert.equal(proprio.byClass("pat-page-header__title")[0]?.textContent, "Remunerações");
  assert.match(proprio.html(), /300,00/);
  assert.equal(proprio.botao("Conferir remunerações"), undefined);
  await proprio.clicar(proprio.botao("Ver detalhamento por OS"));
  assert.match(proprio.html(), /Detalhamento por OS/);
  await proprio.segundoPlano("fail");
  assert.equal(proprio.state("stale"), 1);
  assert.match(proprio.html(), /300,00/);
  await proprio.segundoPlano("refused");
  assert.doesNotMatch(proprio.html(), /300,00/);
  ok(proprio.state("forbidden") >= 1);
  await proprio.fechar();
});

test("D-BUSCA-PADRAO: Perfis abre o detalhe pela busca lateral", async () => {
  const { act } = await import("react");
  const { findPaletteItems } = await import("../src/components/command-palette/sources");
  const tela = await montar({ tela: "perfis" });
  try {
    assert.equal(tela.all((el) => el.localName === "input" && (el.getAttribute("type") === "search" || el.getAttribute("placeholder")?.startsWith("Buscar") === true)).length, 0);
    const found = await findPaletteItems("contrato gama");
    assert.deepEqual(found.map((result) => result.id), ["p3"]);
    await act(() => found[0]!.open());
    await tela.esperar();
    assert.deepEqual(tela.rowKeys(), ["p3"]);
    assert.equal(tela.row("p3")?.getAttribute("aria-expanded"), "true");
    await tela.clicar(tela.all((el) => el.getAttribute("aria-label") === "Limpar filtro")[0]!);
    assert.equal(tela.rowKeys().length, 3);
  } finally {
    await tela.fechar();
  }
});

for (const [tela, query, key, total] of [["liberacoes", "BBB2B22", "i2", 3], ["remuneracoes", "Maria Souza", "u-1", 3]] as const) {
  test(`D-BUSCA-PADRAO: ${tela} abre o detalhe pela busca lateral`, async () => {
    const { act } = await import("react");
    const { findPaletteItems } = await import("../src/components/command-palette/sources");
    const screen = await montar({ tela });
    try {
      assert.equal(screen.all((el) => el.localName === "input" && (el.getAttribute("type") === "search" || el.getAttribute("placeholder")?.startsWith("Buscar") === true)).length, 0);
      const found = await findPaletteItems(query);
      assert.deepEqual(found.map((item) => item.id), [key]);
      await act(() => found[0]!.open());
      await screen.esperar();
      assert.deepEqual(screen.rowKeys(), [key]);
      assert.equal(screen.row(key)?.getAttribute("aria-expanded"), "true");
      const limpar = tela === "liberacoes" ? "Limpar busca" : "Limpar filtro";
      await screen.clicar(screen.all((el) => el.getAttribute("aria-label") === limpar)[0]!);
      assert.equal(screen.rowKeys().length, total);
    } finally {
      await screen.fechar();
    }
  });
}

test("CA-B 3D: a seleção individual de remuneração fica no detalhe e preserva o total", async () => {
  const tela = await conferir();
  try {
    assert.equal(tela.rows().some((row) => elements(row, (el) => el.localName === "input").length > 0), false);
    await tela.clicar(tela.row("c1"));
    await tela.mudar(tela.rotulo("Selecionar remuneração"), { checked: true });
    assert.match(tela.html(), /1 selecionada\(s\) · R\$\s*200,00/);
    assert.match(tela.row("c1")!.textContent, /Selecionada/);
    assert.doesNotMatch(tela.row("c2")!.textContent, /Selecionada/);
    assert.equal(tela.server.calls.some((call) => call.method === "POST"), false);
  } finally {
    await tela.fechar();
  }
});
