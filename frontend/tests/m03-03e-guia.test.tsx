import { fixtureMenuResponse } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test, { after } from "node:test";
import ts from "typescript";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// B-LEG-M03-03e-a — guia de débitos do processo (FG). T-E10 (dinheiro só formatado), T-E11 (memória e rótulos), T-E12
// (estados e simulação, com o hook real e os provedores reais no DOM mínimo do repositório), T-E20 (bloco CSS isolado)
// e T-45 (a pasta charges não calcula dinheiro). O DOM mínimo entra ANTES de qualquer import de React (canUseDOM).
process.env.VITE_USE_MOCKS = "false";

const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));
};
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { renderToStaticMarkup } = await import("react-dom/server");
const { adaptStatement } = await import("../src/modules/patios/charges/charges.adapter");
const { GuiaDebitos } = await import("../src/modules/patios/charges/components/GuiaDebitos");
const { useStatement } = await import("../src/modules/patios/charges/useStatement");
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
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

const processId = "11111111-1111-4111-8111-111111111111";
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const noop = () => {};

function fixture(total: unknown = "100.00") {
  return {
    processId,
    currency: "BRL",
    lines: [
      { id: "linha-1", kind: "ADDITIONAL", serviceCatalogName: "Serviço A", quantity: "1.00", unitAmount: "40.00", totalAmount: "40.00", currency: "BRL" },
      { id: "linha-2", kind: "ADDITIONAL", serviceCatalogName: "Serviço B", quantity: "1.00", unitAmount: "59.99", totalAmount: "59.99", currency: "BRL" },
    ],
    subtotals: [{ kind: "ADDITIONAL", total: "100.00", paid: "7.00", balance: "92.99" }],
    total, paidTotal: "7.00", balance: "92.99", asOfSource: "now", projectedLines: null,
    projectedTotal: null, projectedBalance: null, projectionBlocked: null,
    cap: null, asOf: "2026-12-06T12:00:00.000Z", reconciliationPending: false, overAccruedDailies: 0,
  };
}

type Mounted = { container: MiniDomElement; unmount: () => Promise<void> };

async function mount(node: ReturnType<typeof h>): Promise<Mounted> {
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(node));
  await settle();
  return {
    container: container as MiniDomElement,
    unmount: async () => {
      await act(async () => root.unmount());
      container.parentNode?.removeChild(container);
    },
  };
}

const byTag = (root: MiniDomElement, tag: string) => elements(root, (el) => el.localName === tag);
const buttonByText = (root: MiniDomElement, label: string) => byTag(root, "button").find((el) => text(el).includes(label));
const kpiButton = (root: MiniDomElement, labelStart: string) =>
  byTag(root, "button").find((el) => (el.getAttribute("aria-label") ?? "").startsWith(labelStart));
const kpiRowText = (root: MiniDomElement) =>
  elements(root, (el) => (el.getAttribute("class") ?? "").split(/\s+/).includes("pat-kpi-row")).map(text).join("|");
const dataRows = (root: MiniDomElement) => elements(root, (el) => el.localName === "tr" && el.getAttribute("data-row-key") !== null);
const detailRows = (root: MiniDomElement) => byTag(root, "tr").filter((el) => el.getAttribute("class") === "pat-ab-detail-row");
async function click(el: MiniDomElement | undefined) {
  assert.ok(el, "elemento para clicar ausente");
  await act(async () => {
    (propsOf(el).onClick as (event?: unknown) => void)({ preventDefault: noop, stopPropagation: noop });
  });
  await settle();
}

// ------------------------------------------------------------------------------------------------------------------
// T-E10 — dinheiro só formatado
// ------------------------------------------------------------------------------------------------------------------

test("T-E10 dinheiro só formatado: total e saldo são os do servidor, mesmo quando linhas divergem", () => {
  const statement = adaptStatement(fixture());
  assert.ok(statement);
  assert.equal(statement.total, "100.00");
  assert.equal(statement.balance, "92.99");
  const html = renderToStaticMarkup(h(GuiaDebitos, {
    statement, loading: false, error: null, denied: false, canCreate: false, onRetry: noop, onLaunch: noop,
  }));
  assert.match(html, /R\$\s*100,00/);
  assert.match(html, /R\$\s*92,99/);
  assert.match(html, /R\$\s*7,00/);
  assert.match(html, /Serviço A/);
  assert.match(html, /Serviço B/);
  assert.doesNotMatch(html, /93,00/);
  assert.doesNotMatch(html, /99,99/, "o total não é a soma das linhas (M-E14)");
});

test("T-E10 contrato: dinheiro numérico não é arredondado pelo cliente", () => {
  assert.equal(adaptStatement(fixture(100)), null);
});

test("T-E10 campo obrigatório ausente é erro de contrato, nunca zero", () => {
  const withoutBalance: Record<string, unknown> = { ...fixture() };
  delete withoutBalance.balance;
  assert.equal(adaptStatement(withoutBalance), null, "sem saldo do servidor a guia não nasce");
  const withoutPaid: Record<string, unknown> = { ...fixture() };
  delete withoutPaid.paidTotal;
  assert.equal(adaptStatement(withoutPaid), null, "sem pago do servidor a guia não nasce");
  assert.equal(adaptStatement({ ...fixture(), subtotals: [{ kind: "ADDITIONAL", total: "100.00", paid: "7.00" }] }), null, "subtotal sem saldo também não");
});

test("T-E10 subtotais e simulação: os valores sentinela recebidos aparecem literalmente", () => {
  const statement = adaptStatement({
    ...fixture(),
    subtotals: [
      { kind: "ADDITIONAL", total: "100.00", paid: "7.00", balance: "92.99" },
      { kind: "REMOVAL", total: "33.33", paid: "0.01", balance: "11.11" },
    ],
    projectedLines: [{ periodSeq: 4, refDate: "2026-12-20", quantity: "1.00", unitAmount: "12.34", totalAmount: "56.78", currency: "BRL" }],
    projectedTotal: "130.07",
    projectedBalance: "123.45",
    asOfSource: "requested",
  });
  assert.ok(statement);
  const html = renderToStaticMarkup(h(GuiaDebitos, { statement, loading: false, error: null, denied: false, canCreate: false, onRetry: noop, onLaunch: noop }));
  for (const value of ["33,33", "0,01", "11,11", "130,07", "123,45", "12,34", "56,78"]) assert.match(html, new RegExp(`R\\$\\s*${value}`), value);
  assert.match(html, /Subtotal · Remoção/);
  assert.match(html, /Simulada/);
  assert.match(html, /data pedida/);
  assert.doesNotMatch(html, /22,22/, "o saldo do subtotal não é total − pago");
});

function manyLines(count: number, settledEvery: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `l-${index}`,
    kind: index % 2 === 0 ? "ADDITIONAL" : "REMOVAL",
    description: `Encargo ${index}`,
    quantity: "1.00", unitAmount: "1.00", totalAmount: "1.00", currency: "BRL",
    settledAt: index % settledEvery === 0 ? "2026-12-01T10:00:00.000Z" : null,
  }));
}

test("T-E10 filtrar e paginar não muda os indicadores (agregados do servidor)", async () => {
  const statement = adaptStatement({
    ...fixture(),
    lines: manyLines(45, 3),
    subtotals: [
      { kind: "ADDITIONAL", total: "71.71", paid: "8.08", balance: "63.63" },
      { kind: "REMOVAL", total: "28.29", paid: "1.01", balance: "27.28" },
    ],
  });
  assert.ok(statement);
  const view = await mount(h(GuiaDebitos, { statement, loading: false, error: null, denied: false, canCreate: false, onRetry: noop, onLaunch: noop }));
  try {
    const before = kpiRowText(view.container);
    assert.match(before, /R\$\s*100,00/);
    assert.match(before, /R\$\s*7,00/);
    assert.match(before, /R\$\s*92,99/);
    assert.match(before, /R\$\s*71,71/);
    assert.equal(dataRows(view.container).length, 20, "página de 20");
    assert.match(text(view.container), /1–20 de 45/);

    await click(kpiButton(view.container, "Pago:"));
    assert.equal(kpiButton(view.container, "Pago:")?.getAttribute("aria-pressed"), "true");
    assert.match(text(view.container), /Filtro: Quitados/);
    assert.equal(dataRows(view.container).length, 15, "só os 15 quitados");
    assert.ok(dataRows(view.container).every((row) => text(row).includes("Quitado")));
    assert.equal(kpiRowText(view.container), before, "filtrar não muda os indicadores");

    await click(byTag(view.container, "button").find((el) => el.getAttribute("aria-label") === "Limpar filtro"));
    assert.doesNotMatch(text(view.container), /Filtro:/);
    await click(buttonByText(view.container, "Próxima"));
    assert.match(text(view.container), /21–40 de 45/);
    assert.equal(kpiRowText(view.container), before, "paginar não muda os indicadores");
    await click(buttonByText(view.container, "Próxima"));
    assert.match(text(view.container), /41–45 de 45/);
    assert.equal(dataRows(view.container).length, 5);

    await click(kpiButton(view.container, "Remoção:"));
    assert.match(text(view.container), /Filtro: Remoção/);
    assert.match(text(view.container), /1–20 de 22/, "o filtro volta à primeira página");
    assert.equal(kpiRowText(view.container), before, "filtrar por tipo não muda os indicadores");
  } finally {
    await view.unmount();
  }
});

// ------------------------------------------------------------------------------------------------------------------
// T-E11 — memória e rótulos
// ------------------------------------------------------------------------------------------------------------------

const ID_DAILY = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
const ID_NAMED = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb";
const ID_DESC = "cccccccc-3333-4333-8333-cccccccccccc";
const ID_BARE = "dddddddd-4444-4444-8444-dddddddddddd";

function memoryFixture() {
  return {
    ...fixture(),
    lines: [
      { id: ID_DAILY, kind: "DAILY", periodSeq: 3, refDate: "2026-07-20", quantity: "1.00", unitAmount: "50.00", totalAmount: "50.00", currency: "BRL", tariffId: "eeeeeeee-5555-4555-8555-eeeeeeeeeeee" },
      { id: ID_NAMED, kind: "ADDITIONAL", serviceCatalogName: "Guincho leve", description: "Texto antigo", billingMode: "DISTANCE", informedQuantity: "120.00", franchiseApplied: "20.00", capApplied: "80.00", capReached: true, quantity: "80.00", unitAmount: "2.50", totalAmount: "200.00", currency: "BRL", createdAt: "2026-07-21T15:00:00.000Z" },
      { id: ID_DESC, kind: "ADDITIONAL", description: "Lavagem", billingMode: "UNIT", quantity: "1.00", unitAmount: "30.00", totalAmount: "30.00", currency: "BRL", createdAt: "2026-07-22T15:00:00.000Z" },
      { id: ID_BARE, kind: "REMOVAL", quantity: "1.00", unitAmount: "150.00", totalAmount: "150.00", currency: "BRL", adjustmentOfChargeId: "ffffffff-6666-4666-8666-ffffffffffff" },
    ],
    cap: { model: "ROLLING_24H", cap: "SIX_MONTHS", capCount: 30, nDue: 3, nCharged: 3, nAccrue: 3, capReached: false },
  };
}

test("T-E11 memória e rótulos: nome, descrição e tipo como fallback, diária #N, passos no detalhe aberto, sem UUID", async () => {
  const statement = adaptStatement(memoryFixture());
  assert.ok(statement);
  const view = await mount(h(GuiaDebitos, { statement, loading: false, error: null, denied: false, canCreate: true, onRetry: noop, onLaunch: noop }));
  try {
    const rows = dataRows(view.container);
    const rowOf = (id: string) => dataRows(view.container).find((row) => row.getAttribute("data-row-key") === id);
    const labelOf = (id: string) => text(rows.find((row) => row.getAttribute("data-row-key") === id)!);
    assert.match(labelOf(ID_DAILY), /Diária #3/);
    assert.match(labelOf(ID_DAILY), /Diária · Janela de 24h/);
    assert.match(labelOf(ID_DAILY), /ref\. 20\/07\/2026/);
    assert.match(labelOf(ID_NAMED), /Guincho leve/, "o nome do catálogo vence a descrição");
    assert.doesNotMatch(labelOf(ID_NAMED), /Texto antigo/);
    assert.match(labelOf(ID_NAMED), /Por km rodado/);
    assert.match(labelOf(ID_NAMED), /21\/07\/2026/);
    assert.match(labelOf(ID_DESC), /Lavagem/);
    assert.match(labelOf(ID_DESC), /Unitária/);
    assert.match(labelOf(ID_BARE), /Remoção/, "sem nome nem descrição, o rótulo do tipo");
    assert.equal(detailRows(view.container).length, 0, "nada aberto antes do clique");

    await click(rowOf(ID_NAMED));
    let detail = text(view.container);
    const compact = detail.replace(/\s+/g, "");
    for (const step of ["1.Informada120.00", "2.Franquia20.00", "3.Teto80.00", "4.Cobrada80.00"]) assert.ok(compact.includes(step), step);
    assert.match(detail, /5\. Unitário\s*R\$\s*2,50/);
    assert.match(detail, /6\. Total\s*R\$\s*200,00/);
    assert.match(detail, /Teto atingido/);
    assert.match(detail, /Descrição\s*Texto antigo/, "a descrição diferente do nome vai para as propriedades");
    assert.equal(detailRows(view.container).length, 1);

    await click(rowOf(ID_DAILY));
    detail = text(view.container);
    assert.equal(detailRows(view.container).length, 1, "um detalhe aberto por vez");
    assert.match(detail, /Período\s*Diária #3 · ref\. 20\/07\/2026/);
    assert.match(detail, /Modelo\s*Janela de 24h/);
    assert.doesNotMatch(detail, /1\. Informada/);

    const visible = text(view.container);
    assert.doesNotMatch(visible, UUID, "nenhum UUID na tela");
    for (const el of elements(view.container, () => true)) {
      for (const attr of ["title", "aria-label"]) assert.doesNotMatch(el.getAttribute(attr) ?? "", UUID, `${attr} sem UUID`);
    }
    assert.match(visible, /Base do teto neste lançamento\s*não registrado/, "F-6: legado não fabrica base histórica");
    assert.match(visible, /Lançado por\s*não registrado/, "F-6: legado não inventa autor");
    assert.doesNotMatch(visible, /2026-07-20/, "data crua não aparece");
  } finally {
    await view.unmount();
  }
});

// ------------------------------------------------------------------------------------------------------------------
// T-E12 — estados e simulação (hook real + provedores reais + fetch simulado)
// ------------------------------------------------------------------------------------------------------------------

type Deferred = { resolve: (response: Response) => void; url: string };
let pending: Deferred[] = [];
let calls: string[] = [];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function installFetch() {
  pending = [];
  calls = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const menuResponse = fixtureMenuResponse(input);
    if (menuResponse) return menuResponse;
    const url = String(input);
    calls.push(url);
    return new Promise<Response>((resolve) => pending.push({ resolve, url }));
  }) as typeof fetch;
}

async function release(match: (url: string) => boolean, response: Response) {
  const index = pending.findIndex((entry) => match(entry.url));
  assert.ok(index >= 0, `nenhum pedido pendente com essa forma: ${pending.map((entry) => entry.url).join(" , ")}`);
  const [entry] = pending.splice(index, 1);
  await act(async () => {
    entry!.resolve(response);
  });
  await settle();
}

function statementBody(overrides: Record<string, unknown> = {}) {
  return { ...fixture(), ...overrides };
}

const TENANT_CONTEXT = {
  tenantId: "org-alfa", tenantName: "Pátio Alfa", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz",
  role: "Administrador", permissions: [] as string[], scope: "tenant",
};

function GuiaHarness() {
  const s = useStatement(processId);
  return h(GuiaDebitos, {
    statement: s.statement, loading: s.loading, error: s.error, denied: s.denied, canCreate: false,
    onRetry: () => void s.reload(), onLaunch: noop, canProject: s.canProject, asOfDate: s.asOfDate,
    onAsOfDateChange: s.setAsOfDate, stale: s.stale, lastUpdatedAt: s.lastUpdatedAt,
    conferenceVehicle: { label: "ABC1D23", enteredAt: null },
  });
}

async function mountGuia(permissions: readonly string[]) {
  setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant, id: "org-alfa" }, user: { ...mockSession.user, roles: ["Administrador"], permissions: [...permissions] } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ ...TENANT_CONTEXT, permissions: [...permissions] }));
  installFetch();
  dom.intervals.length = 0;
  return mount(h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(GuiaHarness)))));
}

const READ = ["charging:read", "screen:impound_charges"];
const PROJECT = [...READ, "charging:project"];
const isStatement = (url: string) => url.includes(`/impound-processes/${processId}/charges/statement`);
const asOfOf = (url: string) => new URL(url, "http://x").searchParams.get("asOf");
const dateInput = (root: MiniDomElement) => byTag(root, "input").find((el) => el.getAttribute("id") === "m03-guia-retirar-em");
async function pickDate(root: MiniDomElement, value: string) {
  const input = dateInput(root);
  assert.ok(input, "controle de data ausente");
  await act(async () => {
    (propsOf(input).onChange as (event: unknown) => void)({ currentTarget: { value }, target: { value } });
  });
  await settle();
}

test("T-E12 carregando, vazio, erro com nova tentativa e acesso negado", async () => {
  let view = await mountGuia(READ);
  try {
    assert.equal(calls.filter(isStatement).length, 1);
    assert.ok(elements(view.container, (el) => (el.getAttribute("class") ?? "").includes("ui-skeleton")).length > 0, "carregando mostra o esqueleto");
    await release(isStatement, json(200, statementBody({ lines: [], subtotals: [], total: "0.00", paidTotal: "0.00", balance: "0.00" })));
    assert.match(text(view.container), /Nenhum encargo registrado/);
  } finally {
    await view.unmount();
  }

  view = await mountGuia(READ);
  try {
    await release(isStatement, json(500, { error: { code: "INTERNAL", message: "falha" } }));
    assert.match(text(view.container), /Não foi possível carregar a guia/);
    assert.doesNotMatch(text(view.container), /R\$/, "erro não mostra valor");
    await click(buttonByText(view.container, "Tentar novamente"));
    assert.equal(calls.filter(isStatement).length, 2, "nova tentativa pede de novo");
    await release(isStatement, json(200, statementBody()));
    assert.match(kpiRowText(view.container), /R\$\s*92,99/);
  } finally {
    await view.unmount();
  }

  view = await mountGuia(READ);
  try {
    const withoutBalance: Record<string, unknown> = statementBody();
    delete withoutBalance.balance;
    await release(isStatement, json(200, withoutBalance));
    assert.match(text(view.container), /Não foi possível carregar a guia/, "contrato sem saldo vira erro, nunca zero");
  } finally {
    await view.unmount();
  }

  view = await mountGuia(READ);
  try {
    await release(isStatement, json(403, { error: { code: "FORBIDDEN", message: "negado" } }));
    assert.match(text(view.container), /Sem acesso à guia de débitos/);
  } finally {
    await view.unmount();
  }

  view = await mountGuia(["charging:read"]);
  try {
    assert.equal(calls.filter(isStatement).length, 0, "sem a tela nenhuma chamada sai");
    assert.match(text(view.container), /Sem acesso à guia de débitos/);
  } finally {
    await view.unmount();
  }

  view = await mountGuia(["screen:impound_charges"]);
  try {
    assert.equal(calls.filter(isStatement).length, 0, "sem charging:read nenhuma chamada sai");
    assert.match(text(view.container), /Sem acesso à guia de débitos/);
  } finally {
    await view.unmount();
  }
});

test("T-E12 dados desatualizados: a atualização em segundo plano falha e o valor anterior fica com o aviso", async () => {
  const view = await mountGuia(READ);
  try {
    await release(isStatement, json(200, statementBody()));
    assert.doesNotMatch(text(view.container), /Dados desatualizados/);
    const tick = dom.intervals.find((entry) => entry.fn)?.fn;
    assert.ok(tick, "a atualização periódica foi registrada");
    await act(async () => tick());
    await settle();
    await release(isStatement, json(500, { error: { code: "INTERNAL", message: "falha" } }));
    assert.match(text(view.container), /Dados desatualizados/);
    assert.match(kpiRowText(view.container), /R\$\s*92,99/, "o último valor do servidor continua, com o aviso");
  } finally {
    await view.unmount();
  }
});

test("T-E12 simular retirada: a data vai ao servidor, limpar restaura, resposta velha é descartada e sem tarifa nada antigo aparece", async () => {
  const view = await mountGuia(PROJECT);
  try {
    await release(isStatement, json(200, statementBody()));
    assert.equal(dateInput(view.container), undefined, "o filtro começa fechado");
    await click(buttonByText(view.container, "Filtrar"));
    assert.ok(dateInput(view.container), "com a permissão o controle aparece ao abrir o filtro");

    await pickDate(view.container, "2026-12-20");
    await pickDate(view.container, "2026-12-25");
    const asked = calls.filter(isStatement).map(asOfOf);
    assert.deepEqual(asked, [null, "2026-12-20", "2026-12-25"], "cada data vira um pedido ao servidor");

    // A resposta da data nova chega primeiro; a da data velha chega depois e é descartada.
    await release((url) => asOfOf(url) === "2026-12-25", json(200, statementBody({
      asOfSource: "requested", projectedTotal: "150.00", projectedBalance: "143.00",
      projectedSubtotals: [{ kind: "DAILY", kindLabel: "Diária", total: "150.00" }],
      projectedLines: [{ periodSeq: 9, refDate: "2026-12-25", quantity: "1.00", unitAmount: "50.00", totalAmount: "50.00" }],
    })));
    await release((url) => asOfOf(url) === "2026-12-20", json(200, statementBody({
      asOfSource: "requested", projectedTotal: "777.77", projectedBalance: "777.77",
      projectedLines: [{ periodSeq: 5, refDate: "2026-12-20", quantity: "1.00", unitAmount: "50.00", totalAmount: "50.00" }],
    })));
    let screen = text(view.container);
    assert.match(screen, /Total simulado: R\$\s*150,00/);
    assert.match(screen, /Saldo simulado: R\$\s*143,00/);
    assert.match(screen, /Subtotal simulado · Diária: R\$\s*150,00/);
    assert.doesNotMatch(screen, /777,77/, "a resposta velha não pinta a tela");

    await pickDate(view.container, "2027-01-10");
    await release((url) => asOfOf(url) === "2027-01-10", json(200, statementBody({
      asOfSource: "requested", projectionBlocked: "no_current_tariff", projectedLines: null, projectedTotal: null, projectedBalance: null,
    })));
    screen = text(view.container);
    assert.match(screen, /Simulação indisponível/);
    assert.doesNotMatch(screen, /150,00|143,00/, "sem tarifa, nenhum valor simulado antigo aparece como atual");
    assert.doesNotMatch(screen, /Simulado:/);

    await click(buttonByText(view.container, "Voltar ao valor de hoje"));
    assert.equal(asOfOf(calls.filter(isStatement).at(-1)!), null, "limpar volta a pedir sem data");
    await release((url) => isStatement(url) && asOfOf(url) === null, json(200, statementBody()));
    screen = text(view.container);
    assert.doesNotMatch(screen, /Simulação/);
    assert.match(kpiRowText(view.container), /R\$\s*92,99/);
  } finally {
    await view.unmount();
  }
});

test("T-E12 sem charging:project não há controle de simulação e nenhuma data sai", async () => {
  const view = await mountGuia(READ);
  try {
    await release(isStatement, json(200, statementBody()));
    assert.equal(dateInput(view.container), undefined);
    assert.doesNotMatch(text(view.container), /Retirar em/);
    assert.ok(calls.filter(isStatement).every((url) => asOfOf(url) === null));
  } finally {
    await view.unmount();
  }
});

// ------------------------------------------------------------------------------------------------------------------
// T-E20 (parte automática) e T-45
// ------------------------------------------------------------------------------------------------------------------

test("T-E20 bloco CSS isolado: foco usa token e regras ficam sob a guia", () => {
  const css = readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8");
  const start = "/* B-LEG-M03-03e guia de debitos */";
  const end = "/* fim B-LEG-M03-03e */";
  assert.equal(css.split(start).length, 2);
  assert.equal(css.split(end).length, 2);
  const block = css.split(start)[1]?.split(end)[0] ?? "";
  assert.match(block, /outline: 2px solid var\(--ps-foco\); \/\* M03-03e focus \*\//);
  assert.doesNotMatch(block, /#[\da-fA-F]{3,8}\b|rgba?\(/);
  const selectors = [...block.matchAll(/(?:^|})\s*([^{}]+)\s*\{/g)].map((match) => match[1]?.trim());
  assert.ok(selectors.length > 0);
  assert.ok(selectors.every((selector) => selector?.startsWith(".m03-guia-debitos")), selectors.join(" | "));
});

const chargeRoot = path.resolve(new URL("../src/modules/patios/charges/", import.meta.url).pathname.replace(/^\/(?:[A-Za-z]:)/, (part) => part.slice(1)));
const moneyFields = new Set(["unitAmount", "totalAmount", "total", "paidTotal", "paid", "balance", "projectedTotal", "projectedBalance", "amount", "freeAllowance", "quantityCap", "informedQuantity", "chargedQuantity", "quantity"]);
const p4 = new Set([ts.SyntaxKind.AsteriskToken, ts.SyntaxKind.SlashToken, ts.SyntaxKind.PercentToken, ts.SyntaxKind.AsteriskAsteriskToken, ts.SyntaxKind.AsteriskEqualsToken, ts.SyntaxKind.SlashEqualsToken, ts.SyntaxKind.PercentEqualsToken, ts.SyntaxKind.AsteriskAsteriskEqualsToken, ts.SyntaxKind.PlusEqualsToken, ts.SyntaxKind.MinusEqualsToken]);
const exceptions = new Map([
  ["components/LancamentoChargeModal.tsx|buildInput|Number(delta) === 0", 1],
  ["components/LancamentoChargeModal.tsx|buildInput|Math.abs(Number(delta)).toFixed(2)", 1],
  ["components/LancamentoChargeModal.tsx|buildInput|Number(quantity) <= 0", 1],
  ["charges.adapter.ts|normalizeMoneyInput|Number(withDot)", 1],
  ["charges.adapter.ts|normalizeMoneyInput|numeric.toFixed(2)", 1],
  ["charges.adapter.ts|readNumber|Number(value)", 1],
]);

function chargeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    return entry.isDirectory() ? chargeFiles(file) : /\.tsx?$/.test(entry.name) ? [file] : [];
  });
}

function isConverter(node: ts.Node): boolean {
  if (!ts.isCallExpression(node)) return false;
  const target = node.expression;
  return (ts.isIdentifier(target) && ["Number", "parseFloat", "parseInt", "BigInt"].includes(target.text)) ||
    (ts.isPropertyAccessExpression(target) && ts.isIdentifier(target.expression) && target.expression.text === "Math");
}

function isMoneyProperty(node: ts.Node): boolean {
  return ts.isPropertyAccessExpression(node) && moneyFields.has(node.name.text);
}

function enclosingFunction(node: ts.Node): string {
  for (let current = node.parent; current; current = current.parent) {
    if (ts.isFunctionDeclaration(current)) return current.name?.text ?? "";
    if (ts.isVariableDeclaration(current) && ts.isIdentifier(current.name) && current.initializer && (ts.isArrowFunction(current.initializer) || ts.isFunctionExpression(current.initializer))) return current.name.text;
  }
  return "";
}

function exceptionFor(node: ts.Node, source: ts.SourceFile, relative: string): { key: string; start: number } | null {
  const functionName = enclosingFunction(node);
  for (let current: ts.Node | undefined = node; current; current = current.parent) {
    const key = `${relative}|${functionName}|${current.getText(source)}`;
    if (exceptions.has(key)) return { key, start: current.getStart(source) };
    if (ts.isStatement(current)) break;
  }
  return null;
}

function sourceViolations(relative: string, content: string, found: Map<string, Set<number>>): string[] {
  const source = ts.createSourceFile(relative, content, ts.ScriptTarget.Latest, true, relative.endsWith("tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const violations: string[] = [];
  const flag = (node: ts.Node, rule: string) => {
    const exception = exceptionFor(node, source, relative);
    if (exception) {
      const positions = found.get(exception.key) ?? new Set<number>();
      positions.add(exception.start);
      found.set(exception.key, positions);
      return;
    }
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    violations.push(`${relative}:${line} ${rule}: ${node.getText(source)}`);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const target = node.expression;
      if (ts.isPropertyAccessExpression(target) && ["reduce", "reduceRight"].includes(target.name.text)) flag(node, "P1");
      if (isConverter(node)) flag(node, "P2");
      if (ts.isPropertyAccessExpression(target) && ["toFixed", "toPrecision"].includes(target.name.text)) flag(node, "P3");
    }
    if (ts.isBinaryExpression(node)) {
      if (p4.has(node.operatorToken.kind)) flag(node, "P4");
      if ([ts.SyntaxKind.PlusToken, ts.SyntaxKind.MinusToken].includes(node.operatorToken.kind) &&
        [node.left, node.right].some((operand) => isMoneyProperty(operand) || isConverter(operand))) flag(node, "P5");
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return violations;
}

test("T-45 guarda: a pasta charges não calcula dinheiro", () => {
  const files = chargeFiles(chargeRoot);
  const relative = (file: string) => path.relative(chargeRoot, file).replaceAll("\\", "/");
  for (const file of ["charges.adapter.ts", "charges.service.ts", "charges.types.ts", "components/GuiaDebitos.tsx", "components/LancamentoChargeModal.tsx", "components/ChargeCommentsPanel.tsx", "components/EntryCompositionPanel.tsx", "useStatement.ts", "useChargeComments.ts", "useEntryComposition.ts"]) {
    assert.ok(files.some((candidate) => relative(candidate) === file), `${file} ausente da varredura`);
  }
  const found = new Map<string, Set<number>>();
  const violations = files.flatMap((file) => sourceViolations(relative(file), readFileSync(file, "utf8"), found));
  assert.deepEqual(violations, [], violations.join("\n"));
  assert.deepEqual([...found].map(([key, positions]) => [key, positions.size]).sort(), [...exceptions].sort(), "exceções X1–X6 exatas e únicas");
  const controls = [
    ["charges.adapter.ts", "const x = lines.reduce((sum, line) => sum + line.totalAmount, 0);", "P1"],
    ["components/GuiaDebitos.tsx", "const x = Number(s.total) - Number(s.paidTotal);", "P2"],
    ["components/GuiaDebitos.tsx", "const x = value.toFixed(2);", "P3"],
  ] as const;
  for (const [file, content, rule] of controls) {
    const hits = sourceViolations(file, content, new Map());
    assert.ok(hits.some((hit) => hit.includes(rule)), `${rule}: ${hits.join(" | ")}`);
  }
});

// P-GUIA-VALOR-CORTADO: medido no navegador, "R$ 12.345.678,90" pede 97px de texto + 16px de respiro.
test("P-GUIA-VALOR-CORTADO: Unitário e Total têm largura para o dinheiro e a lista rola em vez de encolher", async () => {
  const view = await mount(h(GuiaDebitos, { statement: adaptStatement({ data: fixture() }), loading: false, error: null, denied: false, canCreate: false, onRetry: noop, onLaunch: noop }));
  try {
    const wrap = elements(view.container, (el) => (el.getAttribute("class") ?? "").split(/\s+/).includes("m03-guia-debitos__rolagem"))[0];
    assert.ok(wrap, "a lista fica dentro da área que rola");
    const heads = elements(wrap, (el) => el.localName === "th");
    const cols = elements(wrap, (el) => el.localName === "col");
    for (const [index, name] of [[3, "Unitário"], [4, "Total"]] as const) {
      assert.equal(text(heads[index]!), name, "a regra de CSS conta com esta posição");
      const width = Number((propsOf(cols[index]!).style as { width?: unknown } | undefined)?.width);
      assert.ok(width >= 113, `${name}: ${width}`);
    }
  } finally {
    await view.unmount();
  }
  const css = readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.match(css, /\.m03-guia-debitos__rolagem \{[^}]*overflow-x: auto;/);
  assert.match(css, /\.m03-guia-debitos__rolagem > \.pat-ab-table \{\n  min-width: 1000px;/);
  assert.match(css, /\.m03-guia-debitos__rolagem--compacta > \.pat-ab-table \{\n  min-width: 617px;/);
});

test("T-Y5-L14 conserva o estado canônico da remoção na guia", () => {
  const states = ["settled_in_legacy", "unconfirmed", "needs_correction", "already_charged", "not_applicable"];
  for (const legacyRemovalState of states) {
    const statement = adaptStatement({ ...fixture(), legacyRemovalState });
    assert.ok(statement);
    assert.equal(statement.legacyRemovalState, legacyRemovalState);
    const html = renderToStaticMarkup(h(GuiaDebitos, {
      statement, loading: false, error: null, denied: false, canCreate: false, onRetry: noop, onLaunch: noop,
    }));
    assert.equal(html.includes("Reboque: recebido no sistema antigo"), legacyRemovalState === "settled_in_legacy");
    assert.doesNotMatch(html, /Conferir período/);
  }
});

test("T-Y5-L14 mostra o atalho apenas para quem pode conferir", async () => {
  for (const legacyRemovalState of ["unconfirmed", "needs_correction"]) {
    for (const [extraPermissions, canCheck] of [
      [[], false],
      [["charging:settle"], false],
      [["release:process"], false],
      [["charging:settle", "release:process"], true],
    ] as const) {
      const mounted = await mountGuia([...READ, ...extraPermissions]);
      try {
        await release(isStatement, json(200, statementBody({ legacyRemovalState })));
        assert.equal(Boolean(buttonByText(mounted.container, "Conferir período")), canCheck, legacyRemovalState);
      } finally {
        await mounted.unmount();
      }
    }
  }
});

test("D01-TF1: guia isenta mostra valor zero, motivo e autor sem recibo de pagamento", async () => {
  const exemption = { reason: "Isenção administrativa documentada", authorName: "Operador do pátio", registeredAt: "2027-01-01T00:00:00.000Z" };
  const statement = adaptStatement({ ...fixture("0.00"), lines: [], subtotals: [], paidTotal: "0.00", balance: "0.00", exemption });
  assert.ok(statement);
  const html = renderToStaticMarkup(h(GuiaDebitos, { statement, loading: false, error: null, denied: false, canCreate: false, onRetry: noop, onLaunch: noop }));
  assert.match(html, /Isento/);
  assert.match(html, /Veículo isento/);
  assert.doesNotMatch(html, /Nenhum encargo registrado/);
  assert.doesNotMatch(html, UUID);
  assert.match(html, /R\$\s*0,00/);
  assert.match(html, /Isenção administrativa documentada/);
  assert.match(html, /Registrada por/);
  assert.doesNotMatch(html, /Recibo de pagamento/);
  const { deriveReleaseGate } = await import("../src/modules/patios/release/release.adapter");
  const release = { kind: "STANDARD", authorityApprovedAt: "2027-01-01T01:00:00.000Z", recipientName: "Retirante", recipientPhone: "11987654321", recipientStreet: "Rua Um" } as any;
  assert.equal(deriveReleaseGate(release, [], statement).find(p => p.key === "no_charges_posted")?.satisfied, true);
  const common = adaptStatement({ ...fixture("0.00"), lines: [], subtotals: [], paidTotal: "0.00", balance: "0.00" });
  assert.equal(deriveReleaseGate(release, [], common).find(p => p.key === "no_charges_posted")?.satisfied, false);
});


test("D01-TF2: sem acesso não exibe motivo da isenção", () => {
  const statement = adaptStatement({ ...fixture("0.00"), lines: [], subtotals: [], paidTotal: "0.00", balance: "0.00",
    exemption: { reason: "Motivo administrativo reservado", authorName: "Operador do pátio", registeredAt: "2027-01-01T00:00:00.000Z" },
  });
  const html = renderToStaticMarkup(h(GuiaDebitos, { statement, loading: false, error: null, denied: true, canCreate: false, onRetry: noop, onLaunch: noop }));
  assert.match(html, /Sem acesso/);
  assert.doesNotMatch(html, /Motivo administrativo reservado/);
  assert.doesNotMatch(html, /Operador do pátio/);
});


test("D01-TF3: metadado incompleto de isenção não libera guia vazia", async () => {
  const { deriveReleaseGate } = await import("../src/modules/patios/release/release.adapter");
  for (const exemption of [{}, { reason: "Isenção válida" }, { authorName: "Operador", registeredAt: "2027-01-01T00:00:00.000Z" }]) {
    const statement = adaptStatement({ ...fixture("0.00"), lines: [], subtotals: [], paidTotal: "0.00", balance: "0.00", exemption });
    assert.ok(statement);
    assert.equal(deriveReleaseGate({ kind: "STANDARD" } as any, [], statement).find(p => p.key === "no_charges_posted")?.satisfied, false);
  }
});
