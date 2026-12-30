import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-LEG-M13-01 (01d) — impressão das quatro relações de contas: campo a campo contra o contrato do legado e a tela montada
// de verdade, com o `fetch` como único dublê. Dados fictícios.
process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const tab = new Map<string, string>();
(dom.win as unknown as { sessionStorage: unknown }).sessionStorage = { getItem: (key: string) => tab.get(key) ?? null, setItem: (key: string, value: string) => void tab.set(key, value), removeItem: (key: string) => void tab.delete(key) };
(dom.win as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined });
let printCalls = 0;
Object.assign(dom.win as unknown as Record<string, unknown>, { print: () => void (printCalls += 1), requestAnimationFrame: (callback: () => void) => setTimeout(callback, 0), cancelAnimationFrame: (id: number) => clearTimeout(id) });

const bodyClasses = new Set<string>();
(dom.doc.body as unknown as { classList: unknown }).classList = { add: (name: string) => void bodyClasses.add(name), remove: (name: string) => void bodyClasses.delete(name), contains: (name: string) => bodyClasses.has(name) };

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Outlet, Route, Routes, useLocation } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider, useTenantContext } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { FinancialReportPage } = await import("../src/modules/financial-reports/FinancialReportPage");
const { FinancialReportPrint } = await import("../src/modules/financial-reports/components/FinancialReportPrint");
const { renderToStaticMarkup } = await import("react-dom/server");
const { findPaletteItems } = await import("../src/components/command-palette/sources");
const { StockCustodyPage } = await import("../src/modules/stock-custody/pages/StockCustodyPage");
const { buildFinancialSheet, formatReportMoney: formatMoney } = await import("../src/modules/financial-reports/financial-report.print");
const { buildFinancialExportPath, financialFiltersFromSearch } = await import("../src/modules/financial-reports/financial-reports.service");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const idle = async () => { for (let i = 0; i < 12; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0)))); };
const contract = JSON.parse(fs.readFileSync(new URL("../../tests/fixtures/leg-m13-01-financial-legacy-contract.json", import.meta.url), "utf8")) as Record<string, { title: string; columns: string[]; totalField: string }>;

const VIEWS = ["receivable_open", "receivable_paid", "payable_open", "payable_paid"] as const;
const printContract = JSON.parse(fs.readFileSync(new URL("./fixtures/leg-m13-01-financial-print-contract.json", import.meta.url), "utf8")) as {
  issuedAt: string;
  filterLabels: string[];
  footer: string[];
  views: Record<(typeof VIEWS)[number], { title: string; headers: string[]; cells: string[]; party: string; total: string }>;
};
const row = { id: "t-1", partyName: "Pessoa Fictícia", document: "NF 7", installment: "2/3", category: null, description: "Descrição fictícia do serviço prestado no pátio", documentType: "Boleto", history: "Guarda", costCenter: null, origin: null, account: null, amount: "1234.50", paidAmount: "1000.00", currency: "BRL", issueDate: "2026-12-01", dueDate: "2026-12-10T00:00:00.000Z", paymentDate: "2026-12-11T00:00:00.000Z" };
const report = { items: [row], total: 1, totalAmount: "9999.99", totalPaidAmount: "8888.88", pendingReviewCount: 3, limit: 200, offset: 0 };
const nbsp = (value: string) => value.replace(/\u00a0/g, " ");

for (const view of VIEWS) {
  test(`${view}: título, colunas, ordem, células e total como no contrato do legado`, () => {
    const sheet = buildFinancialSheet({ view, report, filters: { basis: "due", others: [] }, organizationName: "Organização de Teste", now: new Date("2026-12-29T15:04:05Z"), money: formatMoney, totalCurrency: "BRL" });
    const expected = printContract.views[view];
    assert.equal(sheet.title, `Relação de ${contract[view]!.title}`);
    assert.equal(sheet.title, expected.title);
    assert.deepEqual(sheet.columns.map((column) => column.label), contract[view]!.columns);
    assert.deepEqual(sheet.columns.map((column) => column.label), expected.headers);
    assert.deepEqual(sheet.rows[0]!.cells.map(nbsp), expected.cells);
    assert.equal(nbsp(sheet.total), expected.total);
    assert.equal(sheet.count, 1);
    assert.equal(sheet.issuedAt, printContract.issuedAt);
    assert.deepEqual(sheet.filters.map(([label]) => label), [expected.party, ...printContract.filterLabels]);
    const html = renderToStaticMarkup(h(FinancialReportPrint, { sheet, logoUrl: null }));
    for (const fixed of printContract.footer) assert.ok(html.includes(fixed), fixed);
  });
}

test("os filtros escolhidos saem com nome, e o período com a data considerada", () => {
  const sheet = buildFinancialSheet({ view: "payable_open", report, filters: { basis: "issue", from: "2026-12-01", to: "2026-12-31", history: "Aluguel", account: "Caixa do pátio", others: [["Pátio", "Pátio Norte"]] }, organizationName: "", now: new Date(), money: formatMoney, totalCurrency: "BRL" });
  assert.deepEqual(sheet.filters.filter(([label]) => ["Histórico", "Caixa", "Pátio", "Período Selecionado"].includes(label)), [["Histórico", "Aluguel"], ["Caixa", "Caixa do pátio"], ["Pátio", "Pátio Norte"], ["Período Selecionado", "01/12/2026 até 31/12/2026 (data de emissão)"]]);
});

const json = (data: unknown, status = 200) => new Response(JSON.stringify(status < 400 ? { data } : { error: { code: "X", reason: "r", message: "technical message" } }), { status, headers: { "content-type": "application/json" } });
let server: { total: number; changes: boolean; newPending?: boolean; totalAmount?: string } = { total: 201, changes: false };
const BOLETO = { id: "00000000-0000-4000-8000-000000000001", name: "Boleto" };
const CUSTOMER_ID = "00000000-0000-4000-8000-0000000000c1";
const SUPPLIER_ID = "00000000-0000-4000-8000-0000000000f1";
let documentTypes: { pages: { id: string; name: string }[][]; failures: number } = { pages: [[BOLETO]], failures: 0 };
let calls: string[] = [];
let interceptReport: ((url: URL) => Promise<Response> | undefined) | undefined;
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://x");
  calls.push(`${url.pathname}${url.search}`);
  const intercepted = interceptReport?.(url);
  if (intercepted) return intercepted;
  if (url.pathname === "/document-types") {
    if (documentTypes.failures > 0) { documentTypes.failures -= 1; return json(null, 500); }
    const skip = Number(url.searchParams.get("offset") ?? 0);
    const all = documentTypes.pages.flat();
    return new Response(JSON.stringify({ items: all.slice(skip, skip + 100), pagination: { limit: 100, offset: skip, total: all.length } }), { headers: { "content-type": "application/json" } });
  }
  if (url.pathname === "/customers") return json({ items: [{ id: CUSTOMER_ID, name: "Cliente Fictício" }] });
  if (url.pathname === "/suppliers") return json({ items: [{ id: SUPPLIER_ID, name: "Fornecedor Fictício" }] });
  if (url.pathname === `/customers/${CUSTOMER_ID}`) return json({ id: CUSTOMER_ID, name: "Cliente do Cadastro" });
  if (url.pathname === `/suppliers/${SUPPLIER_ID}`) return json({ id: SUPPLIER_ID, name: "Fornecedor do Cadastro" });
  if (url.pathname === "/reports/scopes") return json({ branches: [], yards: [], uops: [], authorities: [] });
  if (url.pathname !== "/reports/financial-titles") return json({ items: [] });
  const limit = Number(url.searchParams.get("limit"));
  const offset = Number(url.searchParams.get("offset"));
  const size = Math.max(0, Math.min(limit, server.total - offset));
  const items = Array.from({ length: size }, (_, index) => ({ ...row, id: `t-${offset + index}` }));
  return json({ items, total: server.total, totalAmount: server.changes && offset > 0 ? "1.00" : server.totalAmount ?? "9999.99", totalPaidAmount: "0.00", pendingReviewCount: server.newPending && offset > 0 ? 1 : 0, limit, offset });
}) as typeof fetch;

async function mount(permissions: readonly string[], address = "/tela", screen = h(FinancialReportPage)) {
  dom.storage.clear(); tab.clear(); calls = []; printCalls = 0;
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, id: "user-1", name: "Ana", roles: ["manager" as never], backendRoles: ["manager"], permissions: [...permissions] as never } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-1", tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "manager", permissions, enabledModules: ["finance"], scope: "tenant" }));
  const root = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const app = createRoot(root as unknown as Element);
  let changeOrganization!: () => void;
  let currentSearch = "";
  function Organization() {
    currentSearch = useLocation().search;
    const { activeContext, setActiveContext } = useTenantContext();
    changeOrganization = () => {
      assert.ok(activeContext);
      setActiveContext({ ...activeContext, tenantId: "org-2", tenantName: "Outra organização de teste" });
    };
    return null;
  }
  await act(async () => app.render(h(MemoryRouter, { initialEntries: [address] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(Organization), screen))))));
  await idle();
  return {
    root,
    currentSearch: () => currentSearch,
    changeOrganization: () => act(async () => changeOrganization()),
    close: async () => { await act(async () => app.unmount()); dom.doc.body.removeChild(root); },
  };
}
const plain = (el: MiniDomNode) => nbsp(text(el));
const button = (root: MiniDomNode, label: string) => elements(root, (el) => el.localName === "button" && plain(el).trim() === label)[0] as MiniDomElement | undefined;
const sheetOnPage = () => elements(dom.doc.body as never, (el) => el.getAttribute("data-print") === "financial-report")[0];
async function print(root: MiniDomNode) {
  const el = button(root, "Imprimir");
  assert.ok(el, "botão Imprimir");
  await act(async () => (propsOf(el).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {} }));
  await idle();
}
const MONEY = ["reports:read", "reports:money:read", "reports:export"];

test("imprime o conjunto inteiro dos filtros, com o total do servidor, em paisagem", async () => {
  server = { total: 201, changes: false };
  const view = await mount(MONEY);
  calls = [];
  await print(view.root);
  assert.equal(calls.filter((call) => call.startsWith("/reports/financial-titles?") && call.includes("limit=200")).length, 2);
  const sheet = sheetOnPage();
  assert.ok(sheet, "folha montada");
  assert.equal(elements(sheet, (el) => el.localName === "tr").length, 201 + 1 + 3);
  assert.match(plain(sheet), /Relação de Contas a Receber/);
  assert.match(plain(sheet), /Organização de Teste/);
  assert.match(plain(sheet), /Registros:201Total:R\$ 9\.999,99/);
  assert.match(plain(sheet), /size: A4 landscape/);
  assert.equal(printCalls, 1);
  assert.ok(bodyClasses.has("dossie-printing"));
  await view.close();
});

test("acima de 2.000 títulos a impressão é recusada, nunca cortada", async () => {
  server = { total: 2001, changes: false };
  const view = await mount(MONEY);
  await print(view.root);
  assert.match(plain(view.root), /São mais de 2\.000 títulos/);
  assert.equal(sheetOnPage(), undefined);
  assert.equal(printCalls, 0);
  await view.close();
});

test("lista que muda no meio da preparação não vira folha", async () => {
  server = { total: 201, changes: true };
  const view = await mount(MONEY);
  await print(view.root);
  assert.match(plain(view.root), /A lista mudou/);
  assert.equal(sheetOnPage(), undefined);
  await view.close();
});

test("sem a permissão de exportar não há botão de imprimir", async () => {
  server = { total: 1, changes: false };
  const view = await mount(["reports:read", "reports:money:read"]);
  assert.equal(Boolean(button(view.root, "Imprimir")), false);
  await view.close();
});

test("o filtro de tipo de documento vem do cadastro", async () => {
  server = { total: 1, changes: false };
  const view = await mount(MONEY);
  assert.ok(calls.includes("/document-types?limit=100&offset=0"));
  await act(async () => (propsOf(elements(view.root, (el) => el.localName === "button" && plain(el).includes("Filtrar"))[0]!).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {} }));
  await idle();
  assert.match(plain(view.root), /Tipo de documentoTodos os tiposBoleto/);
  await view.close();
});

const click = async (el: MiniDomElement | undefined) => {
  assert.ok(el, "controle presente");
  await act(async () => (propsOf(el).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {} }));
  await idle();
};
const byId = (root: MiniDomNode, id: string) => elements(root, (el) => el.getAttribute("id") === id)[0] as MiniDomElement | undefined;
const choose = async (el: MiniDomElement | undefined, value: string) => {
  assert.ok(el, "seletor presente");
  await act(async () => (propsOf(el).onChange as (event: unknown) => void)({ target: { value } }));
  await idle();
};
const openFilters = (root: MiniDomNode) => click(elements(root, (el) => el.localName === "button" && plain(el).includes("Filtrar"))[0] as MiniDomElement | undefined);
const lists = () => calls.filter((call) => call.startsWith("/reports/financial-titles?"));
const mainList = (view: string) => lists().filter((call) => call.includes(`view=${view}`) && call.includes("limit=50")).at(-1) ?? "";
const WHO = [...MONEY, "customers:read", "suppliers:read"];

const summaryCards = (root: MiniDomNode) =>
  elements(root, (el) => el.localName === "button" && (el.getAttribute("class") ?? "").includes("pat-kpi--clickable"));
const cardMoney = (card: MiniDomNode) =>
  plain(elements(card, (el) => el.getAttribute("class") === "pat-kpi__value")[0]!);

test("erelatb: quatro cartões paginados exibem os totais do recorte em reais", async () => {
  const totals = {
    receivable_open: ["99999999999999.99", "0.00"],
    receivable_paid: ["999.00", "876.54"],
    payable_open: ["765.43", "0.00"],
    payable_paid: ["999.00", "654.32"],
  };
  interceptReport = (url) => {
    if (url.pathname !== "/reports/financial-titles") return;
    const view = url.searchParams.get("view") as keyof typeof totals;
    const limit = Number(url.searchParams.get("limit"));
    const offset = Number(url.searchParams.get("offset"));
    const [totalAmount, totalPaidAmount] = totals[view];
    return Promise.resolve(json({ ...report, items: [row], total: 51, totalAmount, totalPaidAmount, limit, offset }));
  };
  const view = await mount(MONEY, "/tela?pagina=2");
  try {
    assert.deepEqual(summaryCards(view.root).map(cardMoney), [
      "R$ 99.999.999.999.999,99", "R$ 876,54", "R$ 765,43", "R$ 654,32",
    ]);
    assert.ok(summaryCards(view.root).every((card) => !plain(card).includes("só da página")));
  } finally {
    interceptReport = undefined;
    await view.close();
  }
});

test("erelatb: sem agregado o cartão mostra o valor só da página consultada", async () => {
  interceptReport = (url) => {
    if (url.pathname !== "/reports/financial-titles") return;
    const limit = Number(url.searchParams.get("limit"));
    const offset = Number(url.searchParams.get("offset"));
    const firstPage = Array.from({ length: 50 }, (_, index) => ({ ...row, id: `first-${index}`, amount: "0.10", paidAmount: "0.20" }));
    const lastPage = [{ ...row, amount: "100.01", paidAmount: "75.61" }, { ...row, id: "t-2", amount: "-0.02", paidAmount: "0.09" }];
    return Promise.resolve(json({ items: [...firstPage, ...lastPage].slice(offset, offset + limit), total: 52, pendingReviewCount: 0, limit, offset }));
  };
  const view = await mount(MONEY, "/tela?pagina=2");
  try {
    const cards = summaryCards(view.root);
    assert.deepEqual(cards.map(cardMoney), ["R$ 99,99", "R$ 10,00", "R$ 5,00", "R$ 10,00"]);
    assert.ok(cards.every((card) => plain(card).includes("Valor só da página")));
  } finally {
    interceptReport = undefined;
    await view.close();
  }
});

test("erelatb: documento na tabela usa a mesma tipografia das demais células", async () => {
  server = { total: 1, changes: false };
  const view = await mount(MONEY);
  try {
    const documentCell = elements(view.root, (el) => el.localName === "td" && plain(el) === "NF 7")[0];
    assert.ok(documentCell);
    assert.equal(elements(documentCell, (el) => (el.getAttribute("class") ?? "").includes("pat-mono")).length, 0);
  } finally {
    await view.close();
  }
});

test("T-22: o gráfico usa a contagem do servidor e abre a relação correspondente", async () => {
  server = { total: 201, changes: false };
  const view = await mount(MONEY);
  try {
    const bar = elements(view.root, (el) => el.localName === "button" && el.getAttribute("aria-label") === "Contas pagas, 201 títulos: ver a lista")[0] as MiniDomElement | undefined;
    await click(bar);
    assert.ok(mainList("payable_paid"));
  } finally {
    await view.close();
  }
});

test("T-22: a busca recebida do Financeiro segue como filtro removível", async () => {
  server = { total: 1, changes: false };
  const view = await mount(MONEY, "/tela?busca=NF+7");
  try {
    await openFilters(view.root);
    assert.match(plain(view.root), /Busca: NF 7/);
    assert.equal(elements(view.root, (el) => el.localName === "input" && propsOf(el).type === "search").length, 0);
    assert.match(mainList("receivable_open"), /search=NF\+7/);
  } finally {
    await view.close();
  }
});

test("T-22: conta, centro de custo e origem incluem o segundo lote do cadastro", async () => {
  server = { total: 1, changes: false };
  const catalog = new Map([["/financial-accounts", "Conta"], ["/cost-centers", "Centro"], ["/financial-categories", "Origem"]]);
  interceptReport = (url) => {
    const label = catalog.get(url.pathname);
    if (!label || (label === "Origem" && url.searchParams.get("kind") !== "ORIGEM")) return undefined;
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const items = Array.from({ length: Math.min(100, 101 - offset) }, (_, index) => ({
      id: `00000000-0000-4000-8000-${String(offset + index + 1).padStart(12, "0")}`,
      name: `${label} ${offset + index + 1}`, kind: "ORIGEM", type: "cash", currency: "BRL", isActive: true,
    }));
    return Promise.resolve(json({ items, pagination: { limit: 100, offset, total: 101 } }));
  };
  const view = await mount(MONEY);
  try {
    await openFilters(view.root);
    const names = elements(view.root, (el) => el.localName === "option").map(plain);
    assert.deepEqual([...catalog.values()].filter((label) => !names.includes(`${label} 101`)), []);
  } finally {
    interceptReport = undefined;
    await view.close();
  }
});

test("G1: escolher outra visão retira a pessoa da lista e do total do bloco", async () => {
  server = { total: 1, changes: false };
  for (const [query, id, label, next] of [
    ["", CUSTOMER_ID, "Contas recebidas", "receivable_paid"],
    ["vista=pagar&", SUPPLIER_ID, "Contas pagas", "payable_paid"],
  ]) {
    const view = await mount(WHO, `/tela?${query}pessoa=${id}`);
    try {
      const summary = lists().find((call) => call.includes(`view=${next}`) && new URLSearchParams(call.split("?")[1]).get("limit") === "1");
      assert.ok(summary);
      const tabButton = elements(view.root, (el) => el.getAttribute("role") === "tab" && plain(el) === label)[0] as MiniDomElement | undefined;
      await click(tabButton);
      assert.ok(mainList(next));
      assert.deepEqual([summary.includes("party_id"), mainList(next).includes("party_id")], [false, false]);
    } finally {
      await view.close();
    }
  }
});

test("T-22: página fora do fim recupera a primeira página com os filtros", async () => {
  server = { total: 1, changes: false };
  const view = await mount(WHO, `/tela?pagina=4&pessoa=${CUSTOMER_ID}`);
  try {
    await click(button(view.root, "Voltar à primeira página"));
    assert.match(mainList("receivable_open"), /offset=0/);
    assert.match(mainList("receivable_open"), new RegExp(`party_id=${CUSTOMER_ID}`));
    assert.match(plain(view.root), /NF 7/);
  } finally {
    await view.close();
  }
});

test("T-22: a recusa do recorte permite limpar o filtro sem exibir dados", async () => {
  server = { total: 1, changes: false };
  interceptReport = (url) => {
    if (url.pathname !== "/reports/financial-titles" || !url.searchParams.has("yard_id")) return undefined;
    return Promise.resolve(Response.json({ error: { code: "FORBIDDEN", reason: "scope_forbidden" } }, { status: 403 }));
  };
  const view = await mount(MONEY, "/tela?patio=00000000-0000-4000-8000-000000000001");
  try {
    assert.match(plain(view.root), /Acesso não permitido/);
    assert.doesNotMatch(plain(view.root), /NF 7/);
    await click(button(view.root, "Limpar filtros"));
    assert.ok(!mainList("receivable_open").includes("yard_id"));
    assert.match(plain(view.root), /NF 7/);
  } finally {
    interceptReport = undefined;
    await view.close();
  }
});

test("T-22/T-26: trocar de sessão descarta a lista e a folha anterior enquanto a nova carrega", async () => {
  server = { total: 1, changes: false };
  const view = await mount(MONEY);
  let finishPrint!: (response: Response) => void;
  const pendingPrint = new Promise<Response>((resolve) => { finishPrint = resolve; });
  let finishList!: (response: Response) => void;
  const pendingList = new Promise<Response>((resolve) => { finishList = resolve; });
  try {
    assert.match(plain(view.root), /NF 7/);
    interceptReport = (url) => url.pathname === "/reports/financial-titles" && url.searchParams.get("limit") === "200" ? pendingPrint : undefined;
    await click(button(view.root, "Ver folha"));
    assert.ok(calls.some((call) => call.includes("limit=200")));
    interceptReport = (url) => url.pathname === "/reports/financial-titles" ? pendingList : undefined;
    await act(async () => setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, id: "user-2", backendRoles: ["manager"], permissions: MONEY }, sessionId: "session-2" }));
    const textWhileLoading = plain(view.root);
    await act(async () => finishPrint(json({ ...report, total: 1 })));
    assert.deepEqual([textWhileLoading.includes("NF 7"), elements(view.root, (el) => el.getAttribute("role") === "dialog").length], [false, 0]);
  } finally {
    interceptReport = undefined;
    finishPrint(json(report));
    finishList(json(report));
    await view.close();
  }
});

test("T-25: uma mudança nas pendências entre páginas impede a folha", async () => {
  server = { total: 201, changes: false, newPending: true };
  const view = await mount(MONEY);
  try {
    await click(button(view.root, "Ver folha"));
    assert.ok(plain(view.root).includes("A lista mudou enquanto a impressão era preparada"), "aviso de que o recorte mudou");
    assert.equal(elements(view.root, (el) => el.getAttribute("role") === "dialog").length, 0);
  } finally {
    await view.close();
  }
});

test("T-25: relação paginada e folha preservam o último centavo do total", async () => {
  server = { total: 201, changes: false, totalAmount: "99999999999999.99" };
  const view = await mount(MONEY);
  try {
    const totals = elements(view.root, (el) => el.getAttribute("data-totais") !== null)[0];
    assert.ok(totals);
    assert.match(plain(totals), /99\.999\.999\.999\.999,99/);
    await click(button(view.root, "Ver folha"));
    const preview = elements(view.root, (el) => el.getAttribute("role") === "dialog")[0];
    assert.ok(preview);
    assert.ok(plain(preview).includes("R$ 99.999.999.999.999,99"));
  } finally {
    await view.close();
  }
});

const stockPath = "/relatorios/estoque";
const stockPermissions = [...MONEY, "screen:reports.stock"];
const stockMenu = { items: [{ path: stockPath }], governedPaths: [stockPath], enabledModules: ["finance"] };
const stockContext = { reportSession: { permissions: stockPermissions, menu: stockMenu }, navigationLoading: false };
const stockScreen = <Routes><Route element={<Outlet context={stockContext} />}><Route path={stockPath} element={<StockCustodyPage />} /></Route></Routes>;
const stock = { items: [{ processId: "p-1", plate: "TST7B81", days: 1 }], total: 1, totalIntegral: "99.95", totalCapped: "80.50", limit: 50, offset: 0, capDays: 180, aging: [], over30: { count: 0 }, over90: { count: 0 } };

test("T-22 busca lateral: encontra a conta no recorte e abre sua linha", async () => {
  server = { total: 1, changes: false };
  const view = await mount(WHO, `/tela?pessoa=${CUSTOMER_ID}`);
  try {
    const items = await findPaletteItems("NF 7");
    assert.equal(items.length, 1);
    assert.match(items[0]!.label, /NF 7/);
    assert.ok(lists().some((call) => call.includes("search=NF+7") && call.includes(`party_id=${CUSTOMER_ID}`)));
    await act(async () => items[0]!.open());
    await idle();
    assert.equal(elements(view.root, (el) => el.getAttribute("data-financial-detail-expanded") !== null).length, 1);
  } finally {
    await view.close();
  }
});

test("T-22 busca lateral: descarta resposta e ação antigas na troca de sessão", async () => {
  server = { total: 1, changes: false };
  const view = await mount(MONEY);
  let resolveSearch!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => { resolveSearch = resolve; });
  try {
    const [old] = await findPaletteItems("NF 7");
    assert.ok(old);
    interceptReport = (url) => url.pathname === "/reports/financial-titles" && url.searchParams.has("search") ? pending : undefined;
    const beforeLookup = lists().length;
    const lookup = findPaletteItems("NF 7");
    await act(async () => {});
    assert.equal(lists().length, beforeLookup + 1);
    await act(async () => setStoredAuthSession({
      ...mockSession, user: { ...mockSession.user, id: "user-2", permissions: ["reports:read"] }, sessionId: "session-2",
    }));
    resolveSearch(json({ ...report, total: 1 }));
    assert.equal((await lookup).length, 0);
    assert.equal((await findPaletteItems("NF 7")).length, 0);
    const search = view.currentSearch();
    await act(async () => old.open());
    assert.equal(view.currentSearch(), search);
  } finally {
    interceptReport = undefined;
    resolveSearch(json(report));
    await view.close();
  }
});

test("T-22 busca lateral: consulta a placa e abre o veículo no estoque", async () => {
  interceptReport = (url) => url.pathname === "/reports/stock" ? Promise.resolve(json(stock)) : undefined;
  const view = await mount(stockPermissions, stockPath, stockScreen);
  try {
    const items = await findPaletteItems("tst-7b81");
    assert.equal(items.length, 1);
    assert.match(items[0]!.label, /TST7B81/);
    assert.ok(calls.some((call) => call.includes("plate=TST7B81")));
    await act(async () => items[0]!.open());
    await idle();
    assert.ok(elements(view.root, (el) => el.getAttribute("data-row-key") === "p-1" && propsOf(el)["aria-expanded"] === true).length);
  } finally {
    interceptReport = undefined;
    await view.close();
  }
});

test("#1144 P1/P2/P3: estoque troca de sessão sem reaproveitar a lista nem a impressão pendente", async () => {
  let finishPrint!: (response: Response) => void;
  const pendingPrint = new Promise<Response>((resolve) => { finishPrint = resolve; });
  let finishList!: (response: Response) => void;
  const pendingList = new Promise<Response>((resolve) => { finishList = resolve; });
  interceptReport = (url) => {
    if (url.pathname !== "/reports/stock") return undefined;
    return url.searchParams.get("limit") === "200" ? pendingPrint : Promise.resolve(json(stock));
  };
  const view = await mount(stockPermissions, stockPath, stockScreen);
  try {
    assert.match(plain(view.root), /TST7B81/);
    await click(button(view.root, "Imprimir"));
    assert.ok(calls.some((call) => call.includes("/reports/stock?") && call.includes("limit=200")));
    interceptReport = (url) => url.pathname === "/reports/stock" ? pendingList : undefined;
    await act(async () => setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, id: "user-2", backendRoles: ["manager"], permissions: stockPermissions }, sessionId: "session-2" }));
    const textWhileLoading = plain(view.root);
    await act(async () => finishPrint(json(stock)));
    assert.deepEqual([textWhileLoading.includes("TST7B81"), elements(dom.doc.body as never, (el) => el.getAttribute("data-print") === "stock-custody").length, printCalls], [false, 0, 0]);
  } finally {
    interceptReport = undefined;
    finishPrint(json(stock));
    finishList(json(stock));
    await view.close();
  }
});

test("#1144 P2: estoque descarta a impressão ao trocar o recorte", async () => {
  let finishPrint!: (response: Response) => void;
  const pendingPrint = new Promise<Response>((resolve) => { finishPrint = resolve; });
  interceptReport = (url) => {
    if (url.pathname !== "/reports/stock") return undefined;
    return url.searchParams.get("limit") === "200" ? pendingPrint : Promise.resolve(json(stock));
  };
  const view = await mount(stockPermissions, stockPath, stockScreen);
  try {
    await click(button(view.root, "Imprimir"));
    assert.ok(calls.some((call) => call.includes("/reports/stock?") && call.includes("limit=200")));
    await click(button(view.root, "Fora do estoque"));
    assert.ok(calls.some((call) => call.includes("recorte=fora_do_estoque") && call.includes("limit=50")));
    await act(async () => finishPrint(json(stock)));
    await idle();
    assert.equal(printCalls, 0);
  } finally {
    interceptReport = undefined;
    finishPrint(json(stock));
    await view.close();
  }
});

test("#1144 P2: estoque descarta a impressão ao trocar de organização", async () => {
  let finishPrint!: (response: Response) => void;
  const pendingPrint = new Promise<Response>((resolve) => { finishPrint = resolve; });
  interceptReport = (url) => {
    if (url.pathname !== "/reports/stock") return undefined;
    return url.searchParams.get("limit") === "200" ? pendingPrint : Promise.resolve(json(stock));
  };
  const view = await mount(stockPermissions, stockPath, stockScreen);
  try {
    await click(button(view.root, "Imprimir"));
    assert.ok(calls.some((call) => call.includes("/reports/stock?") && call.includes("limit=200")));
    await view.changeOrganization();
    await act(async () => finishPrint(json(stock)));
    await idle();
    assert.equal(printCalls, 0);
  } finally {
    interceptReport = undefined;
    finishPrint(json(stock));
    await view.close();
  }
});

test("#1144 M1: resposta atrasada mantém a lista do recorte mais recente", async () => {
  let finishOldList!: (response: Response) => void;
  const oldList = new Promise<Response>((resolve) => { finishOldList = resolve; });
  interceptReport = (url) => {
    if (url.pathname !== "/reports/stock") return undefined;
    if (url.searchParams.get("limit") === "1") return Promise.resolve(json(stock));
    if (url.searchParams.get("recorte") === "estoque") return oldList;
    return Promise.resolve(json({ ...stock, items: [{ ...stock.items[0], plate: "DEM0X33" }] }));
  };
  const view = await mount(stockPermissions, stockPath, stockScreen);
  try {
    await click(button(view.root, "Fora do estoque"));
    assert.match(plain(view.root), /DEM0X33/);
    await act(async () => finishOldList(json(stock)));
    assert.match(plain(view.root), /DEM0X33/);
    assert.doesNotMatch(plain(view.root), /TST7B81/);
  } finally {
    interceptReport = undefined;
    finishOldList(json(stock));
    await view.close();
  }
});

test("cliente escolhido vai à lista, aos totais, ao chip e à folha; sai com um clique", async () => {
  server = { total: 1, changes: false };
  const view = await mount(WHO);
  await openFilters(view.root);
  calls = [];
  await choose(byId(view.root, "con-pessoa"), CUSTOMER_ID);
  assert.match(mainList("receivable_open"), new RegExp(`party_id=${CUSTOMER_ID}`));
  assert.ok(lists().filter((call) => call.includes("view=payable")).every((call) => !call.includes("party_id")), "cliente não recorta contas a pagar");
  assert.match(plain(view.root), /Cliente: Cliente Fictício/);
  await print(view.root);
  assert.match(plain(sheetOnPage()!), /Cliente: Cliente Fictício|Cliente: Pessoa Fictícia/);
  assert.doesNotMatch(plain(sheetOnPage()!), /Cliente: Todos/);
  calls = [];
  await click(elements(elements(view.root, (el) => el.getAttribute("data-filtro-ativo") !== null && plain(el).includes("Cliente:"))[0]!, (el) => el.localName === "button")[0] as MiniDomElement | undefined);
  assert.doesNotMatch(plain(view.root), /Cliente: Cliente Fictício/);
  assert.ok(!mainList("receivable_open").includes("party_id"));
  await view.close();
});

test("nas contas a pagar o seletor é de fornecedor; trocar para a receber tira o filtro", async () => {
  server = { total: 1, changes: false };
  const view = await mount(WHO, `/tela?vista=pagar&pessoa=${SUPPLIER_ID}`);
  assert.match(mainList("payable_open"), new RegExp(`party_id=${SUPPLIER_ID}`));
  await openFilters(view.root);
  assert.match(plain(view.root), /FornecedorTodos os fornecedoresFornecedor Fictício/);
  await print(view.root);
  assert.match(plain(sheetOnPage()!), /Fornecedor: Fornecedor Fictício|Fornecedor: Pessoa Fictícia/);
  calls = [];
  await click(elements(view.root, (el) => el.getAttribute("role") === "tab" && plain(el) === "Contas a receber")[0] as MiniDomElement | undefined);
  assert.ok(mainList("receivable_open"));
  assert.ok(!mainList("receivable_open").includes("party_id"));
  await view.close();
});

test("aberto pelo endereço com a lista vazia, o chip traz o nome do cadastro", async () => {
  server = { total: 0, changes: false };
  for (const [address, expected] of [[`/tela?pessoa=${CUSTOMER_ID}`, /Cliente: Cliente do Cadastro/], [`/tela?vista=pagar&pessoa=${SUPPLIER_ID}`, /Fornecedor: Fornecedor do Cadastro/]] as const) {
    const view = await mount(WHO, address);
    assert.match(plain(view.root), expected);
    await view.close();
  }
});

test("sem permissão ou sem o registro, o chip fica com o texto neutro", async () => {
  server = { total: 0, changes: false };
  const denied = await mount(MONEY, `/tela?pessoa=${CUSTOMER_ID}`);
  assert.match(plain(denied.root), /Cliente: selecionado/);
  assert.ok(!calls.some((call) => call.startsWith("/customers")));
  await denied.close();
  const unknown = await mount(WHO, "/tela?pessoa=00000000-0000-4000-8000-0000000000c9");
  assert.match(plain(unknown.root), /Cliente: selecionado/);
  await unknown.close();
});

test("o arquivo exportado leva o mesmo cliente", () => {
  const filters = financialFiltersFromSearch(new URLSearchParams(`pessoa=${CUSTOMER_ID}`));
  assert.match(buildFinancialExportPath(filters, "csv"), new RegExp(`party_id=${CUSTOMER_ID}`));
});

test("sem permissão de ver o cadastro não há seletor de cliente", async () => {
  server = { total: 1, changes: false };
  const view = await mount(MONEY);
  await openFilters(view.root);
  assert.equal(byId(view.root, "con-pessoa"), undefined);
  assert.ok(!calls.some((call) => call.startsWith("/customers")));
  await view.close();
});

test("a folha abre na página, com a tabela, antes de imprimir", async () => {
  server = { total: 1, changes: false };
  const view = await mount(MONEY);
  await click(button(view.root, "Ver folha"));
  const dialog = elements(view.root, (el) => el.getAttribute("role") === "dialog")[0];
  assert.ok(dialog, "janela da folha");
  assert.match(plain(dialog), /Relação de Contas a Receber/);
  assert.ok(elements(dialog, (el) => el.localName === "th" && el.getAttribute("scope") === "col").length >= 7);
  assert.equal(sheetOnPage(), undefined);
  assert.equal(printCalls, 0);
  await click(elements(dialog, (el) => el.localName === "button" && plain(el).trim() === "Imprimir folha")[0] as MiniDomElement | undefined);
  assert.equal(printCalls, 1);
  assert.equal(elements(view.root, (el) => el.getAttribute("role") === "dialog").length, 0);
  assert.ok(sheetOnPage());
  await view.close();
});

test("tipos de documento: todos os lotes entram", async () => {
  server = { total: 1, changes: false };
  documentTypes = { pages: [Array.from({ length: 130 }, (_, index) => ({ id: `tipo-${index}`, name: `Tipo ${index}.` }))], failures: 0 };
  const view = await mount(MONEY);
  await openFilters(view.root);
  assert.match(plain(view.root), /Tipo 129\./);
  documentTypes = { pages: [[BOLETO]], failures: 0 };
  await view.close();
});

test("falha ao consultar os tipos aparece, com tentar de novo", async () => {
  server = { total: 1, changes: false };
  documentTypes = { pages: [[BOLETO]], failures: 1 };
  const view = await mount(MONEY);
  await openFilters(view.root);
  assert.match(plain(view.root), /Não foi possível carregar os tipos de documento/);
  await click(button(view.root, "Tentar de novo"));
  assert.match(plain(view.root), /Tipo de documentoTodos os tiposBoleto/);
  assert.doesNotMatch(plain(view.root), /Não foi possível carregar os tipos/);
  await view.close();
});

test("folha financeira apresenta cada moeda e conserva o centavo do total", () => {
  const mixed = {
    ...report,
    currency: null,
    total: 2,
    totalAmount: null,
    totalPaidAmount: null,
    items: [row, { ...row, id: "t-2", amount: "15.02", currency: "USD" }],
    totalsByCurrency: [
      { currency: "BRL", totalAmount: "90071992547410.91", totalPaidAmount: "0.00" },
      { currency: "USD", totalAmount: "15.02", totalPaidAmount: "0.00" },
    ],
  };
  const sheet = buildFinancialSheet({
    view: "receivable_open", report: mixed, filters: { basis: "due", others: [] },
    organizationName: "Organização de teste", now: new Date(), money: formatMoney, totalCurrency: null,
  });
  assert.equal(nbsp(sheet.total), "R$ 90.071.992.547.410,91 · US$ 15,02");
});
