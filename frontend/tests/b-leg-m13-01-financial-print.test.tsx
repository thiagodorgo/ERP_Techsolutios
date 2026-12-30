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
const { MemoryRouter } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { FinancialReportPage } = await import("../src/modules/financial-reports/FinancialReportPage");
const { buildFinancialSheet, formatFinancialReportMoney } = await import("../src/modules/financial-reports/financial-report.print");
const { formatMoney } = await import("../src/modules/billing-report/BillingReportPage");
const { buildFinancialExportPath, financialFiltersFromSearch } = await import("../src/modules/financial-reports/financial-reports.service");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const idle = async () => { for (let i = 0; i < 12; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0)))); };
const contract = JSON.parse(fs.readFileSync(new URL("../../tests/fixtures/leg-m13-01-financial-legacy-contract.json", import.meta.url), "utf8")) as Record<string, { title: string; columns: string[]; totalField: string }>;

const VIEWS = ["receivable_open", "receivable_paid", "payable_open", "payable_paid"] as const;
const row = { id: "t-1", partyName: "Pessoa Fictícia", document: "NF 7", installment: "2/3", category: null, description: "Descrição fictícia do serviço prestado no pátio", documentType: "Boleto", history: "Guarda", costCenter: null, origin: null, account: null, amount: "1234.50", paidAmount: "1000.00", currency: "BRL", issueDate: "2026-12-01", dueDate: "2026-12-10T00:00:00.000Z", paymentDate: "2026-12-11T00:00:00.000Z" };
const report = { items: [row], total: 1, totalAmount: "9999.99", totalPaidAmount: "8888.88", pendingReviewCount: 3, limit: 200, offset: 0 };
const EXPECTED: Record<string, string> = {
  "Documento": "NF 7", "Parcela": "2/3", "Vencimento": "10/12/2026", "Pagamento": "11/12/2026", "Fornecedor": "Pessoa Fictícia", "Cliente/Parceiro": "Pessoa Fictícia",
  "Descrição da Despesa": row.description, "Descrição": row.description, "Valor": "R$ 1.234,50", "Valor Pago": "R$ 1.000,00", "Tipo Documento": "Boleto", "Histórico": "Guarda",
};
const nbsp = (value: string) => value.replace(/\u00a0/g, " ");

for (const view of VIEWS) {
  test(`${view}: título, colunas, ordem, células e total como no contrato do legado`, () => {
    const sheet = buildFinancialSheet({ view, report, filters: { basis: "due", others: [] }, organizationName: "Organização de Teste", now: new Date("2026-12-29T15:04:05Z"), money: formatMoney, totalCurrency: "BRL" });
    assert.equal(sheet.title, `Relação de ${contract[view]!.title}`);
    assert.deepEqual(sheet.columns.map((column) => column.label), contract[view]!.columns);
    assert.deepEqual(sheet.rows[0]!.cells.map(nbsp), contract[view]!.columns.map((label) => EXPECTED[label]));
    assert.equal(nbsp(sheet.total), contract[view]!.totalField === "amount" ? "R$ 9.999,99" : "R$ 8.888,88");
    assert.equal(sheet.count, 1);
    assert.equal(sheet.issuedAt, "Emitido em 29/12/2026 - 12:04:05");
    const party = view.startsWith("receivable") ? "Cliente" : "Fornecedor";
    assert.deepEqual(sheet.filters.map(([label]) => label), [party, "Forma Pagto.", "Histórico", "Cent.Custo", "Origem", "Caixa", "Período Selecionado"]);
  });
}

test("os filtros escolhidos saem com nome, e o período com a data considerada", () => {
  const sheet = buildFinancialSheet({ view: "payable_open", report, filters: { basis: "issue", from: "2026-12-01", to: "2026-12-31", history: "Aluguel", account: "Caixa do pátio", others: [["Pátio", "Pátio Norte"]] }, organizationName: "", now: new Date(), money: formatMoney, totalCurrency: "BRL" });
  assert.deepEqual(sheet.filters.filter(([label]) => ["Histórico", "Caixa", "Pátio", "Período Selecionado"].includes(label)), [["Histórico", "Aluguel"], ["Caixa", "Caixa do pátio"], ["Pátio", "Pátio Norte"], ["Período Selecionado", "01/12/2026 até 31/12/2026 (data de emissão)"]]);
});

const json = (data: unknown, status = 200) => new Response(JSON.stringify(status < 400 ? { data } : { error: { code: "X", reason: "r", message: "technical message" } }), { status, headers: { "content-type": "application/json" } });
let server = { total: 201, changes: false };
const BOLETO = { id: "00000000-0000-4000-8000-000000000001", name: "Boleto" };
const CUSTOMER_ID = "00000000-0000-4000-8000-0000000000c1";
const SUPPLIER_ID = "00000000-0000-4000-8000-0000000000f1";
let documentTypes: { pages: { id: string; name: string }[][]; failures: number } = { pages: [[BOLETO]], failures: 0 };
let calls: string[] = [];
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://x");
  calls.push(`${url.pathname}${url.search}`);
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
  return json({ items, total: server.total, totalAmount: server.changes && offset > 0 ? "1.00" : "9999.99", totalPaidAmount: "0.00", pendingReviewCount: 0, limit, offset });
}) as typeof fetch;

async function mount(permissions: readonly string[], address = "/tela") {
  dom.storage.clear(); tab.clear(); calls = []; printCalls = 0;
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, id: "user-1", name: "Ana", roles: ["manager" as never], backendRoles: ["manager"], permissions: [...permissions] as never } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-1", tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "manager", permissions, enabledModules: ["finance"], scope: "tenant" }));
  const root = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const app = createRoot(root as unknown as Element);
  await act(async () => app.render(h(MemoryRouter, { initialEntries: [address] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(FinancialReportPage)))))));
  await idle();
  return { root, close: async () => { await act(async () => app.unmount()); dom.doc.body.removeChild(root); } };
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
  assert.equal(button(view.root, "Imprimir"), undefined);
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
    organizationName: "Organização de teste", now: new Date(), money: formatFinancialReportMoney, totalCurrency: null,
  });
  assert.equal(nbsp(sheet.total), "R$ 90.071.992.547.410,91 · US$ 15,02");
});
