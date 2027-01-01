import { fixtureMenuResponse } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-PAGINA-DO-CAIXA F2 (T-06) — a página Caixa montada de verdade no DOM mínimo; o `fetch` é o único dublê e responde com o
// contrato da F1. Dados fictícios (repositório público).

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
(dom.win as unknown as { sessionStorage: unknown }).sessionStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => void consoleErrors.push(args.map(String).join(" "));
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { CaixaPage } = await import("../src/modules/patios/cash/pages/CaixaPage");
const { adaptCashDay } = await import("../src/modules/patios/cash/cash-page.adapter");
const { canAccessYardCash, computeHiddenNavPaths, buildSidebarNav, MODULE_NAV, YARD_CASH_PERMISSIONS } = await import("../src/layouts/appSidebarNav");
const { buildCommandDestinations } = await import("../src/components/command-palette/logic");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const idle = async () => {
  for (let i = 0; i < 8; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};

const COUNTER = ["impound:read", "charging:settle", "screen:impound_settlement", "screen:patios.cash", "screen:financial_receipt_detail"];
const CASH_ID = "11111111-1111-4111-8111-111111111111";
const NOW = new Date().toISOString();
const DAYS_AGO = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

const current = (over: Record<string, unknown> = {}) => ({ id: CASH_ID, openedAt: NOW, openedBy: "Ana", received: "300.00", expected: "350.00", ...over });
const line = (over: Record<string, unknown> = {}) => ({ yardId: "yard-1", yardName: "Pátio Norte", accountName: "Conta do Norte", problem: null, current: current(), previous: null, others: [], ...over });
const movement = (over: Record<string, unknown> = {}) => ({
  id: "m-1", kind: "settlement", at: NOW, yardId: "yard-1", method: "cash", amount: "300.00", receivedBy: "Ana", inDrawer: true, paidOn: NOW,
  processId: "proc-1", receiptId: "rec-1", vehicle: { plate: "EXE1A11", model: "Modelo Um" }, ...over,
});
// O total não é a soma das linhas de propósito: a tela mostra o do servidor, com o dia inteiro, e não o da página.
const TOTALS = { received: "5235.00", byMethod: { cash: "1105.00", pix: "2140.00", card: "640.00", transfer: "1350.00", boleto: "0.00", counter_received: "0.00" } };
const SP_DAY = (at: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Sao_Paulo" }).format(at);
const day = (over: Record<string, unknown> = {}) => ({ day: SP_DAY(new Date()), totals: TOTALS, total: 1, items: [movement()], ...over });
const history = (over: Record<string, unknown> = {}) => ({ total: 0, people: [], toReview: { count: 0, short: "0.00", over: "0.00" }, items: [], ...over });

type Reply = { readonly status: number; readonly body: unknown } | "offline" | "never";
const ok = (data: unknown): Reply => ({ status: 200, body: { data } });
const refusal = (status: number): Reply => ({ status, body: { error: { code: "X", message: "technical message" } } });

let boards: Reply = ok([line()]);
let days: (query: URLSearchParams) => Reply = () => ok(day());
let reviews: Reply = ok(history());
/** Pedidos que o servidor deixou sem resposta; `dropHung` derruba a conexão deles. */
let hung: (() => void)[] = [];
const dropHung = async () => { const drop = hung; hung = []; await act(async () => { for (const fail of drop) fail(); }); await idle(); };
let calls: { readonly method: string; readonly path: string; readonly query: URLSearchParams }[] = [];

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const menuResponse = fixtureMenuResponse(input, init?.method);
  if (menuResponse) return menuResponse;
  const url = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://x");
  calls.push({ method: init?.method ?? "GET", path: url.pathname, query: url.searchParams });
  const reply = url.pathname === "/yard-cash-sessions" ? boards : url.pathname.endsWith("/movements") ? days(url.searchParams) : url.pathname.endsWith("/history") ? reviews : ok(null);
  if (reply === "never") return new Promise<Response>((_, reject) => { hung.push(() => reject(new TypeError("Failed to fetch"))); });
  if (reply === "offline") throw new TypeError("Failed to fetch");
  return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "content-type": "application/json" } });
}) as typeof fetch;

type Scene = { readonly board?: Reply; readonly day?: Reply | ((query: URLSearchParams) => Reply); readonly review?: Reply; readonly url?: string; readonly permissions?: readonly string[] };
let intervals: (() => void)[] = [];
const realSetInterval = dom.win.setInterval;
(dom.win as unknown as { setInterval: unknown }).setInterval = (tick: () => void) => { intervals.push(tick); return 0; };
after(() => { (dom.win as unknown as { setInterval: unknown }).setInterval = realSetInterval; });

async function mountPage(scene: Scene = {}) {
  dom.storage.clear();
  calls = [];
  intervals = [];
  boards = scene.board ?? ok([line()]);
  const answer = scene.day ?? ok(day());
  days = typeof answer === "function" ? answer : () => answer;
  reviews = scene.review ?? ok(history());
  const permissions = scene.permissions ?? COUNTER;
  setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant, id: "org-1" }, user: { ...mockSession.user, id: "user-1", roles: ["manager" as never], permissions: [...permissions] as never } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "org-1", tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "manager", permissions, enabledModules: ["patios"], scope: "tenant",
  }));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(h(MemoryRouter, { initialEntries: [scene.url ?? "/patios/caixa"] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(CaixaPage)))))));
  await idle();
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

const find = (root: MiniDomNode, tag: string, match: (el: MiniDomElement) => boolean) => elements(root, (el) => el.localName === tag && match(el))[0];
const plain = (el: MiniDomNode) => text(el).replace(/\u00a0/g, " ");
const button = (root: MiniDomNode, label: RegExp) => find(root, "button", (el) => label.test(el.getAttribute("aria-label") ?? plain(el)));
const hasClass = (el: MiniDomElement, name: string) => String(el.getAttribute("class") ?? "").split(" ").includes(name);
const cards = (root: MiniDomNode) => elements(root, (el) => hasClass(el, "pat-kpi")).map(plain);
const rows = (root: MiniDomNode) => elements(root, (el) => el.localName === "tr" && propsOf(el).onKeyDown !== undefined);
const dialog = (root: MiniDomNode) => find(root, "section", (el) => el.getAttribute("role") === "dialog");
const lastDayCall = () => calls.filter((call) => call.path.endsWith("/movements")).at(-1)!;
const isDisabled = (el: MiniDomElement | undefined) => propsOf(el!).disabled === true;
const event = { preventDefault() {}, stopPropagation() {} };

async function press(el: MiniDomElement | undefined, what: string) {
  assert.ok(el, `não achei: ${what}`);
  await act(async () => (propsOf(el).onClick as (event: unknown) => void)(event));
  await idle();
}
const TECHNICAL = /[a-z]+_[a-z_]+|undefined|null|NaN|tenant|technical message|yard-1|proc-1|rec-1/;

test("blocos: os quatro números vêm do servidor, e o total do dia não é a soma da página", async () => {
  const view = await mountPage();
  const [situation, received, drawer, review] = cards(view.container);
  assert.match(situation!, /Aberto.*Situação do caixa.*por Ana, às \d{2}:\d{2}/s);
  assert.match(received!, /R\$ 5\.235,00.*Entrou hoje.*R\$ 1\.105,00 em dinheiro/s);
  assert.match(drawer!, /R\$ 350,00.*Deve ter na gaveta.*Só dinheiro, com o troco inicial/s);
  assert.match(review!, /0.*Diferenças a conferir.*Nenhuma em 30 dias/s);
  for (const label of ["Dinheiro: R$ 1.105,00", "Pix: R$ 2.140,00", "Cartão: R$ 640,00", "Transferência: R$ 1.350,00", "Boleto: R$ 0,00"]) {
    assert.ok(find(view.container, "button", (el) => (el.getAttribute("aria-label") ?? "").replace(/\u00a0/g, " ").startsWith(label)), label);
  }
  assert.doesNotMatch(plain(view.container), TECHNICAL);
  assert.equal(calls.some((call) => call.query.has("day")), false, "o dia é o do servidor");
  assert.equal(calls.some((call) => call.method !== "GET"), false, "abrir a tela não grava nada");
  await view.unmount();

  // Outro valor no servidor: o mesmo aparece na tela.
  const other = await mountPage({ day: ok(day({ totals: { ...TOTALS, received: "0.07" } })), review: ok(history({ toReview: { count: 2, short: "10.00", over: "3.50" } })) });
  assert.match(cards(other.container)[1]!, /R\$ 0,07/);
  assert.match(cards(other.container)[3]!, /2.*Faltou R\$ 10,00, sobrou R\$ 3,50/s);
  assert.equal(elements(other.container, (el) => hasClass(el, "pat-kpi"))[3]!.localName, "button", "Diferenças leva ao histórico filtrado");
  await other.unmount();
});

test("filtro por forma: clicar filtra no servidor, avisa que não passa pela gaveta e sai com um clique; os totais ficam", async () => {
  const view = await mountPage({ day: (query) => ok(query.get("method") === "pix" ? day({ items: [movement({ id: "m-2", method: "pix", amount: "960.00", inDrawer: false, paidOn: DAYS_AGO(4) })] }) : day()) });
  assert.equal(button(view.container, /^Entrou hoje/)!.getAttribute("aria-pressed"), "true");
  await press(button(view.container, /^Pix/), "a forma Pix");
  assert.equal(lastDayCall().query.get("method"), "pix");
  assert.equal(button(view.container, /^Pix/)!.getAttribute("aria-pressed"), "true");
  assert.match(plain(view.container), /Filtro: Pix/);
  assert.match(cards(view.container)[1]!, /R\$ 5\.235,00/, "o total do dia não muda com o filtro");
  assert.match(plain(rows(view.container)[0]!), /Pago em \d{2}\/\d{2}/);
  await press(rows(view.container)[0], "a linha");
  assert.match(plain(view.container), /Gaveta\s*Não passa pela gaveta/);
  await press(button(view.container, /^Limpar filtro$/), "o × do filtro");
  assert.equal(lastDayCall().query.has("method"), false);
  await press(button(view.container, /^Deve ter na gaveta/), "o bloco da gaveta");
  assert.equal(lastDayCall().query.get("method"), "cash");
  await press(button(view.container, /^Entrou hoje/), "o bloco Entrou hoje");
  assert.equal(lastDayCall().query.has("method"), false, "Entrou hoje mostra o dia inteiro");
  await view.unmount();
});

test("linha: abre com clique, Enter e Espaço, uma por vez, com as propriedades e os dois botões", async () => {
  const items = [
    movement(),
    movement({ id: "m-2", kind: "reversal", amount: "-480.00", receivedBy: "Carla", inDrawer: false, processId: null, receiptId: null, vehicle: null, paidOn: null }),
    movement({ id: "m-3", kind: "other_out", amount: "-200.00", receivedBy: "Nome Que Não Aparece", processId: null, receiptId: null, vehicle: null, paidOn: null }),
    movement({ id: "m-4", processId: null, receiptId: null, vehicle: null }),
  ];
  const view = await mountPage({ day: ok(day({ total: 4, items })) });
  const opened = () => rows(view.container).filter((row) => row.getAttribute("aria-expanded") === "true").length;
  assert.equal(rows(view.container).length, 4);
  assert.equal(elements(rows(view.container)[0]!, (el) => el.localName === "button").length, 0, "a linha não tem botão");
  await press(rows(view.container)[0], "a primeira linha");
  assert.equal(opened(), 1);
  const said = plain(view.container);
  assert.match(said, /Quem recebeu\s*Ana.*Data do pagamento.*Entra na conta da gaveta/s);
  assert.ok(button(view.container, /Ver recibo/));
  assert.equal(find(view.container, "a", (el) => /Abrir a ficha do veículo/.test(plain(el)))?.getAttribute("href"), "/patios/processos/proc-1");

  for (const [index, key] of [[1, "Enter"], [2, " "]] as const) {
    const row = rows(view.container)[index]!;
    await act(async () => (propsOf(row).onKeyDown as (event: unknown) => void)({ ...event, key, target: row, currentTarget: row }));
    await idle();
    assert.equal(rows(view.container)[index]!.getAttribute("aria-expanded"), "true", `tecla ${JSON.stringify(key)}`);
    assert.equal(opened(), 1, "um detalhe por vez");
    if (index === 1) assert.match(plain(view.container), /Estorno.*Quem estornou\s*Carla.*Fora do caixa/s);
  }
  assert.match(plain(rows(view.container)[2]!), /Outra saída.*—.*-R\$ 200,00/s);
  assert.doesNotMatch(plain(view.container), /Nome Que Não Aparece/, "outra saída mostra só a hora e o valor");
  await press(rows(view.container)[3], "a linha do veículo em outro pátio");
  assert.match(plain(rows(view.container)[3]!), /Veículo hoje em outro pátio/);
  assert.equal(button(view.container, /Ver recibo/), undefined);
  assert.equal(find(view.container, "a", (el) => /Abrir a ficha/.test(plain(el))), undefined);
  await view.unmount();
});

test("paginação: vai ao servidor em páginas de 20, 50 ou 100", async () => {
  const view = await mountPage({ day: (query) => ok(day({ total: 45, items: [movement({ id: `m-${query.get("offset")}` })] })) });
  assert.deepEqual([lastDayCall().query.get("limit"), lastDayCall().query.get("offset")], ["20", "0"]);
  assert.match(plain(view.container), /45 lançamentos, do mais novo ao mais antigo/);
  await press(button(view.container, /Próxima/), "Próxima");
  assert.equal(lastDayCall().query.get("offset"), "20");
  const size = find(view.container, "select", (el) => elements(el, (option) => option.localName === "option" && plain(option) === "100").length > 0);
  await act(async () => (propsOf(size!).onChange as (event: unknown) => void)({ target: { value: "50" } }));
  await idle();
  assert.deepEqual([lastDayCall().query.get("limit"), lastDayCall().query.get("offset")], ["50", "0"]);
  await view.unmount();
});

test("vários pátios: começa em todos, sem inventar o total das gavetas, e o seletor recorta as leituras", async () => {
  const yards = [line(), line({ yardId: "yard-2", yardName: "Pátio Sul", current: current({ openedAt: DAYS_AGO(5) }) }), line({ yardId: "yard-3", yardName: "Pátio Leste", current: null })];
  const view = await mountPage({ board: ok(yards), day: ok(day({ items: [movement({ yardId: "yard-2" })] })) });
  const [situation, , drawer] = cards(view.container);
  assert.match(situation!, /De outro dia.*2 de 3.*Caixas abertos.*1 aberto desde \d{2}\/\d{2}/s);
  assert.match(drawer!, /—.*Escolha um pátio para ver o valor/s);
  assert.match(plain(rows(view.container)[0]!), /Pátio Sul/);
  assert.equal(lastDayCall().query.has("yard_id"), false);
  assert.equal(button(view.container, /Conferir e fechar|^Abrir caixa/), undefined, "sem um pátio escolhido não há o que abrir");
  const select = find(view.container, "select", (el) => /Todos os pátios/.test(plain(el)));
  await act(async () => (propsOf(select!).onChange as (event: unknown) => void)({ target: { value: "yard-3" } }));
  await idle();
  assert.equal(lastDayCall().query.get("yard_id"), "yard-3");
  assert.equal(calls.filter((call) => call.path.endsWith("/history")).at(-1)!.query.get("yard_id"), "yard-3");
  await press(button(view.container, /^\s*Abrir caixa/), "Abrir caixa");
  assert.match(plain(dialog(view.container)!), /Pátio Leste/, "a janela é a do pátio escolhido");
  await view.unmount();
});

test("estados: carregando, vazio, filtro vazio, sem conta, sem pátio, sem permissão, erro e parte que falhou", async () => {
  const scenes: readonly [string, Scene, RegExp][] = [
    ["vazio", { board: ok([line({ current: null })]), day: ok(day({ total: 0, items: [] })) }, /Fechado.*Clique para abrir.*Nenhum caixa aberto.*Nada entrou hoje ainda.*Para dinheiro, abra o caixa/s],
    ["filtro vazio", { url: "/patios/caixa?forma=boleto", day: ok(day({ total: 0, items: [] })) }, /Tire o filtro para ver o dia inteiro/],
    ["sem conta", { board: ok([line({ current: null, problem: "yard_account_missing" })]) }, /Este pátio não tem conta de recebimento.*Sem conta/s],
    ["de outro dia", { board: ok([line({ current: current({ openedAt: DAYS_AGO(3) }) })]) }, /Caixa aberto desde \d{2}\/\d{2}\. Conte a gaveta, feche e abra um novo\./],
    ["conta anterior", { board: ok([line({ others: [{ id: CASH_ID, openedAt: DAYS_AGO(3), openedBy: "Bia", accountName: "Conta Velha" }] })]) }, /Conta anterior \(Conta Velha\): caixa aberto por Bia desde/],
    ["sem pátio", { board: ok([]) }, /Peça ao gestor para incluir o seu pátio/],
    ["sem permissão", { day: refusal(403) }, /Acesso não permitido/],
    ["erro no quadro", { board: "offline" }, /Não dá para dizer se há caixa aberto.*Entrou hoje/s],
    ["lista falhou", { day: "offline" }, /Aberto.*Não foi possível carregar o movimento de hoje/s],
    ["diferenças falharam", { review: "offline" }, /Não foi possível carregar as diferenças a conferir.*EXE1A11/s],
    ["fora do contrato", { day: ok(day({ totals: { ...TOTALS, received: 5235 } })) }, /Não foi possível carregar o movimento de hoje/],
  ];
  for (const [name, scene, expected] of scenes) {
    const view = await mountPage(scene);
    assert.match(plain(view.container), expected, name);
    assert.doesNotMatch(plain(view.container), TECHNICAL, name);
    if (name === "sem conta") assert.ok(isDisabled(button(view.container, /^\s*Abrir caixa/)), "sem conta, o botão fica desligado");
    if (name === "erro no quadro") assert.equal(button(view.container, /Abrir caixa|Conferir e fechar/), undefined);
    await view.unmount();
  }
  const loading = await mountPage({ board: "never", day: "never", review: "never" });
  assert.equal(elements(loading.container, (el) => hasClass(el, "pat-skel")).length, 5, "quatro blocos e a lista em esqueleto");
  assert.doesNotMatch(plain(loading.container), /R\$|Fechado|Aberto/);
  await loading.unmount();
});

test("sem conexão: os últimos dados ficam, com a hora, e os botões de caixa desligam", async () => {
  const view = await mountPage();
  assert.equal(isDisabled(button(view.container, /^\s*Conferir e fechar/)), false);
  boards = "offline";
  days = () => "offline";
  reviews = "offline";
  await act(async () => { for (const tick of intervals) tick(); });
  await idle();
  assert.match(plain(view.container), /Dados desatualizados — última atualização às \d{2}:\d{2}/);
  assert.match(cards(view.container)[1]!, /R\$ 5\.235,00/);
  assert.ok(isDisabled(button(view.container, /^\s*Conferir e fechar/)));
  await view.unmount();
});

// Relógio parado só para o teste da virada: `new Date()` sem argumento devolve a hora escolhida.
const RealDate = Date;
function setClock(iso: string | null) {
  globalThis.Date = iso === null ? RealDate : (class extends RealDate {
    constructor(...args: unknown[]) { super(...((args.length > 0 ? args : [iso]) as [string])); }
  } as DateConstructor);
}

test("virada do dia: o que é de ontem sai com a data dele, nunca como hoje, até o servidor responder", async () => {
  setClock("2026-12-28T02:57:00.000Z"); // 23:57 de 27/12 em São Paulo
  try {
    const at = new Date().toISOString();
    const view = await mountPage({ board: ok([line({ current: current({ openedAt: at }) })]), day: ok(day({ total: 0, items: [] })) });
    assert.match(plain(view.container), /Entrou hoje.*Movimento de hoje.*Nada entrou hoje ainda/s);
    const tick = async () => { await act(async () => { for (const run of intervals) run(); }); await idle(); };

    // 00:02 de 28/12, com o servidor ainda sem responder: basta o relógio virar.
    setClock("2026-12-28T03:02:00.000Z");
    for (const reply of ["never", "offline"] as const) {
      boards = reply; days = () => reply; reviews = reply;
      await tick();
      const said = plain(view.container);
      assert.match(cards(view.container)[1]!, /R\$ 5\.235,00.*Entrou em 27\/12/s, reply);
      assert.match(cards(view.container)[2]!, /Valor lido em 27\/12, às 23:57/, reply);
      assert.match(said, /Movimento de 27\/12.*Nada entrou em 27\/12/s, reply);
      assert.doesNotMatch(said, /hoje/i, reply);
      assert.equal(elements(view.container, (el) => /hoje/i.test(el.getAttribute("aria-label") ?? "")).length, 0, `${reply}: nem no nome acessível`);
      // Com uma leitura ainda sem resposta, a tela não empilha outra (B-O6R-10); a próxima só sai depois que a conexão cai.
      const asked = calls.length;
      await tick();
      if (reply === "never") assert.equal(calls.length, asked, "leitura pendente: nenhum pedido novo");
      else assert.ok(calls.length > asked, "a leitura que falhou volta a ser tentada");
      await dropHung();
    }
    // Trocar o filtro com o servidor fora mantém o total guardado, e a data dele.
    await press(button(view.container, /^Pix/), "a forma Pix");
    assert.match(cards(view.container)[1]!, /R\$ 5\.235,00.*Entrou em 27\/12/s);

    boards = ok([line()]); days = () => ok(day({ totals: { ...TOTALS, received: "0.00" } })); reviews = ok(history());
    await tick();
    assert.match(cards(view.container)[1]!, /R\$ 0,00.*Entrou hoje/s);
    assert.match(plain(view.container), /Movimento de hoje/);
    await view.unmount();
  } finally {
    setClock(null);
  }
});

test("busca do sistema: Caixa só aparece para quem tem as três chaves", () => {
  const found = (keys: readonly string[]) => buildCommandDestinations(["Gestor Operacional"], (key) => keys.includes(key)).some((item) => item.path === "/patios/caixa");
  assert.equal(found(YARD_CASH_PERMISSIONS), true);
  for (const missing of YARD_CASH_PERMISSIONS) assert.equal(found(YARD_CASH_PERMISSIONS.filter((key) => key !== missing)), false, missing);
});

test("menu: só quem tem as três chaves vê Caixa, depois de Liberações e Veículos a apresentar", () => {
  const all = ["charging:settle", "screen:impound_settlement", "screen:patios.cash"];
  assert.equal(canAccessYardCash(all), true);
  for (const missing of all) assert.equal(canAccessYardCash(all.filter((key) => key !== missing)), false, missing);
  assert.equal(computeHiddenNavPaths([], [], all).has("/patios/caixa"), false);
  assert.equal(computeHiddenNavPaths([], [], all.slice(0, 2)).has("/patios/caixa"), true);
  for (const paths of [MODULE_NAV.patios!.map((item) => item.path), buildSidebarNav(["Gestor Operacional"]).find((group) => group.label === "PÁTIOS")!.items.map((item) => item.path)]) {
    assert.equal(paths.indexOf("/patios/caixa"), paths.indexOf("/patios/apresentacoes") + 1);
    assert.equal(paths.indexOf("/patios/apresentacoes"), paths.indexOf("/patios/liberacoes") + 1);
  }
});

test("contrato: forma ou valor desconhecido é recusado, nunca vira zero", () => {
  assert.equal(adaptCashDay({ data: day() }).totals.received, "5235.00");
  for (const bad of [{ method: "cheque" }, { amount: "300" }, { kind: "x" }, { at: "ontem" }]) assert.throws(() => adaptCashDay({ data: day({ items: [movement(bad)] }) }));
  assert.throws(() => adaptCashDay({ data: day({ totals: { received: "1.00", byMethod: {} } }) }));
  for (const bad of [undefined, "ontem"]) assert.throws(() => adaptCashDay({ data: day({ day: bad }) }), "sem a data do dado, a tela não sabe de que dia ele é");
});

test("CA-06: Situação leva a Pátio por pátio e Diferenças abre os caixas anteriores já filtrados; outro clique tira", async () => {
  const yards = [line(), line({ yardId: "yard-2", yardName: "Pátio Sul", current: null })];
  const view = await mountPage({ board: ok(yards), review: ok(history({ toReview: { count: 2, short: "10.00", over: "0.00" } })) });
  const lastHistory = () => calls.filter((call) => call.path.endsWith("/history")).at(-1)!.query;
  const card = (index: number) => elements(view.container, (el) => hasClass(el, "pat-kpi"))[index]!;
  const tabNamed = (name: RegExp) => button(view.container, name);

  assert.equal(card(0).getAttribute("aria-pressed"), "false");
  await press(card(0), "Situação");
  assert.equal(card(0).getAttribute("aria-pressed"), "true");
  assert.ok(find(view.container, "section", (el) => el.getAttribute("aria-label") === "Pátio por pátio"), "a aba Pátio por pátio");
  await press(card(0), "Situação de novo");
  assert.equal(find(view.container, "section", (el) => el.getAttribute("aria-label") === "Pátio por pátio"), undefined);

  assert.equal(card(3).getAttribute("aria-pressed"), "false");
  await press(card(3), "Diferenças");
  assert.equal(lastHistory().get("only"), "to_review");
  assert.equal(card(3).getAttribute("aria-pressed"), "true");
  assert.equal(tabNamed(/Só com diferença a conferir/)?.getAttribute("aria-pressed"), "true", "o filtro aparece acima da lista");
  await press(card(3), "Diferenças de novo");
  assert.equal(card(3).getAttribute("aria-pressed"), "false");
  assert.equal(tabNamed(/Só com diferença a conferir/)?.getAttribute("aria-pressed"), "false");
  assert.equal(lastHistory().has("only"), false);
  await view.unmount();
});
