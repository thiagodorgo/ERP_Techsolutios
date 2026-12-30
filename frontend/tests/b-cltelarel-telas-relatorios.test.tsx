import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// Relatórios financeiros (quatro vistas), prestação mensal e diárias do mês, montadas de verdade, com o `fetch` como único dublê. Dados fictícios.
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
const { MemoryRouter, Route, Routes, useLocation } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { FinancialReportPage } = await import("../src/modules/financial-reports/FinancialReportPage");
const { MonthlyAuthorityPage } = await import("../src/modules/monthly-authority/MonthlyAuthorityPage");
const { BillingDailiesPage } = await import("../src/modules/billing-report/BillingDailies");
const { computeHiddenNavPaths } = await import("../src/layouts/appSidebarNav");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const idle = async () => { for (let i = 0; i < 8; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0)))); };

const MONEY = ["reports:read", "reports:money:read"];
const json = (data: unknown, status = 200) => new Response(JSON.stringify(status < 400 ? { data } : { error: { code: "X", reason: "r", message: "technical message" } }), { status, headers: { "content-type": "application/json" } });
let handler: (path: string, query: URLSearchParams) => Response = () => json(null);
let calls: string[] = [];
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://x");
  calls.push(`${url.pathname}${url.search}`);
  return handler(url.pathname, url.searchParams);
}) as typeof fetch;

async function mount(page: () => React.ReactNode, permissions: readonly string[], url = "/tela") {
  dom.storage.clear(); tab.clear(); calls = [];
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, id: "user-1", name: "Ana", roles: ["manager" as never], backendRoles: ["manager"], permissions: [...permissions] as never } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-1", tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "manager", permissions, enabledModules: ["finance"], scope: "tenant" }));
  const root = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const app = createRoot(root as unknown as Element);
  let address = "";
  const Address = () => { address = useLocation().search; return null; };
  const Page = page as () => React.ReactElement;
  await act(async () => app.render(h(MemoryRouter, { initialEntries: [url] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null,
    h(Routes, null, h(Route, { path: "/tela", element: h(React.Fragment, null, h(Page), h(Address)) }))))))));
  await idle();
  return { root, address: () => new URLSearchParams(address), close: async () => { await act(async () => app.unmount()); dom.doc.body.removeChild(root); } };
}
const plain = (el: MiniDomNode) => text(el).replace(/\u00a0/g, " ");
const cards = (root: MiniDomNode) => elements(root, (el) => el.localName === "button" && /\bpat-kpi\b/.test(el.getAttribute("class") ?? ""));
const card = (root: MiniDomNode, label: string) => cards(root).find((el) => (el.getAttribute("aria-label") ?? "").startsWith(label));
const rows = (root: MiniDomNode) => elements(root, (el) => el.localName === "tr" && propsOf(el).onKeyDown !== undefined);
const button = (root: MiniDomNode, label: string) => elements(root, (el) => el.localName === "button" && plain(el).trim() === label)[0];
async function press(el: MiniDomElement | undefined, what: string) { assert.ok(el, `não achei: ${what}`); await act(async () => (propsOf(el).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {} })); await idle(); }
const queryOf = (call: string) => Object.fromEntries(new URL(call, "http://x").searchParams);

const title = (id: string, extra: Record<string, unknown> = {}) => ({ id, partyName: "Cliente Fictício", document: "NF 1", installment: "1", documentType: "Nota", history: "Guarda", costCenter: null, origin: null, account: "Caixa", amount: "100.00", paidAmount: null, currency: "BRL", issueDate: "2026-12-01", dueDate: "2026-12-10", paymentDate: null, ...extra });
// Os totais NÃO são a soma das linhas, de propósito: a tela só pode mostrar o que o servidor mandou.
const totals = (currency: string, totalAmount: string, totalPaidAmount = totalAmount) => ({ currency, totalAmount, totalPaidAmount });
// O servidor manda sempre os totais separados por moeda; o total único só existe quando há uma moeda.
const financialBody = (query: URLSearchParams) => ({ currency: "BRL", totalsByCurrency: [totals("BRL", query.get("view") === "payable_open" ? "777.77" : "98765.43", "55.55")], items: [title("t-1")], total: query.get("view") === "payable_open" ? 3 : 41, totalAmount: query.get("view") === "payable_open" ? "777.77" : "98765.43", totalPaidAmount: "55.55", pendingReviewCount: 4, limit: Number(query.get("limit")), offset: Number(query.get("offset")) });
const totals = (currency: string, totalAmount: string, totalPaidAmount = totalAmount) => ({ currency, totalAmount, totalPaidAmount });
// O servidor manda sempre os totais separados por moeda; o total único só existe quando há uma moeda.
const financialBody = (query: URLSearchParams) => ({ currency: "BRL", totalsByCurrency: [totals("BRL", query.get("view") === "payable_open" ? "777.77" : "98765.43", "55.55")], items: [title("t-1")], total: query.get("view") === "payable_open" ? 3 : 41, totalAmount: query.get("view") === "payable_open" ? "777.77" : "98765.43", totalPaidAmount: "55.55", pendingReviewCount: 4, limit: Number(query.get("limit")), offset: Number(query.get("offset")) });
const totals = (currency: string, totalAmount: string, totalPaidAmount = totalAmount) => ({ currency, totalAmount, totalPaidAmount });
// O servidor manda sempre os totais separados por moeda; o total único só existe quando há uma moeda.
const financialBody = (query: URLSearchParams) => ({ currency: "BRL", totalsByCurrency: [totals("BRL", query.get("view") === "payable_open" ? "777.77" : "98765.43", "55.55")], items: [title("t-1")], total: query.get("view") === "payable_open" ? 3 : 41, totalAmount: query.get("view") === "payable_open" ? "777.77" : "98765.43", totalPaidAmount: "55.55", pendingReviewCount: 4, limit: Number(query.get("limit")), offset: Number(query.get("offset")) });
const totals = (currency: string, totalAmount: string, totalPaidAmount = totalAmount) => ({ currency, totalAmount, totalPaidAmount });
// O servidor manda sempre os totais separados por moeda; o total único só existe quando há uma moeda.
const financialBody = (query: URLSearchParams) => ({ currency: "BRL", totalsByCurrency: [totals("BRL", query.get("view") === "payable_open" ? "777.77" : "98765.43", "55.55")], items: [title("t-1")], total: query.get("view") === "payable_open" ? 3 : 41, totalAmount: query.get("view") === "payable_open" ? "777.77" : "98765.43", totalPaidAmount: "55.55", pendingReviewCount: 4, limit: Number(query.get("limit")), offset: Number(query.get("offset")) });
const totals = (currency: string, totalAmount: string, totalPaidAmount = totalAmount) => ({ currency, totalAmount, totalPaidAmount });
// O servidor manda sempre os totais separados por moeda; o total único só existe quando há uma moeda.
const financialBody = (query: URLSearchParams) => ({ currency: "BRL", totalsByCurrency: [totals("BRL", query.get("view") === "payable_open" ? "777.77" : "98765.43", "55.55")], items: [title("t-1")], total: query.get("view") === "payable_open" ? 3 : 41, totalAmount: query.get("view") === "payable_open" ? "777.77" : "98765.43", totalPaidAmount: "55.55", pendingReviewCount: 4, limit: Number(query.get("limit")), offset: Number(query.get("offset")) });
const financial = (path: string, query: URLSearchParams) => path === "/reports/financial-titles" ? json(financialBody(query)) : path === "/reports/scopes" ? json({ branches: [], yards: [], uops: [], authorities: [] }) : json({ items: [] });

test("sem a permissão de ver valores, nada é consultado nas três telas", async () => {
  handler = financial;
  for (const page of [FinancialReportPage, MonthlyAuthorityPage]) {
    const view = await mount(page as never, ["reports:read"]);
    assert.match(plain(view.root), /Acesso não permitido/);
    assert.deepEqual(calls.filter((call) => call.startsWith("/reports/")), []);
    await view.close();
  }
});

test("o menu esconde os dois relatórios sem a permissão de valores e os mostra com ela", () => {
  const without = computeHiddenNavPaths([], [], ["reports:read"]);
  assert.ok(without.has("/relatorios/financeiro") && without.has("/relatorios/autoridade-mensal"));
  const withMoney = computeHiddenNavPaths([], [], MONEY);
  assert.ok(!withMoney.has("/relatorios/financeiro") && !withMoney.has("/relatorios/autoridade-mensal"));
});

test("contas: os blocos mostram o total do servidor, filtram a vista e a linha abre o detalhe", async () => {
  handler = financial;
  const view = await mount(FinancialReportPage as never, MONEY);
  assert.match(plain(view.root), /R\$ 98\.765,43/);
  assert.match(plain(view.root), /R\$ 777,77/);
  assert.match(plain(view.root), /R\$ 98\.765,43/);
  assert.match(plain(view.root), /R\$ 777,77/);
  assert.match(plain(view.root), /R\$ 98\.765,43/);
  assert.match(plain(view.root), /R\$ 777,77/);
  assert.match(plain(view.root), /R\$ 98\.765,43/);
  assert.match(plain(view.root), /R\$ 777,77/);
  assert.match(plain(view.root), /R\$ 98\.765,43/);
  assert.match(plain(view.root), /R\$ 777,77/);
  assert.match(plain(view.root), /4 títulos do acervo em revisão ficam fora/);
  assert.equal(button(view.root, "Exportar"), undefined, "sem reports:export não há arquivo");
  await press(card(view.root, "Contas a pagar"), "bloco a pagar");
  assert.equal(view.address().get("vista"), "pagar");
  assert.ok(calls.some((call) => call.startsWith("/reports/financial-titles") && queryOf(call).view === "payable_open" && queryOf(call).limit === "50"));
  assert.equal(rows(view.root).length, 1);
  assert.equal(elements(rows(view.root)[0], (el) => el.localName === "button").length, 0, "sem botão na linha");
  await act(async () => (propsOf(rows(view.root)[0]).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {} })); await idle();
  assert.equal(elements(view.root, (el) => el.getAttribute("data-financial-detail-expanded") !== null).length, 1);
  await view.close();
});

test("contas: cada total usa a moeda da própria visão; moedas diferentes nunca se somam", async () => {
  const one = (currency: string, amount: string) => ({ items: [title(currency, { currency, amount })], total: 1, totalAmount: amount, totalPaidAmount: amount, currency, totalsByCurrency: [totals(currency, amount)] });
test("contas: cada total usa a moeda da própria visão; moedas diferentes nunca se somam", async () => {
  const one = (currency: string, amount: string) => ({ items: [title(currency, { currency, amount })], total: 1, totalAmount: amount, totalPaidAmount: amount, currency, totalsByCurrency: [totals(currency, amount)] });
test("contas: cada total usa a moeda da própria visão; moedas diferentes nunca se somam", async () => {
  const one = (currency: string, amount: string) => ({ items: [title(currency, { currency, amount })], total: 1, totalAmount: amount, totalPaidAmount: amount, currency, totalsByCurrency: [totals(currency, amount)] });
test("contas: cada total usa a moeda da própria visão; moedas diferentes nunca se somam", async () => {
  const one = (currency: string, amount: string) => ({ items: [title(currency, { currency, amount })], total: 1, totalAmount: amount, totalPaidAmount: amount, currency, totalsByCurrency: [totals(currency, amount)] });
test("contas: cada total usa a moeda da própria visão; moedas diferentes nunca se somam", async () => {
  const one = (currency: string, amount: string) => ({ items: [title(currency, { currency, amount })], total: 1, totalAmount: amount, totalPaidAmount: amount, currency, totalsByCurrency: [totals(currency, amount)] });
  handler = (path, query) => {
    if (path !== "/reports/financial-titles") return financial(path, query);
    const asked = query.get("view");
    const body = asked === "receivable_open" ? one("BRL", "200.00")
      : asked === "payable_open" ? one("USD", "100.00")
      : asked === "payable_paid" ? { items: [title("a"), title("b", { currency: "USD" })], total: 2, totalAmount: null, totalPaidAmount: null, currency: null, totalsByCurrency: [totals("BRL", "120.00"), totals("USD", "180.00")] }
      : { ...one("BRL", "400.00"), items: [title("c")], total: 7 };
      : asked === "payable_paid" ? { items: [title("a"), title("b", { currency: "USD" })], total: 2, totalAmount: null, totalPaidAmount: null, currency: null, totalsByCurrency: [totals("BRL", "120.00"), totals("USD", "180.00")] }
      : { ...one("BRL", "400.00"), items: [title("c")], total: 7 };
      : asked === "payable_paid" ? { items: [title("a"), title("b", { currency: "USD" })], total: 2, totalAmount: null, totalPaidAmount: null, currency: null, totalsByCurrency: [totals("BRL", "120.00"), totals("USD", "180.00")] }
      : { ...one("BRL", "400.00"), items: [title("c")], total: 7 };
      : asked === "payable_paid" ? { items: [title("a"), title("b", { currency: "USD" })], total: 2, totalAmount: null, totalPaidAmount: null, currency: null, totalsByCurrency: [totals("BRL", "120.00"), totals("USD", "180.00")] }
      : { ...one("BRL", "400.00"), items: [title("c")], total: 7 };
      : asked === "payable_paid" ? { items: [title("a"), title("b", { currency: "USD" })], total: 2, totalAmount: null, totalPaidAmount: null, currency: null, totalsByCurrency: [totals("BRL", "120.00"), totals("USD", "180.00")] }
      : { ...one("BRL", "400.00"), items: [title("c")], total: 7 };
    return json({ ...body, pendingReviewCount: 0, limit: Number(query.get("limit")), offset: 0 });
  };
  const view = await mount(FinancialReportPage as never, MONEY);
  const value = (label: string) => plain(card(view.root, label)!);
  const check = () => {
    assert.match(value("Contas a receber"), /R\$ 200,00/);
    assert.match(value("Contas a pagar"), /US\$ 100,00/);
    assert.match(value("Contas recebidas"), /R\$ 400,00/);
    assert.match(value("Contas pagas"), /R\$ 120,00/);
    assert.match(value("Contas pagas"), /US\$ 180,00/);
    assert.doesNotMatch(value("Contas pagas"), /300,00/, "real e dólar não se somam");
    assert.match(value("Contas recebidas"), /R\$ 400,00/);
    assert.match(value("Contas pagas"), /R\$ 120,00/);
    assert.match(value("Contas pagas"), /US\$ 180,00/);
    assert.doesNotMatch(value("Contas pagas"), /300,00/, "real e dólar não se somam");
    assert.match(value("Contas recebidas"), /R\$ 400,00/);
    assert.match(value("Contas pagas"), /R\$ 120,00/);
    assert.match(value("Contas pagas"), /US\$ 180,00/);
    assert.doesNotMatch(value("Contas pagas"), /300,00/, "real e dólar não se somam");
    assert.match(value("Contas recebidas"), /R\$ 400,00/);
    assert.match(value("Contas pagas"), /R\$ 120,00/);
    assert.match(value("Contas pagas"), /US\$ 180,00/);
    assert.doesNotMatch(value("Contas pagas"), /300,00/, "real e dólar não se somam");
    assert.match(value("Contas recebidas"), /R\$ 400,00/);
    assert.match(value("Contas pagas"), /R\$ 120,00/);
    assert.match(value("Contas pagas"), /US\$ 180,00/);
    assert.doesNotMatch(value("Contas pagas"), /300,00/, "real e dólar não se somam");
  };
  const footer = () => plain(elements(view.root, (el) => el.getAttribute("data-totais") !== null)[0]);
  check();
  await press(card(view.root, "Contas a pagar"), "bloco a pagar");
  check();
  assert.match(footer(), /US\$ 100,00/);
  await press(card(view.root, "Contas pagas"), "bloco pagas");
  check();
  assert.match(footer(), /R\$ 120,00/);
  assert.match(footer(), /US\$ 180,00/);
  assert.doesNotMatch(footer(), /300,00/);
  await view.close();
});

test("contas: falha é erro, nunca lista vazia; recusa é acesso não permitido", async () => {
  handler = () => json(null, 500);
  let view = await mount(FinancialReportPage as never, MONEY);
  assert.match(plain(view.root), /Não foi possível carregar as contas/);
  assert.doesNotMatch(plain(view.root), /Nenhum título/);
  assert.ok(!plain(view.root).includes("technical message"));
  await view.close();
  handler = () => json(null, 403);
  view = await mount(FinancialReportPage as never, MONEY);
  assert.match(plain(view.root), /Acesso não permitido/);
  await view.close();
});

const monthlyBody = () => ({ items: [{ plate: "TST7B81", make: "Ford", model: "Ka", entryDate: "01/12/2026", vehicleStatus: "ACTIVE_CUSTODY", receivedAmount: "10,00", ownerName: null }, { plate: "TST7B82", vehicleStatus: "Em Pátio" }, { plate: "TST7B83", vehicleStatus: "ESTADO_NOVO" }], total: 9, limit: 50, offset: 0, totals: { collected: 12, released: 7, inYard: 5, receivedAmount: "4.321,09" }, coverage: { custodyPartial: true, receiptsPartial: false, pendingPairGroups: ["L3"] } });
const monthly = (path: string) => path === "/reports/monthly-authority-information" ? json(monthlyBody()) : json({ branches: [], yards: [], authorities: [], vehicleTypes: [], origins: [] });

test("prestação mensal: quatro totais do servidor, bloco filtra, aviso de cobertura e exportar só com a permissão", async () => {
  handler = monthly;
  let view = await mount(MonthlyAuthorityPage as never, MONEY);
  const shown = plain(view.root);
  for (const value of ["12", "7", "5", "4.321,09"]) assert.ok(shown.includes(value), value);
  assert.doesNotMatch(shown, /R\$|em reais/, "a prestação mensal não informa a moeda: nenhum símbolo");
  assert.match(shown, /sem posição completa/);
  assert.match(shown, /Deslocamento/);
  assert.equal(button(view.root, "Baixar planilha"), undefined);
  for (const label of ["Custódia ativa", "Em Pátio", "Situação não informada"]) assert.ok(shown.includes(label), label);
  assert.ok(!shown.includes("ACTIVE_CUSTODY") && !shown.includes("ESTADO_NOVO"), "sem termo técnico");
  await press(card(view.root, "Liberados"), "bloco liberados");
  assert.equal(view.address().get("modo"), "saida");
  assert.ok(calls.some((call) => queryOf(call).dateMode === "exit"));
  await view.close();
  view = await mount(MonthlyAuthorityPage as never, [...MONEY, "reports:export"]);
  assert.ok(button(view.root, "Baixar planilha"));
  await view.close();
});

test("diárias do mês: pede a competência, mostra os totais do servidor e a linha com as diárias", async () => {
  handler = (path, query) => path === "/reports/billing"
    ? json({ view: query.get("view"), groupBy: "vehicle", currency: "BRL", items: [{ groupKey: "p-1", processId: "p-1", lines: [], processCount: 1, plate: "TST7B81", brand: "Ford", model: "Ka", yardName: "Pátio Norte", amount: "90.00", days: 3 }], total: 1, limit: 50, offset: 0, totals: { total: "1234.56", average: "1234.56", count: 1, processCount: 1, adjustedProcessCount: 0, yardCount: 1, days: 17 }, series12Months: [], pendingReviewCount: 0, notice: null })
    : json({ branches: [], yards: [], authorities: [] });
  const view = await mount(BillingDailiesPage as never, ["reports:read", "reports:money:read"], "/tela?visao=diarias&mes=2026-11");
  assert.ok(calls.some((call) => queryOf(call).view === "monthly_dailies" && queryOf(call).competence === "2026-11"), calls.join(" "));
  assert.match(plain(view.root), /R\$ 1\.234,56/);
  assert.match(plain(view.root), /17/);
  assert.equal(rows(view.root).length, 1);
  await view.close();
});

test("M13 padrão: cartões usam a linha da biblioteca e não há atualizar manual", async () => {
  handler = financial;
  const view = await mount(FinancialReportPage as never, MONEY);
  try {
    assert.equal(elements(view.root, (el) => (el.getAttribute("class") ?? "").split(/\s+/).includes("pat-kpi-row--4")).length, 1);
    assert.equal(button(view.root, "Atualizar"), undefined);
    assert.equal(cards(view.root).length, 4);
  } finally { await view.close(); }
});

test("M13 padrão: atualização automática conserva a lista com aviso quando a rede falha", async () => {
  let failed = false;
  handler = (path, query) => failed ? json(null, 500) : financial(path, query);
  const view = await mount(FinancialReportPage as never, MONEY);
  try {
    assert.equal(rows(view.root).length, 1);
    const before = calls.filter((call) => call.startsWith("/reports/financial-titles")).length;
    failed = true;
    await act(async () => { for (const interval of dom.intervals) interval.fn?.(); });
    await idle();
    assert.ok(calls.filter((call) => call.startsWith("/reports/financial-titles")).length > before, "a própria tela renova a lista");
    assert.equal(rows(view.root).length, 1, "falha depois da leitura boa conserva a lista");
    assert.equal(elements(view.root, (el) => el.getAttribute("data-state") === "stale").length, 1);
  } finally { await view.close(); }
});
