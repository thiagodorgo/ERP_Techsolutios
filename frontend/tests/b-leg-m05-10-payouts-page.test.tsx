import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";
import { APPEARANCE_SCREENS } from "../src/modules/appearance/appearance.registry";

// B-LEG-M05-10 (F1) — tela Repasse. As respostas têm a forma de `payout-ledger.types.ts`; as somas NÃO batem com as linhas de
// propósito: se a tela somasse, apareceria outro número.
const dom = installMiniDom();
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { PayoutsContent, PayoutsPage } = await import("../src/modules/finance/payouts/pages/PayoutsPage");
const { adaptPayoutDetail, adaptPayoutList, adaptPayoutSummary } = await import("../src/modules/finance/payouts/payouts.adapter");
const { buildPayoutsPath, filtersFromSearch, searchFromFilters } = await import("../src/modules/finance/payouts/payouts.service");
const { MVP_NAV_PATHS, buildSidebarNav, canAccessPayouts, computeHiddenNavPaths } = await import("../src/layouts/appSidebarNav");
type Props = import("../src/modules/finance/payouts/pages/PayoutsPage").PayoutsContentProps;

const act = React.act;
const YARD = "11111111-1111-4111-8111-111111111111";
const share = {
  id: "s1", payoutId: "c1", kind: "share", vehiclePlate: "TST1A11", removalDocumentNumber: "2026-104", yardId: YARD, yardName: "Pátio Norte", timezone: "America/Sao_Paulo",
  recipientName: "Recebedor Um", paymentMethod: "pix", paidAt: "2026-07-01T01:00:00.000Z", paidAmount: "110.00", gatewayFee: "1.99", taxes: "7.00", platformMargin: "10.00",
  percentage: "12.500000", amount: "46.51", status: "TO_PAY", holdReason: null,
};
const hold = { ...share, id: "h1", payoutId: "c2", kind: "hold", vehiclePlate: "TST2B22", recipientName: null, percentage: null, amount: "93.07", status: "RETAINED", holdReason: "NO_RULE" };
const RAW_LIST = { items: [share, hold], page: 1, pageSize: 25, total: 60 };
const RAW_SUMMARY = {
  toPay: { amount: "8765.43", count: 12 }, settled: { amount: "0.00", count: 0 }, retained: { amount: "4321.09", count: 7 }, monthFees: { amount: "55.55", count: 3 }, monthTaxes: { amount: "77.77", count: 4 },
  retainedByReason: [{ reason: "NO_RULE", amount: "4000.09", count: 5 }, { reason: "PENDING_ACCOUNT", amount: "321.00", count: 2 }],
  months: [{ month: "2026-06", yards: "10.00", retained: "20.00", organization: "30.00", platformMargin: "0.00", charges: "7.00", gross: "67.00" }],
  yards: [{ id: YARD, name: "Pátio Norte" }],
};
const RAW_DETAIL = {
  id: "c2", calculation: { gross: "110.00", platformMargin: "10.00", serviceDue: "100.00", gatewayFee: "1.99", invoiceTax: "5.01", municipalTax: "2.02", distributableBase: "90.98", organizationNet: "44.47" },
  parts: [{ id: "h1", kind: "hold", recipientName: null, percentage: null, ruleVersion: null, amount: "93.07", originalAmount: "95.00", status: "RETAINED", holdReason: "NO_RULE" }],
};
const FULL = ["payouts:read", "screen:finance.payouts", "yard:read", "payouts:manage_rules", "screen:patios.yardPayoutRules"];

async function mount(change: Partial<Props> = {}) {
  const calls: unknown[][] = [];
  const spy = (name: string) => (...args: unknown[]) => { calls.push([name, ...args]); };
  const props: Props = {
    status: "ready", list: adaptPayoutList(RAW_LIST), summary: adaptPayoutSummary(RAW_SUMMARY), stale: false, updatedAt: "2026-07-20T12:00:00.000Z", permissions: FULL, filters: { page: 1 }, filtersOpen: false,
    expandedId: null, detail: null, onFilters: spy("filters"), onPage: spy("page"), onToggleFilters: spy("toggle"), onExpand: spy("expand"), onRetry: spy("retry"), onRetryDetail: spy("retryDetail"), ...change,
  };
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => { root.render(React.createElement(MemoryRouter, null, React.createElement(PayoutsContent, props))); });
  const shown = () => text(container).replace(/\u00a0/g, " ");
  const buttons = () => elements(container, (el) => el.localName === "button");
  const button = (label: RegExp) => buttons().find((item) => label.test(`${propsOf(item)["aria-label"] ?? ""} ${text(item)}`)) as MiniDomElement;
  const click = async (item: MiniDomElement) => { await act(async () => { (propsOf(item).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {}, target: item, currentTarget: item }); }); };
  return { container, calls, shown, button, click, close: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); } };
}

test("T-F1-02: quatro indicadores e a barra da lista mostram as somas do servidor e filtram", async () => {
  const h = await mount();
  assert.equal(elements(h.container, (el) => (el.getAttribute("class") ?? "").split(" ").includes("pat-kpi")).length, 4);
  for (const value of ["R$ 8.765,43", "R$ 0,00", "R$ 4.321,09", "R$ 55,55", "R$ 77,77"]) assert.ok(h.shown().includes(value), value);
  assert.ok(!h.shown().includes("139,58"), "a tela não soma as linhas");
  for (const [label, view] of [[/^A repassar:/, "to_pay"], [/^Repassado:/, "settled"], [/^Retido:/, "retained"], [/^Tarifas do mês:/, "month_fees"], [/^Impostos do mês:/, "month_taxes"]] as const) {
    assert.equal(propsOf(h.button(label))["aria-pressed"], false);
    await h.click(h.button(label));
    assert.deepEqual(h.calls.at(-1), ["filters", { view }]);
  }
  await h.close();
  const on = await mount({ filters: { page: 1, view: "retained" } });
  assert.equal(propsOf(on.button(/^Retido:/))["aria-pressed"], true);
  assert.match(on.shown(), /Filtro: Retido/);
  await on.click(on.button(/^Retido:/));
  assert.deepEqual(on.calls.at(-1), ["filters", { view: undefined }], "o segundo clique tira o filtro");
  await on.close();
});

test("T-F1-02: indicador, lista e memória preservam os centavos recebidos do servidor", async () => {
  const amount = "90071992547409.93";
  const h = await mount({
    list: adaptPayoutList({ ...RAW_LIST, items: [{ ...share, amount }] }),
    summary: adaptPayoutSummary({ ...RAW_SUMMARY, toPay: { amount, count: 1 } }),
    detail: { status: "ready", detail: adaptPayoutDetail({ ...RAW_DETAIL, calculation: { ...RAW_DETAIL.calculation, gross: amount } }) },
    expandedId: "s1",
  });
  try {
    assert.match(text(h.button(/^A repassar:/)), /90\.071\.992\.547\.409,93/);
    assert.equal(h.shown().split("90.071.992.547.409,93").length - 1, 3);
  } finally {
    await h.close();
  }
});

test("T-F1-03: o retido aparece na lista e em destaque, com o motivo e o próximo passo", async () => {
  const h = await mount();
  assert.match(h.shown(), /TST2B22/);
  assert.match(h.shown(), /R\$ 93,07/);
  assert.match(h.shown(), /R\$ 4\.000,09 retidos · Pátio sem regra de repasse\. Defina o percentual do pátio\./);
  assert.match(h.shown(), /R\$ 321,00 retidos · Conta do recebedor sem confirmação/);
  await h.click(h.button(/Ver os retidos/));
  assert.deepEqual(h.calls.at(-1), ["filters", { view: "retained" }]);
  await h.close();
});

test("T-F1-04: a linha traz todos os campos, sem botão, e abre o detalhe com a memória do servidor", async () => {
  const h = await mount({ expandedId: "h1", detail: { status: "ready", detail: adaptPayoutDetail(RAW_DETAIL) } });
  for (const value of ["30/06/2026", "TST1A11", "2026-104", "Pátio Norte", "Recebedor Um", "Pix", "R$ 110,00", "R$ 1,99", "R$ 7,00", "12,5%", "R$ 46,51", "A repassar"]) assert.ok(h.shown().includes(value), value);
  for (const value of ["R$ 100,00", "R$ 5,01", "R$ 2,02", "R$ 90,98", "R$ 44,47", "R$ 95,00"]) assert.ok(h.shown().includes(value), `memória: ${value}`);
  assert.match(h.shown(), /R\$ 93,07 retidos\./);
  const links = elements(h.container, (el) => el.localName === "a").map((item) => [text(item), propsOf(item).href]);
  assert.deepEqual(links, [["Definir percentual do pátio", `/patios/patios/${YARD}`]]);
  const row = elements(h.container, (el) => el.localName === "tr").find((item) => text(item).includes("TST1A11")) as MiniDomElement;
  assert.equal(elements(row, (el) => el.localName === "button").length, 0);
  await h.click(row);
  assert.deepEqual(h.calls.at(-1), ["expand", "s1"]);
  await h.close();
  const reader = await mount({ permissions: ["payouts:read", "screen:finance.payouts"], expandedId: "h1", detail: { status: "error" } });
  assert.equal(elements(reader.container, (el) => el.localName === "a").length, 0, "quem não abre pátio não recebe o atalho");
  await reader.click(reader.button(/Tentar novamente/));
  assert.equal(reader.calls.at(-1)?.[0], "retryDetail");
  await reader.close();
});

test("T-F1-05: gráfico por mês filtra, e a página seguinte vem do servidor", async () => {
  const h = await mount();
  await h.click(h.button(/junho de 2026: R\$\s67,00 cobrados/));
  assert.deepEqual(h.calls.at(-1), ["filters", { month: "2026-06" }]);
  assert.match(h.shown(), /1–2 de 60/);
  await h.close();
});

async function assertPlatformMarginInMonthlyChart() {
  const months = [{ ...RAW_SUMMARY.months[0], platformMargin: "3.15", gross: "70.15" }];
  const h = await mount({ summary: adaptPayoutSummary({ ...RAW_SUMMARY, months }) });
  try {
    const june = h.button(/junho de 2026: R\$\s70,15 cobrados/);
    assert.match(String(propsOf(june)["aria-label"]), /Margem da plataforma R\$\s3,15/);
  } finally {
    await h.close();
  }
}

test("A-05: a tela distingue o percentual do pátio e conserva os valores do servidor", async (t) => {
  await t.test("gráfico mensal conserva a margem da plataforma", assertPlatformMarginInMonthlyChart);
  await t.test("memória distingue o percentual do pátio da parte de cada recebedor", async () => {
    const h = await mount({
      expandedId: "h1",
      detail: { status: "ready", detail: adaptPayoutDetail({
        ...RAW_DETAIL,
        calculation: { ...RAW_DETAIL.calculation, yardPercentage: "25.000000" },
        parts: [{ ...RAW_DETAIL.parts[0], percentage: "80.000000" }],
      }) },
    });
    try {
      assert.match(h.shown(), /Percentual do pátio25%/);
      assert.match(h.shown(), /80%/);
    } finally {
      await h.close();
    }
  });
});

test("D-BUSCA-PADRAO: Repasse mantém o filtro recebido por placa sem duplicar a busca da barra lateral", async () => {
  const h = await mount({ filtersOpen: true, filters: { page: 1, plate: "TST1A11" } });
  try {
    assert.match(h.shown(), /Placa: TST1A11/);
    assert.equal(elements(h.container, (el) => el.localName === "input").length, 0);
  } finally {
    await h.close();
  }
});

test("T-F1-06: estados — carregando, vazio, erro, sem acesso e desatualizado", async () => {
  const cases: readonly [Partial<Props>, RegExp][] = [
    [{ status: "empty", list: { items: [], page: 1, pageSize: 25, total: 0 } }, /Nenhum repasse ainda/],
    [{ status: "empty", list: { items: [], page: 1, pageSize: 25, total: 0 }, filters: { page: 1, view: "settled" } }, /Nenhum repasse com estes filtros/],
    [{ status: "error", list: null, summary: null }, /Não foi possível carregar os repasses/],
    [{ status: "forbidden", list: null, summary: null }, /Acesso não permitido/],
    [{ stale: true }, /Dados desatualizados/],
  ];
  for (const [change, expected] of cases) { const h = await mount(change); assert.match(h.shown(), expected); await h.close(); }
  const loading = await mount({ status: "loading", list: null, summary: null });
  assert.ok(!loading.shown().includes("R$"), "sem resposta, traço; nunca zero");
  await loading.close();
});

test("T-F1-07: resposta fora do contrato é erro, nunca zero nem linha a menos", () => {
  assert.throws(() => adaptPayoutList({ ...RAW_LIST, items: [share, { ...hold, amount: null }] }));
  assert.throws(() => adaptPayoutList({ ...RAW_LIST, items: [share, { ...hold, status: "OUTRA" }] }));
  assert.throws(() => adaptPayoutSummary({ ...RAW_SUMMARY, retained: { count: 7 } }));
  assert.throws(() => adaptPayoutSummary({ ...RAW_SUMMARY, toPay: { amount: 8765.43, count: 12 } }));
  assert.throws(() => adaptPayoutDetail({ ...RAW_DETAIL, calculation: { ...RAW_DETAIL.calculation, organizationNet: undefined } }));
});

test("T-F1-08: filtros no endereço e no pedido; menu e rota com as duas chaves; sem termo técnico", async () => {
  const filters = { view: "retained", yardId: YARD, plate: "TST1A11", month: "2026-07", page: 3 } as const;
  assert.deepEqual(filtersFromSearch(searchFromFilters(filters)), filters);
  assert.equal(buildPayoutsPath(filters), `/payouts?view=retained&yardId=${YARD}&plate=TST1A11&month=2026-07&page=3&pageSize=25`);
  assert.deepEqual(filtersFromSearch(new URLSearchParams("ver=x&patio=1&mes=2026-13&pagina=0")), { view: undefined, yardId: undefined, plate: undefined, month: undefined, page: 1 });

  const path = "/finance/repasses";
  assert.ok(MVP_NAV_PATHS.has(path));
  const offered = (permissions: string[]) => buildSidebarNav(["Financeiro"], computeHiddenNavPaths([{ path, status: "implemented" }] as never, [path], permissions)).some((group) => group.items.some((item) => item.path === path));
  assert.deepEqual([offered(["payouts:read", "screen:finance.payouts"]), offered(["payouts:read"]), offered(["screen:finance.payouts"])], [true, false, false]);
  assert.equal(canAccessPayouts(["payouts:read"]), false);
  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.match(app, /path="\/finance\/repasses"\s+element=\{\s*<PermissionGuard permissions=\{\["payouts:read"\]\}>\s*<PermissionGuard permissions=\{\["screen:finance\.payouts"\]\}>\s*<PayoutsPage \/>/);

  const h = await mount({ filtersOpen: true, expandedId: "h1", detail: { status: "ready", detail: adaptPayoutDetail(RAW_DETAIL) } });
  assert.doesNotMatch(h.shown(), /tenant|payout|ledger|hold|[A-Z]+_[A-Z]+|undefined|null|NaN/);
  await h.close();
});

test("J1-BUSCA: a paleta consulta placa no servidor e aplica os mesmos filtros com quantidade e total", async () => {
  const { AuthProvider } = await import("../src/providers/AuthProvider");
  const { TenantProvider } = await import("../src/providers/TenantProvider");
  const { PermissionSnapshotProvider } = await import("../src/providers/PermissionProvider");
  const { findPaletteItems } = await import("../src/components/command-palette/sources");
  const { authSessionStorageKey } = await import("../src/modules/auth/auth.storage");
  window.localStorage.setItem(authSessionStorageKey, JSON.stringify({
    user: { permissions: FULL, roles: ["finance"] }, accessToken: "test-token",
  }));
  const originalFetch = globalThis.fetch;
  const asked: URL[] = [];
  globalThis.fetch = async (input) => {
    const path = new URL(String(input), "http://localhost");
    asked.push(path);
    const payload = path.pathname.endsWith("/summary") ? RAW_SUMMARY
      : path.searchParams.has("plate") ? { ...RAW_LIST, items: [share], total: 28, totalAmount: "567.89" } : RAW_LIST;
    return new Response(JSON.stringify(payload), { headers: { "Content-Type": "application/json" } });
  };
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  try {
    const mountPage = async (permissions: string[]) => {
      await act(async () => root.render(React.createElement(MemoryRouter, { initialEntries: [`/finance/repasses?patio=${YARD}&mes=2026-06&ver=a-repassar&pagina=2`] },
        React.createElement(AuthProvider, null, React.createElement(TenantProvider, null,
          React.createElement(PermissionSnapshotProvider, { navigation: { effectivePermissions: [...permissions], allowedScreenPermissions: permissions.filter((key) => key.startsWith("screen:")), loading: false, error: null, refetch: async () => {} } }, React.createElement(PayoutsPage)))))));
    };
    await mountPage(FULL);
    const [match] = await findPaletteItems("tst-1a");
    assert.ok(match, "a paleta deve oferecer a consulta da placa em Repasses");
    const observed = asked.find((url) => url.searchParams.has("plate"));
    assert.equal(observed?.pathname.split("/").at(-1), "payouts");
    assert.equal(observed?.searchParams.toString(), `view=to_pay&yardId=${YARD}&plate=TST1A&month=2026-06&page=1&pageSize=25`);
    assert.match(match.label, /28.*567,89/);
    await act(async () => match.open());
    const shown = text(container).replace(/\u00a0/g, " ");
    assert.match(shown, /Placa: TST1A/);
    assert.match(shown, /1–1 de 28/);
    assert.match(shown, /R\$ 567,89/);
    assert.equal(asked.filter((url) => url.searchParams.has("plate")).length, 2);
    await mountPage(["payouts:read"]);
    assert.deepEqual(await findPaletteItems("tst-2b"), []);
    assert.equal(asked.filter((url) => url.searchParams.has("plate")).length, 2);
  } finally {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
    globalThis.fetch = originalFetch;
    window.localStorage.removeItem(authSessionStorageKey);
  }
});

test("T-F1-01: UMA aparência no padrão do dono — cards no topo, gráfico clicável, linhas clicáveis; sem A/B/C", async () => {
  // D-DONO-2112-TELAS-UMA-APARENCIA prevalece sobre o desenho em três: o Repasse tem uma aparência só e
  // por isso NÃO entra no registro de 3 aparências (que lista só telas com A/B/C aprovadas).
  assert.equal(
    APPEARANCE_SCREENS.some((screen) => screen.key === "repasse" || screen.key === "payouts"),
    false,
    "a tela de Repasse tem UMA aparência e não participa do menu de 3 opções",
  );

  const h = await mount();
  const attr = (name: string) => (el: MiniDomElement) => {
    try { return name in propsOf(el); } catch { return false; }
  };
  // Uma única raiz de tela, sem ramo de aparência A/B/C.
  const roots = elements(h.container, (el) => {
    try { return el.localName === "section" && propsOf(el)["data-screen"] === "payouts"; } catch { return false; }
  });
  assert.equal(roots.length, 1, "uma única aparência: uma raiz data-screen=\"payouts\"");
  assert.equal(elements(h.container, attr("data-aparencia")).length, 0, "sem variante A/B/C");

  // O padrão do dono em uma aparência: cards no topo (os cinco indicadores), gráfico de mês que filtra e linhas
  // que abrem o detalhe (cada pilar coberto em detalhe por T-F1-02/T-F1-04/T-F1-05).
  for (const value of ["R$ 8.765,43", "R$ 0,00", "R$ 4.321,09", "R$ 55,55", "R$ 77,77"]) assert.ok(h.shown().includes(value), `card: ${value}`);
  assert.match(h.shown(), /Para onde foi o dinheiro, por mês/);
  assert.match(h.shown(), /TST1A11/, "linha clicável presente");
  await h.close();
});

test("T-F1-10 aviso de queda usa o sinal do servidor, mostra mês e pátio e abre a lista filtrada", async () => {
  const rows = [
    { yardId: YARD, month: "2026-06", closed: true, payoutCents: "8000", previousPayoutCents: "10000", dropAlert: true },
    { yardId: YARD, month: "2026-07", closed: false, payoutCents: "0", previousPayoutCents: "8000", dropAlert: false },
  ];
  const summary = adaptPayoutSummary({ ...RAW_SUMMARY, yardMonthlyPayouts: rows });
  const h = await mount({ summary });
  try {
    assert.match(h.shown(), /Queda de 20% ou mais no repasse/);
    assert.match(h.shown(), /Pátio Norte.*junho de 2026.*R\$ 80,00.*R\$ 100,00/);
    assert.doesNotMatch(h.shown(), /julho de 2026.*mês anterior/);
    const action = h.button(/Conferir queda.*Pátio Norte.*junho/);
    assert.ok(action);
    await h.click(action);
    assert.deepEqual(h.calls.at(-1), ["filters", { yardId: YARD, month: "2026-06", view: undefined }]);
  } finally { await h.close(); }
  const noAlert = await mount({ summary: adaptPayoutSummary({ ...RAW_SUMMARY, yardMonthlyPayouts: rows.map((row) => ({ ...row, dropAlert: false })) }) });
  try { assert.doesNotMatch(noAlert.shown(), /Queda de 20%/); } finally { await noAlert.close(); }
});

test("T-F1-11 avisos preservam centavos grandes e recusam contrato malformado", async () => {
  const item = { yardId: YARD, month: "2026-06", closed: true, payoutCents: "8000000000000000", previousPayoutCents: "10000000000000000", dropAlert: true };
  const h = await mount({ summary: adaptPayoutSummary({ ...RAW_SUMMARY, yardMonthlyPayouts: [item] }) });
  try {
    assert.match(h.shown(), /80\.000\.000\.000\.000,00/);
    assert.match(h.shown(), /100\.000\.000\.000\.000,00/);
  } finally { await h.close(); }
  for (const invalid of [{ payoutCents: "1.2" }, { payoutCents: 8000 }, { dropAlert: "false" }, { closed: "true" }, { month: "2026-13" }]) {
    assert.throws(() => adaptPayoutSummary({ ...RAW_SUMMARY, yardMonthlyPayouts: [{ ...item, ...invalid }] }));
  }
});


test("T-F1-12 queda para zero mantém o mês sem pagamentos disponível no filtro", async () => {
  const summary = adaptPayoutSummary({ ...RAW_SUMMARY, yardMonthlyPayouts: [{
    yardId: YARD, month: "2026-08", closed: true, payoutCents: "0", previousPayoutCents: "8000", dropAlert: true,
  }] });
  const h = await mount({ summary, filtersOpen: true, filters: { page: 1, month: "2026-08", yardId: YARD } });
  try {
    const options = elements(h.container, (el) => el.localName === "option");
    assert.ok(options.some((option) => propsOf(option).value === "2026-08" && /agosto de 2026/.test(text(option))));
    assert.match(h.shown(), /Pátio Norte.*agosto de 2026.*R\$ 0,00.*R\$ 80,00/);
  } finally { await h.close(); }
});
