import { fixtureMenuResponse } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { adaptAuctionPickupPage, monthDays, readPickupQuery, validatePickupFilters, NO_PICKUP_FILTERS } from "../src/modules/patios/auction/auction-pickups.adapter";
import { elements, hasClass, installMiniDom, MiniDomElement, propsOf, text, type MiniDomNode } from "./helpers/mini-dom";
import { AUCTION_EVENTS, AUCTION_FUNNEL, AUCTION_FUNNEL_PROCESSES, AUCTION_SUMMARY, eventDetail, eventLots } from "./helpers/leiloes-aparencias.fixture";

// B-LEG-M06-06 (06c) — a aba "Retirados" de Leilões, com a página REAL e o `fetch` como único dublê. Prende:
//   T-RET-01  a lista vem de GET /auction-pickups, 20 por página, e cada bloco conta no servidor o recorte que ele abre;
//   T-RET-02  bloco filtra, o filtro aparece e sai; ordem e página vão ao servidor e ficam no endereço;
//   T-RET-03  valor restrito aparece como restrito, nunca zero; valor ausente é outra coisa;
//   T-RET-04  linha sem botão que abre um detalhe por vez, com "Abrir dossiê";
//   T-RET-05  filtros conferidos antes da chamada; T-RET-06 estados; T-RET-07 sem a chave da tela, sem aba e sem chamada.
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? arg.stack ?? arg.message : String(arg))).join(" "));
};

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Routes, Route, useLocation } = await import("react-router-dom");
const { LeiloesPage } = await import("../src/modules/patios/auction/pages/LeiloesPage");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const reactAct = (React as unknown as { act?: ActFn }).act;
const act: ActFn = (callback) => {
  if (typeof reactAct !== "function") throw new Error("React.act ausente");
  return reactAct(callback);
};
const settle = async () => {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

async function press(el: MiniDomElement | undefined) {
  assert.ok(el, "elemento a acionar não encontrado");
  const onClick = propsOf(el).onClick as ((ev: unknown) => void) | undefined;
  assert.equal(typeof onClick, "function", `onClick ausente em <${el.localName}> "${text(el)}"`);
  await act(async () => {
    onClick!({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el });
  });
  await settle();
}

async function pressKey(el: MiniDomElement | undefined, key: string) {
  assert.ok(el, "elemento a acionar não encontrado");
  const onKeyDown = propsOf(el).onKeyDown as ((ev: unknown) => void) | undefined;
  assert.equal(typeof onKeyDown, "function", `onKeyDown ausente em <${el.localName}>`);
  await act(async () => {
    onKeyDown!({ key, preventDefault() {}, stopPropagation() {} });
  });
  await settle();
}

const TENANT_ID = "org-retirados";
const ALL_PERMISSIONS = ["impound:read", "auction:manage", "screen:patios.auctions", "yard:read"];
const YARD = "11111111-1111-4111-8111-111111111111";
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const pickup = (n: number, extra: Record<string, unknown> = {}) => ({
  id: `ret-${n}`, source: "current", process_id: `proc-${n}`, auction_event_id: "evt-pub", lot_number: String(n), seal: `LAC-${n}`,
  plate: `RET${n}A23`, vehicle_brand: "Fiat", vehicle_model: "Uno", vehicle_color: "Prata", yard_id: YARD, yard_name: "Pátio Norte",
  branch_id: "b1", branch_name: "Matriz", entered_at: "2026-01-10T12:00:00.000Z", released_at: "2026-03-02T01:30:00.000Z",
  dfe: { type: "NFSE", number: `9${n}`, issued_at: "2026-03-02T01:40:00.000Z", status: "CONFIRMED" },
  transport: { modality: "TOWED" }, sold_amount: "1234.50", currency: "BRL", ...extra,
});
const page = (items: unknown[], total: number, restricted = false) => json(200, { data: { items, total, limit: 20, offset: 0, money_restricted: restricted } });

type Reply = (params: URLSearchParams, listCall: number) => Response | Promise<Response>;
const defaultReply: Reply = (params) => page([pickup(1), pickup(2)], params.get("status") === "dfe_missing" ? 3 : params.has("released_from") ? 7 : 45);
let reply: Reply = defaultReply;
let countReply: Reply = defaultReply;
let queries: URLSearchParams[] = [];
// O lote de um leilão: o dublê pagina como o servidor (25 por página quando a tela não pede outro tamanho).
let lotsReply: ((id: string, params: URLSearchParams) => Response) | null = null;
const lists = () => queries.filter((params) => params.get("limit") !== "1");
const countsAsked = () => queries.filter((params) => params.get("limit") === "1");

function installFetch() {
  queries = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const menuResponse = fixtureMenuResponse(input);
    if (menuResponse) return menuResponse;
    const url = String(input).replace(/^.*\/api\/v1/, "");
    if (url.startsWith("/auction-pickups?")) {
      const params = new URL(url, "http://x").searchParams;
      queries.push(params);
      return params.get("limit") === "1" ? countReply(params, 0) : reply(params, lists().length);
    }
    if (url.startsWith("/yards")) return json(200, { data: { items: [{ id: YARD, name: "Pátio Norte" }], pagination: { limit: 100, offset: 0, total: 1 } } });
    const id = /^\/auction-events\/([^/?]+)/.exec(url)?.[1];
    if (/^\/auction-events\/summary$/.test(url)) return json(200, AUCTION_SUMMARY);
    if (id && /\/lots(\?|$)/.test(url)) return lotsReply ? lotsReply(id, new URL(url, "http://x").searchParams) : json(200, eventLots(id));
    if (id) return json(200, eventDetail(id));
    if (/^\/auction-events(\?|$)/.test(url)) return json(200, { items: AUCTION_EVENTS, total: AUCTION_EVENTS.length });
    if (/^\/impound-processes\/auction-funnel(\?|$)/.test(url)) return json(200, AUCTION_FUNNEL);
    if (/^\/impound-processes\?/.test(url)) return json(200, AUCTION_FUNNEL_PROCESSES);
    return json(404, { error: { code: "NOT_FOUND", reason: "not_found", message: "não previsto no teste" } });
  }) as typeof fetch;
}

let address = "";
function Address() {
  address = useLocation().search;
  return null;
}

async function mount(entry = "/patios/leiloes?aba=retirados", permissions: readonly string[] = ALL_PERMISSIONS) {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant, id: TENANT_ID }, user: { ...mockSession.user, roles: ["Gestor Operacional"], backendRoles: ["manager"], permissions: [...permissions] } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: TENANT_ID, tenantName: "Organização de Teste", tenantStatus: "active", branchId: "b1", branchName: "Matriz", role: "Gestor Operacional", permissions, enabledModules: ["patios"], scope: "tenant" }));
  installFetch();
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: [entry] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(Address), h(Routes, null, h(Route, { path: "/patios/leiloes", element: h(LeiloesPage) })))))));
  });
  await settle();
  return { container, unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); } };
}

const region = (container: MiniDomNode) => elements(container, (el) => el.getAttribute("data-aba") === "retirados")[0]!;
const rowsOf = (node: MiniDomNode) => elements(node, (el) => el.localName === "tr" && hasClass(el, "pat-ab-row"));
const detailsOf = (node: MiniDomNode) => elements(node, (el) => el.localName === "tr" && hasClass(el, "pat-ab-detail-row"));
const block = (container: MiniDomNode, label: string) => elements(container, (el) => el.localName === "button" && hasClass(el, "pat-kpi") && text(el).includes(label))[0];
const button = (container: MiniDomNode, label: string) => elements(container, (el) => el.localName === "button" && (text(el).includes(label) || el.getAttribute("aria-label") === label))[0];
const tabButtons = (container: MiniDomNode) => elements(container, (el) => el.localName === "button" && hasClass(el, "pat-os-tab")).map((el) => text(el));
const chips = (container: MiniDomNode) => elements(container, (el) => el.hasAttribute("data-filtro-ativo")).map((el) => text(el));
const today = () => new Date(Date.now() - 3 * 3_600_000).toISOString().slice(0, 10);

test("T-RET-01: a lista vem do servidor, 20 por página, e os blocos contam no servidor o recorte que abrem", async () => {
  const view = await mount();
  try {
    assert.equal(lists().length, 1, "uma consulta de lista ao abrir");
    assert.equal(lists()[0].toString(), "limit=20&offset=0&sort=released_at&order=desc");
    assert.equal(countsAsked().length, 4, "um total por bloco");
    assert.equal(rowsOf(region(view.container)).length, 2);
    assert.match(text(block(view.container, "Todos os retirados")!), /45/);
    assert.match(text(block(view.container, "Retirados neste mês")!), /7/);
    assert.match(text(block(view.container, "Sem nota fiscal")!), /3/);
    assert.equal(block(view.container, "Todos os retirados")!.getAttribute("aria-pressed"), "true");
    assert.equal(button(view.container, "Exportar"), undefined, "sem exportação nesta aba");
    assert.match(text(region(view.container)), /sistema antigo ainda não aparecem/);
  } finally {
    await view.unmount();
  }
  const other = await mount("/patios/leiloes");
  try {
    assert.equal(queries.length, 0, "fora da aba, nada é pedido");
    assert.ok(tabButtons(other.container).some((label) => label.trim() === "Retirados"), "aba sem número inventado antes de abrir");
  } finally {
    await other.unmount();
  }
});

test("T-RET-02: bloco filtra, o filtro sai com um clique; ordem e página vão ao servidor e ao endereço", async () => {
  const view = await mount();
  try {
    await press(block(view.container, "Retirados no mês passado"));
    const month = monthDays(today(), -1);
    let last = lists().at(-1)!;
    assert.equal(last.get("released_from"), month.from);
    assert.equal(last.get("released_to_exclusive"), monthDays(today(), 0).from, "o último dia do mês entra na lista");
    assert.equal(chips(view.container).length, 1);
    assert.equal(block(view.container, "Retirados no mês passado")!.getAttribute("aria-pressed"), "true");
    await press(button(view.container, "Próxima página"));
    last = lists().at(-1)!;
    assert.equal(last.get("offset"), "20", "a página é do servidor");
    assert.equal(last.get("released_from"), month.from, "e guarda o filtro");
    assert.match(address, /ret_pagina=2/);
    await press(block(view.container, "Sem nota fiscal"));
    last = lists().at(-1)!;
    assert.equal(last.get("status"), "dfe_missing");
    assert.equal(last.get("offset"), "0", "filtro novo volta à primeira página");
    assert.equal(last.has("released_from"), false, "um bloco substitui o outro");
    await press(button(view.container, "Ordenar por PLACA"));
    assert.equal(`${lists().at(-1)!.get("sort")}.${lists().at(-1)!.get("order")}`, "plate.desc");
    await press(button(view.container, "Ordenar por PLACA"));
    assert.equal(lists().at(-1)!.get("order"), "asc");
    await press(button(view.container, "Limpar filtro: Sem nota fiscal"));
    assert.equal(chips(view.container).length, 0);
    assert.equal(lists().at(-1)!.has("status"), false);
    await press(elements(view.container, (el) => hasClass(el, "pat-os-tab") && text(el).includes("Leilões ativos"))[0]);
    assert.doesNotMatch(address, /ret_/, "sair da aba limpa o recorte");
  } finally {
    await view.unmount();
  }
  const back = await mount(`/patios/leiloes?aba=retirados&ret_placa=RET1A23&ret_patio=${YARD}&ret_ordem=plate.asc`);
  try {
    assert.equal(lists()[0].get("plate"), "RET1A23");
    assert.equal(lists()[0].get("yard_id"), YARD);
    assert.equal(lists()[0].get("sort"), "plate", "voltar pelo endereço devolve o mesmo recorte");
    assert.ok(chips(back.container).some((label) => label.includes("Pátio Pátio Norte")), JSON.stringify(chips(back.container)));
  } finally {
    await back.unmount();
  }
});

test("T-RET-03: valor restrito é restrito, nunca zero; valor ausente é outra coisa", async () => {
  reply = () => page([pickup(1, { sold_amount: null }), pickup(2, { sold_amount: null })], 2, true);
  let view = await mount();
  try {
    const row = rowsOf(region(view.container))[0];
    assert.match(text(row), /Restrito/);
    assert.doesNotMatch(text(row), /R\$|0,00/);
    await press(row);
    assert.match(text(detailsOf(region(view.container))[0]), /Valor do arremate:\s*Restrito/);
  } finally {
    await view.unmount();
  }
  reply = () => page([pickup(1), pickup(2, { sold_amount: null })], 2);
  view = await mount();
  try {
    assert.match(text(rowsOf(region(view.container))[0]), /1\.234,50/);
    assert.match(text(rowsOf(region(view.container))[1]), /Não informado/);
  } finally {
    await view.unmount();
    reply = defaultReply;
  }
  // Sem a palavra expressa do servidor, o valor fica restrito, ainda que venha no corpo.
  const row = adaptAuctionPickupPage({ data: { items: [pickup(1)], total: 1 } }).items[0];
  assert.deepEqual(row.amount, { kind: "restricted" });
});

test("T-RET-04: linha sem botão abre um detalhe por vez, com o dossiê e a data de São Paulo", async () => {
  reply = () => page([pickup(1), pickup(2, { dfe: null }), pickup(3, { dfe: { type: "NFSE", number: "77", issued_at: null, status: "CANCELLED" } })], 3);
  const view = await mount();
  try {
    const rows = rowsOf(region(view.container));
    for (const row of rows) assert.equal(elements(row, (el) => el.localName === "button" || el.localName === "a").length, 0, "linha sem botão nem link");
    assert.match(text(rows[0]), /01\/03\/2026/, "01:30 UTC de 02/03 é 01/03 em São Paulo");
    assert.match(text(rows[1]), /Sem nota/);
    assert.match(text(rows[2]), /Cancelada/);
    await press(rows[0]);
    await pressKey(rows[1], "Enter");
    const details = detailsOf(region(view.container));
    assert.equal(details.length, 1, "um detalhe por vez");
    assert.match(text(details[0]), /Rebocado/);
    assert.match(text(details[0]), /Sem nota fiscal emitida/);
    assert.match(text(details[0]), /Dias no pátio:\s*50/);
    const link = elements(details[0], (el) => el.localName === "a")[0];
    assert.equal(link.getAttribute("href"), "/patios/processos/proc-2");
  } finally {
    await view.unmount();
    reply = defaultReply;
  }
});

test("T-RET-05: filtro conferido antes da chamada; endereço inválido não vira filtro", async () => {
  assert.deepEqual(validatePickupFilters({ ...NO_PICKUP_FILTERS, from: "2026-03-01" }), { to: "Informe também a data final." });
  assert.ok(validatePickupFilters({ ...NO_PICKUP_FILTERS, from: "2026-03-02", to: "2026-03-01" }).to);
  assert.ok(validatePickupFilters({ ...NO_PICKUP_FILTERS, plate: "ABC" }).plate);
  assert.deepEqual(validatePickupFilters({ ...NO_PICKUP_FILTERS, from: "2026-03-01", to: "2026-03-01", plate: "abc-1d23" }), {});
  assert.deepEqual(readPickupQuery(new URLSearchParams("ret_de=2026-02-30&ret_ate=2026-03-01&ret_placa=AB&ret_pagina=-4&ret_ordem=tenant.asc")), { filters: NO_PICKUP_FILTERS, page: 1, sort: "released_at", dir: "asc" });
  assert.deepEqual(monthDays("2026-01-31", -1), { from: "2025-12-01", to: "2025-12-31" });

  const view = await mount("/patios/leiloes?aba=retirados&ret_placa=RET1A23");
  try {
    await press(button(view.container, "Filtrar"));
    const form = elements(view.container, (el) => el.localName === "form")[0];
    const field = (id: string) => elements(form, (el) => el.getAttribute("id") === id)[0];
    const type = async (id: string, value: string) => {
      await act(async () => (propsOf(field(id)).onChange as (event: unknown) => void)({ target: { value } }));
    };
    const submit = async () => {
      await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
      await settle();
    };
    const before = lists().length;
    await type("ret-filtro-plate", "AB");
    await submit();
    assert.equal(lists().length, before, "placa incompleta não chama o servidor");
    assert.match(text(form), /Digite a placa completa/);
    await type("ret-filtro-plate", "ret-2a23");
    await type("ret-filtro-yard", YARD);
    await submit();
    assert.equal(lists().at(-1)!.get("plate"), "RET2A23");
    assert.equal(lists().at(-1)!.get("yard_id"), YARD);
  } finally {
    await view.unmount();
  }
});

test("T-RET-06: vazio, erro, filtro recusado, acesso negado, bloco sem resposta e dados desatualizados", async () => {
  const failure = (status: number) => json(status, { error: { code: "X", reason: "x", message: "falha" } });
  reply = () => page([], 0);
  let view = await mount();
  assert.match(text(region(view.container)), /Nenhum veículo retirado ainda/);
  await view.unmount();

  view = await mount("/patios/leiloes?aba=retirados&ret_sem_nota=1");
  assert.match(text(region(view.container)), /Nenhum veículo retirado com este filtro/);
  await view.unmount();

  reply = (_params, call) => (call === 1 ? failure(500) : page([pickup(1)], 1));
  countReply = () => failure(500);
  view = await mount();
  assert.match(text(region(view.container)), /Não foi possível carregar/);
  assert.match(text(block(view.container, "Sem nota fiscal")!), /—/, "bloco sem resposta não vira zero");
  await press(button(region(view.container), "Tentar novamente"));
  assert.equal(rowsOf(region(view.container)).length, 1);
  await view.unmount();
  countReply = defaultReply;

  reply = (params) => (params.has("yard_id") ? failure(404) : page([pickup(1)], 1));
  view = await mount(`/patios/leiloes?aba=retirados&ret_patio=${YARD}`);
  assert.match(text(region(view.container)), /Este filtro não pode ser usado/);
  await press(button(region(view.container), "Limpar os filtros"));
  assert.equal(rowsOf(region(view.container)).length, 1);
  await view.unmount();

  reply = () => failure(403);
  view = await mount();
  assert.match(text(region(view.container)), /Acesso não permitido/);
  assert.equal(block(view.container, "Todos os retirados"), undefined, "sem acesso, nenhum número");
  await view.unmount();

  for (const [status, kept] of [[500, 1], [403, 0]] as const) {
    reply = (_params, call) => (call === 1 ? page([pickup(1)], 1) : failure(status));
    view = await mount();
    for (const interval of dom.intervals) await act(async () => { interval.fn?.(); });
    await settle();
    assert.equal(rowsOf(region(view.container)).length, kept, `segundo plano com ${status}`);
    assert.equal(elements(region(view.container), (el) => el.getAttribute("data-state") === "stale").length, kept);
    await view.unmount();
  }
  reply = defaultReply;
});

test("T-RET-07: sem a chave da tela, a aba some, o endereço diz que não há acesso e nada é pedido", async () => {
  const permissions = ALL_PERMISSIONS.filter((key) => key !== "screen:patios.auctions");
  let view = await mount("/patios/leiloes", permissions);
  assert.ok(!tabButtons(view.container).some((label) => label.includes("Retirados")));
  await view.unmount();
  view = await mount("/patios/leiloes?aba=retirados", permissions);
  assert.match(text(region(view.container)), /Acesso não permitido/);
  assert.ok(!tabButtons(view.container).some((label) => label.includes("Retirados")), "A aba deve ficar oculta mesmo ao acessar pelo endereço");
  assert.equal(queries.length, 0);
  await view.unmount();
});

test("T-RET-08: resposta atrasada do recorte antigo não vence a do novo", async () => {
  let release: (response: Response) => void = () => undefined;
  reply = (params) => (params.has("status") ? page([pickup(9)], 1) : new Promise<Response>((resolve) => { release = resolve; }));
  const view = await mount();
  try {
    assert.match(text(region(view.container)), /Carregando/);
    await press(block(view.container, "Sem nota fiscal"));
    await act(async () => release(page([pickup(1)], 45)));
    await settle();
    assert.match(text(rowsOf(region(view.container))[0]), /RET9A23/);
  } finally {
    await view.unmount();
    reply = defaultReply;
  }
});

const totalBlock = (container: MiniDomNode) => elements(container, (el) => hasClass(el, "pat-kpi") && text(el).includes("Total vendido"))[0];
const soldPage = (total_sold_amount: string | null, restricted = false) =>
  json(200, { data: { items: [pickup(1), pickup(2)], total: 2, limit: 20, offset: 0, money_restricted: restricted, total_sold_amount } });

test("T-RET-09: o total vendido é o do servidor, não a soma das linhas, e não se comporta como botão", async () => {
  reply = () => soldPage("987654.30");
  countReply = reply;
  const view = await mount();
  try {
    const card = totalBlock(view.container)!;
    assert.ok(card, "indicador presente");
    assert.match(text(card), /R\$\s987\.654,30/);
    assert.equal(card.localName, "div", "só informação: não parece clicável");
    assert.ok(!hasClass(card, "pat-kpi--clickable"));
  } finally {
    await view.unmount();
    reply = countReply = defaultReply;
  }
});

test("T-RET-10: zero só quando o servidor manda zero; null e valor restrito escondem o indicador", async () => {
  try {
    for (const [sent, restricted, shown] of [["0.00", false, true], [null, false, false], [null, true, false], ["999.00", true, false]] as const) {
      reply = () => soldPage(sent, restricted);
      countReply = reply;
      const view = await mount();
      try {
        const card = totalBlock(view.container);
        assert.equal(card !== undefined, shown, `total=${sent} restrito=${restricted}`);
        if (card) assert.match(text(card), /R\$\s0,00/);
      } finally {
        await view.unmount();
      }
    }
  } finally {
    reply = countReply = defaultReply;
  }
});

const lotRow = (n: number) => ({
  id: `lot-${n}`, process_id: `proc-${n}`, classification: null, status: "PLANNED", process_restricted: false,
  process: { plate: `LOT${String(n).padStart(4, "0")}`, vehicle_label: "Fiat Uno", vehicle_type_name: "Automóvel", entered_at: "2026-01-10T08:00:00.000Z", restriction_alerts: [] },
});
const paged = (count: number, overlap = 0) => (_id: string, params: URLSearchParams) => {
  const limit = Number(params.get("limit") ?? "25");
  const page = Number(params.get("page") ?? "1");
  // `overlap`: um veículo entrou antes no lote e a página seguinte devolve de novo o fim da anterior.
  const start = Math.max(0, (page - 1) * limit - (page > 1 ? overlap : 0));
  return json(200, { items: Array.from({ length: count }, (_, index) => lotRow(index + 1)).slice(start, start + limit), total: count });
};
const lotRows = (container: MiniDomNode) =>
  elements(container, (el) => el.localName === "tr" && /LOT\d{4}/.test(text(el)) && !hasClass(el, "pat-ab-detail-row"));
const openEvent = async (container: MiniDomNode) => press(elements(container, (el) => el.localName === "tr" && el.getAttribute("data-row-key") === "evt-draft")[0]);

test("T-RET-11: os 60 veículos do leilão aparecem todos", async () => {
  lotsReply = paged(60);
  const view = await mount("/patios/leiloes");
  try {
    await openEvent(view.container);
    assert.equal(lotRows(view.container).length, 60);
    assert.equal(button(view.container, "Carregar mais"), undefined);
  } finally {
    await view.unmount();
    lotsReply = null;
  }
});

test("T-RET-12: lote maior que uma página: Carregar mais alcança todos, sem repetir linha", async () => {
  lotsReply = paged(230, 3);
  const view = await mount("/patios/leiloes");
  try {
    await openEvent(view.container);
    assert.equal(lotRows(view.container).length, 100);
    assert.match(text(view.container), /100 de 230 na lista/);
    await press(button(view.container, "Carregar mais"));
    await press(button(view.container, "Carregar mais"));
    const plates = lotRows(view.container).map((el) => /LOT\d{4}/.exec(text(el))![0]);
    assert.equal(new Set(plates).size, plates.length, "nenhuma linha repetida");
    // O deslocamento do dublê deixa o fim para uma página a mais.
    if (button(view.container, "Carregar mais")) await press(button(view.container, "Carregar mais"));
    assert.equal(lotRows(view.container).length, 230);
    assert.equal(button(view.container, "Carregar mais"), undefined);
  } finally {
    await view.unmount();
    lotsReply = null;
  }
});

test("RET-total-exato preserva um centavo acima de noventa trilhoes", () => {
  const report = adaptAuctionPickupPage({
    items: [], total: 0, money_restricted: false, total_sold_amount: "90000000000000.01",
  });
  assert.match(report.totalSold ?? "", /90\.000\.000\.000\.000,01$/);
});
