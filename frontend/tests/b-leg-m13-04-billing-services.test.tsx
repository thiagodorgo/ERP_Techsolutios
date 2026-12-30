import assert from "node:assert/strict";
import test, { after } from "node:test";

import { buildBillingReport } from "../../src/modules/reports/billing/billing.report";
import type { BillingRow } from "../../src/modules/reports/billing/billing.types";
import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-LEG-M13-04 04c — a visão "Serviços por veículo" do Faturamento, montada de verdade, com o `fetch` como único dublê. O corpo da resposta sai do
// montador REAL do servidor (`buildBillingReport`), então nome de campo que mude lá quebra aqui. Dados fictícios.
process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const tab = new Map<string, string>();
(dom.win as unknown as { sessionStorage: unknown }).sessionStorage = { getItem: (key: string) => tab.get(key) ?? null, setItem: (key: string, value: string) => void tab.set(key, value), removeItem: (key: string) => void tab.delete(key) };
(dom.win as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined });
const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => void consoleErrors.push(args.map(String).join(" "));
after(() => { console.error = originalConsoleError; assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo"); });

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Outlet, Route, Routes, useLocation } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { BillingReportPage } = await import("../src/modules/billing-report/BillingReportPage");
const { businessToday, defaultPeriod } = await import("../src/modules/billing-report/billing-report.service");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const idle = async () => { for (let i = 0; i < 8; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0)))); };

const PATH = "/relatorios/faturamento";
const READ = ["reports:read", "reports:money:read", "screen:reports.billing"];
const ALL = [...READ, "reports:export"];
const YARD = "0d130400-0000-4000-8000-0000000000aa";
const TOWING = "0d130400-0000-4000-8000-0000000000c1";
const DAILY = "0d130400-0000-4000-8000-0000000000c2";
const TODAY = businessToday();

const common = { currency: "BRL", source: "erp" as const, yardId: YARD, yardName: "Pátio Norte", branchId: null, branchName: null };
const car = { ...common, processId: "p-1", plate: "TST7B81", brand: "Ford", model: "Ka SE", enteredAt: "2026-12-01T01:30:00.000Z", exitedAt: "2026-12-05T18:00:00.000Z" };
const ROWS: BillingRow[] = [
  { ...car, amount: "150.00", description: "Reboque", serviceCatalogId: TOWING, quantity: "1", unitAmount: "150.00", date: "2026-12-05", eventKind: "receipt" },
  { ...common, processId: "p-2", plate: "DEM0X33", brand: "Honda", model: "Biz", amount: "200.00", description: "Reboque", serviceCatalogId: TOWING, quantity: "1", unitAmount: "200.00", date: "2026-12-09", eventKind: "receipt" },
];
const ITEM_ROWS: BillingRow[] = [...ROWS, { ...car, amount: "300.00", description: "Lavagem", serviceCatalogId: DAILY, quantity: "3", unitAmount: "100.00", date: "2026-12-05", eventKind: "receipt" }, { ...car, amount: "90.00", description: "Diária", quantity: "1", unitAmount: "90.00", date: "2026-12-05", eventKind: "receipt" }];
const MONTHS = Array.from({ length: 12 }, (_, index) => { const date = new Date(`${TODAY.slice(0, 7)}-01T00:00:00Z`); date.setUTCMonth(date.getUTCMonth() - 11 + index); return { competence: date.toISOString().slice(0, 7), total: `${index}00.00`, currency: "BRL" }; });
/** Os totais NÃO são a soma das linhas, de propósito: a tela só pode mostrar o que o servidor mandou. */
function payload(query: URLSearchParams, rows: readonly BillingRow[] = query.get("view") === "services" ? ROWS : ITEM_ROWS) {
  const limit = Number(query.get("limit") ?? 50);
  const offset = Number(query.get("offset") ?? 0);
  const report = buildBillingReport(rows, { limit, offset }, { groupBy: (query.get("group_by") ?? "vehicle") as "vehicle" });
  return { ...report, view: query.get("view"), series12Months: MONTHS, totals: { ...report.totals, total: rows.length ? "987654.32" : "0.00", average: rows.length ? "4321.09" : "0.00", processCount: rows.length ? 228 : 0, yardCount: rows.length ? 9 : 0 } };
}

type Answer = Response | "offline";
type Handler = (query: URLSearchParams) => Answer | Promise<Answer>;
const json = (data: unknown, status = 200) => new Response(JSON.stringify(status < 400 ? { data } : data), { status, headers: { "content-type": "application/json" } });
const refusal = (status: number, reason: string) => json({ error: { code: "X", reason, message: "technical message" } }, status);
const normal: Handler = (query) => json(payload(query));
let billing: Handler = normal;
let exporter: Handler = () => new Response("arquivo", { status: 200, headers: { "content-type": "text/csv", "content-disposition": "attachment; filename=\"faturamento.csv\"" } });
let calls: string[] = [];
let prints = 0;
const win = dom.win as unknown as { print: () => void; requestAnimationFrame: (callback: () => void) => number; cancelAnimationFrame: () => void; addEventListener: (type: string, listener: () => void, options?: unknown) => void; removeEventListener: (type: string, listener: () => void) => void };
// O mini-DOM não tem `classList`; a impressão isolada marca o `<body>` com uma classe.
(dom.doc.body as unknown as { classList: { add: () => void; remove: () => void } }).classList = { add: () => undefined, remove: () => undefined };
win.print = () => { prints += 1; };
win.requestAnimationFrame = (callback) => { callback(); return 1; };
win.cancelAnimationFrame = () => undefined;
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://x");
  calls.push(`${url.pathname}${url.search}`);
  const answer = url.pathname === "/reports/scopes" ? json({ organizationWide: true, branches: [], yards: [{ id: YARD, label: "Pátio Norte", kind: "PATIO" }], authorities: [] })
    : url.pathname === "/reports/billing" ? await billing(url.searchParams)
      : url.pathname.startsWith("/reports/billing/export") ? await exporter(url.searchParams) : json(null);
  if (answer === "offline") throw new TypeError("Failed to fetch");
  return answer;
}) as typeof fetch;

async function mount({ permissions = ALL, url = `${PATH}?visao=servicos`, backendRole = "manager" }: {
  readonly permissions?: readonly string[]; readonly url?: string; readonly backendRole?: string;
} = {}) {
  dom.storage.clear(); tab.clear(); calls = []; prints = 0;
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, id: "user-1", name: "Ana", roles: ["manager" as never], backendRoles: [backendRole], permissions: [...permissions] as never } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-1", tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "manager", permissions, enabledModules: ["finance"], scope: "tenant" }));
  const root = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const app = createRoot(root as unknown as Element);
  let address = "";
  const Address = () => { address = useLocation().search; return null; };
  const reportSession = {
    backendRoles: [backendRole],
    permissions,
    menu: { items: [{ path: PATH }], governedPaths: [PATH], enabledModules: ["finance"] },
  };
  const routes = h(Routes, null,
    h(Route, { element: h(Outlet, { context: { reportSession, navigationLoading: false } }) },
      h(Route, { path: PATH, element: h(React.Fragment, null, h(BillingReportPage), h(Address)) }),
    ),
  );
  await act(async () => app.render(h(MemoryRouter, { initialEntries: [url] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, routes))))));
  await idle();
  return { root, address: () => new URLSearchParams(address), close: async () => { await act(async () => app.unmount()); dom.doc.body.removeChild(root); } };
}
const plain = (el: MiniDomNode) => text(el).replace(/\u00a0/g, " ");
const all = (root: MiniDomNode, tag: string, match: (el: MiniDomElement) => boolean = () => true) => elements(root, (el) => el.localName === tag && match(el));
const button = (root: MiniDomNode, label: RegExp) => all(root, "button", (el) => label.test((el.getAttribute("aria-label") ?? plain(el)).trim()))[0];
const state = (root: MiniDomNode, name: string) => elements(root, (el) => el.getAttribute("data-state") === name)[0];
const stateText = (root: MiniDomNode, name: string) => { const found = state(root, name); return found ? plain(found) : `(sem o estado ${name})`; };
const lines = (root: MiniDomNode) => all(root, "tr", (el) => propsOf(el).onKeyDown !== undefined);
const details = (root: MiniDomNode) => elements(root, (el) => el.getAttribute("data-billing-detail-expanded") !== null);
const cards = (root: MiniDomNode) => all(root, "button", (el) => /\bpat-kpi\b/.test(el.getAttribute("class") ?? ""));
const pressed = (root: MiniDomNode) => cards(root).filter((el) => el.getAttribute("aria-pressed") === "true").map((el) => (el.getAttribute("aria-label") ?? "").split(":")[0]);
async function press(el: MiniDomElement | undefined, what: string) { assert.ok(el, `não achei: ${what}`); await act(async () => (propsOf(el).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {} })); await idle(); }
async function key(el: MiniDomElement | undefined, name: string) { assert.ok(el, "linha"); await act(async () => (propsOf(el).onKeyDown as (event: unknown) => void)({ key: name, preventDefault() {}, stopPropagation() {} })); await idle(); }
const queryOf = (call: string) => Object.fromEntries(new URL(call, "http://x").searchParams);
const serviceCalls = () => calls.filter((call) => call.startsWith("/reports/billing?view=services"));
const tabButton = (root: MiniDomNode, label: string) => all(root, "button", (el) => el.getAttribute("role") === "tab" && plain(el) === label)[0];
const bars = (root: MiniDomNode) => all(root, "button", (el) => /ui-proportion-bars__row/.test(el.getAttribute("class") ?? ""));
const select = (root: MiniDomNode, id: string) => elements(root, (el) => el.localName === "select" && el.getAttribute("id") === id)[0];
async function choose(el: MiniDomElement | undefined, value: string) { assert.ok(el, "lista"); await act(async () => (propsOf(el).onChange as (event: unknown) => void)({ target: { value } })); await idle(); }
const CHOSEN = `${PATH}?visao=servicos&servico=${TOWING}`;

test("escolher o serviço: a lista vem do servidor, com o total de cada um, e nada é consultado antes da escolha", async (t) => {
  billing = normal;
  const page = await mount({ permissions: [...ALL, "impound:read"] });
  t.after(page.close);
  assert.deepEqual(serviceCalls(), []);
  const asked = queryOf(calls.find((call) => call.startsWith("/reports/billing?"))!);
  assert.deepEqual([asked.view, asked.group_by, asked.order_by, asked.from, asked.to], ["vehicles", "item", "payment", defaultPeriod(TODAY).from, TODAY]);
  assert.deepEqual(bars(page.root).map((el) => plain(el)), ["ReboqueR$ 350,00", "LavagemR$ 300,00"], "só o que tem cadastro entra: a diária não é serviço");
  assert.match(plain(page.root), /Escolha um serviço/);
  await press(bars(page.root)[0], "Reboque");
  assert.equal(page.address().get("servico"), TOWING);
  assert.equal(queryOf(serviceCalls()[0]!).service_catalog_id, TOWING);
  for (const value of ["R$ 987.654,32", "228", "em 9 pátios", "Sistema antigo não entram"]) assert.ok(plain(page.root).includes(value), value);
  assert.deepEqual(all(page.root, "th").slice(0, 7).map((el) => plain(el)), ["Pátio", "Entrada", "Saída", "Placa", "Marca", "Modelo", "Valor"]);
  assert.equal(lines(page.root).length, 2);
  assert.equal(all(lines(page.root)[0]!, "button").length, 0, "botão na linha");
  // O texto do `<style>` não é visível para ninguém: fica fora da varredura.
  const visible = elements(page.root, (el) => el.localName === "style").reduce((all, el) => all.replace(plain(el), ""), plain(page.root));
  assert.equal(/[a-z]+_[a-z_]+|undefined|NaN|tenant|legacy|[0-9a-f]{8}-/.test(visible), false, "termo técnico na tela");
  await key(lines(page.root)[0], "Enter");
  assert.equal(details(page.root).length, 1);
  assert.match(plain(details(page.root)[0]!), /Recebimento.*Reboque/);
  const opener = lines(page.root)[0]!;
  const detailCell = all(page.root, "td", (el) => el.getAttribute("class") === "pat-ab-detail-cell")[0]!;
  const processLink = all(detailCell, "a")[0]!;
  processLink.focus();
  assert.equal(dom.doc.activeElement, processLink);
  await key(detailCell, "Escape");
  assert.equal(details(page.root).length, 0);
  assert.equal(dom.doc.activeElement, opener, "fechar o detalhe devolve o foco à linha");
  await choose(select(page.root, "fat-servico"), DAILY);
  assert.equal(queryOf(serviceCalls().at(-1)!).service_catalog_id, DAILY);
});

test("abas e atalho: período e pátio acompanham; o item cobrado leva aos veículos daquele serviço", async () => {
  billing = normal;
  const page = await mount({ url: `${PATH}?de=2026-10-01&ate=2026-10-31&patio=${YARD}&ver=item` });
  await press(lines(page.root)[0], "item");
  await press(button(page.root, /Ver os veículos deste serviço/), "atalho");
  assert.deepEqual(Object.fromEntries(page.address()), { de: "2026-10-01", ate: "2026-10-31", patio: YARD, visao: "servicos", servico: TOWING });
  assert.deepEqual([queryOf(serviceCalls()[0]!).from, queryOf(serviceCalls()[0]!).yard_id], ["2026-10-01", YARD]);
  await press(tabButton(page.root, "Faturamento"), "voltar");
  assert.deepEqual(Object.fromEntries(page.address()), { de: "2026-10-01", ate: "2026-10-31", patio: YARD });
  await press(tabButton(page.root, "Serviços por veículo"), "ir");
  assert.equal(page.address().get("visao"), "servicos");
  assert.equal(page.address().get("patio"), YARD);
  await page.close();
});

test("G-01: perfil inelegível não vê aba ou atalho e não consulta Faturamento", async () => {
  billing = normal;
  for (const url of [`${PATH}?ver=item`, CHOSEN]) {
    const page = await mount({ url, backendRole: "platform_admin" });
    try {
      assert.ok(!tabButton(page.root, "Serviços por veículo"), "aba de serviços oculta");
      assert.equal(button(page.root, /Ver os veículos deste serviço/), undefined);
      assert.match(stateText(page.root, "forbidden"), /Acesso não permitido/);
      assert.equal(calls.some((call) => call.startsWith("/reports/billing")), false);
    } finally {
      await page.close();
    }
  }
});

test("cartões filtram e o filtro sai num clique; o mês do gráfico filtra o período", async () => {
  billing = normal;
  const page = await mount({ url: `${CHOSEN}&patio=${YARD}` });
  assert.equal(cards(page.root).length, 3);
  assert.match(plain(page.root), /Filtro: Pátio: Pátio Norte/);
  await press(button(page.root, /^Pátios/), "pátios");
  assert.ok(select(page.root, "fat-patio"), "o cartão Pátios abre a escolha do pátio");
  await press(button(page.root, /^Veículos/), "veículos");
  assert.equal(page.address().get("patio"), null);
  assert.equal(page.address().get("servico"), TOWING);
  const column = all(page.root, "button", (el) => /ui-column-bars__column/.test(el.getAttribute("class") ?? ""));
  assert.equal(column.length, 12);
  await press(column[9], "mês");
  assert.equal(page.address().get("de"), `${MONTHS[9]!.competence}-01`);
  assert.equal(queryOf(serviceCalls().at(-1)!).service_catalog_id, TOWING);
  await press(button(page.root, /^Faturado/), "faturado");
  assert.equal(page.address().get("ver"), "item");
  assert.equal(page.address().get("visao"), null);
  await page.close();
});

test("estados: carregando, vazio, erro e sem acesso", async () => {
  billing = () => new Promise(() => undefined);
  let page = await mount();
  assert.ok(state(page.root, "loading"));
  await page.close();
  page = await mount({ url: CHOSEN });
  assert.ok(state(page.root, "loading"));
  assert.equal(/R\$/.test(plain(page.root)), false);
  await page.close();

  billing = (query) => json(payload(query, []));
  page = await mount();
  assert.match(stateText(page.root, "empty"), /Nenhum serviço cobrado/);
  await page.close();
  page = await mount({ url: CHOSEN });
  assert.match(stateText(page.root, "empty"), /Nenhum veículo com este serviço/);
  assert.equal(propsOf(button(page.root, /^Exportar/)!).disabled, true);
  assert.equal(propsOf(button(page.root, /^Imprimir/)!).disabled, true);
  await page.close();

  for (const url of [`${PATH}?visao=servicos`, CHOSEN]) {
    billing = () => "offline";
    page = await mount({ url });
    assert.ok(state(page.root, "error"), url);
    assert.equal(/R\$|technical/.test(plain(page.root)), false);
    billing = normal;
    await press(button(page.root, /Tentar novamente/), "tentar");
    assert.ok(plain(page.root).includes("Reboque"), url);
    await page.close();
    billing = () => refusal(403, "role_required");
    page = await mount({ url });
    assert.match(stateText(page.root, "forbidden"), /Acesso não permitido/);
    assert.equal(/R\$|TST7B81|Reboque/.test(plain(page.root)), false);
    assert.equal(button(page.root, /^(Exportar|Imprimir)/), undefined);
    await page.close();
  }
});

test("exportar manda exatamente os filtros visíveis, e só quem exporta vê o botão", async () => {
  billing = normal;
  const page = await mount({ url: `${CHOSEN}&de=2026-10-01&ate=2026-10-31&patio=${YARD}` });
  await press(button(page.root, /^Exportar · 2 linhas/), "exportar");
  await press(all(page.root, "button", (el) => /CSV/.test(plain(el)))[0], "csv");
  assert.deepEqual(queryOf(calls.find((call) => call.startsWith("/reports/billing/export?"))!), { view: "services", service_catalog_id: TOWING, from: "2026-10-01", to: "2026-10-31", yard_id: YARD, format: "csv" });
  await page.close();
  const auditor = await mount({ permissions: READ, url: CHOSEN });
  assert.equal(button(auditor.root, /^Exportar/), undefined);
  assert.ok(button(auditor.root, /^Imprimir/), "quem lê imprime");
  await auditor.close();
});

test("imprimir busca todas as páginas com os mesmos filtros e sai no molde antigo", async () => {
  const many: BillingRow[] = Array.from({ length: 250 }, (_, index) => ({ ...ROWS[0]!, processId: `p-${String(index).padStart(3, "0")}`, plate: `TST${String(index).padStart(4, "0")}` }));
  billing = (query) => json(payload(query, query.get("view") === "services" ? many : ITEM_ROWS));
  const page = await mount({ url: `${CHOSEN}&patio=${YARD}` });
  calls = [];
  await press(button(page.root, /^Imprimir/), "imprimir");
  assert.deepEqual(serviceCalls().map((call) => [queryOf(call).limit, queryOf(call).offset, queryOf(call).yard_id, queryOf(call).service_catalog_id]), [["200", "0", YARD, TOWING], ["200", "200", YARD, TOWING]]);
  const doc = elements(dom.doc.body, (el) => el.getAttribute("data-print") === "billing-services")[0]!;
  assert.ok(doc, "documento de impressão");
  assert.deepEqual(all(doc, "th").map((el) => plain(el)), ["Pátio", "Entrada", "Saída", "Placa", "Marca", "Modelo"]);
  assert.equal(all(doc, "tr").length, 251);
  for (const value of ["Relatório de Serviços nos Veículos", "Serviço: Reboque", "Pátio: Pátio Norte", "30/11/2026"]) assert.ok(plain(doc).includes(value), value);
  assert.equal(prints, 1);
  await page.close();

  billing = normal;
  const failing = await mount({ url: CHOSEN });
  billing = () => "offline";
  await press(button(failing.root, /^Imprimir/), "imprimir sem rede");
  assert.match(plain(failing.root), /Não foi possível preparar a impressão/);
  assert.equal(prints, 0);
  await failing.close();
});

test("T-04c-06 não imprime Serviços quando a paginação está incompleta ou mudou", async (t) => {
  const many: BillingRow[] = Array.from({ length: 201 }, (_, index) => ({
    ...ROWS[0]!, processId: `p-${String(index).padStart(3, "0")}`,
  }));
  type Page = ReturnType<typeof payload>;
  const brokenPages: readonly [string, (page: Page) => Page][] = [
    ["página vazia antes do fim", (page) => ({ ...page, items: [] })],
    ["registro repetido", (page) => ({ ...page, items: payload(new URLSearchParams({ limit: "1" }), many).items })],
    ["mudança da contagem", (page) => ({ ...page, total: page.total - 1, items: [] })],
  ];
  for (const [name, change] of brokenPages) {
    await t.test(name, async () => {
      billing = normal;
      const page = await mount({ url: CHOSEN });
      try {
        billing = (query) => {
          const report = payload(query, many);
          return json(query.get("offset") === "200" ? change(report) : report);
        };
        await press(button(page.root, /^Imprimir/), "imprimir");
        assert.equal(prints, 0);
        assert.match(plain(page.root), /Não foi possível preparar a impressão/);
      } finally {
        billing = normal;
        await page.close();
      }
    });
  }
});

test("T-04c-06 imprime Diárias do mês com tipo, valor unitário congelado, dias e total do servidor", async () => {
  billing = (query) => json(payload(query, query.get("view") === "monthly_dailies"
    ? [
      { ...ROWS[0]!, vehicleTypeName: "Automóvel", days: 1 },
      { ...ROWS[0]!, vehicleTypeName: "Automóvel", days: 1, unitAmount: "200.00", amount: "200.00" },
      { ...ROWS[0]!, vehicleTypeName: "Automóvel", days: 0, unitAmount: "999.00", amount: "-10.00" },
    ]
    : ITEM_ROWS));
  const page = await mount({ url: `${PATH}?visao=diarias&patio=${YARD}` });
  try {
    calls = [];
    await press(button(page.root, /^Imprimir/), "imprimir diárias");
    assert.ok(calls.some((call) => {
      const query = queryOf(call);
      return query.view === "monthly_dailies" && query.limit === "200"
        && query.yard_id === YARD && query.competence === TODAY.slice(0, 7);
    }));
    const doc = elements(dom.doc.body, (el) => el.getAttribute("data-print") === "billing-dailies")[0];
    assert.ok(doc);
    assert.deepEqual(all(all(doc, "thead")[0]!, "th").map(plain), ["Entrada", "Saída", "Placa", "Marca", "Modelo", "Tipo Veículo", "Val.Unit.", "Dias", "Val.Total"]);
    assert.equal(plain(all(doc, "h1")[0]!), "Relatório de Faturamento Mensal");
    assert.deepEqual(all(all(doc, "tbody")[1]!, "th").map(plain), ["Total de Veículos:", "Total:"]);
    for (const value of ["Automóvel", "150,00", "200,00", "987.654,32"]) assert.ok(plain(doc).includes(value), value);
    assert.deepEqual(all(all(doc, "tbody")[0]!, "td").slice(0, 2).map(plain), ["30/11/2026", "05/12/2026"]);
    assert.doesNotMatch(plain(doc), /999,00/);
    assert.equal(prints, 1);
  } finally {
    billing = normal;
    await page.close();
  }
});
