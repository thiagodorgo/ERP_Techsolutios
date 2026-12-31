import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { after } from "node:test";

import type { PaymentReceiptFact } from "../../src/modules/reports/payment-receipts.types";
import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-LEG-M13-05c — a tela Recebimentos e distribuição montada de verdade, com o `fetch` como único dublê. O corpo da resposta
// sai do montador REAL do servidor (`buildPaymentReceiptReport`): nome de campo que mude lá quebra aqui. Dados fictícios.
process.env.VITE_USE_MOCKS = "false";
process.env.DATABASE_URL ??= "postgresql://ficticio:ficticio@127.0.0.1:1/ficticio";
const { buildPaymentReceiptReport } = await import("../../src/modules/reports/payment-receipts.report");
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
const { MemoryRouter, useLocation } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { PaymentReceiptsPage } = await import("../src/modules/payment-receipts/PaymentReceiptsPage");
const { buildReceiptsExportPath, buildReceiptsPath, defaultPeriod, filtersFromSearch, periodFits, searchFromFilters } = await import("../src/modules/payment-receipts/payment-receipts.service");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const idle = async () => { for (let i = 0; i < 8; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0)))); };

const PATH = "/relatorios/recebimentos";
const READ = ["reports:read", "reports:money:read"];
const uuid = (tail: number) => `0d130500-0000-4000-8000-${String(tail).padStart(12, "0")}`;
const YARD = uuid(1);
const PARTNER = uuid(2);
const fact = (id: number, extra: Partial<PaymentReceiptFact>): PaymentReceiptFact => ({
  id: uuid(id), paymentId: uuid(50), partKind: "RULE", partStatus: "SENT", holdReason: null, amount: "600.00", creditedAmount: null, confirmedOn: null, refundedAmount: "0.00",
  recipientId: PARTNER, recipientName: "Parceiro Fictício", recipientKind: "YARD", issuedOn: "2026-12-03", paidOn: "2026-12-04", vehiclePlate: "TST1A23", removalDocumentNumber: "DRV-1",
  branchId: null, branchName: null, yardId: YARD, yardName: "Pátio Norte", paymentMethod: "pix", currency: "BRL", grossAmount: "1000.00", gatewayFee: "10.00", invoiceTax: "20.00", municipalTax: "5.00", ...extra,
});
const FACTS = [
  fact(10, { creditedAmount: "600.00", confirmedOn: "2026-12-05" }),
  fact(11, { partKind: "RESIDUAL", partStatus: "CALCULATED", amount: "300.00", recipientId: uuid(3), recipientName: "Organização", recipientKind: "ORGANIZATION" }),
  fact(12, { partKind: "HOLD", partStatus: "DUE", holdReason: "NO_RULE", amount: "70.00", recipientId: null, recipientName: null, recipientKind: null, paymentId: uuid(51), paymentMethod: "boleto" }),
  fact(13, { amount: "11.00", paymentId: uuid(52), paymentMethod: null }),
];

type Answer = Response | "offline";
type Handler = (query: URLSearchParams) => Answer | Promise<Answer>;
const json = (data: unknown, status = 200) => new Response(JSON.stringify(status < 400 ? { data } : data), { status, headers: { "content-type": "application/json" } });
const refusal = (status: number, reason: string) => json({ error: { code: "X", reason, message: "technical message" } }, status);
/** O total distribuído NÃO é a soma das linhas, de propósito: se a tela somasse, sairia R$ 990,00 no lugar de R$ 987.654,32. */
const reportOf = (facts: readonly PaymentReceiptFact[], held = 0): Handler => (query) => {
  const chosen = facts.filter((item) => (!query.get("method") || (query.get("method") === "unknown" ? item.paymentMethod === null : item.paymentMethod === query.get("method"))) && (!query.get("recipient_id") || item.recipientId === query.get("recipient_id")));
  const { items, totals, heldPayments } = buildPaymentReceiptReport({ facts: chosen, held: held ? [{ currency: "BRL", count: held, amount: "430.00" }] : [] }, { status: (query.get("status") ?? undefined) as never, readPersonal: true });
  const [limit, offset] = [Number(query.get("limit")), Number(query.get("offset"))];
  return json({ items: items.slice(offset, offset + limit), total: items.length, limit, offset, period: {}, totals: { ...totals, amount: items.length ? "987654.32" : "0.00" }, heldPayments });
};
let receipts: Handler = reportOf(FACTS);
let calls: string[] = [];
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://x");
  calls.push(`${url.pathname}${url.search}`);
  const answer = url.pathname === "/reports/scopes" ? json({ branches: [], yards: [{ id: YARD, label: "Pátio Norte", kind: "PATIO" }] })
    : url.pathname === "/reports/payment-receipts" ? await receipts(url.searchParams)
      : url.pathname === "/reports/payment-receipts/export" ? new Response("arquivo", { status: 200, headers: { "content-type": "text/csv; charset=utf-8" } }) : json(null);
  if (answer === "offline") throw new TypeError("Failed to fetch");
  return answer;
}) as typeof fetch;

async function mount({ permissions = [...READ, "reports:export"], url = PATH }: { readonly permissions?: readonly string[]; readonly url?: string } = {}) {
  dom.storage.clear(); tab.clear(); calls = [];
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, id: "user-1", roles: ["manager" as never], permissions: [...permissions] as never } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-1", tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "manager", permissions, enabledModules: ["finance"], scope: "tenant" }));
  const root = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const app = createRoot(root as unknown as Element);
  let address = "";
  const Address = () => { address = useLocation().search; return null; };
  await act(async () => app.render(h(MemoryRouter, { initialEntries: [url] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(PaymentReceiptsPage), h(Address)))))));
  await idle();
  return { root, address: () => new URLSearchParams(address), close: async () => { await act(async () => app.unmount()); dom.doc.body.removeChild(root); } };
}
const plain = (el: MiniDomNode) => text(el).replace(/\u00a0/g, " ");
const all = (root: MiniDomNode, tag: string, match: (el: MiniDomElement) => boolean = () => true) => elements(root, (el) => el.localName === tag && match(el));
const button = (root: MiniDomNode, label: RegExp) => all(root, "button", (el) => label.test((el.getAttribute("aria-label") ?? plain(el)).trim()))[0];
const lines = (root: MiniDomNode) => all(root, "tr", (el) => propsOf(el).onKeyDown !== undefined);
const details = (root: MiniDomNode) => elements(root, (el) => el.getAttribute("data-receipt-detail") !== null);
const card = (root: MiniDomNode, label: string) => all(root, "button", (el) => /\bpat-kpi\b/.test(el.getAttribute("class") ?? "") && (el.getAttribute("aria-label") ?? "").startsWith(`${label}:`))[0];
async function press(el: MiniDomElement | undefined, what: string) { assert.ok(el, `não achei: ${what}`); await act(async () => (propsOf(el).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {} })); await idle(); }
const listCalls = () => calls.filter((call) => call.startsWith("/reports/payment-receipts?"));

test("a tela mostra os números do servidor, sem somar na tela e sem termo técnico", async () => {
  receipts = reportOf([...FACTS, fact(14, { partKind: "PLATFORM_MARGIN", partStatus: "CALCULATED", amount: "9.00", recipientId: null, recipientName: "Plataforma", recipientKind: "PLATFORM" })], 2);
  const page = await mount();
  const content = plain(page.root);
  assert.equal(listCalls().length, 1, "sem filtro, uma consulta só traz lista, indicadores e gráficos");
  assert.match(plain(card(page.root, "Total das partes")!), /R\$ 987\.654,32/);
  assert.match(plain(card(page.root, "Recebido")!), /R\$ 600,00/);
  assert.match(plain(card(page.root, "A repassar")!), /R\$ 300,00/);
  assert.match(plain(card(page.root, "Retido")!), /R\$ 70,00/);
  assert.doesNotMatch(content, /990,00/, "soma feita na tela");
  assert.match(content, /R\$ 430,00 em 2 pagamentos recebidos ainda não foram distribuídos/);
  assert.match(button(page.root, /^Sem forma identificada:/)!.getAttribute("aria-label")!.replace(/\u00a0/g, " "), /R\$ 11,00 em 1 parte/);
  assert.equal(all(page.root, "button", (el) => /Sem forma identificada/.test(plain(el))).length, 1, "a barra filtra a forma não identificada no servidor");
  assert.doesNotMatch(content, /TO_PAY|RECEIVED|RETAINED|NO_RULE|credit_card|tenant|[0-9a-f]{8}-[0-9a-f]{4}/i);
  assert.equal(lines(page.root).length, 5);
  assert.match(plain(lines(page.root)[4]), /R\$ 9,00—Margem/, "margem não tem confirmação própria: não aparece como zero recebido");
  assert.equal(all(page.root, "input", (el) => /search|text/.test(el.getAttribute("type") ?? "")).length, 0, "busca só na barra lateral");
  await page.close();
});

test("indicador filtra a lista, fica marcado e sai pelo segundo clique; os outros continuam com o próprio número", async () => {
  receipts = reportOf(FACTS);
  const page = await mount();
  await press(card(page.root, "Retido"), "cartão Retido");
  assert.equal(page.address().get("situacao"), "retido");
  assert.equal(card(page.root, "Retido")!.getAttribute("aria-pressed"), "true");
  assert.equal(lines(page.root).length, 1);
  assert.match(plain(card(page.root, "Recebido")!), /R\$ 600,00/, "o cartão ao lado não vira zero por causa do filtro");
  assert.match(plain(page.root), /Situação: Retido/, "o filtro aparece acima da lista");
  await press(card(page.root, "Retido"), "cartão Retido de novo");
  assert.equal(page.address().get("situacao"), null);
  assert.equal(lines(page.root).length, 4);
  await page.close();
});

test("os dois gráficos filtram, juntos, e a consulta leva os dois filtros", async () => {
  receipts = reportOf(FACTS);
  const page = await mount();
  await press(button(page.root, /^PIX: R\$/), "barra PIX");
  await press(button(page.root, /^A repassar: R\$/), "barra A repassar");
  assert.deepEqual([page.address().get("forma"), page.address().get("situacao")], ["pix", "a-repassar"]);
  assert.ok(listCalls().some((call) => /status=TO_PAY/.test(call) && /method=pix/.test(call)));
  assert.equal(lines(page.root).length, 1);
  assert.ok(button(page.root, /^Boleto: R\$/) === undefined, "nenhum boleto a repassar: a barra respeita o filtro de situação");
  assert.ok(button(page.root, /^Recebido: R\$/), "o gráfico de situação continua oferecendo as outras");
  await page.close();
});

test("a linha abre um detalhe por vez, com o motivo da retenção, e filtra pelo destinatário", async () => {
  receipts = reportOf(FACTS);
  const page = await mount();
  await press(lines(page.root)[2], "linha retida");
  assert.match(plain(details(page.root)[0]), /Pátio sem regra de repasse/);
  assert.equal(button(page.root, /^Ver só este destinatário$/), undefined, "sem destinatário não há por quem filtrar");
  await press(lines(page.root)[0], "primeira linha");
  assert.equal(details(page.root).length, 1);
  assert.match(plain(details(page.root)[0]), /Confirmado em05\/12\/2026/);
  await press(button(page.root, /^Ver só este destinatário$/), "destinatário");
  assert.equal(page.address().get("destinatario"), PARTNER);
  assert.match(plain(page.root), /Destinatário: Parceiro Fictício/);
  assert.equal(details(page.root).length, 0);
  await page.close();
});

test("vazio, erro com nova tentativa e queda com dados na tela", async () => {
  receipts = reportOf([]);
  let page = await mount();
  assert.match(plain(page.root), /Nenhum recebimento com estes filtros/);
  assert.doesNotMatch(plain(page.root), /0,00/, "recorte vazio não mostra valor sem moeda");
  await page.close();

  receipts = () => refusal(409, "mixed_currency");
  page = await mount();
  assert.match(plain(page.root), /mais de uma moeda/);
  assert.doesNotMatch(plain(page.root), /technical message/);
  assert.doesNotMatch(plain(page.root), /R\$ 0,00/, "falha não vira zero");
  receipts = reportOf(FACTS);
  await press(button(page.root, /^Tentar novamente$/), "tentar novamente");
  assert.equal(lines(page.root).length, 4);
  receipts = () => "offline";
  await press(button(page.root, /^Atualizar$/), "atualizar");
  assert.equal(lines(page.root).length, 4, "queda mantém a lista");
  assert.match(plain(page.root), /Dados desatualizados/);
  await page.close();
});

test("sem leitura de valores nada é pedido ao servidor; recusa do servidor apaga os valores", async () => {
  receipts = reportOf(FACTS);
  for (const missing of READ) {
    const page = await mount({ permissions: READ.filter((item) => item !== missing) });
    assert.match(plain(page.root), /Acesso não permitido/, missing);
    assert.doesNotMatch(plain(page.root), /R\$/);
    assert.deepEqual(listCalls(), []);
    await page.close();
  }
  receipts = () => refusal(403, "permission_denied");
  const page = await mount();
  assert.match(plain(page.root), /Acesso não permitido/);
  assert.doesNotMatch(plain(page.root), /R\$/);
  await page.close();
  const app = await readFile(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.match(app, /path="\/relatorios\/recebimentos"\s+element=\{\s*<GovernedMenuRouteGuard path="\/relatorios\/recebimentos">\s*<PermissionGuard permissions=\{\["reports:read"\]\}>\s*<PermissionGuard permissions=\{\["reports:money:read"\]\}>\s*<PaymentReceiptsPage \/>/);
});

test("a exportação leva os mesmos filtros da lista e só aparece para quem pode exportar", async () => {
  receipts = reportOf(FACTS);
  let page = await mount({ permissions: READ });
  assert.equal(button(page.root, /^Exportar/), undefined);
  await page.close();
  page = await mount({ url: `${PATH}?situacao=recebido&patio=${YARD}` });
  await press(button(page.root, /^Exportar/), "Exportar");
  await press(button(page.root, /^Planilha em CSV/), "CSV");
  const sent = calls.find((call) => call.startsWith("/reports/payment-receipts/export?"))!;
  assert.ok(sent);
  const asked = (call: string) => { const query = new URL(call, "http://x").searchParams; for (const name of ["limit", "offset", "format"]) query.delete(name); return query.toString(); };
  assert.equal(asked(sent), asked(listCalls()[0]));
  assert.match(sent, /format=csv/);
  await page.close();
});

test("o endereço guarda os filtros e recusa o que o servidor recusaria", () => {
  const today = "2026-12-30";
  const from = (search: string) => filtersFromSearch(new URLSearchParams(search), today);
  const full = from(`de=2026-11-01&ate=2026-11-30&situacao=margem&forma=debito&patio=${YARD}&destinatario=${PARTNER}&pagina=3`);
  assert.deepEqual(filtersFromSearch(searchFromFilters(full, today), today), full);
  assert.match(buildReceiptsPath(full), /from=2026-11-01&to=2026-11-30&status=PLATFORM_MARGIN&method=debit_card.*limit=50&offset=100/);
  assert.doesNotMatch(buildReceiptsExportPath(full, "xlsx"), /limit|offset/);
  const standard = { ...defaultPeriod(today), limit: 50, offset: 0 };
  for (const bad of ["situacao=x&forma=toString", "patio=1", "de=2024-01-01&ate=2026-01-01", "de=2026-02-30&ate=2026-03-01", "pagina=0"]) assert.deepEqual(JSON.parse(JSON.stringify(from(bad))), standard, bad);
  assert.deepEqual([periodFits("2026-01-01", "2027-01-01"), periodFits("2026-01-01", "2027-01-02")], [true, false], "366 dias, contando as duas pontas");
});


test("T-RC-WEB-PLACA endereço, lista e exportação preservam a busca e a forma desconhecida", () => {
  const filters = filtersFromSearch(new URLSearchParams("q=abc-1d23&forma=sem-forma&pagina=2"), "2026-12-30");
  assert.equal(filters.search, "ABC1D23");
  assert.equal(filters.method, "unknown");
  assert.equal(searchFromFilters(filters, "2026-12-30").get("q"), "ABC1D23");
  for (const path of [buildReceiptsPath(filters), buildReceiptsExportPath(filters, "csv"), buildReceiptsExportPath(filters, "xlsx")]) {
    const query = new URL(path, "http://example.invalid").searchParams;
    assert.equal(query.get("search"), "ABC1D23");
    assert.equal(query.get("method"), "unknown");
  }
});

test("T-RC-WEB-SEM-FORMA barra não identificada consulta e exporta a mesma seleção", async () => {
  receipts = reportOf(FACTS);
  const page = await mount();
  try {
    await press(button(page.root, /^Sem forma identificada: R\$/), "barra sem forma");
    assert.equal(page.address().get("forma"), "sem-forma");
    assert.equal(lines(page.root).length, 1);
    assert.ok(listCalls().some((call) => call.includes("method=unknown")));
    assert.match(plain(page.root), /Forma: Sem forma identificada/);
  } finally { await page.close(); }
});


test("T-RC-WEB-PALETTE busca lateral consulta o servidor e abre a lista com placa removível", async () => {
  const { findPaletteItems } = await import("../src/components/command-palette/sources");
  receipts = reportOf(FACTS);
  const page = await mount();
  try {
    const found = await findPaletteItems("TST-1");
    assert.equal(found.length, 1);
    assert.match(found[0].label, /Recebimentos · TST1 · 4 partes/);
    assert.ok(listCalls().some((call) => call.includes("search=TST1")));
    await act(async () => found[0].open());
    await idle();
    assert.equal(page.address().get("q"), "TST1");
    assert.match(plain(page.root), /Placa: TST1/);
  } finally { await page.close(); }
});

test("T-BAL-WEB-01 balcão e on-line exibem origem e forma sem alterar valores do servidor", async () => {
  receipts = reportOf([
    fact(91, { origin: "counter", partKind: "COUNTER", partStatus: "SETTLED", amount: "0.10", creditedAmount: "0.10", paymentId: uuid(91), paymentMethod: "cash", recipientId: null, recipientName: null, recipientKind: null }),
    fact(92, { amount: "0.20", creditedAmount: "0.20" }),
  ]);
  const page = await mount();
  try {
    assert.equal(lines(page.root).length, 2);
    assert.match(plain(lines(page.root)[0]), /Balcão/);
    assert.match(plain(lines(page.root)[1]), /On-line/);
    await press(lines(page.root)[0], "recebimento de balcão");
    const detail = plain(details(page.root)[0]);
    assert.match(detail, /Balcão/);
    assert.match(detail, /Dinheiro/);
    assert.match(detail, /0,10/);
    assert.match(plain(card(page.root, "Total das partes")!), /987\.654,32/, "a tela conserva o total informado pelo servidor");
    await press(button(page.root, /^Dinheiro: R\$/), "barra Dinheiro");
    assert.equal(page.address().get("forma"), "dinheiro");
    assert.ok(listCalls().some((call) => call.includes("method=cash")));
    assert.equal(lines(page.root).length, 1);
  } finally { await page.close(); }
});
