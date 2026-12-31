import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { after } from "node:test";

import { buildBillingReport } from "../../src/modules/reports/billing/billing.report";
import { buildMonthlySeries } from "../../src/modules/reports/billing/billing-monthly";
import { exportBillingCsv } from "../../src/modules/reports/billing/billing.report";
import type { BillingRow } from "../../src/modules/reports/billing/billing.types";
import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-LEG-M13-04 04c — a tela Faturamento montada de verdade, com o `fetch` como único dublê. O corpo da resposta sai do
// montador REAL do servidor (`buildBillingReport`), então nome de campo que mude lá quebra aqui. Dados fictícios.
process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const tab = new Map<string, string>();
(dom.win as unknown as { sessionStorage: unknown }).sessionStorage = { getItem: (key: string) => tab.get(key) ?? null, setItem: (key: string, value: string) => void tab.set(key, value), removeItem: (key: string) => void tab.delete(key) };
(dom.win as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined });
Object.assign(dom.win, {
  print: () => undefined,
  requestAnimationFrame: (callback: () => void) => setTimeout(callback, 0),
  cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
});
const bodyClasses = new Set<string>();
Object.assign(dom.doc.body, { classList: {
  add: (name: string) => void bodyClasses.add(name),
  remove: (name: string) => void bodyClasses.delete(name),
} });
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
const { buildCommandDestinations } = await import("../src/components/command-palette/logic");
const { MVP_NAV_PATHS, buildSidebarNav } = await import("../src/layouts/appSidebarNav");
const { BillingReportPage } = await import("../src/modules/billing-report/BillingReportPage");
const { adaptBillingReport, adaptBillingScopes } = await import("../src/modules/billing-report/billing-report.adapter");
const { buildBillingExportPath, buildBillingPath, businessToday, chartFilters, defaultPeriod, downloadBilling, fetchBillingPrintReport, filtersFromSearch, monthPeriod, searchFromFilters } = await import("../src/modules/billing-report/billing-report.service");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const idle = async () => { for (let i = 0; i < 8; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0)))); };

const PATH = "/relatorios/faturamento";
const READ = ["reports:read", "reports:money:read", "screen:reports.billing"];
const ALL = [...READ, "reports:export"];
const YARD = "0d130400-0000-4000-8000-0000000000aa";
const TODAY = businessToday();
const PERIOD = defaultPeriod(TODAY);

const common = { currency: "BRL", source: "erp" as const, yardId: YARD, yardName: "Pátio Norte", branchId: null, branchName: null };
const car = { ...common, processId: "p-1", plate: "TST7B81", removalDocumentNumber: "DRV-100", ownerName: "Pessoa Fictícia", brand: "Ford", model: "Ka SE", enteredAt: "2026-12-01T01:30:00.000Z", exitedAt: "2026-12-05T18:00:00.000Z", adjusted: true };
const ROWS: BillingRow[] = [
  { ...car, amount: "300.00", description: "Diária", quantity: "3", unitAmount: "100.00", date: "2026-12-05", paymentDate: "2026-12-05", eventKind: "receipt", publicDfeReference: ["1234"] },
  { ...car, amount: "-50.00", description: "Diária", quantity: "3", unitAmount: "100.00", date: "2026-12-08", paymentDate: "2026-12-05", eventKind: "reversal" },
  { ...common, processId: "p-2", plate: "DEM0X33", brand: "Honda", model: null, amount: "200.00", description: "Remoção", quantity: "1", unitAmount: "200.00", date: "2026-12-09", paymentDate: "2026-12-09", eventKind: "receipt", adjusted: false },
  { ...common, processId: "legacy:v-1", source: "historical", plate: "OLD0A11", brand: null, model: "Gol", amount: "80.00", description: "Guarda", quantity: "2", unitAmount: "40.00", date: "2026-12-10", paymentDate: "2026-12-10", selected: false },
];
const MONTHS = Array.from({ length: 12 }, (_, index) => { const date = new Date(`${TODAY.slice(0, 7)}-01T00:00:00Z`); date.setUTCMonth(date.getUTCMonth() - 11 + index); return { competence: date.toISOString().slice(0, 7), total: index === 0 ? "0.00" : `${index}000.00`, currency: index === 0 ? null : "BRL" }; });
type Overrides = { readonly rows?: readonly BillingRow[]; readonly groupBy?: "vehicle" | "item" | "yard" | "branch"; readonly pending?: number };
/** Os totais NÃO são a soma das linhas, de propósito: se a tela somasse, apareceria R$ 530,00 no lugar de R$ 987.654,32. */
function payload({ rows = ROWS, groupBy = "vehicle", pending = 0 }: Overrides = {}) {
  const report = buildBillingReport(rows, { limit: 50, offset: 0 }, { groupBy, pendingReviewCount: pending, printIdentity: "full" });
  return { ...report, view: "vehicles", appliedFilters: {}, series12Months: MONTHS, totals: { ...report.totals, total: rows.length ? "987654.32" : "0.00", average: rows.length ? "4321.09" : "0.00", processCount: rows.length ? 228 : 0, adjustedProcessCount: rows.length ? 17 : 0, yardCount: rows.length ? 9 : 0 } };
}

type Answer = Response | "offline";
type Handler = (query: URLSearchParams, path: string) => Answer | Promise<Answer>;
const json = (data: unknown, status = 200) => new Response(JSON.stringify(status < 400 ? { data } : data), { status, headers: { "content-type": "application/json" } });
const refusal = (status: number, reason: string) => json({ error: { code: "X", reason, message: "technical message" } }, status);
const byGroup: Handler = (query) => json(payload({ groupBy: query.get("group_by") as "vehicle" }));
let billing: Handler = byGroup;
let calls: string[] = [];
const file = () => new Response("arquivo", { status: 200, headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": "attachment; filename=\"faturamento.csv\"" } });
let exporter: Handler = file;
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://x");
  calls.push(`${url.pathname}${url.search}`);
  const answer = url.pathname === "/reports/scopes" ? json({ organizationWide: true, branches: [{ id: "0d130400-0000-4000-8000-0000000000bb", label: "Filial Sul", kind: "FILIAL" }], yards: [{ id: YARD, label: "Pátio Norte", kind: "PATIO" }], authorities: [] })
    : url.pathname === "/reports/billing" ? await billing(url.searchParams, url.pathname)
      : url.pathname.startsWith("/reports/billing/export") ? await exporter(url.searchParams, url.pathname) : json(null);
  if (answer === "offline") throw new TypeError("Failed to fetch");
  return answer;
}) as typeof fetch;

async function mount({
  permissions = ALL,
  url = PATH,
  enabledModules = ["finance"],
  menuPresent = true,
}: {
  readonly permissions?: readonly string[];
  readonly url?: string;
  readonly enabledModules?: readonly string[];
  readonly menuPresent?: boolean;
} = {}) {
  dom.storage.clear(); tab.clear(); calls = [];
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, id: "user-1", name: "Ana", roles: ["manager" as never], backendRoles: ["manager"], permissions: [...permissions] as never } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-1", tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "manager", permissions, enabledModules: ["finance"], scope: "tenant" }));
  const root = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const app = createRoot(root as unknown as Element);
  let address = "";
  const Address = () => { address = useLocation().search; return null; };
  const reportSession = {
    backendRoles: ["manager"],
    permissions,
    menu: { items: menuPresent ? [{ path: PATH }] : [], governedPaths: [PATH], enabledModules },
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
async function key(el: MiniDomElement | undefined, name: string) { assert.ok(el, "linha"); await act(async () => (propsOf(el).onKeyDown as (event: unknown) => void)({ key: name, preventDefault() {} })); await idle(); }
const queryOf = (call: string) => Object.fromEntries(new URL(call, "http://x").searchParams);
const billingCalls = () => calls.filter((call) => call.startsWith("/reports/billing?"));

test("T-04c-07 menu, rota e busca de telas exigem as três chaves", async () => {
  const session = (permissions: readonly string[], backendRoles = ["manager"], enabledModules = ["finance"]) => ({
    permissions, backendRoles, menu: { items: [{ path: PATH, status: "implemented" }], governedPaths: [PATH], enabledModules },
  });
  const shows = (reportSession: ReturnType<typeof session>) =>
    buildSidebarNav(["Gestor Operacional"], new Set(), null, [], reportSession)
      .some((group) => group.items.some((item) => item.path === PATH));
  assert.equal(MVP_NAV_PATHS.has(PATH), true);
  for (const role of ["tenant_admin", "manager", "finance", "auditor"]) assert.equal(shows(session(READ, [role])), true, role);
  for (const missing of READ) assert.equal(shows(session(READ.filter((item) => item !== missing))), false, `menu sem ${missing}`);
  assert.equal(shows(session(READ, ["manager"], [])), false, "módulo desligado no servidor esconde o item");
  const app = await readFile(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.match(app, /path="\/relatorios\/faturamento"\s+element=\{<BillingReportPage \/>\}/);
  const found = (permissions: readonly string[]) => buildCommandDestinations(["Gestor Operacional"], (item) => permissions.includes(item), session(permissions)).some((item) => item.path === PATH);
  assert.equal(found(READ), true);
  for (const missing of READ) assert.equal(found(READ.filter((item) => item !== missing)), false, `Ctrl+K oferece a tela sem ${missing}`);
});

test("rota direta de Faturamento recusa módulo desligado, item ausente e falta de cada chave", async () => {
  for (const denied of [
    { enabledModules: ["patios"] },
    { menuPresent: false },
    ...READ.map((missing) => ({ permissions: ALL.filter((permission) => permission !== missing) })),
  ]) {
    const view = await mount(denied);
    try {
      assert.match(stateText(view.root, "forbidden"), /Acesso não permitido/);
      assert.deepEqual(billingCalls(), []);
    } finally {
      await view.close();
    }
  }
});

test("G1 com o filtro de ajuste, cartão, lista e arquivo dizem o mesmo valor, o do servidor", async () => {
  const rows: BillingRow[] = [
    { ...car, amount: "100.00", description: "Diária", quantity: "1", unitAmount: "100.00", date: "2026-12-05", eventKind: "receipt" },
    { ...common, processId: "p-2", plate: "DEM0X33", brand: "Honda", model: null, amount: "900.00", description: "Remoção", quantity: "1", unitAmount: "900.00", date: "2026-12-09", eventKind: "receipt", adjusted: false },
  ];
  const report = (query: URLSearchParams) => {
    const wanted = query.get("with_adjustment");
    const kept = rows.filter((row) => wanted === null || String(row.adjusted) === wanted);
    const facts = kept.map((row) => ({ competence: TODAY.slice(0, 7), amount: row.amount, currency: row.currency }));
    return { ...buildBillingReport(kept, { limit: 50, offset: 0 }, { groupBy: (query.get("group_by") ?? "vehicle") as "vehicle" }), series12Months: buildMonthlySeries(query.get("to")!.slice(0, 7), facts) };
  };
  billing = (query) => json(report(query));
  for (const [choice, value, count, average, adjusted] of [["sim", "100,00", "1", "100,00", "1"], ["nao", "900,00", "1", "900,00", "0"], [null, "1.000,00", "2", "500,00", "1"]] as const) {
    for (const period of ["", `de=${MONTHS[9]!.competence}-01&ate=${MONTHS[9]!.competence}-28`]) {
      const page = await mount({ url: `${PATH}?${[choice ? `ajuste=${choice}` : "", period].filter(Boolean).join("&")}` });
      const card = (label: RegExp) => plain(button(page.root, label)!);
      const at = `ajuste=${choice} ${period}`;
      assert.ok(card(/^Faturado:/).includes(`R$ ${value}`), `cartão Faturado, ${at}: ${card(/^Faturado:/)}`);
      assert.ok(card(/^Valor médio/).includes(`R$ ${average}`), `valor médio, ${at}`);
      assert.match(card(/^Veículos:/), new RegExp(`^${count}Veículos`), at);
      assert.match(card(/^Com ajuste ou estorno/), new RegExp(`^${adjusted}Com`), at);
      assert.ok(plain(elements(page.root, (el) => el.getAttribute("data-totais") !== null)[0]!).endsWith(`faturado R$ ${value}`), `lista, ${at}`);
      const chart = all(page.root, "button", (el) => /ui-column-bars__column/.test(el.getAttribute("class") ?? "")).map((el) => (el.getAttribute("aria-label") ?? "").replace(/\u00a0/g, " "));
      assert.ok(chart.some((label) => label.includes(`R$ ${value} faturados`)), `gráfico, ${at}: ${chart.at(-1)}`);
      await page.close();
    }
    const sent = new URL(buildBillingExportPath(filtersFromSearch(new URLSearchParams(choice ? `ajuste=${choice}` : ""), TODAY), "csv"), "http://x").searchParams;
    const { limit: _limit, offset: _offset, ...whole } = report(sent);
    assert.match(exportBillingCsv(whole).trim().split("\r\n").at(-1)!, new RegExp(`"BRL","${value.replace(".", "").replace(",", ".")}"$`), `arquivo, ajuste=${choice}`);
  }
});

test("G2 cada mês do gráfico usa a própria moeda; moeda que o servidor não informa nunca vira real", async () => {
  const dollars: BillingRow[] = [{ ...car, currency: "USD", amount: "250.00", description: "Diária", quantity: "1", unitAmount: "250.00", date: "2026-11-10", eventKind: "receipt" }];
  const month = MONTHS[10]!.competence;
  const series = (query: URLSearchParams) => buildMonthlySeries(query.get("to")!.slice(0, 7), [{ competence: month, amount: "250.00", currency: "USD" }]);
  const answer = (query: URLSearchParams) => ({ ...buildBillingReport(query.get("from")!.startsWith(month) ? dollars : [], { limit: 50, offset: 0 }, { groupBy: "vehicle" }), series12Months: series(query) });
  const labels = (root: MiniDomNode) => all(root, "button", (el) => /ui-column-bars__column/.test(el.getAttribute("class") ?? "")).map((el) => `${el.getAttribute("aria-label")} ${plain(el)}`.replace(/\u00a0/g, " "));
  billing = (query) => json(answer(query));
  let page = await mount({ url: `${PATH}?de=${month}-01&ate=${monthPeriod(month, TODAY).to}` });
  assert.match(labels(page.root)[10]!, /US\$ 250,00 faturados/);
  assert.ok(plain(button(page.root, /^Faturado:/)!).includes("US$ 250,00"));
  assert.equal(/R\$/.test(`${labels(page.root).join(" ")} ${plain(page.root)}`), false, "real onde só há dólar");
  await page.close();

  // O mês corrente vazio não tem moeda: o número aparece sem símbolo, e o mês em dólar continua em dólar.
  page = await mount();
  assert.equal(/R\$/.test(`${labels(page.root).join(" ")} ${plain(page.root)}`), false, "período vazio virou real");
  assert.match(labels(page.root)[10]!, /US\$ 250,00 faturados/);
  await page.close();

  // Resposta sem a moeda do mês ou do relatório: número puro, nunca real.
  billing = (query) => { const body = answer(query); return json({ ...body, currency: null, series12Months: body.series12Months.map(({ competence, total }) => ({ competence, total })) }); };
  page = await mount({ url: `${PATH}?de=${month}-01&ate=${monthPeriod(month, TODAY).to}` });
  assert.match(labels(page.root)[10]!, /: 250,00 faturados/);
  assert.equal(/R\$/.test(`${labels(page.root).join(" ")} ${plain(page.root)}`), false, "moeda desconhecida virou real");
  await page.close();
});

test("T-04c-01 estados obrigatórios: carregando, vazio e erro", async () => {
  billing = () => new Promise(() => undefined);
  let page = await mount();
  assert.ok(state(page.root, "loading"), "estado loading");
  assert.equal(/R\$/.test(plain(page.root)), false, "número antes da resposta");
  await page.close();

  billing = () => json(payload({ rows: [] }));
  page = await mount();
  assert.match(stateText(page.root, "empty"), /Nenhum valor faturado com estes filtros/);
  assert.equal(propsOf(button(page.root, /^Exportar/)!).disabled, true, "não exporta conjunto vazio");
  await page.close();

  for (const [answer, copy] of [["offline", /Tente novamente para consultar/], [refusal(409, "mixed_currency"), /mais de uma moeda/], [refusal(409, "billing_allocation_mismatch"), /não bate com os itens/], [json({ items: [] }), /Tente novamente/]] as const) {
    billing = () => (answer === "offline" ? answer : answer.clone());
    page = await mount();
    assert.match(stateText(page.root, "error"), copy);
    assert.equal(/R\$|technical/.test(plain(page.root)), false, "valor ou texto técnico no erro");
    billing = byGroup;
    await press(button(page.root, /Tentar novamente/), "tentar de novo");
    assert.equal(lines(page.root).length, 3);
    await page.close();
  }
});

test("T-04c-01b na recarga: 401 e 403 apagam tudo; queda mantém o que estava, com aviso", async () => {
  for (const status of [401, 403]) {
    billing = byGroup;
    const page = await mount();
    assert.match(plain(page.root), /R\$ 987\.654,32/);
    billing = () => refusal(status, "role_required");
    await press(button(page.root, /Atualizar/), "atualizar");
    assert.match(stateText(page.root, "forbidden"), /Acesso não permitido/, String(status));
    assert.equal(/R\$|TST7B81|Pátio Norte|987/.test(plain(page.root)), false, `sobrou dado depois do ${status}`);
    assert.equal(cards(page.root).length + lines(page.root).length, 0);
    assert.equal(button(page.root, /^Exportar/), undefined);
    await page.close();
  }
  for (const drop of ["offline", refusal(503, "billing_source_incomplete")] as const) {
    billing = byGroup;
    const page = await mount();
    billing = () => (drop === "offline" ? drop : drop.clone());
    await press(button(page.root, /Atualizar/), "atualizar");
    assert.match(stateText(page.root, "stale"), /Dados desatualizados/);
    assert.match(plain(page.root), /R\$ 987\.654,32/);
    assert.equal(lines(page.root).length, 3);
    // Filtro novo que cai não fica com os números do filtro anterior.
    await press(button(page.root, /^Com ajuste ou estorno/), "ajuste");
    assert.ok(state(page.root, "error"), "estado error");
    assert.equal(lines(page.root).length, 0);
    await page.close();
  }
});

test("T-04c-02 cartões e gráfico filtram, o filtro aparece e sai num clique", async () => {
  billing = byGroup;
  const page = await mount();
  assert.equal(billingCalls().length, 1, "no padrão, um pedido só alimenta lista, cartões e gráfico");
  for (const value of ["R$ 987.654,32", "228", "17", "R$ 4.321,09", "em 9 pátios"]) assert.ok(plain(page.root).includes(value), value);
  assert.equal(/R\$ 530,00/.test(plain(page.root)), false, "a tela somou as linhas");
  assert.deepEqual(pressed(page.root), ["Veículos"]);

  await press(button(page.root, /^Com ajuste ou estorno$/), "ajuste");
  assert.equal(page.address().get("ajuste"), "sim");
  assert.deepEqual(billingCalls().slice(1).map((call) => queryOf(call).with_adjustment), ["true"], "um pedido só, já filtrado, alimenta lista, cartões e gráfico");
  assert.deepEqual(pressed(page.root), ["Com ajuste ou estorno"]);
  assert.match(plain(page.root), /Filtro: Só com ajuste ou estorno/);
  await press(button(page.root, /^Limpar filtro$/), "tirar o filtro");
  assert.equal(page.address().toString(), "");

  const month = MONTHS[9]!.competence;
  const column = () => all(page.root, "button", (el) => /ui-column-bars__column/.test(el.getAttribute("class") ?? ""));
  assert.equal(column().length, 12);
  assert.match(column()[9]!.getAttribute("aria-label")!.replace(/\u00a0/g, " "), /R\$ 9\.000,00 faturados/);
  await press(column()[9], "mês");
  assert.deepEqual([page.address().get("de"), page.address().get("ate")], [monthPeriod(month, TODAY).from, monthPeriod(month, TODAY).to]);
  assert.equal(column()[9]!.getAttribute("aria-pressed"), "true", "o gráfico continua nos mesmos 12 meses");
  await press(column()[9], "mês de novo");
  assert.equal(page.address().toString(), "");

  await press(button(page.root, /^Faturado/), "faturado");
  assert.equal(page.address().get("ver"), "item");
  assert.deepEqual(lines(page.root).map((row) => plain(row.childNodes[0] as MiniDomNode)), ["Diária", "Remoção", "Guarda"]);
  await press(button(page.root, /^Valor médio/), "valor médio");
  assert.equal(page.address().get("ver"), "patio");
  await key(lines(page.root)[0], "Enter");
  await press(button(page.root, /Ver os veículos deste pátio/), "só este pátio");
  assert.equal(page.address().toString(), `patio=${YARD}`);
  assert.match(plain(page.root), /Filtro: Pátio: Pátio Norte/);
  await page.close();
});

test("T-04c-03 clique, Enter e Espaço abrem um detalhe por vez; Escape fecha e o foco fica na linha", async () => {
  billing = byGroup;
  const page = await mount({ permissions: [...ALL, "impound:read"] });
  const [first, second, old] = lines(page.root);
  assert.equal(propsOf(first!).tabIndex, 0);
  assert.equal(all(first!, "button").length, 0, "botão na linha");
  await press(first, "linha");
  assert.equal(details(page.root).length, 1);
  assert.equal(first!.getAttribute("aria-expanded"), "true");
  const opened = plain(details(page.root)[0]!);
  // 01/12 01:30 em Greenwich ainda é 30/11 na operação.
  for (const value of ["30/11/2026 a 05/12/2026", "Recebimento", "Estorno", "-R$ 50,00", "R$ 250,00", "1234"]) assert.ok(opened.includes(value), value);
  assert.equal(all(page.root, "a", (el) => el.getAttribute("href") === "/patios/processos/p-1").length, 1);
  await key(second, "Enter");
  assert.deepEqual([details(page.root).length, first!.getAttribute("aria-expanded"), second!.getAttribute("aria-expanded")], [1, "false", "true"]);
  await key(second, "Escape");
  assert.equal(details(page.root).length, 0);
  assert.equal(lines(page.root)[1], second, "a mesma linha segue no lugar, com o foco");
  await key(old, " ");
  assert.match(plain(details(page.root)[0]!), /Sistema antigo, não selecionado/);
  assert.equal(all(page.root, "a", (el) => /processos/.test(el.getAttribute("href") ?? "")).length, 0, "registro do sistema antigo não tem processo para abrir");
  await page.close();
  const plainUser = await mount();
  await press(lines(plainUser.root)[0], "linha");
  assert.equal(all(plainUser.root, "a").length, 0, "sem leitura de processo não há atalho");
  await plainUser.close();
});

test("T-04c-05 a exportação manda exatamente os filtros visíveis, e só quem exporta vê o botão", async () => {
  billing = byGroup; exporter = file;
  const url = `${PATH}?de=2026-10-01&ate=2026-10-31&ver=item&data=saida&situacao=liberados&ajuste=nao&patio=${YARD}`;
  const page = await mount({ url });
  const listed = billingCalls().map(queryOf).find((query) => query.with_adjustment === "false")!;
  await press(button(page.root, /^Exportar · 3 linhas/), "exportar");
  await press(all(page.root, "button", (el) => /CSV/.test(plain(el)))[0], "csv");
  const sent = queryOf(calls.find((call) => call.startsWith("/reports/billing/export?"))!);
  const { limit, offset, ...visible } = listed;
  assert.deepEqual([limit, offset], ["50", "0"]);
  assert.deepEqual(sent, { ...visible, format: "csv" });
  assert.deepEqual(visible, { view: "vehicles", from: "2026-10-01", to: "2026-10-31", group_by: "item", order_by: "exit", situation: "released", with_adjustment: "false", yard_id: YARD });

  exporter = () => refusal(403, "role_required");
  await press(button(page.root, /^Exportar/), "exportar");
  await press(all(page.root, "button", (el) => /XLSX/.test(plain(el)))[0], "xlsx");
  assert.match(plain(page.root), /Seu perfil não pode gerar este arquivo/);
  await page.close();
  const auditor = await mount({ permissions: READ });
  assert.equal(button(auditor.root, /^Exportar/), undefined);
  await auditor.close();
});

test("T-04c-05b arquivo grande é preparado em segundo plano e baixado quando fica pronto", async () => {
  const filters = filtersFromSearch(new URLSearchParams(), TODAY);
  let asked = 0;
  exporter = (_query, path) => (path.endsWith("/export") ? json({ status: "queued", export_job_id: "job-1" }, 202) : ++asked < 3 ? json({ status: "queued", export_job_id: "job-1" }, 202) : file());
  calls = [];
  const waits: number[] = [];
  const done = await downloadBilling(filters, "csv", async (ms) => void waits.push(ms));
  assert.deepEqual([done.fileName, await done.blob.text(), waits.length], ["faturamento.csv", "arquivo", 3]);
  assert.deepEqual(calls, [buildBillingExportPath(filters, "csv"), ...Array.from({ length: 3 }, () => "/reports/billing/exports/job-1")]);
  exporter = () => json({ status: "queued", export_job_id: "job-1" }, 202);
  await assert.rejects(downloadBilling(filters, "csv", async () => undefined), /ainda está sendo preparado/);
});

test("A12 aviso dos registros antigos fora do total, tela estreita e nada técnico", async () => {
  billing = (query) => json(payload({ groupBy: query.get("group_by") as "vehicle", pending: 3 }));
  const page = await mount();
  const notice = elements(page.root, (el) => el.getAttribute("data-pendencias") !== null)[0];
  assert.match(plain(notice!), /ficam fora do total\. 3 registros a conferir/);
  await press(button(page.root, /^Filtrar$/), "filtros");
  assert.match(plain(page.root), /Todos os seus pátiosPátio Norte/, "o filtro de pátio usa o nome que o servidor manda");
  assert.equal(/[a-z]+_[a-z_]+|undefined|NaN|tenant|screen:|reports:|legacy|settled|[0-9a-f]{8}-/.test(plain(page.root)), false, "termo técnico na tela");
  assert.ok(elements(page.root, (el) => el.getAttribute("role") === "tab" && plain(el) === "Diárias do mês").length === 1, "a visão das diárias é uma aba própria");
  await page.close();
});

test("filtros no endereço, gráfico parado e resposta fora do contrato", () => {
  const today = "2026-12-27";
  const filters = filtersFromSearch(new URLSearchParams(`de=2026-01-01&ate=2026-06-30&ver=filial&data=entrada&situacao=no_patio&ajuste=sim&patio=${YARD}&pagina=3`), today);
  assert.deepEqual(filtersFromSearch(searchFromFilters(filters, today), today), filters);
  assert.equal(filters.offset, 100);
  const dirty = filtersFromSearch(new URLSearchParams("de=2026-13-01&ate=2026-06-30&ver=toString&data=x&situacao=__proto__&ajuste=1&patio=abc&pagina=-2"), today);
  assert.deepEqual(dirty, { from: "2026-12-01", to: today, groupBy: "vehicle", orderBy: "payment", situation: undefined, withAdjustment: undefined, yardId: undefined, branchId: undefined, limit: 50, offset: 0 });
  assert.equal(searchFromFilters(dirty, today).toString(), "");
  assert.equal(filtersFromSearch(new URLSearchParams("de=2026-07-01&ate=2026-06-30"), today).from, "2026-12-01", "período invertido");

  const chart = (from: string, to: string) => { const next = chartFilters({ ...dirty, from, to }, today); return [next.from, next.to]; };
  assert.deepEqual(chart("2026-12-01", today), ["2026-12-01", today]);
  assert.deepEqual(chart("2026-02-01", "2026-02-28"), [today, today]);
  assert.deepEqual(chart("2024-02-01", "2024-02-10"), ["2024-02-29", "2024-02-29"]);
  assert.equal(chartFilters({ ...dirty, withAdjustment: true, groupBy: "item" }, today).withAdjustment, true, "o resumo segue o mesmo filtro da lista");
  assert.deepEqual(monthPeriod("2026-12", today), { from: "2026-12-01", to: today });
  assert.equal(businessToday(new Date("2026-12-28T02:59:00Z")), today, "23h59 na operação ainda é o dia 27");
  assert.match(buildBillingPath(dirty), /^\/reports\/billing\?view=vehicles&from=2026-12-01&to=2026-12-27&group_by=vehicle&order_by=payment&limit=50&offset=0$/);

  const good = payload();
  assert.equal(adaptBillingReport({ data: good }).items.length, 3);
  for (const broken of [{ ...good, total: undefined }, { ...good, totals: { ...good.totals, total: 10 } }, { ...good, series12Months: undefined }, { ...good, items: [{ ...good.items[0], amount: undefined }] }, null]) assert.throws(() => adaptBillingReport({ data: broken }), /fora do contrato/);
  assert.deepEqual(adaptBillingScopes({ data: { yards: [{ id: YARD, label: "Pátio Norte" }, { id: "x" }] } }), { yards: [{ id: YARD, name: "Pátio Norte" }], branches: [] });
});

test("T-04c-06: folha por pátio preserva as colunas, o recorte e os totais do servidor", async () => {
  billing = (query) => {
    const groupBy = query.get("group_by") as "yard";
    return json({ ...payload({ groupBy }), limit: Number(query.get("limit")) });
  };
  const page = await mount({ url: `${PATH}?ver=patio&patio=${YARD}` });
  try {
    calls = [];
    await press(button(page.root, /^Imprimir/), "imprimir faturamento");
    assert.deepEqual(billingCalls().map((call) => {
      const query = queryOf(call);
      return [query.group_by, query.yard_id, query.limit, query.offset];
    }), [["yard", YARD, "200", "0"]]);
    const sheet = elements(dom.doc.body, (el) => el.getAttribute("data-print") === "billing-revenue")[0];
    assert.ok(sheet, "folha pronta");
    assert.equal(plain(all(sheet, "h1")[0]!), "Relação de Faturamento");
    assert.deepEqual(all(all(sheet, "thead")[0]!, "th").map(plain), ["Setor", "Pátio", "Total"]);
    assert.match(plain(sheet), /Total de Veículos:228/);
    assert.match(plain(sheet), /Valor Total:R\$\s*987\.654,32/);
  } finally {
    billing = byGroup;
    await page.close();
  }
});

test("T-04c-06: folha por veículo usa as colunas da impressão e preserva centavos", async () => {
  billing = (query) => {
    const report = payload();
    return json({ ...report, limit: Number(query.get("limit")), totals: { ...report.totals, total: "90071992547409.99" } });
  };
  const page = await mount();
  try {
    await press(button(page.root, /^Imprimir/), "imprimir por veículo");
    const sheet = elements(dom.doc.body, (el) => el.getAttribute("data-print") === "billing-revenue")[0];
    assert.ok(sheet);
    assert.deepEqual(all(all(sheet, "thead")[0]!, "th").map(plain), ["Placa", "Marca", "Modelo", "DRV", "Proprietário", "Pátio", "Entrada", "Pagto.", "Valor"]);
    assert.match(plain(sheet), /DRV-100Pessoa FictíciaPátio Norte30\/11\/2026/);
    assert.match(plain(sheet), /90\.071\.992\.547\.409,99/);
  } finally {
    billing = byGroup;
    await page.close();
  }
});

test("T-04c-06: imprimir fica oculto sem a permissão de exportar", async () => {
  const page = await mount({ permissions: READ });
  try {
    assert.equal(button(page.root, /^Imprimir/), undefined);
  } finally {
    await page.close();
  }
});

test("T-04c-01: página fora do resultado oferece volta sem apagar o recorte", async () => {
  billing = (query) => {
    const page = payload();
    const offset = Number(query.get("offset"));
    return json({ ...page, offset, items: offset > 0 ? [] : page.items });
  };
  const page = await mount({ url: `${PATH}?pagina=4&patio=${YARD}` });
  try {
    await press(button(page.root, /Voltar à primeira página/), "voltar à primeira página");
    assert.equal(page.address().get("pagina"), null);
    assert.equal(page.address().get("patio"), YARD);
    assert.equal(lines(page.root).length, 3);
  } finally {
    billing = byGroup;
    await page.close();
  }
});

test("T-04c-06: a folha inteira recusa a mudança do total de veículos entre páginas", async () => {
  const rows = Array.from({ length: 201 }, (_, index) => ({ ...car, processId: `vehicle-${index}`, amount: "0.01" }));
  let countChanged = false;
  billing = (query) => {
    const limit = Number(query.get("limit"));
    const offset = Number(query.get("offset"));
    const report = buildBillingReport(rows, { limit, offset }, { groupBy: "vehicle" });
    return json({
      ...report,
      series12Months: MONTHS,
      totals: { ...report.totals, processCount: countChanged && offset > 0 ? 200 : report.totals.processCount },
    });
  };
  try {
    const filters = filtersFromSearch(new URLSearchParams(), TODAY);
    const full = await fetchBillingPrintReport(filters);
    assert.equal(full.items.length, 201);
    assert.equal(full.totals.total, "2.01");
    countChanged = true;
    await assert.rejects(() => fetchBillingPrintReport(filters), /Conjunto de impressão incompleto ou alterado/);
  } finally {
    billing = byGroup;
  }
});

test("T-04c-06: a marca da folha sem filtro só consulta um pátio inequívoco", async (t) => {
  for (const [title, rows, expected] of [
    ["único pátio", ROWS, [`/branches/logo-by-yard/${YARD}`]],
    ["pátios diferentes", [...ROWS, { ...car, processId: "outro", yardId: "outro-patio", amount: "1.00" }], []],
    ["pátio não identificado", [...ROWS, { ...car, processId: "sem-patio", yardId: undefined, amount: "1.00" }], []],
  ] as const) {
    await t.test(title, async () => {
      billing = (query) => json({ ...payload({ rows }), limit: Number(query.get("limit")) });
      const page = await mount();
      try {
        calls = [];
        await press(button(page.root, /^Imprimir/), "imprimir sem filtro de pátio");
        assert.deepEqual(calls.filter((path) => path.startsWith("/branches/logo-by-yard/")), expected);
      } finally {
        billing = byGroup;
        await page.close();
      }
    });
  }
});
