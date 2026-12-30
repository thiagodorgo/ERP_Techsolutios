import { fixtureMenuResponse } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-LEG-M04-10 (alias B-J5-QUITACAO-RECEBIMENTO) — a quitação do pátio vira recebimento visível e rastreável no Financeiro.
// Plano: EXEC/planos/plano-B-J5-QUITACAO-RECEBIMENTO.md, Emenda R3 + errata da crítica critrepl-claude-2155 (E1–E4).
// Os casos montam o produto REAL no DOM mínimo do repositório (`helpers/mini-dom`): o painel de Liberação com a quitação,
// e a página do Financeiro nas três aparências, com os hooks reais rodando efeitos. O `fetch` é o único dublê e responde
// com a forma do backend (`toManualSettlementDto`, `toFinancialTitleListDto`, `toFinancialTitleDto`, envelope de erro).
// Todo `assert.ok` leva mensagem (sem ela o Node relê a linha-fonte transpilada e trava).
// Dados fictícios (repositório público).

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
const { MemoryRouter } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { DEFAULT_AUTO_REFRESH_MS } = await import("../src/hooks/useAutoRefresh");
const { adaptSettleResult } = await import("../src/modules/patios/release/release.adapter");
const { LiberacaoPanel } = await import("../src/modules/patios/release/components/LiberacaoPanel");
const { FinanceiroPage } = await import("../src/modules/finance/pages/FinanceiroPage");
const { adaptFinancialTitlesResponse, getTitleSourceLabel } = await import("../src/modules/finance/titles/financial-titles.adapter");
const { entriesFiltersFor, readFinanceState, titleFocusHref, titleMatchesTarget } = await import("../src/modules/finance/pages/financeiro.state");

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

// ======================================== dados ========================================

const TENANT_ID = "org-quitacao";
const PID = "550e8400-e29b-41d4-a716-446655440000";
const TITLE_ID = "0b9d8c7a-6e5f-4a3b-8c2d-1e0f9a8b7c6d";
const SETTLEMENT_ID = "6f1c2a4e-8b7d-4e21-9c3a-1d2e3f4a5b6c";
const FOREIGN_ID = "9a8b7c6d-5e4f-4321-8abc-def012345678";
const SETTLE = ["impound:read", "charging:settle", "screen:impound_settlement"];
const FINANCE = [
  "screen:finance.accounts",
  "screen:finance.statement",
  "screen:finance.reconciliation",
  "screen:finance.receivables",
  "screen:finance.payables",
  "financial_entries:read",
  "financial_entries:create",
  "financial_entries:update",
  "financial_titles:read",
  "financial_accounts:read",
  "cheques:read",
];

const TODAY = new Date();
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const daysFromToday = (n: number) => iso(new Date(TODAY.getFullYear(), TODAY.getMonth(), TODAY.getDate() + n));

const title = (over: Record<string, unknown>) => ({
  id: "t-x",
  direction: "receivable",
  partyType: "customer",
  partyName: "Cliente",
  document: null,
  category: null,
  amount: 100,
  currency: "BRL",
  dueDate: daysFromToday(3),
  paidAmount: 0,
  status: "open",
  competencia: "2026-12",
  accountId: null,
  workOrderId: null,
  sourceType: null,
  sourceId: null,
  overdue: false,
  active: true,
  createdAt: "2026-12-01T12:00:00.000Z",
  ...over,
});
// O recebimento que a quitação cria: nasce e é pago no mesmo ato (`charge.service.ts`, passos 5 e 6) → status `paid`.
const SETTLED_TITLE = title({
  id: TITLE_ID,
  partyType: "other",
  partyName: "Responsável Exemplo",
  document: "Quitação 0001",
  amount: 150,
  paidAmount: 150,
  status: "paid",
  dueDate: daysFromToday(-1),
  sourceType: "impound_process",
  sourceId: SETTLEMENT_ID,
});
// Primeira página do servidor: 100 títulos em aberto, NENHUM é o da quitação (o total diz 130).
const PAGE_100 = Array.from({ length: 100 }, (_, index) =>
  title({ id: `t-lote-${String(index + 1).padStart(3, "0")}`, partyName: `Cliente ${String(index + 1).padStart(3, "0")}`, document: `NF ${index + 1}`, dueDate: daysFromToday(0) }),
);
const SUMMARY = {
  receivable: { openAmount: 1800, openCount: 2, overdueAmount: 0, overdueCount: 0, inDisputeCount: 0 },
  payable: { openAmount: 0, openCount: 0, overdueAmount: 0, overdueCount: 0, inDisputeCount: 0 },
  settledThisMonth: { competencia: "2026-12", inflow: 150, outflow: 0 },
  cash: { totalBalance: 1150, accountCount: 1, currency: "BRL" },
  cheques: { pendingReceivedCount: 0, pendingReceivedAmount: 0, pendingIssuedCount: 0, pendingIssuedAmount: 0, linkedPendingCount: 0, linkedPendingAmount: 0 },
  cashFlow: [],
  recentTitles: [],
};
const ACCOUNTS = {
  items: [{ id: "acc-caixa", name: "Caixa do pátio", kind: "cash", currency: "BRL", openingBalance: 0, bankName: null, status: "active", isActive: true, createdAt: "2026-01-01T12:00:00.000Z" }],
  pagination: { limit: 100, offset: 0, total: 1 },
};

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const apiError = (status: number, reason: string) => json(status, { error: { code: "ERR", reason, message: reason } });

type Call = { readonly method: string; readonly url: string };
let calls: Call[] = [];
type Server = {
  readonly receivables?: readonly unknown[];
  readonly receivablesTotal?: number;
  readonly titleById?: (id: string) => Response;
  readonly settle?: unknown;
  readonly gate?: Promise<void>;
  readonly failTitles?: () => boolean;
};

function installFetch(server: Server = {}) {
  calls = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const menuResponse = fixtureMenuResponse(input, init?.method);
    if (menuResponse) return menuResponse;
    const method = init?.method ?? "GET";
    const raw = String(input).replace(/^.*\/api\/v1/, "");
    calls.push({ method, url: raw });
    if (server.gate) await server.gate;
    const parsed = new URL(`http://x${raw}`);
    const path = parsed.pathname;
    // Liberação do processo (painel de quitação)
    if (method === "GET" && path === `/impound-processes/${PID}/release`) return json(200, { data: RELEASE, checks: [] });
    if (method === "GET" && path === `/impound-processes/${PID}/charges/settlement-preview`) {
      const settled = calls.some((call) => call.method === "POST");
      const reconciliation = (server.settle as { settlement: unknown }).settlement === null;
      return json(200, {
        data: {
          kind: settled ? "nothing_due" : reconciliation ? "reconciliation" : "payment",
          amount: settled || reconciliation ? "0.00" : "150.00",
          currency: "BRL",
          chargeCount: settled || reconciliation ? 0 : 2,
          reversedDailyCount: 0,
          account: { id: "7d5b1f0e-0000-4000-8000-000000000001", name: "Caixa do pátio" },
          accountProblem: null,
          today: "2026-12-19",
          earliestPaidOn: "2026-12-19",
          cashSessionOpen: null,
        },
      });
    }
    if (method === "POST" && path === `/impound-processes/${PID}/charges/settle`) return json(200, { data: server.settle });
    // Financeiro
    if (method === "GET" && path === "/financial-summary") return json(200, { data: SUMMARY });
    if (method === "GET" && path === "/financial-accounts") return json(200, ACCOUNTS);
    if (method === "GET" && /^\/financial-accounts\/[^/]+\/balance$/.test(path)) return json(200, { data: { accountId: "acc-caixa", currency: "BRL", openingBalance: 0, in: 150, out: 0, balance: 150 } });
    if (method === "GET" && path === "/financial-titles") {
      if (server.failTitles?.()) return apiError(500, "internal");
      const payable = parsed.searchParams.get("direction") === "payable";
      const items = payable ? [] : (server.receivables ?? []);
      return json(200, { items, pagination: { limit: 100, offset: 0, total: payable ? 0 : (server.receivablesTotal ?? items.length) } });
    }
    const single = /^\/financial-titles\/([^/]+)$/.exec(path);
    if (method === "GET" && single) {
      if (server.titleById) return server.titleById(decodeURIComponent(single[1]));
      return apiError(404, "title_not_found");
    }
    if (method === "GET" && path === "/financial-entries/reconciliation-policy") return json(200, { data: { canUnreconcile: false, delegatedToFinance: false } });
    if (method === "GET" && path === "/financial-entries/aggregate") {
      return json(200, { data: { groupBy: parsed.searchParams.get("group_by") ?? "none", currency: "BRL", timezone: "America/Sao_Paulo", items: [] } });
    }
    if (method === "GET" && path === "/financial-entries") return json(200, { items: [], pagination: { limit: 100, offset: 0, total: 0 } });
    if (method === "GET" && path === "/financial-categories") return json(200, { data: { items: [], pagination: { limit: 100, offset: 0, total: 0 } } });
    return apiError(404, "rota_nao_prevista_no_teste");
  }) as typeof fetch;
}

function seed(permissions: readonly string[]) {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant, id: TENANT_ID }, user: { ...mockSession.user, roles: ["manager" as never], permissions: [...permissions] as never } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({
      tenantId: TENANT_ID,
      tenantName: "Organização de Teste",
      tenantStatus: "active",
      branchId: "fil-1",
      branchName: "Matriz",
      role: "manager",
      permissions,
      enabledModules: ["dashboard", "finance", "patios"],
      scope: "tenant",
    }),
  );
}

const all = (root: MiniDomNode, match: (el: MiniDomElement) => boolean) => elements(root, match);
const rows = (root: MiniDomNode) => all(root, (el) => el.localName === "tr" && (el.getAttribute("class") ?? "").split(/\s+/).includes("pat-ab-row"));
const detailRows = (root: MiniDomNode) => all(root, (el) => el.localName === "tr" && el.getAttribute("class") === "pat-ab-detail-row");
const byState = (root: MiniDomNode, state: string) => all(root, (el) => el.getAttribute("data-state") === state);
const receiptLinks = (root: MiniDomNode) => all(root, (el) => el.localName === "a" && /Ver recebimento/.test(text(el)));
const settleButton = (root: MiniDomNode) => all(root, (el) => el.localName === "button" && el.getAttribute("aria-label") === "Registrar quitação")[0];
const singleCalls = (id: string) => calls.filter((c) => c.method === "GET" && c.url.startsWith(`/financial-titles/${id}`)).length;

async function mountNode(node: React.ReactElement) {
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(node);
  });
  await settle();
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

async function press(el: MiniDomElement | undefined, what: string) {
  assert.ok(el, `elemento para clicar não encontrado: ${what}`);
  const onClick = propsOf(el).onClick as ((event: unknown) => void) | undefined;
  assert.equal(typeof onClick, "function", `onClick ausente em ${what}`);
  await act(async () => {
    onClick!({ preventDefault() {}, stopPropagation() {} });
  });
  await settle();
}

async function pressKey(el: MiniDomElement | undefined, key: string, what: string) {
  assert.ok(el, `elemento para a tecla não encontrado: ${what}`);
  const onKeyDown = propsOf(el).onKeyDown as ((event: unknown) => void) | undefined;
  assert.equal(typeof onKeyDown, "function", `onKeyDown ausente em ${what}`);
  await act(async () => {
    onKeyDown!({ key, preventDefault() {}, stopPropagation() {} });
  });
  await settle();
}

// ---- painel de Liberação/Quitação ----------------------------------------------------------------------------------

const RELEASE = {
  id: "rel-1",
  processId: PID,
  kind: "STANDARD",
  kindLabel: "Restituição definitiva",
  status: "IN_PROGRESS",
  statusLabel: "Em andamento",
  authorityApprovedBy: null,
  authorityApprovedAt: null,
  authorityReference: null,
  authorityNote: null,
  recipientName: null,
  recipientDocument: null,
  recipientRelationship: null,
  recipientRelationshipLabel: null,
  releasedAt: null,
  repairDeadline: null,
  repairOverdue: false,
  settledTotal: null,
  createdBy: "user-1",
  updatedBy: "user-1",
  createdAt: "2026-12-19T13:00:00.000Z",
  updatedAt: "2026-12-19T13:00:00.000Z",
};
const PROCESS = {
  id: PID,
  vehiclePlate: "ABC1D23",
  vehicleUnidentified: false,
  yardId: "yard-1",
  profileId: "prof-1",
  status: "RELEASE_IN_PROGRESS",
  statusLabel: "Em liberação",
  enteredAt: "2026-12-10T10:00:00.000Z",
  frozenAt: null,
  originAuthority: "Autoridade Exemplo",
  custodySeqHead: 3,
  createdAt: "2026-12-10T10:00:00.000Z",
  updatedAt: "2026-12-19T13:00:00.000Z",
} as never;
const STATEMENT = {
  processId: PID,
  currency: "BRL",
  lines: [],
  subtotals: [],
  total: "150.00",
  paidTotal: "0.00",
  balance: "150.00",
  asOfSource: "now",
  projectedLines: null,
  projectedTotal: null,
  projectedBalance: null,
  projectionBlocked: null,
  cap: null,
  asOf: "2026-12-19T13:00:00.000Z",
  reconciliationPending: false,
  overAccruedDailies: 0,
} as never;
const MANUAL_SETTLEMENT = {
  settledTotal: "150.00",
  settledCount: 2,
  estornoCount: 0,
  chargeIds: ["charge-1", "charge-2"],
  replayed: false,
  settlement: { id: SETTLEMENT_ID, titleId: TITLE_ID, entryId: "entry-1", accountId: "acc-caixa", paymentMethod: "cash", amount: "150.00", currency: "BRL", paidAt: "2026-12-19T13:05:00.000Z" },
};
const RECONCILIATION = { settledTotal: "0.00", settledCount: 1, estornoCount: 1, chargeIds: ["charge-9"], replayed: false, settlement: null };

async function settledPanel(permissions: readonly string[], settleBody: unknown = MANUAL_SETTLEMENT) {
  seed(permissions);
  installFetch({ settle: settleBody });
  const view = await mountNode(
    h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(LiberacaoPanel, { process: PROCESS, statement: STATEMENT, context: {}, onDone: () => undefined }))))),
  );
  // O cartão abre o pop-up; lá se escolhe o meio (quando há valor), envia-se e fecha-se.
  await press(settleButton(view.container), "Registrar quitação");
  const pix = all(view.container, (el) => el.localName === "input" && propsOf(el).value === "pix")[0];
  if (pix) await act(async () => (propsOf(pix).onChange as () => void)());
  const form = all(view.container, (el) => el.localName === "form" && el.getAttribute("aria-label") === "Registrar quitação")[0];
  assert.ok(form, "o pop-up da quitação abriu");
  await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
  await settle();
  const dialog = all(view.container, (el) => el.getAttribute("role") === "dialog")[0];
  await press(all(dialog, (el) => el.localName === "button" && text(el) === "Fechar")[0], "Fechar o pop-up");
  assert.ok(calls.some((c) => c.method === "POST" && c.url === `/impound-processes/${PID}/charges/settle`), "a quitação foi enviada");
  assert.match(text(view.container), /Quitação registrada/, "o painel mostra a quitação registrada");
  return view;
}

// ---- página do Financeiro ------------------------------------------------------------------------------------------

async function mountFinance(options: { url: string; appearance: "A" | "B" | "C"; server?: Server; permissions?: readonly string[] }) {
  seed(options.permissions ?? FINANCE);
  dom.storage.set(`techsol.aparencia.${TENANT_ID}.${mockSession.user.id}`, JSON.stringify({ financeiro: options.appearance }));
  installFetch(options.server);
  dom.intervals.length = 0;
  return mountNode(h(MemoryRouter, { initialEntries: [options.url] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(FinanceiroPage))))));
}

const APPEARANCES = ["A", "B", "C"] as const;
const css = readFileSync(new URL("../src/styles/app.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

// ============================================ T-QR-01 ============================================

test("T-B-02: adaptSettleResult lê agregados do topo e discrimina settlement objeto/null sem zerar dinheiro (titleId atravessa o adaptador e conciliação devolve null)", () => {
  const settled = adaptSettleResult({ data: MANUAL_SETTLEMENT });
  assert.equal(settled.titleId, TITLE_ID, "o id do recebimento criado chega à tela, exato");
  assert.deepEqual(settled.chargeIds, ["charge-1", "charge-2"], "chargeIds preservados");
  assert.equal(settled.settledTotal, "150.00");
  assert.equal(settled.amount, "150.00", "o valor do ato vem do recibo, não do total do processo");
  assert.equal(settled.settledCount, 2);
  assert.equal(settled.estornoCount, 0);

  const reconciled = adaptSettleResult({ data: RECONCILIATION });
  assert.equal(reconciled.titleId, null, "conciliação (devido zero) não tem recebimento");
  assert.equal(reconciled.amount, null, "e não recebeu nada");
  assert.deepEqual(reconciled.chargeIds, ["charge-9"]);
  assert.equal(reconciled.estornoCount, 1);

  // Resposta antiga (sem `settlement`): continua válida e sem recebimento.
  assert.equal(adaptSettleResult({ data: { settledTotal: "10.00", settledCount: 1, estornoCount: 0, chargeIds: [] } }).titleId, null);
});

// ============================================ T-QR-03 ============================================

test("T-B-08: Pátios e Financeiro preservam três aparências (origem Quitação de pátio aparece em A B e C)", async () => {
  assert.equal(getTitleSourceLabel("impound_process"), "Quitação de pátio");
  assert.equal(getTitleSourceLabel("origem_que_ninguem_previu"), "Outra origem", "origem desconhecida é humanizada, nunca crua");
  assert.equal(getTitleSourceLabel(null), null, "sem origem, sem rótulo");

  const adapted = adaptFinancialTitlesResponse({ items: [SETTLED_TITLE], pagination: { limit: 100, offset: 0, total: 1 } });
  assert.equal(adapted.items[0].sourceType, "impound_process", "o adaptador preserva a origem");
  assert.equal(adapted.items[0].sourceId, SETTLEMENT_ID, "o adaptador preserva o id do ato");

  // Título EM ABERTO de origem pátio (as três aparências listam os abertos) e um de origem desconhecida.
  const fromYard = title({ id: "t-patio", partyName: "Responsável Pátio", document: "Quitação 0002", dueDate: daysFromToday(0), sourceType: "impound_process", sourceId: SETTLEMENT_ID });
  const unknown = title({ id: "t-outra", partyName: "Cliente Outra Origem", document: "NF 77", dueDate: daysFromToday(1), sourceType: "origem_que_ninguem_previu", sourceId: "x-1" });
  for (const appearance of APPEARANCES) {
    const view = await mountFinance({ url: "/finance?aba=rec", appearance, server: { receivables: [fromYard, unknown] } });
    try {
      const yardRow = rows(view.container).find((row) => text(row).includes("Responsável Pátio"));
      assert.ok(yardRow, `${appearance}: a linha do título do pátio existe`);
      assert.match(text(yardRow), /Quitação de pátio/, `${appearance}: a origem aparece na linha`);
      assert.doesNotMatch(text(view.container), /impound_process|origem_que_ninguem_previu/, `${appearance}: nenhum valor cru na tela`);
      const otherRow = rows(view.container).find((row) => text(row).includes("Cliente Outra Origem"));
      assert.ok(otherRow, `${appearance}: a linha de origem desconhecida existe`);
      assert.match(text(otherRow), /Outra origem/, `${appearance}: fallback humanizado`);
      // Linha única: o rótulo vive na MESMA célula do cliente, sem elemento de bloco que quebre a linha.
      const cell = all(yardRow, (el) => el.localName === "td" && /Quitação de pátio/.test(text(el)))[0];
      assert.ok(cell, `${appearance}: célula com a origem`);
      assert.match(text(cell), /Responsável Pátio/, `${appearance}: origem na mesma célula do cliente`);
      assert.equal(all(cell, (el) => ["div", "p", "br", "ul", "li", "section"].includes(el.localName)).length, 0, `${appearance}: nada de segunda linha`);
      assert.match(cell.getAttribute("title") ?? "", /Quitação de pátio/, `${appearance}: o texto inteiro aparece ao passar o mouse`);
    } finally {
      await view.unmount();
    }
  }
});

// ============================================ T-QR-04 ============================================

test("deep-link carrega e seleciona título fora da primeira página", async () => {
  // O href do CTA é literal e validado.
  assert.equal(titleFocusHref(TITLE_ID), `/finance?aba=rec&filtro=titulo:${TITLE_ID}`);
  assert.equal(titleFocusHref("abc"), null, "id que não é UUID não vira link");
  // O estado navegável aceita só `titulo:<UUID>` e só nas abas de títulos (errata E4).
  assert.equal(readFinanceState(`?aba=rec&filtro=titulo:${TITLE_ID}`).target, `titulo:${TITLE_ID}`);
  assert.equal(readFinanceState(`?aba=pag&filtro=titulo%3A${TITLE_ID}`).target, `titulo:${TITLE_ID}`);
  assert.equal(readFinanceState("?aba=rec&filtro=titulo:abc").target, null, "id inválido é ignorado");
  assert.equal(readFinanceState(`?aba=ext&filtro=titulo:${TITLE_ID}`).target, null, "o extrato ignora o alvo de título");
  assert.deepEqual(entriesFiltersFor({ tab: "ext", accountId: null, target: `titulo:${TITLE_ID}` }), {}, "o extrato não filtra por título");
  // O predicado é o do id exato.
  const adapted = adaptFinancialTitlesResponse({ items: [SETTLED_TITLE, PAGE_100[0]], pagination: { limit: 100, offset: 0, total: 2 } }).items;
  assert.deepEqual(adapted.filter((t) => titleMatchesTarget(t, `titulo:${TITLE_ID}`)).map((t) => t.id), [TITLE_ID]);

  const url = `/finance?aba=rec&filtro=titulo:${TITLE_ID}`;
  // A, B e C: a lista do servidor NÃO tem o título (está além das 100 primeiras); a leitura pontual o traz. O recebimento
  // da quitação nasce PAGO: nenhuma aparência pode esconder o título indicado por estar baixado (CA-03; a B entrou pela
  // emenda do orquestrador de 20/12 02:45Z).
  for (const appearance of APPEARANCES) {
    const view = await mountFinance({
      url,
      appearance,
      server: { receivables: PAGE_100, receivablesTotal: 130, titleById: (id) => (id === TITLE_ID ? json(200, { data: SETTLED_TITLE }) : apiError(404, "title_not_found")) },
    });
    try {
      assert.equal(singleCalls(TITLE_ID), 1, `${appearance}: uma leitura pontual do título indicado`);
      const shown = rows(view.container);
      assert.equal(shown.length, 1, `${appearance}: uma única linha — a do recebimento indicado`);
      assert.match(text(shown[0]), /Responsável Exemplo/, `${appearance}: é o recebimento da quitação`);
      assert.match(text(shown[0]), /Quitação de pátio/, `${appearance}: com a origem`);
      assert.doesNotMatch(text(view.container), /Cliente 001/, `${appearance}: nenhum outro título como se fosse ele`);
      assert.match(text(view.container), /Título indicado/, `${appearance}: o filtro aparece acima da lista`);
    } finally {
      await view.unmount();
    }
  }

  // Id inválido: o alvo é ignorado, nenhuma leitura pontual, a lista normal aparece.
  const invalid = await mountFinance({ url: "/finance?aba=rec&filtro=titulo:abc", appearance: "A", server: { receivables: PAGE_100.slice(0, 3), titleById: () => json(200, { data: SETTLED_TITLE }) } });
  try {
    assert.equal(calls.filter((c) => /^\/financial-titles\/[^?]/.test(c.url)).length, 0, "id inválido não dispara leitura pontual");
    assert.equal(rows(invalid.container).length, 3, "a lista normal aparece");
  } finally {
    await invalid.unmount();
  }

  // Erro na leitura pontual: estado de erro, nunca vazio.
  const broken = await mountFinance({ url, appearance: "A", server: { receivables: PAGE_100, receivablesTotal: 130, titleById: () => apiError(500, "internal") } });
  try {
    assert.ok(byState(broken.container, "error").length > 0, "erro honesto");
    assert.equal(rows(broken.container).length, 0, "nenhuma linha");
    assert.doesNotMatch(text(broken.container), /Nada para este filtro|Nenhum título em aberto|Tudo baixado/, "erro não vira vazio");
  } finally {
    await broken.unmount();
  }

  // E4: extrato com `filtro=titulo:` não filtra, não lê título e não quebra.
  const extract = await mountFinance({ url: `/finance?aba=ext&filtro=titulo:${TITLE_ID}`, appearance: "A", server: { receivables: [], titleById: () => json(200, { data: SETTLED_TITLE }) } });
  try {
    assert.equal(singleCalls(TITLE_ID), 0, "o extrato não lê o título");
    const entriesCalls = calls.filter((c) => c.method === "GET" && c.url.startsWith("/financial-entries?"));
    assert.ok(entriesCalls.length > 0, "o extrato carregou");
    assert.ok(entriesCalls.every((c) => !/titulo|title/.test(c.url)), "nenhum filtro de título vai ao servidor do extrato");
    assert.equal(byState(extract.container, "error").length, 0, "o extrato não quebra");
  } finally {
    await extract.unmount();
  }
});

// ============================================ T-QR-05 ============================================

test("CTA respeita permissão da rota e da aba", async () => {
  const cases: readonly { readonly name: string; readonly permissions: readonly string[]; readonly visible: boolean; readonly body?: unknown }[] = [
    { name: "só quitar", permissions: SETTLE, visible: false },
    { name: "sem leitura de títulos (financeiro + finance:read)", permissions: [...SETTLE, "financial_entries:read", "finance:read"], visible: false },
    // Errata E1: lê títulos, mas não lê o financeiro (nem financial_entries:read nem finance:read) → a rota /finance recusaria.
    { name: "lê títulos, mas não lê o financeiro", permissions: [...SETTLE, "financial_titles:read"], visible: false },
    { name: "títulos + financeiro", permissions: [...SETTLE, "financial_titles:read", "financial_entries:read"], visible: true },
    { name: "títulos + finance:read alternativo", permissions: [...SETTLE, "financial_titles:read", "finance:read"], visible: true },
    { name: "sem titleId (conciliação)", permissions: [...SETTLE, "financial_titles:read", "financial_entries:read", "finance:read"], visible: false, body: RECONCILIATION },
  ];
  for (const item of cases) {
    const view = await settledPanel(item.permissions, item.body ?? MANUAL_SETTLEMENT);
    try {
      const links = receiptLinks(view.container);
      if (item.visible) {
        assert.equal(links.length, 1, `${item.name}: o CTA aparece`);
        assert.equal(links[0].getAttribute("href"), `/finance?aba=rec&filtro=titulo:${TITLE_ID}`, `${item.name}: href literal do recebimento`);
      } else {
        assert.equal(links.length, 0, `${item.name}: CTA ausente do DOM`);
        assert.doesNotMatch(text(view.container), /Ver recebimento/, `${item.name}: nem texto de ação`);
      }
    } finally {
      await view.unmount();
    }
  }
});

// ============================================ T-QR-06 ============================================

test("linha e estados do Financeiro permanecem no padrão", async () => {
  // A linha: uma altura (≤ 44 px), sem quebra, com reticências — a regra do CSS da biblioteca.
  const rowRule = /\.pat-ab-row td\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  const height = Number(/(?:^|;)\s*height:\s*(\d+)px/.exec(rowRule)?.[1]);
  assert.ok(height > 0 && height <= 44, `a linha tem uma altura de até 44 px (medido: ${height})`);
  assert.match(rowRule, /white-space:\s*nowrap/, "sem quebra de linha");
  assert.match(rowRule, /text-overflow:\s*ellipsis/, "texto longo com reticências");

  const longName = "Responsável com um nome muito comprido que não cabe na coluna do cliente";
  const longRow = title({ id: "t-longo", partyName: longName, document: "Quitação 0003", dueDate: daysFromToday(0), sourceType: "impound_process", sourceId: SETTLEMENT_ID });
  const second = title({ id: "t-segundo", partyName: "Segundo Cliente", document: "NF 2", dueDate: daysFromToday(0) });
  for (const appearance of APPEARANCES) {
    const view = await mountFinance({ url: "/finance?aba=rec", appearance, server: { receivables: [longRow, second] } });
    try {
      const target = rows(view.container).find((row) => text(row).includes(longName));
      const other = rows(view.container).find((row) => text(row).includes("Segundo Cliente"));
      assert.ok(target && other, `${appearance}: as duas linhas`);
      assert.equal(target.getAttribute("tabindex"), "0", `${appearance}: a linha recebe foco`);
      const cell = all(target, (el) => el.localName === "td" && text(el).includes(longName))[0];
      assert.equal(all(cell, (el) => ["div", "p", "br"].includes(el.localName)).length, 0, `${appearance}: origem na mesma linha`);
      assert.equal(all(target, (el) => el.localName === "button").length, 0, `${appearance}: nenhum botão dentro da linha`);
      // Teclado: Enter abre, Enter na outra troca (um detalhe por vez), Espaço fecha.
      await pressKey(target, "Enter", `${appearance}: Enter na linha`);
      assert.equal(detailRows(view.container).length, 1, `${appearance}: Enter abre o detalhe`);
      const otherNow = rows(view.container).find((row) => text(row).includes("Segundo Cliente"));
      await pressKey(otherNow, "Enter", `${appearance}: Enter na outra linha`);
      assert.equal(detailRows(view.container).length, 1, `${appearance}: um detalhe aberto por vez`);
      const otherAgain = rows(view.container).find((row) => text(row).includes("Segundo Cliente"));
      await pressKey(otherAgain, " ", `${appearance}: Espaço na linha aberta`);
      assert.equal(detailRows(view.container).length, 0, `${appearance}: Espaço fecha`);
      // Mouse: clique abre.
      await press(rows(view.container).find((row) => text(row).includes(longName)), `${appearance}: clique na linha`);
      assert.equal(detailRows(view.container).length, 1, `${appearance}: clique abre o detalhe`);
    } finally {
      await view.unmount();
    }

    // Carregando: skeleton enquanto o servidor não responde.
    let open!: () => void;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const loading = await mountFinance({ url: "/finance?aba=rec", appearance, server: { receivables: [longRow], gate } });
    try {
      assert.ok(all(loading.container, (el) => (el.getAttribute("class") ?? "").includes("pat-skel") || el.getAttribute("aria-busy") === "true").length > 0, `${appearance}: skeleton na carga`);
      assert.equal(rows(loading.container).length, 0, `${appearance}: nenhuma linha antes do dado`);
    } finally {
      open();
      await settle();
      await loading.unmount();
    }

    // Erro: a lista de títulos falha → painel de erro, nunca "nenhum título".
    const broken = await mountFinance({ url: "/finance?aba=rec", appearance, server: { receivables: [longRow], failTitles: () => true } });
    try {
      assert.ok(byState(broken.container, "error").length > 0, `${appearance}: painel de erro`);
      assert.equal(rows(broken.container).length, 0, `${appearance}: nenhuma linha no erro`);
    } finally {
      await broken.unmount();
    }

    // Acesso não permitido: sem a leitura que a aparência exige.
    const forbiddenPermissions = appearance === "B" ? FINANCE.filter((p) => p !== "financial_accounts:read") : FINANCE.filter((p) => p !== "financial_titles:read");
    const forbidden = await mountFinance({ url: "/finance?aba=rec", appearance, server: { receivables: [longRow] }, permissions: forbiddenPermissions });
    try {
      assert.ok(byState(forbidden.container, "forbidden").length > 0 || /Acesso não permitido/.test(text(forbidden.container)), `${appearance}: acesso não permitido`);
      assert.equal(rows(forbidden.container).length, 0, `${appearance}: nenhuma linha sem acesso`);
    } finally {
      await forbidden.unmount();
    }

    // Dados desatualizados: a atualização em 2º plano falha depois de um dado bom → banner, e a linha continua.
    let failing = false;
    const stale = await mountFinance({ url: "/finance?aba=rec", appearance, server: { receivables: [longRow], failTitles: () => failing } });
    try {
      assert.ok(rows(stale.container).some((row) => text(row).includes(longName)), `${appearance}: dado bom antes da falha`);
      failing = true;
      const ticks = dom.intervals.filter((interval) => interval.fn && interval.ms === DEFAULT_AUTO_REFRESH_MS);
      assert.ok(ticks.length > 0, `${appearance}: atualização automática registrada`);
      await act(async () => ticks[0].fn!());
      await settle();
      assert.ok(byState(stale.container, "stale").length > 0, `${appearance}: banner de dados desatualizados`);
      assert.ok(rows(stale.container).some((row) => text(row).includes(longName)), `${appearance}: o último dado bom continua`);
    } finally {
      await stale.unmount();
    }
  }
});

// ============================================ T-QR-07 ============================================

test("deep-link com título de outra organização não mostra linha nem outro recebimento", async () => {
  // O servidor resolve a organização pelo ator: o título de outra organização responde 404 `title_not_found`.
  const url = `/finance?aba=rec&filtro=titulo:${FOREIGN_ID}`;
  for (const appearance of APPEARANCES) {
    const view = await mountFinance({ url, appearance, server: { receivables: PAGE_100.slice(0, 5), titleById: () => apiError(404, "title_not_found") } });
    try {
      assert.equal(singleCalls(FOREIGN_ID), 1, `${appearance}: a leitura pontual foi feita`);
      assert.equal(rows(view.container).length, 0, `${appearance}: nenhuma linha marcada como o recebimento`);
      assert.doesNotMatch(text(view.container), /Cliente 001/, `${appearance}: nunca o primeiro título no lugar dele`);
      assert.ok(byState(view.container, "error").length > 0, `${appearance}: erro honesto`);
      assert.doesNotMatch(text(view.container), /Nada para este filtro|Nenhum título em aberto|Tudo baixado|Nada para baixar/, `${appearance}: nunca vazio`);
    } finally {
      await view.unmount();
    }
  }
});
