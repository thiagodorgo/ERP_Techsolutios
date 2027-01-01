import { fixtureMenuMetadata as individualGrantFixtureMetadata } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { withOpenBalance } from "./helpers/title-wire";

// B-LEG-M12-08bc (tela) — T-C1, T-C4 e T-C5: filtros de centro de custo e origem no servidor (link do cadastro, chip,
// voltar e avançar) e a classificação no detalhe do título. Arnês de DOM mínimo copiado de finance-page-live.test.tsx.
process.env.VITE_USE_MOCKS = "false";

// =============================== DOM mínimo (sem dependência) ===============================

const HTML_NS = "http://www.w3.org/1999/xhtml";

type Listener = (event: unknown) => void;

class MiniNode {
  nodeType: number;
  nodeName: string;
  ownerDocument: MiniDocument | null;
  childNodes: MiniNode[] = [];
  parentNode: MiniNode | null = null;
  readonly listeners = new Map<string, Set<Listener>>();

  constructor(nodeType: number, nodeName: string, ownerDocument: MiniDocument | null) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = ownerDocument;
  }
  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }
  get lastChild(): MiniNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }
  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const siblings = this.parentNode.childNodes;
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }
  get previousSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const siblings = this.parentNode.childNodes;
    return siblings[siblings.indexOf(this) - 1] ?? null;
  }
  get parentElement(): MiniNode | null {
    return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
  }
  appendChild<T extends MiniNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  insertBefore<T extends MiniNode>(child: T, reference: MiniNode | null): T {
    if (!reference) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    const index = this.childNodes.indexOf(reference);
    this.childNodes.splice(index, 0, child);
    child.parentNode = this;
    return child;
  }
  removeChild<T extends MiniNode>(child: T): T {
    const index = this.childNodes.indexOf(child);
    if (index >= 0) this.childNodes.splice(index, 1);
    child.parentNode = null;
    return child;
  }
  contains(node: MiniNode | null): boolean {
    for (let current = node; current; current = current.parentNode) if (current === this) return true;
    return false;
  }
  get textContent(): string {
    return this.childNodes.map((child) => child.textContent).join("");
  }
  set textContent(value: string | null) {
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes = [];
    if (value !== "" && value != null) this.appendChild(this.ownerDocument!.createTextNode(String(value)));
  }
  addEventListener(type: string, listener: Listener): void {
    const set = this.listeners.get(type) ?? new Set<Listener>();
    set.add(listener);
    this.listeners.set(type, set);
  }
  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }
}

class MiniText extends MiniNode {
  data: string;
  constructor(data: unknown, doc: MiniDocument) {
    super(3, "#text", doc);
    this.data = String(data);
  }
  get nodeValue(): string {
    return this.data;
  }
  set nodeValue(value: string) {
    this.data = String(value);
  }
  override get textContent(): string {
    return this.data;
  }
  override set textContent(value: string | null) {
    this.data = String(value);
  }
}

class MiniComment extends MiniNode {
  data: string;
  constructor(data: string, doc: MiniDocument) {
    super(8, "#comment", doc);
    this.data = data;
  }
  override get textContent(): string {
    return "";
  }
  override set textContent(_value: string | null) {
    /* comentário não tem texto visível */
  }
}

type StyleObject = Record<string, string> & { setProperty: (key: string, value: string) => void; removeProperty: (key: string) => void };

function styleObject(): StyleObject {
  const style = {} as StyleObject;
  Object.defineProperty(style, "setProperty", { value: (key: string, value: string) => void (style[key] = value) });
  Object.defineProperty(style, "removeProperty", { value: (key: string) => void delete style[key] });
  return style;
}

class MiniElement extends MiniNode {
  readonly tagName: string;
  readonly localName: string;
  readonly namespaceURI: string;
  readonly attributes = new Map<string, string>();
  readonly style = styleObject();
  private storedValue: string | undefined;
  // Acréscimo deste arquivo ao arnês: o <select> do paginador (TablePager) — o React lê `options` e marca `selected`.
  selected = false;
  defaultSelected = false;
  // Acréscimo deste arquivo ao arnês: a aparência C leva o foco ao formulário; o mini-DOM não faz foco (a prova é a sonda no navegador).
  querySelector(): null {
    return null;
  }
  get options(): MiniElement[] {
    return elements(this, (el) => el.localName === "option");
  }

  constructor(tag: string, doc: MiniDocument, ns = HTML_NS) {
    super(1, ns === HTML_NS ? tag.toUpperCase() : tag, doc);
    this.tagName = this.nodeName;
    this.localName = tag;
    this.namespaceURI = ns;
  }
  setAttribute(name: string, value: unknown): void {
    this.attributes.set(name, String(value));
  }
  getAttribute(name: string): string | null {
    return this.attributes.has(name) ? this.attributes.get(name)! : null;
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }
  setAttributeNS(_ns: string | null, name: string, value: unknown): void {
    this.setAttribute(name, value);
  }
  removeAttributeNS(_ns: string | null, name: string): void {
    this.removeAttribute(name);
  }
  focus(): void {}
  blur(): void {}
  get value(): string {
    return this.storedValue ?? (this.localName === "option" ? (this.getAttribute("value") ?? this.textContent) : "");
  }
  set value(value: unknown) {
    this.storedValue = String(value);
  }
}

type CapturedInterval = { fn: (() => void) | null; ms: number };

class MiniDocument extends MiniNode {
  documentElement!: MiniElement;
  body!: MiniElement;
  activeElement!: MiniElement;
  hidden = false;
  defaultView: unknown = null;
  constructor() {
    super(9, "#document", null);
  }
  createElement(tag: string): MiniElement {
    return new MiniElement(tag, this);
  }
  createElementNS(ns: string, tag: string): MiniElement {
    return new MiniElement(tag, this, ns);
  }
  createTextNode(text: unknown): MiniText {
    return new MiniText(text, this);
  }
  createComment(text: string): MiniComment {
    return new MiniComment(text, this);
  }
}

function installMiniDom() {
  const doc = new MiniDocument();
  doc.documentElement = doc.appendChild(new MiniElement("html", doc));
  doc.body = doc.documentElement.appendChild(new MiniElement("body", doc));
  doc.activeElement = doc.body;
  const storage = new Map<string, string>();
  const intervals: CapturedInterval[] = [];
  const win = {
    document: doc,
    event: undefined as unknown,
    HTMLIFrameElement: class {},
    navigator: { userAgent: "node" },
    location: { href: "http://localhost/", pathname: "/", search: "", hash: "" },
    localStorage: {
      getItem: (key: string) => (storage.has(key) ? storage.get(key)! : null),
      setItem: (key: string, value: unknown) => void storage.set(key, String(value)),
      removeItem: (key: string) => void storage.delete(key),
      clear: () => storage.clear(),
    },
    addEventListener: (type: string, listener: Listener) => doc.addEventListener(type, listener),
    removeEventListener: (type: string, listener: Listener) => doc.removeEventListener(type, listener),
    dispatchEvent: (event: { type: string }) => {
      for (const listener of doc.listeners.get(event.type) ?? []) listener(event);
      return true;
    },
    setInterval: (fn: () => void, ms: number) => {
      intervals.push({ fn, ms });
      return intervals.length;
    },
    clearInterval: (id: number) => {
      if (intervals[id - 1]) intervals[id - 1].fn = null;
    },
    // listAvailableContexts espera window.setTimeout(resolve, 250): colapsa o atraso para 0 ms.
    setTimeout: (fn: () => void, _ms?: number) => globalThis.setTimeout(fn, 0),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    scrollTo: () => {},
  };
  doc.defaultView = win;
  Object.defineProperty(globalThis, "window", { configurable: true, value: win });
  Object.defineProperty(globalThis, "document", { configurable: true, value: doc });
  if (typeof (globalThis as { navigator?: unknown }).navigator === "undefined") {
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: win.navigator });
  }
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  return { doc, win, storage, intervals };
}

const VOID = new Set(["input", "img", "br", "hr", "meta", "link"]);

function serialize(node: MiniNode): string {
  if (node instanceof MiniText) return node.data.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  if (node instanceof MiniComment) return "";
  if (!(node instanceof MiniElement)) return node.childNodes.map(serialize).join("");
  const attrs = [...node.attributes].map(([key, value]) => ` ${key}="${value.replace(/"/g, "&quot;")}"`).join("");
  const style = Object.entries(node.style)
    .map(([key, value]) => `${key}:${value}`)
    .join(";");
  const open = `<${node.localName}${attrs}${style ? ` style="${style}"` : ""}>`;
  return VOID.has(node.localName) ? open : `${open}${node.childNodes.map(serialize).join("")}</${node.localName}>`;
}

function elements(root: MiniNode, match: (el: MiniElement) => boolean, acc: MiniElement[] = []): MiniElement[] {
  for (const child of root.childNodes) {
    if (child instanceof MiniElement) {
      if (match(child)) acc.push(child);
      elements(child, match, acc);
    }
  }
  return acc;
}
const text = (el: MiniNode) => el.textContent;


// =============================== Instalação: DOM primeiro, módulos depois ===============================

const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? arg.stack ?? arg.message : String(arg))).join(" "));
};

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, useLocation, useNavigate } = await import("react-router-dom");
const { FinanceiroPage } = await import("../src/modules/finance/pages/FinanceiroPage");
const { useFinancialTitles } = await import("../src/modules/finance/titles/useFinancialTitles");
const { useEntriesAggregate } = await import("../src/modules/finance/entries/useEntriesAggregate");
const { PermissionGuard } = await import("../src/guards/PermissionGuard");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { DEFAULT_AUTO_REFRESH_MS } = await import("../src/hooks/useAutoRefresh");
const { entriesFiltersFor, financeStateSearch, fourteenDayRange, pendingAgeRange, readFinanceState, sixMonthRange } = await import("../src/modules/finance/pages/financeiro.state");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const reactAct = (React as unknown as { act?: ActFn }).act;
const act: ActFn = (callback) => {
  if (typeof reactAct !== "function") throw new Error("React.act ausente");
  return reactAct(callback);
};
const settle = async () => {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

// =============================== Dados (os bytes do backend 12a) ===============================

const TENANT_ID = "org-financeiro";
const FINANCE = [
  "financial_entries:read",
  "financial_entries:create",
  "financial_entries:update",
  "financial_titles:read",
  "financial_titles:create",
  "financial_titles:update",
  "financial_accounts:read",
  "financial_accounts:create",
  "financial_accounts:update",
  "cheques:read",
  "cheques:create",
  "cheques:update",
];
const ADMIN = [...FINANCE, "financial_entries:unreconcile", "cheques:unlink_title", "tenant_settings:update"];
// As chaves de tela vêm do menu do servidor; sem elas nenhuma lista é pedida.
const FINANCE_SCREENS = ["screen:finance.dashboard", "screen:finance.receivables", "screen:finance.payables", "screen:finance.accounts", "screen:finance.statement", "screen:finance.reconciliation"];
const MANAGER = ["financial_entries:read", "financial_titles:read", "financial_accounts:read", "cheques:read"];

const TODAY = new Date();
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const daysFromToday = (n: number) => iso(new Date(TODAY.getFullYear(), TODAY.getMonth(), TODAY.getDate() + n));

const SUMMARY = {
  receivable: { openAmount: 1800, openCount: 2, overdueAmount: 1000, overdueCount: 1, inDisputeCount: 0 },
  payable: { openAmount: 450, openCount: 1, overdueAmount: 0, overdueCount: 0, inDisputeCount: 0 },
  settledThisMonth: { competencia: "2026-10", inflow: 2300.5, outflow: 640 },
  cash: { totalBalance: 12850.75, accountCount: 2, currency: "BRL" },
  cheques: { pendingReceivedCount: 1, pendingReceivedAmount: 1000, pendingIssuedCount: 0, pendingIssuedAmount: 0, linkedPendingCount: 1, linkedPendingAmount: 1000 },
  cashFlow: [
    { competencia: "2026-05", inflow: 900, outflow: 300 },
    { competencia: "2026-06", inflow: 1100, outflow: 500 },
    { competencia: "2026-07", inflow: 1500, outflow: 700 },
    { competencia: "2026-08", inflow: 1300, outflow: 650 },
    { competencia: "2026-09", inflow: 1700, outflow: 800 },
    { competencia: "2026-10", inflow: 2300.5, outflow: 640 },
  ],
  recentTitles: [],
};

const ACCOUNTS = {
  items: [
    { id: "acc-banco", name: "Banco do Brasil", kind: "bank", currency: "BRL", openingBalance: 1000, bankName: "BB", status: "active", isActive: true, createdAt: "2026-01-01T12:00:00.000Z" },
    { id: "acc-caixa", name: "Caixa da loja", kind: "cash", currency: "BRL", openingBalance: 0, bankName: null, status: "active", isActive: true, createdAt: "2026-01-01T12:00:00.000Z" },
  ],
  pagination: { limit: 100, offset: 0, total: 2 },
};
const BALANCES: Record<string, unknown> = {
  "acc-banco": { accountId: "acc-banco", currency: "BRL", openingBalance: 1000, in: 11000, out: 300, balance: 11700 },
  "acc-caixa": { accountId: "acc-caixa", currency: "BRL", openingBalance: 0, in: 1500.75, out: 350, balance: 1150.75 },
};
// B-LEG-M12-08H — bytes do GET /financial-categories?kind=HISTORICO&is_active=true (lista fechada usada pelo BaixaForm).
const HISTORY_CATEGORIES = [
  { id: "cat-recebimento", kind: "HISTORICO", name: "Recebimento de cliente", isActive: true, isGlobal: false },
  { id: "cat-pix", kind: "HISTORICO", name: "Pix recebido", isActive: true, isGlobal: false },
];

const title = (over: Record<string, unknown>) => ({
  id: "t-x",
  direction: "receivable",
  partyType: "customer",
  partyName: "Cliente",
  document: null,
  category: null,
  amount: 100,
  currency: "BRL",
  dueDate: daysFromToday(10),
  paidAmount: 0,
  status: "open",
  competencia: "2026-10",
  accountId: null,
  workOrderId: null,
  overdue: false,
  active: true,
  createdAt: "2026-10-01T12:00:00.000Z",
  ...over,
});
const RECEIVABLES = [
  title({ id: "t-vencido", partyName: "Transportes Alfa", document: "NF 1001", amount: 1000, dueDate: daysFromToday(-5), overdue: true, workOrderId: "wo-1" }),
  title({ id: "t-parcial", partyName: "Oficina Beta", document: "NF 1002", amount: 1300, paidAmount: 500, status: "partially_paid", dueDate: daysFromToday(3) }),
  title({ id: "t-pago", partyName: "Cliente Quitado", document: "NF 0999", amount: 50, paidAmount: 50, status: "paid" }),
];
const PAYABLES = [title({ id: "t-fornecedor", direction: "payable", partyType: "supplier", partyName: "Posto Gama", document: "Boleto 55", amount: 450, dueDate: daysFromToday(0) })];
const RECEIVABLES_130 = Array.from({ length: 130 }, (_, index) =>
  title({
    id: `t-lote-${String(index + 1).padStart(3, "0")}`,
    partyName: `Cliente ${String(index + 1).padStart(3, "0")}`,
    document: `NF ${String(index + 1).padStart(4, "0")}`,
    description: index === 5 ? "Contrato guincho especial" : index === 120 ? "Descrição fora da página carregada" : null,
    // 17 vencidos, 7 deles DEPOIS da 1ª página: só o resumo do servidor sabe o total.
    dueDate: index < 10 || index >= 123 ? daysFromToday(-5) : index === 10 ? daysFromToday(0) : daysFromToday(10),
    overdue: index < 10 || index >= 123,
  }),
);

const entry = (over: Record<string, unknown>) => ({
  id: "e-x",
  accountId: "acc-banco",
  titleId: null,
  direction: "in",
  amount: 10,
  currency: "BRL",
  paymentMethod: "pix",
  category: null,
  occurredAt: "2026-10-20T13:00:00.000Z",
  competencia: "2026-10",
  description: "Lançamento",
  reversalOf: null,
  reconciled: false,
  divergenceType: null,
  reconciliationRef: null,
  reconciledAt: null,
  reconciledBy: null,
  active: true,
  createdAt: "2026-10-20T13:00:00.000Z",
  updatedAt: "2026-10-20T13:00:00.000Z",
  ...over,
});
const STAMP = "2026-10-21T10:00:00.123Z";
const ENTRIES = [
  entry({ id: "e-aberto", description: "Recebimento NF 0900", amount: 200 }),
  entry({ id: "e-conciliado", description: "Recebimento NF 0901", amount: 350, reconciled: true, reconciledAt: STAMP, reconciledBy: "u-1", reconciliationRef: "DOC 9" }),
  entry({ id: "e-caixa", accountId: "acc-caixa", direction: "out", description: "Compra de material", amount: 80, paymentMethod: "cash" }),
];

const json = (status: number, body: unknown) => new Response(JSON.stringify(withOpenBalance(body)), { status, headers: { "content-type": "application/json" } });
const apiError = (status: number, reason: string) => json(status, { error: { code: "FINANCIAL_ENTRY_UNPROCESSABLE", reason, message: reason } });

type Call = { readonly method: string; readonly url: string; readonly body: Record<string, unknown> | null };
const calls: Call[] = [];
type Override = (call: Call) => Response | Promise<Response> | undefined;

/** O dublê faz o papel do SERVIDOR no agregado (é ele quem soma); o front só exibe o que vem. */
function aggregateFor(url: URL) {
  const reconciled = url.searchParams.get("reconciled");
  const divergence = url.searchParams.get("divergence_type");
  const account = url.searchParams.get("account_id");
  const rows = ENTRIES.filter(
    (e) =>
      (reconciled === null || String(e.reconciled) === reconciled) &&
      (divergence === null || e.divergenceType === divergence) &&
      (account === null || e.accountId === account),
  );
  const total = (direction: string) => rows.filter((e) => e.direction === direction).map((e) => Number(e.amount)).reduce((a, b) => a + b, 0);
  return { groupBy: "none", currency: "BRL", timezone: "America/Sao_Paulo", items: [{ bucket: null, count: rows.length, inflow: total("in"), outflow: total("out"), net: total("in") - total("out") }] };
}

function installFetch(override?: Override) {
  calls.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace(/^.*\/api\/v1/, "");
    const call: Call = { method: init?.method ?? "GET", url, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null };
    calls.push(call);
    if (call.method === "GET" && url === "/navigation/menu") {
      return json(200, { data: [{ id: "finance", label: "Financeiro", path: "/finance", scope: "tenant" }], metadata: { get effectivePermissions() { return individualGrantFixtureMetadata().effectivePermissions; }, governedPaths: [], allowedScreenPermissions: FINANCE_SCREENS } });
    }
    const custom = override?.(call);
    if (custom) return custom;
    const parsed = new URL(`http://x${url}`);
    const path = parsed.pathname;
    if (call.method === "GET" && path === "/financial-summary") return json(200, { data: SUMMARY });
    if (call.method === "GET" && path === "/financial-accounts") return json(200, ACCOUNTS);
    const balance = /^\/financial-accounts\/([^/]+)\/balance$/.exec(path);
    if (call.method === "GET" && balance) return json(200, { data: BALANCES[balance[1]] });
    if (call.method === "GET" && path === "/financial-titles") {
      const items = parsed.searchParams.get("direction") === "payable" ? PAYABLES : RECEIVABLES;
      return json(200, { items, pagination: { limit: 100, offset: 0, total: items.length } });
    }
    const titleId = /^\/financial-titles\/([^/]+)$/.exec(path);
    if (call.method === "GET" && titleId) return json(200, { data: [...RECEIVABLES, ...PAYABLES].find((t) => t.id === titleId[1]) });
    if (call.method === "GET" && path === "/financial-entries/reconciliation-policy") return json(200, { data: { canUnreconcile: false, delegatedToFinance: false } });
    if (call.method === "GET" && path === "/financial-entries/aggregate") return json(200, { data: aggregateFor(parsed) });
    if (call.method === "GET" && path === "/financial-entries") {
      const account = parsed.searchParams.get("account_id");
      const reconciled = parsed.searchParams.get("reconciled");
      const items = ENTRIES.filter((e) => (account === null || e.accountId === account) && (reconciled === null || String(e.reconciled) === reconciled));
      return json(200, { items, pagination: { limit: 100, offset: 0, total: items.length } });
    }
    const entryId = /^\/financial-entries\/([^/]+)$/.exec(path);
    if (call.method === "GET" && entryId) return json(200, { data: ENTRIES.find((e) => e.id === entryId[1]) });
    if (call.method === "GET" && path === "/financial-categories") {
      return json(200, { data: { items: HISTORY_CATEGORIES, pagination: { limit: 100, offset: 0, total: HISTORY_CATEGORIES.length } } });
    }
    return json(404, { error: { code: "NOT_FOUND", reason: "not_found", message: "não previsto no teste" } });
  }) as typeof fetch;
}

function seed(permissions: readonly string[], role = "Financeiro") {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant, id: TENANT_ID }, user: { ...mockSession.user, roles: [role as never], permissions: [...permissions] } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({
      tenantId: TENANT_ID,
      tenantName: "Organização de Teste",
      tenantStatus: "active",
      branchId: "fil-1",
      branchName: "Matriz",
      role,
      permissions,
      enabledModules: ["dashboard", "finance"],
      scope: "tenant",
    }),
  );
}

function propsOf(el: MiniElement): Record<string, unknown> {
  const key = Object.keys(el).find((name) => name.startsWith("__reactProps$"));
  assert.ok(key, `__reactProps$ ausente em <${el.localName}>`);
  return (el as unknown as Record<string, Record<string, unknown>>)[key];
}

async function press(el: MiniElement | undefined) {
  assert.ok(el, "elemento para clicar não encontrado");
  const onClick = propsOf(el).onClick as ((ev: unknown) => void) | undefined;
  assert.equal(typeof onClick, "function", `onClick ausente em <${el.localName}> "${text(el)}"`);
  await act(async () => {
    onClick!({ preventDefault() {}, stopPropagation() {} });
  });
  await settle();
}

async function pressKey(el: MiniElement, key: string) {
  const onKeyDown = propsOf(el).onKeyDown as ((ev: unknown) => void) | undefined;
  assert.equal(typeof onKeyDown, "function", `onKeyDown ausente em <${el.localName}>`);
  await act(async () => {
    onKeyDown!({ key, preventDefault() {}, stopPropagation() {} });
  });
  await settle();
}

async function type(el: MiniElement | undefined, value: string) {
  assert.ok(el, "campo não encontrado");
  const onChange = propsOf(el).onChange as ((ev: unknown) => void) | undefined;
  assert.equal(typeof onChange, "function", `onChange ausente em <${el.localName}>`);
  await act(async () => {
    el.value = value;
    onChange!({ target: el, currentTarget: el });
  });
  await settle();
}

async function submit(form: MiniElement | undefined) {
  assert.ok(form, "formulário não encontrado");
  const onSubmit = propsOf(form).onSubmit as ((ev: unknown) => void) | undefined;
  assert.equal(typeof onSubmit, "function", "onSubmit ausente no formulário");
  await act(async () => {
    onSubmit!({ preventDefault() {}, stopPropagation() {} });
  });
  await settle();
}

const all = (root: MiniNode, match: (el: MiniElement) => boolean) => elements(root, match);
const byLabel = (root: MiniNode, prefix: string) => all(root, (el) => (el.getAttribute("aria-label") ?? "").startsWith(prefix))[0];
const buttonByText = (root: MiniNode, needle: string) => all(root, (el) => el.localName === "button" && text(el).trim() === needle)[0];
// O React 19 grava `name`/`value` de <input>/<textarea> como PROPRIEDADE do nó (não atributo): lê os dois.
const nameOf = (el: MiniElement) => el.getAttribute("name") ?? ((el as unknown as { name?: unknown }).name as string | undefined) ?? null;
const byName = (root: MiniNode, name: string) => all(root, (el) => nameOf(el) === name)[0];
const tab = (root: MiniNode, label: string) => all(root, (el) => el.getAttribute("role") === "tab" && text(el).startsWith(label))[0];
const rows = (root: MiniNode) => all(root, (el) => el.localName === "tr" && el.getAttribute("class") === "pat-ab-row");
const detailRows = (root: MiniNode) => all(root, (el) => el.localName === "tr" && el.getAttribute("class") === "pat-ab-detail-row");
const rowFor = (root: MiniNode, needle: string) => rows(root).find((row) => text(row).includes(needle));
const dialog = (root: MiniNode) => all(root, (el) => el.getAttribute("role") === "dialog")[0];
const formsIn = (root: MiniNode) => all(root, (el) => el.localName === "form");
const submitButtons = (root: MiniNode) => all(root, (el) => el.localName === "button" && el.getAttribute("type") === "submit");
const countCalls = (method: string, pattern: RegExp) => calls.filter((c) => c.method === method && pattern.test(c.url)).length;
const pageRoot = (root: MiniNode) => all(root, (el) => el.hasAttribute("data-aparencia"))[0];
const appearanceKey = () => `techsol.aparencia.${TENANT_ID}.${mockSession.user.id}`;

async function mount(options: { permissions?: readonly string[]; role?: string; url?: string; override?: Override; guard?: boolean; appearance?: "A" | "B" | "C" } = {}) {
  seed(options.permissions ?? FINANCE, options.role);
  if (options.appearance) dom.storage.set(appearanceKey(), JSON.stringify({ financeiro: options.appearance }));
  installFetch(options.override);
  dom.intervals.length = 0;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const page = options.guard ? h(PermissionGuard, { permissions: ["financial_entries:read", "finance:read"] }, h(FinanceiroPage)) : h(FinanceiroPage);
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: [options.url ?? "/finance"] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, page)))));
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


// =============================== Classificação: os bytes do servidor ===============================

const CENTER = "11111111-1111-4111-8111-111111111111";
const CENTER_2 = "22222222-2222-4222-8222-222222222222";
const CENTER_OLD = "33333333-3333-4333-8333-333333333333";
const ORIGIN = "44444444-4444-4444-8444-444444444444";
const ORIGIN_2 = "55555555-5555-4555-8555-555555555555";
const PARTY = "66666666-6666-4666-8666-666666666666";
const item = (id: string, name: string, isActive = true) => ({ id, name, description: null, isActive, isGlobal: false, createdAt: "2026-01-01T12:00:00.000Z" });
const CENTERS = [item(CENTER, "Oficina"), item(CENTER_2, "Guincho"), item(CENTER_OLD, "Depósito antigo", false)];
const ORIGINS = [item(ORIGIN, "Remoção"), item(ORIGIN_2, "Diária")];
const WRITE = /\/classification$/;

type Behaviour = { classify?: () => Response; titles?: (url: URL) => Response | undefined };

function server(behaviour: Behaviour = {}): Override {
  return (call) => {
    const url = new URL(`http://x${call.url}`);
    const page = (items: readonly unknown[]) => json(200, { data: { items, pagination: { limit: 100, offset: 0, total: items.length } } });
    if (url.pathname === "/cost-centers") return page(CENTERS);
    if (url.pathname === "/financial-categories" && url.searchParams.get("kind") === "ORIGEM") return page(ORIGINS);
    if (url.pathname === "/financial-categories/suggestion") return json(200, { data: { costCenter: { id: CENTER_2, name: "Guincho" }, originCategory: { id: ORIGIN_2, name: "Diária" } } });
    if (call.method === "POST" && WRITE.test(url.pathname)) return behaviour.classify?.() ?? json(200, { data: { title_id: "t-vencido" } });
    if (call.method === "GET" && url.pathname === "/financial-titles") {
      const custom = behaviour.titles?.(url);
      if (custom) return custom;
      const items = (url.searchParams.get("direction") === "payable" ? PAYABLES : RECEIVABLES).map((row) => (row.id === "t-vencido" ? { ...row, partyId: PARTY } : row));
      return json(200, { items, pagination: { limit: 100, offset: 0, total: items.length } });
    }
    return undefined;
  };
}

const router: { search: string; navigate: ((delta: number) => void) | null } = { search: "", navigate: null };
function Probe() {
  router.search = useLocation().search;
  const navigate = useNavigate();
  router.navigate = (delta) => void navigate(delta);
  return null;
}

async function open(url: string, options: { permissions?: readonly string[]; appearance?: "A" | "B" | "C"; behaviour?: Behaviour } = {}) {
  const permissions = options.permissions ?? [...FINANCE, "cost_centers:read", "financial_categories:read"];
  seed(permissions);
  if (options.appearance) dom.storage.set(appearanceKey(), JSON.stringify({ financeiro: options.appearance }));
  installFetch(server(options.behaviour));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: ["/finance", url], initialIndex: 1 }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(React.Fragment, null, h(Probe), h(FinanceiroPage)))))));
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

const titleUrls = () => calls.filter((c) => c.method === "GET" && /^\/financial-titles\?/.test(c.url)).map((c) => new URL(`http://x${c.url}`).searchParams);
const chips = (root: MiniNode) => all(root, (el) => el.getAttribute("class") === "pat-filtro-chip").map((el) => text(el));
const writes = () => calls.filter((c) => c.method === "POST" && WRITE.test(c.url));
const classificationForm = (root: MiniNode) => formsIn(root).find((form) => text(form).includes("Salvar classificação"));
const optionTexts = (root: MiniNode, name: string) => all(byName(root, name), (el) => el.localName === "option").map((el) => text(el));
const valueOf = (root: MiniNode, name: string) => propsOf(byName(root, name)).value;

test("T-C4 link do centro de custo vira filtro do servidor, com o filtro nomeado, e sai com um clique", async () => {
  const view = await open(`/finance?classification=costCenter&classification_id=${CENTER}`);
  assert.ok(titleUrls().length > 0, "a lista foi pedida");
  assert.ok(titleUrls().every((q) => q.get("cost_center_id") === CENTER), "toda lista de títulos leva cost_center_id");
  assert.ok(chips(view.container).some((c) => c.includes("Centro de custo: Oficina")), `chip nomeado: ${chips(view.container).join(" | ")}`);
  calls.length = 0;
  await press(byLabel(view.container, "Remover o filtro Centro de custo"));
  assert.ok(!router.search.includes("classification"), `os dois parâmetros saem do endereço: ${router.search}`);
  assert.ok(titleUrls().length > 0 && titleUrls().every((q) => !q.has("cost_center_id")), "a lista volta sem filtro");
  assert.equal(chips(view.container).length, 0, "sem chip");
  calls.length = 0;
  await act(async () => router.navigate!(-1));
  await settle();
  assert.ok(router.search.includes(`classification_id=${CENTER}`), "voltar restaura o endereço");
  assert.ok(titleUrls().some((q) => q.get("cost_center_id") === CENTER), "voltar refaz a consulta filtrada");
  assert.ok(chips(view.container).some((c) => c.includes("Oficina")), "voltar restaura o filtro visível");
  await act(async () => router.navigate!(1));
  await settle();
  assert.ok(!router.search.includes("classification"), "avançar volta a ficar sem filtro");
  assert.equal(chips(view.container).length, 0, "sem chip depois de avançar");
  await view.unmount();
});

test("T-C4 link da origem filtra nas três aparências", async () => {
  for (const appearance of ["A", "B", "C"] as const) {
    const view = await open(`/finance?classification=origin&classification_id=${ORIGIN}`, { appearance });
    assert.ok(titleUrls().every((q) => q.get("origin_category_id") === ORIGIN) && titleUrls().length > 0, `consulta com origem na ${appearance}`);
    assert.ok(chips(view.container).some((c) => c.includes("Origem: Remoção")), `chip na ${appearance}: ${chips(view.container).join(" | ")}`);
    await view.unmount();
  }
});

test("T-C4 histórico bancário e endereço inválido avisam e não filtram em silêncio", async () => {
  for (const [url, notice] of [
    [`/finance?classification=history&classification_id=${ORIGIN}`, "Filtro por histórico bancário indisponível"],
    ["/finance?classification=costCenter&classification_id=abc", "O filtro deste endereço não é válido"],
    [`/finance?classification=outro&classification_id=${CENTER}`, "O filtro deste endereço não é válido"],
  ] as const) {
    const view = await open(url);
    assert.ok(text(view.container).includes(notice), `aviso em ${url}`);
    assert.ok(titleUrls().every((q) => !q.has("cost_center_id") && !q.has("origin_category_id") && !q.has("financial_category_id")), `sem filtro em ${url}`);
    await press(byLabel(view.container, "Remover o filtro"));
    assert.ok(!router.search.includes("classification") && !text(view.container).includes(notice), `removível em ${url}`);
    await view.unmount();
  }
});

test("T-C4 o bloco Sem centro de custo filtra no servidor e sai com um clique", async () => {
  const view = await open("/finance?aba=rec");
  calls.length = 0;
  await press(byLabel(view.container, "Sem centro de custo"));
  assert.ok(titleUrls().length > 0 && titleUrls().every((q) => q.get("without_cost_center") === "true"), "consulta sem centro");
  assert.ok(chips(view.container).some((c) => c.includes("Sem centro de custo")), "filtro visível");
  await press(byLabel(view.container, "Remover o filtro Sem centro de custo"));
  assert.ok(!router.search.includes("sem_centro"), "sai do endereço");
  await view.unmount();
});

test("T-C4 falha na consulta filtrada não mostra a lista sem filtro como se fosse a filtrada", async () => {
  const view = await open("/finance?aba=rec", { behaviour: { titles: (url) => (url.searchParams.has("without_cost_center") ? json(500, {}) : undefined) } });
  assert.ok(text(view.container).includes("Transportes Alfa"), "lista sem filtro carregada");
  await press(byLabel(view.container, "Sem centro de custo"));
  assert.ok(!text(view.container).includes("Transportes Alfa"), "linha antiga não aparece sob o filtro");
  assert.ok(text(view.container).includes("Não foi possível carregar os títulos"), "estado de erro");
  await view.unmount();
});

test("T-C1 o detalhe oferece só os itens ativos, grava os dois vínculos e atualiza a lista, nas três aparências", async () => {
  for (const appearance of ["A", "B", "C"] as const) {
    const view = await open("/finance?aba=rec", { appearance });
    await press(rowFor(view.container, "Transportes Alfa"));
    assert.ok(classificationForm(view.container), `formulário na ${appearance}`);
    assert.deepEqual(optionTexts(view.container, "centro-de-custo"), ["Selecione", "Oficina", "Guincho"], "inativo não é oferecido");
    assert.deepEqual(optionTexts(view.container, "origem"), ["Selecione", "Remoção", "Diária"]);
    assert.ok(calls.some((c) => c.url.startsWith("/financial-categories?kind=ORIGEM")), "origem pede só kind ORIGEM");
    await type(byName(view.container, "centro-de-custo"), CENTER);
    await type(byName(view.container, "origem"), ORIGIN);
    calls.length = 0;
    await submit(classificationForm(view.container));
    assert.equal(writes().length, 1, "uma gravação");
    assert.equal(writes()[0].url, "/financial-titles/t-vencido/classification");
    assert.deepEqual(Object.keys(writes()[0].body!).sort(), ["client_action_id", "cost_center_id", "origin_category_id"]);
    assert.equal(writes()[0].body!.cost_center_id, CENTER);
    assert.ok(titleUrls().length >= 2, "relê receber e pagar depois do sucesso");
    assert.ok(text(view.container).includes("Classificação salva."), "confirma");
    await view.unmount();
  }
});

test("T-C1 erro preserva a escolha; o reenvio repete a identificação e outra escolha gera outra", async () => {
  const view = await open("/finance?aba=rec", { behaviour: { classify: () => apiError(422, "period_closed") } });
  await press(rowFor(view.container, "Transportes Alfa"));
  await type(byName(view.container, "centro-de-custo"), CENTER);
  await type(byName(view.container, "origem"), ORIGIN);
  await submit(classificationForm(view.container));
  assert.equal(valueOf(view.container, "centro-de-custo"), CENTER, "centro preservado");
  assert.equal(valueOf(view.container, "origem"), ORIGIN, "origem preservada");
  assert.ok(all(view.container, (el) => el.getAttribute("role") === "alert").length > 0, "erro visível");
  await submit(classificationForm(view.container));
  await type(byName(view.container, "origem"), ORIGIN_2);
  await submit(classificationForm(view.container));
  const ids = writes().map((c) => c.body!.client_action_id);
  assert.equal(ids.length, 3);
  assert.equal(ids[0], ids[1], "reenvio do mesmo pedido repete a identificação");
  assert.notEqual(ids[1], ids[2], "pedido diferente leva outra");
  await view.unmount();
});

test("T-C1 quem só consulta não recebe os seletores; a chave do lado vale só no seu lado", async () => {
  const read = await open("/finance?aba=rec", { permissions: [...MANAGER, "cost_centers:read", "financial_categories:read"] });
  await press(rowFor(read.container, "Transportes Alfa"));
  assert.equal(classificationForm(read.container), undefined, "sem formulário");
  assert.equal(calls.filter((c) => c.url.startsWith("/cost-centers")).length, 0, "sem pedir as listas");
  await read.unmount();
  const side = await open("/finance?aba=rec", { permissions: [...MANAGER, "financial_payables:update", "cost_centers:read", "financial_categories:read"] });
  await press(rowFor(side.container, "Transportes Alfa"));
  assert.equal(classificationForm(side.container), undefined, "chave de pagar não classifica recebível");
  await press(tab(side.container, "A pagar"));
  await press(rowFor(side.container, "Posto Gama"));
  assert.ok(classificationForm(side.container), "classifica o pagável");
  await side.unmount();
});

test("T-C5 a sugestão só preenche os seletores; nada é gravado sem o clique em salvar", async () => {
  const view = await open("/finance?aba=rec");
  await press(rowFor(view.container, "Transportes Alfa"));
  const suggestionCall = calls.find((c) => c.url.startsWith("/financial-categories/suggestion"));
  assert.ok(suggestionCall?.url.includes(`party_id=${PARTY}`), "pede a sugestão da pessoa");
  assert.equal(writes().length, 0, "abrir não grava");
  assert.equal(valueOf(view.container, "centro-de-custo"), "", "não vem preenchido sozinho");
  await press(buttonByText(view.container, "Usar sugestão: Guincho · Diária"));
  assert.equal(valueOf(view.container, "centro-de-custo"), CENTER_2);
  assert.equal(valueOf(view.container, "origem"), ORIGIN_2);
  assert.equal(writes().length, 0, "aceitar a sugestão não grava");
  await submit(classificationForm(view.container));
  assert.equal(writes().length, 1, "grava com a confirmação");
  await view.unmount();
});
