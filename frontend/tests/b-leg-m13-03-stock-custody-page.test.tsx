import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import React from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";

import { buildCommandDestinations } from "../src/components/command-palette/logic";
import { MVP_NAV_PATHS, buildSidebarNav, computeHiddenNavPaths } from "../src/layouts/appSidebarNav";
import { STOCK_CUSTODY_NAVIGATION, isReportNavigationVisible } from "../src/modules/navigation/report-navigation.access";
import { AuthProvider } from "../src/providers/AuthProvider";
import { PermissionProvider } from "../src/providers/PermissionProvider";
import { TenantProvider } from "../src/providers/TenantProvider";
import { StockCustodyPrint } from "../src/modules/stock-custody/components/StockCustodyPrint";
import { describeFilters, StockCustodyContent, StockCustodyPage, type StockCustodyContentProps } from "../src/modules/stock-custody/pages/StockCustodyPage";
import { adaptStockReport, adaptYardOptions } from "../src/modules/stock-custody/stock-custody.adapter";
import { buildStockReportPath, collectStockForPrint, filtersFromSearch, searchFromFilters, summaryFilters } from "../src/modules/stock-custody/stock-custody.service";
import type { StockFilters, StockReport } from "../src/modules/stock-custody/stock-custody.types";
import { tenantNavigation } from "../src/navigation/tenantNavigation";

const PATH = "/relatorios/estoque";
const ALL = ["reports:read", "reports:money:read", "screen:reports.stock"];
const YARD = "0d130300-0000-4000-8000-0000000000aa";

// O JSON do servidor (StockReportResult). Os totais NÃO são a soma dos itens de propósito: se a tela somasse, apareceria
// 3.000,00 no lugar de 987.654,32.
const RAW_ITEMS = [
  { processId: "p-1", plate: "TST7B81", brand: "Ford", model: "Ka SE", vehicleTypeId: "t", vehicleTypeName: "Automóvel", yardId: YARD, yardName: "Pátio Norte", branchId: null, branchName: null, enteredAt: "2026-01-10T13:18:00.000Z", days: 347, integralDue: "1000.00", cappedDue: "800.00", hasActiveExclusion: false },
  { processId: "p-2", plate: null, brand: "Honda", model: null, vehicleTypeId: null, vehicleTypeName: null, yardId: YARD, yardName: "Pátio Norte", branchId: null, branchName: "Filial Norte", enteredAt: "2026-12-20T12:00:00.000Z", days: 1, integralDue: "2000.00", cappedDue: "2000.00", hasActiveExclusion: false },
];
const RAW = {
  items: RAW_ITEMS, total: 216, totalIntegral: "987654.32", totalCapped: "123456.78", limit: 50, offset: 0, currency: "BRL", capDays: 180,
  aging: [
    { key: "1-7", minDays: 0, maxDays: 7, count: 32, integralDue: "8000.00" },
    { key: "8-30", minDays: 8, maxDays: 30, count: 13, integralDue: "11000.00" },
    { key: "31-90", minDays: 31, maxDays: 90, count: 22, integralDue: "65000.00" },
    { key: "91-180", minDays: 91, maxDays: 180, count: 29, integralDue: "183000.00" },
    { key: "181-365", minDays: 181, maxDays: 365, count: 27, integralDue: "285000.00" },
    { key: "366+", minDays: 366, maxDays: null, count: 93, integralDue: "3580000.00" },
  ],
  over30: { count: 172, integralDue: "4111.00" }, over90: { count: 150, integralDue: "4050.00" },
};
const REPORT = adaptStockReport({ data: RAW });
const OUTSIDE = adaptStockReport({
  data: {
    ...RAW, items: [{ processId: "p-9", plate: "DEM0X33", days: 40, enteredAt: "2026-11-13T12:00:00.000Z", hasActiveExclusion: true }], total: 0, totalIntegral: "0.00", totalCapped: "0.00",
    aging: RAW.aging.map((bin) => ({ ...bin, count: 0, integralDue: "0.00" })), over30: { count: 0, integralDue: "0.00" }, over90: { count: 0, integralDue: "0.00" },
  },
});
const withoutMoney = (raw: Record<string, unknown>) => Object.fromEntries(Object.entries(raw).filter(([key]) => !/Due$|^total(Integral|Capped)$/.test(key)));
const NO_MONEY = adaptStockReport({ data: { ...withoutMoney(RAW), items: RAW_ITEMS.map(withoutMoney), aging: RAW.aging.map(withoutMoney), over30: { count: 172 }, over90: { count: 150 } } });
const FILTERS: StockFilters = { recorte: "estoque", order: "days_desc", limit: 50, offset: 0 };

function render(change: Partial<StockCustodyContentProps> = {}): string {
  const noop = () => undefined;
  const props: StockCustodyContentProps = {
    status: "ready", list: REPORT, summary: REPORT, stale: false, updatedAt: "2026-12-23T05:00:00.000Z", permissions: ALL, filters: FILTERS, yards: [{ id: YARD, name: "Pátio Norte" }], vehicleTypes: [],
    filtersOpen: false, expandedId: null, printState: { busy: false, error: null }, onFilters: noop, onPage: noop, onToggleFilters: noop, onExpand: noop, onRetry: noop, onPrint: noop, ...change,
  };
  return renderToString(<MemoryRouter><StockCustodyContent {...props} /></MemoryRouter>).replace(/<!-- -->/g, "").replace(/\u00a0/g, " ");
}
const pressed = (html: string) => [...html.matchAll(/<button[^>]*class="pat-kpi[^>]*aria-pressed="true"[^>]*>/g)].map((match) => /aria-label="([^"]+)"/.exec(match[0])?.[1]);

test("T-F2-P1 menu, rota, busca de telas e esconde-fino pelo mesmo predicado", async (t) => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: { getItem: () => null } } });
  t.after(() => {
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else Reflect.deleteProperty(globalThis, "window");
  });

  const items = [{ path: PATH, status: "implemented" }];
  const governedPaths = [PATH];
  const enabledModules = ["finance"];
  const reportSession = { backendRoles: ["manager"], permissions: ALL, menu: { items, governedPaths, enabledModules } };
  const visible = (permissions: readonly string[]) => isReportNavigationVisible({ ...reportSession, permissions }, STOCK_CUSTODY_NAVIGATION);
  assert.equal(visible(ALL), true);
  for (const missing of ALL) assert.equal(visible(ALL.filter((key) => key !== missing)), false, `sem ${missing}`);
  assert.equal(computeHiddenNavPaths(items, governedPaths, ALL).has(PATH), false);
  assert.equal(computeHiddenNavPaths([], governedPaths, ALL).has(PATH), true, "módulo desligado no servidor esconde o item");
  assert.equal(MVP_NAV_PATHS.has(PATH), true);
  for (const role of ["tenant_admin", "manager", "finance"]) {
    assert.equal(buildSidebarNav([role], new Set(), null, [], { ...reportSession, backendRoles: [role] })
      .some((group) => group.items.some((item) => item.path === PATH)), true, role);
  }

  const app = await readFile(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.match(app, /path="\/relatorios\/estoque"\s+element=\{<StockCustodyPage \/>\}/);

  function renderRoute(permissions: readonly string[], modules: readonly string[], navigationLoading = false) {
    const context = { reportSession: { ...reportSession, permissions, menu: { ...reportSession.menu, enabledModules: modules } }, navigationLoading };
    return renderToString(
      <MemoryRouter initialEntries={[PATH]}>
        <AuthProvider><TenantProvider><PermissionProvider>
          <Routes><Route element={<Outlet context={context} />}><Route path={PATH} element={<StockCustodyPage />} /></Route></Routes>
        </PermissionProvider></TenantProvider></AuthProvider>
      </MemoryRouter>,
    );
  }
  assert.match(renderRoute(ALL, enabledModules), /data-screen="stock-custody"/);
  assert.match(renderRoute(ALL, []), /Acesso não permitido/);
  assert.doesNotMatch(renderRoute(ALL, [], true), /Acesso não permitido|data-screen="stock-custody"/);
  for (const missing of ALL) assert.match(renderRoute(ALL.filter((key) => key !== missing), enabledModules), /Acesso não permitido/, missing);

  assert.ok(tenantNavigation.some((item) => item.path === PATH));
  const found = (role: string, permissions: readonly string[]) => buildCommandDestinations(
    [role], (key) => permissions.includes(key), { ...reportSession, backendRoles: [role], permissions },
  ).some((item) => item.path === PATH);
  assert.equal(found("operator", ["reports:read"]), false);
  assert.equal(found("manager", ALL), true);
  for (const missing of ALL) assert.equal(found("manager", ALL.filter((key) => key !== missing)), false, `Ctrl+K oferece a tela sem ${missing}`);
  for (const role of ["super_admin", "platform_admin"]) {
    const permissions = ["reports:read", "reports:money:read", "platform:tenants:read"];
    assert.equal(found(role, permissions), false, role);
    assert.doesNotMatch(renderRoute(permissions, enabledModules), /data-screen="stock-custody"/);
  }
});

test("T-F2-P2 filtros no servidor e dinheiro só do servidor", () => {
  assert.equal(buildStockReportPath({ recorte: "estoque", daysMin: 90, order: "days_desc", limit: 50, offset: 0 }), "/reports/stock?recorte=estoque&days_min=90&order=days_desc&limit=50&offset=0");
  assert.equal(buildStockReportPath({ recorte: "estoque", daysMin: 0, daysMax: 7, yardId: YARD, plate: "tst-7b", limit: 50, offset: 50 }), `/reports/stock?recorte=estoque&days_min=0&days_max=7&yard_id=${YARD}&plate=TST7B&limit=50&offset=50`);

  const html = render();
  for (const value of ["R$ 987.654,32", "R$ 123.456,78", "216", "172", "150", "93"]) assert.ok(html.includes(value), value);
  for (const invented of ["R$ 3.000,00", "R$ 2.800,00", "R$ 864.197,54"]) assert.equal(html.includes(invented), false, `número feito na tela: ${invented}`);

  const over90 = render({ filters: { ...FILTERS, daysMin: 90 } });
  assert.deepEqual(pressed(over90), ["90+ dias"]);
  assert.match(over90, /data-filtro-ativo[\s\S]*?90 dias ou mais[\s\S]*?aria-label="Limpar filtro"/);
  assert.deepEqual(pressed(html), ["Em custódia"]);
  const bin = render({ filters: { ...FILTERS, daysMin: 31, daysMax: 90 } });
  assert.match(bin, /class="ui-column-bars__column" aria-pressed="true" aria-label="31–90 dias: 22 veículos, R\$ 65\.000,00 de saldo/);
});

test("T-F2-P2b fora do estoque: sem saldo e sem total zerado", () => {
  const html = render({ filters: { ...FILTERS, recorte: "fora_do_estoque" }, list: OUTSIDE, expandedId: "p-9" });
  assert.match(html, /DEM0X33/);
  assert.equal(/R\$ 0,00/.test(html), false, "R$ 0,00 falso em veículo fora da conta");
  assert.equal(html.includes("data-totais"), false, "o servidor não conta este conjunto: sem total");
  assert.match(html, /<td[^>]*title="—"[^>]*><b>—<\/b>/);
  assert.match(html, /fora da conta do estoque/);
  assert.match(html, /R\$ 987\.654,32/, "os indicadores seguem os do estoque");
});

test("T-F2-P2c quem não vê valores vê a lista sem dinheiro nenhum", () => {
  const html = render({ list: NO_MONEY, summary: NO_MONEY, expandedId: "p-1" });
  assert.match(html, /TST7B81/);
  assert.match(html, />216</);
  assert.equal(/R\$/.test(html), false, "valor na tela de quem não vê valores");
  for (const label of ["Saldo", "Até o teto", "maior saldo"]) assert.equal(html.includes(`>${label}`), false, label);
  const paper = renderToString(<StockCustodyPrint data={{ filters: FILTERS, report: NO_MONEY, rows: NO_MONEY.items }} filterLabel="Todos" />);
  assert.equal(/R\$|Total geral/.test(paper), false, "valor no papel de quem não vê valores");
});

test("T-F2-P2d resposta fora do contrato vira erro, nunca zero", () => {
  assert.throws(() => adaptStockReport({ data: { ...RAW, total: undefined } }));
  assert.throws(() => adaptStockReport({ data: { ...RAW, over90: null } }));
  assert.throws(() => adaptStockReport({ data: null }));
  assert.deepEqual(adaptYardOptions({ data: { yards: [{ id: YARD, label: "Pátio Norte", kind: "PATIO" }, { id: "x" }] } }), [{ id: YARD, name: "Pátio Norte" }], "o servidor manda o nome em label");
});

test("T-F2-P3 estados obrigatórios", () => {
  assert.match(render({ status: "loading", list: null, summary: null }), /pat-skel/);
  assert.equal(/R\$/.test(render({ status: "loading", list: null, summary: null })), false);
  assert.match(render({ status: "empty", list: { ...REPORT, items: [], total: 0 } }), /data-state="empty"[\s\S]*?Nenhum veículo em custódia com estes filtros/);
  assert.match(render({ status: "error", list: null }), /data-state="error"[\s\S]*?Tentar novamente/);
  const forbidden = render({ status: "forbidden", list: null, summary: null });
  assert.match(forbidden, /data-state="forbidden"[\s\S]*?Acesso não permitido/);
  assert.equal(/pat-kpi|R\$/.test(forbidden), false, "indicador em tela sem acesso");
  assert.match(render({ stale: true }), /data-state="stale"[\s\S]*?Dados desatualizados/);
});

test("#1144 P5: vazio fora da primeira página mantém uma saída para os dois recortes", () => {
  for (const recorte of ["estoque", "fora_do_estoque"] as const) {
    const html = render({ status: "empty", filters: { ...FILTERS, recorte, offset: 50 }, list: { ...REPORT, items: [], offset: 50 } });
    assert.match(html, /<button[^>]*>Voltar à primeira página<\/button>/);
  }
});

test("#1144 M3: a linha distingue saldo integral e saldo até o teto", () => {
  const html = render();
  const row = html.match(/<tr[^>]*data-row-key="p-1"[^>]*>[\s\S]*?<\/tr>/)?.[0];
  assert.ok(row);
  assert.match(row, /<td[^>]*title="R\$ 1\.000,00"[^>]*>[\s\S]*?<\/td><td[^>]*title="R\$ 800,00"/);
});

test("T-F2-P4 linha sem botão, um detalhe por vez e o processo só para quem abre processo", () => {
  const html = render({ expandedId: "p-1", permissions: [...ALL, "impound:read"] });
  const rows = [...html.matchAll(/<tr[^>]*class="pat-ab-row[^>]*>[\s\S]*?<\/tr>/g)].map((match) => match[0]);
  assert.equal(rows.length, 2);
  for (const row of rows) assert.equal(row.includes("<button"), false, "botão na linha");
  assert.equal((html.match(/pat-ab-detail-row/g) ?? []).length, 1);
  assert.match(html, /href="\/patios\/processos\/p-1"/);
  assert.equal(render({ expandedId: "p-1" }).includes("/patios/processos/"), false);
  const narrow = render({ compact: true });
  assert.equal((narrow.match(/<th scope="col"/g) ?? []).length, 6, "tela estreita: placa, veículo, pátio, dias, saldo e a seta");
  assert.match(narrow, /R\$ 1\.000,00/, "o saldo fica à vista na tela estreita");
  assert.equal(/tenant|screen:|reports:|\bUUID\b/i.test(html.replace(/data-screen="[^"]*"/g, "")), false, "termo técnico na tela");
});

test("T-F2-P5 os filtros vivem no endereço e os indicadores não encolhem com a faixa de dias", () => {
  const filters: StockFilters = { recorte: "estoque", daysMin: 90, daysMax: undefined, yardId: YARD, vehicleTypeId: undefined, plate: "TST7", order: "integral_due_desc", limit: 50, offset: 100 };
  assert.deepEqual(filtersFromSearch(searchFromFilters(filters)), filters);
  assert.equal(searchFromFilters(FILTERS).toString(), "");
  const dirty = filtersFromSearch(new URLSearchParams("de=90&ate=10&patio=abc&ordem=drop&pagina=-3&recorte=tudo"));
  assert.deepEqual([dirty.daysMin, dirty.daysMax, dirty.yardId, dirty.order, dirty.offset, dirty.recorte], [undefined, undefined, undefined, "days_desc", 0, "estoque"]);
  assert.equal(buildStockReportPath(summaryFilters({ ...filters, recorte: "fora_do_estoque" })), `/reports/stock?recorte=estoque&yard_id=${YARD}&plate=TST7&order=integral_due_desc&limit=1&offset=0`);
  assert.match(describeFilters(filters, [{ id: YARD, name: "Pátio Norte" }], []), /Veículos no estoque · Pátio: Pátio Norte · 90 dias ou mais · Placa: TST7$/);
});

test("T-F2-P6 impressão do conjunto inteiro com o total do servidor, e nada de papel que não fecha", async () => {
  const row = REPORT.items[0]!;
  const page = (offset: number, size: number, change: Partial<StockReport> = {}): StockReport => ({ ...REPORT, total: 250, offset, items: Array.from({ length: size }, (_, index) => ({ ...row, processId: `r-${offset + index}` })), ...change });
  const asked: string[] = [];
  const done = await collectStockForPrint(FILTERS, async (filters) => { asked.push(`${filters.offset}/${filters.limit}`); return page(filters.offset, Math.min(filters.limit, 250 - filters.offset)); });
  assert.deepEqual(asked, ["0/200", "200/200"]);
  assert.equal(done.rows.length, 250);
  assert.equal(done.filters, FILTERS, "a folha leva os filtros da hora do pedido");
  const html = renderToString(<StockCustodyPrint data={done} filterLabel="Todos os pátios" />).replace(/<!-- -->/g, "").replace(/\u00a0/g, " ");
  assert.match(html, /Total geral: 250 veículos<\/td><td[^>]*>R\$ 987\.654,32<\/td><td[^>]*>R\$ 123\.456,78/);
  await assert.rejects(collectStockForPrint(FILTERS, async (filters) => page(filters.offset, Math.min(filters.limit, 250 - filters.offset), filters.offset ? { totalIntegral: "1.00" } : {})), /mudou durante a impressão/);
  await assert.rejects(collectStockForPrint(FILTERS, async () => page(0, 10)), /mudou durante a impressão/);
});

test("Fora do estoque imprime 2.000 linhas completas e recusa uma seleção maior", async () => {
  const filters: StockFilters = { ...FILTERS, recorte: "fora_do_estoque" };
  const loadSelection = (size: number) => async ({ offset, limit }: StockFilters): Promise<StockReport> => ({
    ...OUTSIDE,
    items: Array.from({ length: Math.min(limit, Math.max(0, size - offset)) }, (_, index) => ({
      ...OUTSIDE.items[0]!,
      processId: `p-${offset + index}`,
    })),
    offset,
    limit,
  });

  const complete = await collectStockForPrint(filters, loadSelection(2_000));
  assert.equal(complete.rows.length, 2_000);
  assert.equal(complete.rows.at(-1)?.processId, "p-1999");
  await assert.rejects(collectStockForPrint(filters, loadSelection(2_350)), /limite de linhas para impressão/);
});
