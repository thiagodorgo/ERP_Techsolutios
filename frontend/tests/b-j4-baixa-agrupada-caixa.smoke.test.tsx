import { fixtureMenuResponse } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { withOpenBalance } from "./helpers/title-wire";

// B-J4-BAIXA-AGRUPADA-CAIXA (F4, T-J4-06) — a baixa agrupada no Financeiro REAL, no arnês de DOM mínimo do repositório
// (copiado de finance-page-live.test.tsx). A borda de rede (`fetch`) é o único dublê e responde com a forma do servidor.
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
      get length() { return storage.size; },
      key: (index: number) => [...storage.keys()][index] ?? null,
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
const { MemoryRouter, Route, Routes, useLocation } = await import("react-router-dom");
const { FinanceiroPage } = await import("../src/modules/finance/pages/FinanceiroPage");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { outstandingBatchPart } = await import("../src/modules/finance/settlement-batch/settlement-batch.logic");
const { toChequeDto, toChequeListDto } = await import("../../src/modules/cheques/cheque.dto");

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

// =============================== Dados fictícios ===============================

const TENANT_ID = "org-baixa";
const CASH_READ = ["charging:settle", "screen:impound_settlement", "screen:patios.cash"];
const BASE = ["screen:finance.receivables", "screen:finance.payables", "financial_entries:read", "financial_titles:read", "financial_accounts:read"];
const FULL = [...BASE, "financial_entries:create", "financial_entries:reverse", "financial_categories:read", "cheques:read", "cheques:create", "yard:read", ...CASH_READ];

const ACCOUNTS = {
  items: [
    { id: "acc-banco", name: "Banco do Brasil", kind: "bank", currency: "BRL", openingBalance: 0, status: "active", isActive: true, createdAt: "2026-01-01T12:00:00.000Z" },
    { id: "acc-caixa", name: "Caixa do Centro", kind: "cash", currency: "BRL", openingBalance: 0, status: "active", isActive: true, createdAt: "2026-01-01T12:00:00.000Z" },
  ],
  pagination: { limit: 100, offset: 0, total: 2 },
};
const title = (over: Record<string, unknown>) => ({
  id: "t-x",
  direction: "receivable",
  partyType: "customer",
  partyName: "Cliente",
  document: null,
  amount: 100,
  currency: "BRL",
  dueDate: "2026-12-20",
  paidAmount: 0,
  abatementAmount: 0,
  status: "open",
  competencia: "2026-12",
  yardId: "patio-centro",
  overdue: false,
  active: true,
  createdAt: "2026-12-01T12:00:00.000Z",
  ...over,
});
const TITLES = [
  title({ id: "t-1", document: "NF 101", partyName: "Transportes Alfa", amount: 300, overdue: true }),
  title({ id: "t-2", document: "NF 102", partyName: "Oficina Beta", amount: 200, paidAmount: 40, abatementAmount: 10, status: "partially_paid" }),
  title({ id: "t-3", document: "NF 103", partyName: "Posto Norte", amount: 80, yardId: "patio-norte" }),
  title({ id: "t-4", document: "NF 104", partyName: "Sem Patio Ltda", amount: 70, yardId: null }),
  title({ id: "t-5", document: "NF 105", partyName: "Quitado SA", amount: 90, paidAmount: 90, status: "paid" }),
  title({ id: "t-6", document: "BOL 9", partyName: "Fornecedor Gama", direction: "payable", partyType: "supplier", amount: 450 }),
];
const entry = (over: Record<string, unknown>) => ({
  id: "e-x",
  accountId: "acc-banco",
  titleId: null,
  direction: "in",
  amount: 10,
  currency: "BRL",
  paymentMethod: "pix",
  occurredAt: "2026-12-28T00:00:00.000Z",
  competencia: "2026-12",
  description: null,
  reversalOf: null,
  reconciled: false,
  active: true,
  yardId: "patio-centro",
  settlement_batch_id: null,
  createdAt: "2026-12-28T12:00:00.000Z",
  updatedAt: "2026-12-28T12:00:00.000Z",
  ...over,
});
const BATCH_ENTRIES = [
  entry({ id: "e-1", titleId: "t-1", amount: 300, settlement_batch_id: "lote-1" }),
  entry({ id: "e-2", titleId: "t-2", amount: 150, settlement_batch_id: "lote-1" }),
];
const cash = (yardId: string, yardName: string, openedAt: string | null) => ({
  yardId,
  yardName,
  accountName: "Caixa do Centro",
  problem: null,
  current: openedAt ? { id: `cx-${yardId}`, openedAt, openedBy: "Balcão", received: "0.00", expected: "100.00" } : null,
  previous: null,
  others: [],
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(withOpenBalance(body)), { status, headers: { "content-type": "application/json" } });
const apiError = (status: number, reason: string) => json(status, { error: { code: "FINANCIAL_SETTLEMENT_BATCH_ERROR", reason, message: reason } });
const BATCH_PATH = "/financial-title-settlement-batches";

type Call = { readonly method: string; readonly url: string; readonly body: Record<string, any> | null };
const calls: Call[] = [];
type Override = (call: Call) => Response | Promise<Response> | undefined;

function batchResponse(body: Record<string, any>, replayed = false) {
  const methods = body.titles.flatMap((item: any) => item.parts.map((part: any) => part.payment_method));
  const cheques = methods.filter((method: string) => method === "check");
  return json(replayed ? 200 : 201, {
    data: {
      id: "lote-1",
      yardId: body.yard_id,
      status: cheques.length ? "pending_cheque" : "settled",
      clientActionId: body.client_action_id,
      occurredAt: "2026-12-28T00:00:00.000Z",
      titleIds: body.titles.map((item: any) => item.financial_title_id),
      entryIds: BATCH_ENTRIES.slice(0, Math.min(2, methods.length - cheques.length)).map((item) => item.id),
      chequeIds: cheques.map((_: string, index: number) => `ch-${index}`),
      replayed,
    },
  });
}

function installFetch(override?: Override) {
  calls.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const menuResponse = fixtureMenuResponse(input, init?.method);
    if (menuResponse) return menuResponse;
    const url = String(input).replace(/^.*\/api\/v1/, "");
    const call: Call = { method: init?.method ?? "GET", url, body: init?.body ? JSON.parse(String(init.body)) : null };
    calls.push(call);
    const custom = override?.(call);
    if (custom) return custom;
    const parsed = new URL(`http://x${url}`);
    const path = parsed.pathname;
    if (call.method === "POST" && path === BATCH_PATH) return batchResponse(call.body!);
    if (call.method === "POST" && /\/reverse$/.test(path)) return json(201, { data: entry({ id: "e-rev", reversalOf: path.split("/")[2], direction: "out" }) });
    if (call.method !== "GET") return json(404, { error: { reason: "not_found" } });
    if (path === "/financial-accounts") return json(200, ACCOUNTS);
    if (/^\/financial-accounts\/[^/]+\/balance$/.test(path)) return json(200, { data: { accountId: path.split("/")[2], currency: "BRL", openingBalance: 0, in: 0, out: 0, balance: 0 } });
    if (path === "/financial-titles") {
      const items = TITLES.filter((item) => item.direction === parsed.searchParams.get("direction"));
      return json(200, { items, pagination: { limit: 100, offset: 0, total: items.length } });
    }
    if (/^\/financial-titles\/[^/]+$/.test(path)) return json(200, { data: TITLES.find((item) => item.id === path.split("/")[2]) });
    if (path === "/cheques") return json(200, toChequeListDto({ items: [], limit: 100, offset: 0, total: 0 }));
    if (path === "/financial-entries/reconciliation-policy") return json(200, { data: { canUnreconcile: false, delegatedToFinance: false } });
    if (path === "/financial-entries") return json(200, { items: [...BATCH_ENTRIES, entry({ id: "e-solto", description: "Avulso" })], pagination: { limit: 100, offset: 0, total: 3 } });
    if (/^\/financial-entries\/[^/]+$/.test(path) && !path.endsWith("aggregate")) return json(200, { data: BATCH_ENTRIES.find((item) => item.id === path.split("/")[2]) });
    if (path === "/financial-categories") return json(200, { data: { items: [{ id: "cat-1", kind: "HISTORICO", name: "Recebimento de cliente", isActive: true, isGlobal: false }], pagination: { limit: 100, offset: 0, total: 1 } } });
    if (path === "/yards") return json(200, { data: { items: [{ id: "patio-centro", name: "Pátio Centro", code: "C", isActive: true }, { id: "patio-norte", name: "Pátio Norte", code: "N", isActive: true }], pagination: { limit: 100, offset: 0, total: 2 } } });
    if (path === "/yard-cash-sessions") return json(200, { data: [cash("patio-centro", "Pátio Centro", "2026-12-28T11:02:00.000Z"), cash("patio-norte", "Pátio Norte", null)] });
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

const all = (root: MiniNode, match: (el: MiniElement) => boolean) => elements(root, match);
const byLabel = (root: MiniNode, prefix: string) => all(root, (el) => (el.getAttribute("aria-label") ?? "").startsWith(prefix))[0];
const buttonByText = (root: MiniNode, needle: string) => all(root, (el) => el.localName === "button" && text(el).trim() === needle)[0];
// O React 19 grava `name`/`value` de <input>/<textarea> como PROPRIEDADE do nó (não atributo): lê os dois.
const nameOf = (el: MiniElement) => el.getAttribute("name") ?? ((el as unknown as { name?: unknown }).name as string | undefined) ?? null;
const byName = (root: MiniNode, name: string) => all(root, (el) => (el.getAttribute("name") ?? (el as unknown as { name?: string }).name) === name)[0];
const buttonHas = (root: MiniNode, needle: string) => all(root, (el) => el.localName === "button" && text(el).includes(needle))[0];
const dialog = (root: MiniNode = dom.doc.body) => all(root, (el) => el.getAttribute("role") === "dialog")[0];
const rowFor = (needle: string) => all(dialog(), (el) => el.localName === "tr" && el.getAttribute("class") === "pat-ab-row" && text(el).includes(needle))[0];
const posts = () => calls.filter((call) => call.method === "POST" && call.url === BATCH_PATH);
const spaces = (value: string) => value.replace(/\u00a0/g, " ");

async function mount(options: { permissions?: readonly string[]; override?: Override; appearance?: "A" | "B" | "C"; keepStorage?: boolean } = {}) {
  const kept = options.keepStorage ? [...dom.storage].filter(([key]) => key.startsWith("baixa-agrupada:")) : [];
  await act(async () => seed(options.permissions ?? FULL));
  for (const [key, value] of kept) dom.storage.set(key, value);
  if (options.appearance) dom.storage.set(`techsol.aparencia.${TENANT_ID}.${mockSession.user.id}`, JSON.stringify({ financeiro: options.appearance }));
  installFetch(options.override);
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: ["/finance"] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(React.Fragment, null, h(Routes, null, h(Route, { path: "/finance", element: h(FinanceiroPage) }), h(Route, { path: "*", element: null })), h(Where)))))));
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
function Where() {
  const location = useLocation();
  return h("output", { "aria-label": "endereço" }, `${location.pathname}${location.search}`);
}

const check = async (label: string, root?: MiniNode) => {
  const box = byLabel(dialog(root), `Marcar ${label}`);
  assert.ok(box, `caixa de marcar "${label}"`);
  await act(async () => (propsOf(box).onChange as (event: unknown) => void)({ target: { checked: true }, currentTarget: { checked: true } }));
  await settle();
};
const pick = async (name: string, value: string, root?: MiniNode) => {
  const field = byName(dialog(root), name);
  assert.ok(field, `campo ${name}`);
  await type(field, value);
};
async function openWith(labels: readonly string[], root: MiniNode = dom.doc.body) {
  await press(buttonHas(root, "Baixa agrupada"));
  await pick("patio", "patio-centro", root);
  for (const label of labels) await check(label, root);
  await press(buttonByText(dialog(root), "Continuar"));
}
async function fillCommon(method = "pix", account = "acc-banco", root?: MiniNode) {
  await pick("meio", method, root);
  await pick("conta", account, root);
  await pick("historico", "cat-1", root);
}
const confirm = (root?: MiniNode) => buttonByText(dialog(root), "Confirmar baixa");

// =============================== Casos ===============================

test("J1-01a · falha ao guardar o envio impede a baixa", async () => {
  let savedAction: string | undefined;
  const page = await mount({
    override: (call) => {
      if (call.method === "POST" && call.url === BATCH_PATH) {
        const saved = [...dom.storage].find(([key]) => key.startsWith("baixa-agrupada:"));
        savedAction = saved && JSON.parse(saved[1]).body.client_action_id;
      }
    },
  });
  const storage = globalThis.window.localStorage;
  const originalSetItem = storage.setItem;
  try {
    await openWith(["NF 101"]);
    await fillCommon();
    storage.setItem = (key, value) => {
      if (key.startsWith("baixa-agrupada:")) throw new Error("armazenamento indisponível");
      originalSetItem.call(storage, key, value);
    };
    await press(confirm());
    assert.equal(posts().length, 0, "sem chave guardada, não envia");
    assert.match(text(dialog()), /A baixa não foi feita.*navegador.*guardar/);

    storage.setItem = () => undefined;
    await press(confirm());
    assert.equal(posts().length, 0, "armazenamento que descarta a gravação também bloqueia o envio");

    storage.setItem = originalSetItem;
    await press(confirm());
    assert.equal(posts().length, 1);
    assert.ok(savedAction, "a chave já existe quando o POST começa");
    assert.equal(posts()[0].body?.client_action_id, savedAction);
  } finally {
    storage.setItem = originalSetItem;
    await page.unmount();
  }
});

test("T-J4-06 · fluxo inteiro: marca, distribui, confirma e mostra o lote relido do servidor", async () => {
  const { unmount } = await mount();
  try {
    await openWith(["NF 101", "NF 102"]);
    assert.equal(calls.filter((call) => /^\/financial-titles\/t-[12]$/.test(call.url)).length, 2, "relê cada parcela antes de distribuir");
    assert.match(spaces(text(dialog())), /R\$ 150,00/, "o saldo desconta o já pago e o abatimento");
    assert.doesNotMatch(spaces(text(dialog())), /R\$ 450,00/, "a tela não soma os saldos");
    await fillCommon();
    await press(confirm());
    assert.equal(posts().length, 1);
    const body = posts()[0].body!;
    assert.equal(body.yard_id, "patio-centro");
    assert.equal(body.direction, "in");
    assert.ok(body.client_action_id && body.occurred_at, "identificação e data fixas no corpo");
    assert.deepEqual(body.titles, [
      { financial_title_id: "t-1", parts: [{ amount: 300, payment_method: "pix", account_id: "acc-banco", financial_category_id: "cat-1" }] },
      { financial_title_id: "t-2", parts: [{ amount: 150, payment_method: "pix", account_id: "acc-banco", financial_category_id: "cat-1" }] },
    ]);
    assert.ok(calls.some((call) => call.url === "/financial-entries/e-1") && calls.some((call) => call.url === "/financial-entries/e-2"), "relê os lançamentos do lote");
    assert.match(text(dialog()), /Baixa registrada/);
    assert.ok(rowFor("NF 101") && rowFor("NF 102"), "o lote aparece por parcela");
    assert.equal([...dom.storage.keys()].some((key) => key.startsWith("baixa-agrupada:")), false, "envio resolvido não fica guardado");
  } finally {
    await unmount();
  }
});

test("só parcelas em aberto do mesmo pátio e tipo; as sem pátio são contadas, e trocar o tipo limpa a escolha", async () => {
  const { unmount } = await mount();
  try {
    await press(buttonHas(dom.doc.body, "Baixa agrupada"));
    await pick("patio", "patio-centro");
    assert.ok(rowFor("NF 101") && rowFor("NF 102"), "parcelas do pátio");
    for (const other of ["NF 103", "NF 104", "NF 105", "BOL 9"]) assert.equal(rowFor(other), undefined, `${other} fica fora`);
    assert.match(text(dialog()), /1 parcela em aberto sem pátio/);
    await check("NF 101");
    assert.match(text(dialog()), /1 parcela marcada/);
    await press(buttonByText(dialog(), "A pagar"));
    assert.ok(rowFor("BOL 9"), "a pagar do mesmo pátio");
    assert.match(text(dialog()), /Nenhuma parcela marcada/);
    assert.equal(propsOf(buttonByText(dialog(), "Continuar")).disabled, true);
  } finally {
    await unmount();
  }
});

test("dinheiro e cartão dividem uma parcela; o cheque é um por parcela e sem histórico", async () => {
  const { unmount } = await mount();
  try {
    await openWith(["NF 101", "NF 102"]);
    await fillCommon();
    await press(rowFor("NF 101"));
    await pick("modo", "dividir");
    await pick("valor-1", "100,10");
    await pick("meio-1", "cash");
    await pick("conta-1", "acc-caixa");
    await pick("meio-2", "card");
    await pick("conta-2", "acc-banco");
    assert.match(spaces(text(dialog())), /R\$ 199,90/, "o restante da parcela");
    await press(rowFor("NF 102"));
    await pick("modo", "cheque");
    await pick("cheque-numero", "000123");
    await pick("cheque-banco", "Banco Exemplo");
    await pick("cheque-conta", "acc-banco");
    assert.equal(propsOf(confirm()).disabled, true, "sem À vista ou Bom para não envia");
    await pick("cheque-liquidacao", "sight");
    await press(confirm());
    assert.deepEqual(posts()[0].body!.titles, [
      {
        financial_title_id: "t-1",
        parts: [
          { amount: 100.1, payment_method: "cash", account_id: "acc-caixa", financial_category_id: "cat-1" },
          { amount: 199.9, payment_method: "card", account_id: "acc-banco", financial_category_id: "cat-1" },
        ],
      },
      { financial_title_id: "t-2", parts: [{ amount: 150, payment_method: "check", account_id: "acc-banco", cheque: { bank: "Banco Exemplo", cheque_number: "000123", is_sight: true } }] },
    ]);
    assert.match(text(dialog()), /1 cheque aguardando compensação/);
  } finally {
    await unmount();
  }
});

test("sem a permissão de registrar cheque, a opção de cheque não aparece", async () => {
  const { unmount } = await mount({ permissions: FULL.filter((permission) => permission !== "cheques:create") });
  try {
    await openWith(["NF 101"]);
    await press(rowFor("NF 101"));
    const options = all(byName(dialog(), "modo"), (el) => el.localName === "option").map((el) => el.getAttribute("value"));
    assert.deepEqual(options, ["padrao", "outro", "dividir"]);
  } finally {
    await unmount();
  }
});

test("durante o envio o botão trava: dois cliques, um envio", async () => {
  let release!: (response: Response) => void;
  const { unmount } = await mount({ override: (call) => (call.url === BATCH_PATH ? new Promise<Response>((resolve) => (release = resolve)) : undefined) });
  try {
    await openWith(["NF 101"]);
    await fillCommon();
    const click = propsOf(confirm()).onClick as () => void;
    await act(async () => {
      click();
      click();
    });
    await settle();
    assert.equal(posts().length, 1, "um envio só");
    assert.equal(propsOf(buttonHas(dialog(), "Registrando")).disabled, true);
    release(batchResponse(posts()[0].body!));
    await settle();
    assert.match(text(dialog()), /Baixa registrada/);
  } finally {
    await unmount();
  }
});

test("resposta incerta: guarda o envio, reabre nele e repete o MESMO corpo com a mesma identificação", async () => {
  const lost: Override = (call) => (call.url === BATCH_PATH ? Promise.reject(new TypeError("fetch failed")) : undefined);
  const first = await mount({ override: lost });
  let sent = "";
  try {
    await openWith(["NF 101", "NF 102"]);
    await fillCommon();
    await press(confirm());
    sent = JSON.stringify(posts()[0].body);
    assert.match(text(dialog()), /Não deu para confirmar/);
    assert.equal(confirm(), undefined, "a distribuição fica travada");
  } finally {
    await first.unmount();
  }
  const second = await mount({ keepStorage: true, override: (call) => (call.url === BATCH_PATH ? batchResponse(call.body!, true) : undefined) });
  try {
    await press(buttonHas(dom.doc.body, "Baixa agrupada"));
    assert.match(text(dialog()), /Não deu para confirmar/, "o envio em dúvida volta ao reabrir");
    await press(buttonByText(dialog(), "Conferir e concluir"));
    assert.equal(JSON.stringify(posts()[0].body), sent, "corpo e identificação iguais");
    assert.match(text(dialog()), /já estava registrada/);
  } finally {
    await second.unmount();
  }
});

for (const secondLost of [false, true]) {
  test("J1-01c · duas abas, B " + (secondLost ? "também perde a resposta" : "conclui"), async () => {
    const received = new Set<string>();
    const first = await mount();
    const second = await mount({
      keepStorage: true,
      override: (call) => {
        if (call.url !== BATCH_PATH) return undefined;
        const key = call.body!.client_action_id as string;
        if (received.has(key)) return batchResponse(call.body!, true);
        received.add(key);
        const isA = call.body!.titles[0].financial_title_id === "t-1";
        return isA || secondLost ? Promise.reject(new TypeError("fetch failed")) : batchResponse(call.body!);
      },
    });
    try {
      await openWith(["NF 101"], first.container);
      await fillCommon("pix", "acc-banco", first.container);
      await openWith(["NF 102"], second.container);
      await fillCommon("pix", "acc-banco", second.container);

      await press(confirm(first.container));
      await press(confirm(second.container));
      const [sentA, sentB] = posts().map(({ body }) => body!);
      assert.notEqual(sentA.client_action_id, sentB.client_action_id);
      if (!secondLost) {
        assert.match(text(dialog(second.container)), /Baixa registrada/);
        assert.equal(buttonByText(dialog(second.container), "Fazer outra baixa"), undefined);
      }
      await press(buttonByText(dialog(second.container), secondLost ? "Deixar para depois" : "Fechar"));
      await press(buttonHas(second.container, "Baixa agrupada"));

      const reopened = () => dialog(second.container);
      assert.equal(Boolean(buttonByText(reopened(), "Nova baixa")), false, text(reopened()));
      assert.match(text(reopened()), /Não deu para confirmar.*NF 101/);
      assert.equal([...dom.storage.keys()].filter((key) => key.startsWith(savedKey + ":")).length, secondLost ? 2 : 1);
      assert.ok(dom.storage.get(savedKey + ":" + sentA.client_action_id));
      assert.equal(dom.storage.has(savedKey + ":" + sentB.client_action_id), secondLost);
      assert.equal(/NF 102/.test(text(reopened())), secondLost, "só lista os envios em dúvida");
      await press(buttonByText(reopened(), "Conferir e concluir"));
      assert.deepEqual(posts().at(-1)?.body, sentA);
      assert.match(text(reopened()), /já estava registrada/);
      assert.equal(dom.storage.has(savedKey + ":" + sentA.client_action_id), false);

      if (secondLost) {
        assert.equal(buttonByText(reopened(), "Fazer outra baixa"), undefined);
        await press(buttonByText(reopened(), "Conferir baixas pendentes"));
        assert.match(text(reopened()), /NF 102/);
        assert.doesNotMatch(text(reopened()), /NF 101/);
        await press(buttonByText(reopened(), "Conferir e concluir"));
        assert.deepEqual(posts().at(-1)?.body, sentB);
      }
      assert.ok(buttonByText(reopened(), "Fazer outra baixa"));
    } finally {
      await second.unmount();
      await first.unmount();
    }
  });
}

const chequeReadCases = [
  ["registered", "Registrado"],
  ["deposited", "Depositado"],
  ["cleared", "Compensado"],
  ["bounced", "Devolvido"],
  ["cancelled", "Cancelado"],
  ["indisponível", "Situação do cheque não conferida"],
  ["sem permissão", "Situação do cheque não conferida"],
] as const;

for (const [status, expected] of chequeReadCases) {
  test("J1-01d · situação do cheque após reenvio: " + status, async () => {
    const canRead = status !== "sem permissão";
    const page = await mount({
      permissions: canRead ? FULL : FULL.filter((permission) => permission !== "cheques:read"),
      override: (call) => {
        if (call.url === BATCH_PATH) return batchResponse(call.body!, true);
        if (call.url !== "/cheques/ch-0") return undefined;
        if (status === "indisponível" || status === "sem permissão") return apiError(503, "unavailable");
        return json(200, { data: toChequeDto({ ...batchCheque, id: "ch-0", status }) });
      },
    });
    try {
      const saved = saveBatch("in", true);
      await press(buttonHas(page.container, "Baixa agrupada"));
      await press(buttonByText(dialog(), "Conferir e concluir"));
      assert.deepEqual(posts()[0].body, JSON.parse(saved).body);
      assert.match(text(dialog()), /já estava registrada/);
      assert.match(text(dialog()), new RegExp(expected));
      assert.doesNotMatch(text(dialog()), /aguard(?:a|ando) compensação/);
      assert.equal(calls.some((call) => call.url === "/cheques/ch-0"), canRead);
    } finally {
      await page.unmount();
    }
  });
}

test("J1-01 · recusa da consulta conserva a chave de cheque com resposta perdida", async () => {
  let attempt = 0;
  const { unmount } = await mount({
    override: (call) => {
      if (call.url !== BATCH_PATH) return undefined;
      attempt += 1;
      if (attempt === 1) return Promise.reject(new TypeError("fetch failed"));
      return attempt === 2 ? apiError(403, "cheque_create_forbidden") : batchResponse(call.body!, true);
    },
  });
  try {
    await openWith(["NF 101"]);
    await press(rowFor("NF 101"));
    await pick("modo", "cheque");
    await pick("cheque-numero", "000123");
    await pick("cheque-banco", "Banco Exemplo");
    await pick("cheque-conta", "acc-banco");
    await pick("cheque-liquidacao", "sight");
    await press(confirm());
    const savedEntry = [...dom.storage].find(([key]) => key.startsWith(savedKey + ":"));
    assert.ok(savedEntry);
    const [entryKey, saved] = savedEntry;
    await press(buttonByText(dialog(), "Conferir e concluir"));
    assert.match(text(dialog()), /Não deu para confirmar/);
    assert.equal(dom.storage.get(entryKey), saved);
    assert.equal(Boolean(buttonByText(dialog(), "Desistir deste envio")), false, "403 não autoriza descartar o pedido");
    assert.equal(confirm(), undefined);
    await press(buttonByText(dialog(), "Deixar para depois"));
    await press(buttonHas(dom.doc.body, "Baixa agrupada"));
    await press(buttonByText(dialog(), "Conferir e concluir"));
    assert.deepEqual(posts().map(({ body }) => body), Array.from({ length: 3 }, () => JSON.parse(saved).body));
    assert.match(text(dialog()), /já estava registrada/);
    assert.equal(dom.storage.has(entryKey), false);
  } finally {
    await unmount();
  }
});

test("J1-01 · tabela de resultados da consulta do mesmo pedido", async () => {
  const outcomes: readonly (readonly [string, Override, "guardar" | "reauth" | "recusado" | "gravado"])[] = [
    ["401", () => apiError(401, "unauthorized"), "reauth"],
    ["403", () => apiError(403, "direction_forbidden"), "guardar"],
    ["400 antes de consultar a chave", () => apiError(400, "invalid_financial_category_reference"), "guardar"],
    ["408", () => apiError(408, "request_timeout"), "guardar"],
    ["503 com motivo conhecido", () => apiError(503, "settlement_batch_timeout"), "guardar"],
    ["queda", () => Promise.reject(new TypeError("fetch failed")), "guardar"],
    ["tempo esgotado", () => Promise.reject(new DOMException("Timeout", "TimeoutError")), "guardar"],
    ["JSON ilegível", () => new Response("{", { status: 200 }), "guardar"],
    ["erro ilegível", () => new Response("{", { status: 422 }), "guardar"],
    ["sucesso incompleto", (call) => json(200, { data: { id: "lote-1", clientActionId: call.body!.client_action_id } }), "guardar"],
    ["outra chave", () => batchResponse({ client_action_id: "outro-envio", titles: [] }, true), "guardar"],
    ["409 concorrente na repetição", () => apiError(409, "ledger_conflict_retry"), "guardar"],
    ["409 desconhecido", () => apiError(409, "unknown_conflict"), "guardar"],
    ["recusa definitiva", () => apiError(422, "settlement_amount_mismatch"), "recusado"],
    ["colisão definitiva", () => apiError(409, "client_action_collision"), "recusado"],
    ["gravado", (call) => batchResponse(call.body!), "gravado"],
    ["já gravado", (call) => batchResponse(call.body!, true), "gravado"],
  ];
  for (const [label, response, action] of outcomes) {
    const page = await mount({ override: (call) => call.url === BATCH_PATH ? response(call) : undefined });
    let saved: string;
    try {
      saved = saveBatch("in", true);
      await press(buttonHas(dom.doc.body, "Baixa agrupada"));
      await press(buttonByText(dialog(), "Conferir e concluir"));
      assert.deepEqual(posts().map(({ body }) => body), [JSON.parse(saved).body], label);
      const entryKey = savedKey + ":" + JSON.parse(saved).body.client_action_id;
      assert.equal(dom.storage.has(savedKey), false, label);
      assert.equal(dom.storage.get(entryKey), action === "guardar" || action === "reauth" ? saved : undefined, label);
      if (action !== "reauth") {
        assert.equal(Boolean(buttonByText(dialog(), "Desistir deste envio")), false, label);
        assert.equal(/Não deu para confirmar/.test(text(dialog())), action === "guardar", label);
        assert.equal(/Baixa registrada|já estava registrada/.test(text(dialog())), action === "gravado", label);
        if (action === "recusado") assert.match(text(dialog()), /Confira|confira/, label);
      }
    } finally {
      await page.unmount();
    }
    if (action === "reauth") {
      const signedIn = await mount({ keepStorage: true });
      try {
        await press(buttonHas(dom.doc.body, "Baixa agrupada"));
        assert.match(text(dialog()), /Não deu para confirmar/, label);
        assert.equal(dom.storage.get(savedKey + ":" + JSON.parse(saved).body.client_action_id), saved, label);
        assert.ok(buttonByText(dialog(), "Conferir e concluir"), label);
      } finally {
        await signedIn.unmount();
      }
    }
  }
});

test("409: relê as parcelas antes de liberar; se a releitura falha, o envio fica travado até conferir", async () => {
  let refused = false;
  let broken = true;
  const { unmount } = await mount({
    override: (call) => {
      if (call.url === BATCH_PATH && !refused) {
        refused = true;
        return apiError(409, "ledger_conflict_retry");
      }
      if (refused && call.url === "/financial-titles/t-1") {
        return broken ? apiError(500, "x") : json(200, { data: { ...TITLES[0], paidAmount: 100, status: "partially_paid" } });
      }
      return undefined;
    },
  });
  try {
    await openWith(["NF 101", "NF 102"]);
    await fillCommon();
    await press(confirm());
    assert.equal(confirm(), undefined, "sem releitura não há novo envio");
    broken = false;
    await press(buttonByText(dialog(), "Conferir de novo"));
    assert.match(spaces(text(rowFor("NF 101"))), /R\$ 200,00/, "o saldo novo do servidor");
    await press(confirm());
    assert.equal(posts().length, 2);
    assert.equal(posts()[1].body!.client_action_id, posts()[0].body!.client_action_id, "mesma identificação");
    assert.equal(posts()[1].body!.titles[0].parts[0].amount, 200);
  } finally {
    await unmount();
  }
});

test("dinheiro sem caixa aberto: a recusa do servidor vira frase clara e atalho para o caixa daquele pátio", async () => {
  const { container, unmount } = await mount({ override: (call) => (call.url === BATCH_PATH ? apiError(422, "cash_session_required") : undefined) });
  try {
    await openWith(["NF 101"]);
    await fillCommon("cash", "acc-caixa");
    await press(confirm());
    assert.match(text(dialog()), /caixa deste pátio está fechado/i);
    await press(buttonByText(dialog(), "Abrir o Caixa"));
    assert.equal(text(byLabel(container, "endereço")), "/patios/caixa?patio=patio-centro");
  } finally {
    await unmount();
  }
});

test("CA-08/10: a baixa em dinheiro consulta o caixa da conta escolhida", async () => {
  const page = await mount({
    override: (call) => {
      const url = new URL(call.url, "http://local");
      if (url.pathname !== "/financial-cash-sessions/current") return;
      const account = url.searchParams.get("account_id");
      assert.equal(url.searchParams.get("yard_id"), "patio-centro");
      return json(200, { data: account === "acc-caixa" ? null : { id: "caixa-banco" } });
    },
  });
  try {
    await openWith(["NF 101"]);
    await fillCommon("cash", "acc-caixa");
    assert.match(text(dialog()), /conta selecionada sem caixa aberto/i);
    await pick("conta", "acc-banco");
    assert.doesNotMatch(text(dialog()), /conta selecionada sem caixa aberto/i);
    const queried = calls.filter(({ url }) => url.startsWith("/financial-cash-sessions/current"));
    assert.deepEqual(queried.map(({ url }) => new URL(url, "http://local").searchParams.get("account_id")), ["acc-caixa", "acc-banco"]);
    assert.equal(posts().length, 0, "a checagem de caixa não registra a baixa");
  } finally {
    await page.unmount();
  }
});

test("sem permissão a ação não aparece, e o Caixa do dia só para quem pode vê-lo", async () => {
  const reader = await mount({ permissions: BASE });
  try {
    assert.equal(buttonHas(reader.container, "Baixa agrupada"), undefined);
    assert.equal(buttonHas(reader.container, "Caixa do dia"), undefined);
    assert.equal(calls.some((call) => call.url.startsWith("/yard-cash-sessions")), false, "não consulta o que não pode ver");
  } finally {
    await reader.unmount();
  }
  for (const appearance of ["A", "B", "C"] as const) {
    const page = await mount({ appearance });
    try {
      assert.ok(buttonHas(page.container, "Baixa agrupada"), `aparência ${appearance}`);
      assert.match(text(buttonHas(page.container, "Pátio Centro")), /aberto/i);
      assert.match(text(buttonHas(page.container, "Pátio Norte")), /fechado/i);
      await press(buttonHas(page.container, "Pátio Norte"));
      assert.equal(text(byLabel(page.container, "endereço")), "/patios/caixa?patio=patio-norte");
    } finally {
      await page.unmount();
    }
  }
});

test("baixas feitas: agrupa os lançamentos do lote e estorna um a um só com a permissão", async () => {
  for (const allowed of [true, false]) {
    const { unmount } = await mount({ permissions: allowed ? FULL : FULL.filter((permission) => permission !== "financial_entries:reverse") });
    try {
      await press(buttonHas(dom.doc.body, "Baixa agrupada"));
      await press(buttonByText(dialog(), "Baixas feitas"));
      const row = rowFor("Pátio Centro");
      assert.ok(row, "linha da baixa");
      assert.match(text(row), /2 lançamentos.*Registrada/);
      assert.doesNotMatch(text(dialog()), /Avulso/);
      await press(row);
      await press(rowFor("NF 101"));
      assert.equal(Boolean(buttonByText(dialog(), "Estornar")), allowed, "estorno segue a permissão");
      if (allowed) {
        await press(buttonByText(dialog(), "Estornar"));
        assert.equal(calls.some((call) => call.url.endsWith("/reverse")), false, "pede confirmação antes");
        await press(buttonByText(dialog(), "Confirmar estorno"));
        assert.equal(calls.filter((call) => call.method === "POST" && call.url === "/financial-entries/e-1/reverse").length, 1);
      }
    } finally {
      await unmount();
    }
  }
});

const batchPartCases = [
  ["cash", false, "Dinheiro a estornar"],
  ["cash", true, null],
  ["pix", false, "Pix a estornar"],
  ["pix", true, null],
  ["pending", false, "aguardando compensação"],
  ["pending", true, null],
  ["cleared", false, "compensado, falta estornar"],
  ["cleared", true, null],
  ["bounced", false, "devolvido sem estorno"],
  ["bounced", true, null],
  ["cancelled", false, "cancelado sem estorno"],
  ["cancelled", true, null],
] as const;

for (const [kind, reversed, expected] of batchPartCases) {
  test(`J1-01b · componente ${kind} ${reversed ? "estornado" : "sem estorno"}`, () => {
    assert.equal(outstandingBatchPart(kind, reversed), expected);
  });
}

const batchCheque = {
  id: "ch-1", tenantId: TENANT_ID, accountId: "acc-banco", titleId: "t-2", direction: "received", amount: 150,
  chequeNumber: "000123", bank: "Banco Exemplo", currency: "BRL", settlementBatchId: "lote-1", yardId: "patio-centro",
  createdAt: new Date("2026-12-28T12:00:00.000Z"), updatedAt: new Date("2026-12-28T12:00:00.000Z"),
};

for (const chequeCase of ["pendente", "compensado", "devolvido com estorno", "sem acesso", "lista parcial"] as const) {
  test(`J1-01b · histórico do Pix estornado com cheque ${chequeCase}`, async () => {
    const canReadCheques = chequeCase !== "sem acesso";
    const bounced = chequeCase === "devolvido com estorno";
    const cleared = chequeCase === "compensado" || bounced;
    const cheque = {
      ...batchCheque,
      status: bounced ? "bounced" : cleared ? "cleared" : "deposited",
      ...(cleared && { clearedEntryId: "e-cheque" }),
      ...(bounced && { bounceEntryId: "e-devolucao" }),
    };
    const page = await mount({
      permissions: canReadCheques ? FULL : FULL.filter((permission) => permission !== "cheques:read"),
      override: (call) => {
        const url = new URL(call.url, "http://localhost");
        if (url.pathname === "/financial-entries") {
          const items = [BATCH_ENTRIES[0], entry({ id: "e-rev", direction: "out", reversalOf: "e-1" })];
          if (cleared) items.push(entry({ id: "e-cheque", titleId: "t-2", paymentMethod: "check" }));
          if (bounced) items.push(entry({ id: "e-devolucao", direction: "out", paymentMethod: "check" }));
          return json(200, { items, pagination: { limit: 100, offset: 0, total: items.length } });
        }
        if (url.pathname === "/cheques") {
          if (chequeCase === "pendente") {
            const offset = Number(url.searchParams.get("offset") ?? 0);
            const items = offset === 0 ? [{ ...cheque, id: "ch-avulso", settlementBatchId: undefined }] : [cheque];
            return json(200, toChequeListDto({ items, limit: 1, offset, total: 2 }));
          }
          const partial = chequeCase === "lista parcial";
          return json(200, toChequeListDto({ items: partial ? [] : [cheque], limit: 100, offset: 0, total: 1 }));
        }
      },
    });
    try {
      await press(buttonHas(dom.doc.body, "Baixa agrupada"));
      await press(buttonByText(dialog(), "Baixas feitas"));
      await press(rowFor("Pátio Centro"));
      await press(rowFor("NF 101"));
      assert.equal(buttonByText(dialog(), "Estornar"), undefined);
      const row = text(rowFor("Pátio Centro"));
      if (chequeCase === "pendente" || chequeCase === "compensado") {
        assert.match(row, /Estornada em parte$/);
        const detail = chequeCase === "pendente" ? /aguardando compensação/ : /compensado, falta estornar/;
        assert.match(text(byLabel(dialog(), "Componentes sem estorno")), /Cheque 000123/);
        assert.match(text(byLabel(dialog(), "Componentes sem estorno")), detail);
      } else if (bounced) {
        assert.match(row, /Estornada$/);
        assert.equal(byLabel(dialog(), "Componentes sem estorno"), undefined);
      } else {
        assert.match(row, /Situação ainda não conferida$/);
        assert.doesNotMatch(text(dialog()), /Cheque 000123/);
      }
      assert.equal(calls.some((call) => call.url.startsWith("/cheques?")), canReadCheques);
    } finally {
      await page.unmount();
    }
  });
}

test("J1-01f · extrato parcial não declara quantidade nem situação do lote ou oferece estorno", async () => {
  const firstPage = [
    BATCH_ENTRIES[0],
    entry({ id: "e-rev", reversalOf: "e-1", direction: "out" }),
    BATCH_ENTRIES[1],
    ...Array.from({ length: 97 }, (_, index) => entry({ id: "e-avulso-" + index })),
  ];
  const page = await mount({
    override: (call) => {
      const url = new URL(call.url, "http://localhost");
      if (call.method !== "GET" || url.pathname !== "/financial-entries") return undefined;
      const offset = Number(url.searchParams.get("offset") ?? 0);
      if (offset > 0) return apiError(503, "unavailable");
      return json(200, { items: firstPage, pagination: { limit: 100, offset, total: 101 } });
    },
  });
  try {
    await press(buttonHas(dom.doc.body, "Baixa agrupada"));
    await press(buttonByText(dialog(), "Baixas feitas"));
    const row = rowFor("Pátio Centro");
    assert.ok(row);
    assert.doesNotMatch(text(row), /2 lançamentos|Estornada|Registrada/);
    assert.match(text(row), /Situação ainda não conferida/);
    assert.match(text(dialog()), /Parcial: 100 de 101 carregados/);
    await press(row);
    assert.match(text(rowFor("NF 101")), /Estornado/);
    assert.match(text(rowFor("NF 102")), /Situação ainda não conferida/);
    assert.equal(byLabel(dialog(), "Componentes sem estorno"), undefined);
    await press(rowFor("NF 102"));
    assert.equal(buttonByText(dialog(), "Estornar"), undefined);
    assert.ok(calls.some(({ url }) => url.startsWith("/financial-entries?") && url.includes("offset=100")));
  } finally {
    await page.unmount();
  }
});

test("J1-01f · histórico confere o estorno na segunda página antes de afirmar a situação", async () => {
  const firstPage = [
    ...BATCH_ENTRIES,
    entry({ id: "e-rev-1", reversalOf: "e-1", direction: "out" }),
    ...Array.from({ length: 97 }, (_, index) => entry({ id: "e-avulso-" + index })),
  ];
  let finishPage: (response: Response) => void = () => assert.fail("segunda página não solicitada");
  const secondPage = new Promise<Response>((resolve) => { finishPage = resolve; });
  const page = await mount({
    override: (call) => {
      const url = new URL(call.url, "http://localhost");
      if (call.method !== "GET" || url.pathname !== "/financial-entries") return undefined;
      const offset = Number(url.searchParams.get("offset") ?? 0);
      // O extrato ao fundo lê a mesma página: cada leitura recebe o seu corpo.
      return offset === 100 ? secondPage.then((response) => response.clone()) : json(200, { items: firstPage, pagination: { limit: 100, offset: 0, total: 101 } });
    },
  });
  try {
    await press(buttonHas(dom.doc.body, "Baixa agrupada"));
    await press(buttonByText(dialog(), "Baixas feitas"));
    const before = text(dialog());
    await act(async () => finishPage(json(200, {
      items: [entry({ id: "e-rev-2", reversalOf: "e-2", direction: "out" })],
      pagination: { limit: 100, offset: 100, total: 101 },
    })));
    await settle();
    const row = rowFor("Pátio Centro");
    assert.match(text(row), /2 lançamentos.*Estornada$/);
    assert.match(before, /Situação ainda não conferida/);
    assert.doesNotMatch(before, /Estornada em parte|a estornar/);
    await press(row);
    assert.match(spaces(text(rowFor("NF 102"))), /R\$ 150,00.*Estornado/);
    assert.equal(byLabel(dialog(), "Componentes sem estorno"), undefined);
    await press(rowFor("NF 102"));
    assert.equal(buttonByText(dialog(), "Estornar"), undefined);
  } finally {
    await page.unmount();
  }
});

test("J1-01g · categoria inativa no primeiro envio volta ao formulário e a correção usa chave nova", async () => {
  const page = await mount({
    override: (call) => {
      if (call.url === BATCH_PATH && posts().length === 1) {
        return json(400, { error: { code: "FINANCIAL_ENTRY_INVALID", reason: "invalid_financial_category_reference" } });
      }
      if (call.url.startsWith("/financial-categories")) {
        const items = ["cat-1", "cat-2"].map((id) => ({ id, kind: "HISTORICO", name: id, isActive: true, isGlobal: false }));
        return json(200, { data: { items, pagination: { limit: 100, offset: 0, total: items.length } } });
      }
    },
  });
  try {
    await openWith(["NF 101"]);
    await fillCommon();
    await press(confirm());
    assert.match(text(dialog()), /Histórico escolhido está inativo ou indisponível/i);
    assert.equal(buttonByText(dialog(), "Conferir e concluir"), undefined);
    assert.equal([...dom.storage].some(([key]) => key.startsWith(savedKey + ":")), false);
    await pick("historico", "cat-2");
    await press(confirm());
    const [first, corrected] = posts().map(({ body }) => body!);
    assert.equal(posts().length, 2);
    assert.notEqual(corrected.client_action_id, first.client_action_id);
    assert.equal(first.titles[0].parts[0].financial_category_id, "cat-1");
    assert.equal(corrected.titles[0].parts[0].financial_category_id, "cat-2");
    assert.match(text(dialog()), /Baixa registrada/);
  } finally {
    await page.unmount();
  }
});

test("J1-02 · matriz gerada de permissões do atalho e janela", async () => {
  const keys = ["financial_entries:create", "financial_entries:read", "financial_accounts:read", "financial_categories:read", "cheques:create", "financial_entries:reverse", ...CASH_READ];
  const masks = [0, (1 << keys.length) - 1, ...keys.map((_, i) => 1 << i), ...keys.map((_, i) => ((1 << keys.length) - 1) ^ (1 << i))];
  for (const mask of masks) {
    const permissions = [...new Set([...FULL.filter((p) => !keys.includes(p)), ...keys.filter((_, i) => mask & (1 << i))])];
    const has = (key: string) => permissions.includes(key);
    const page = await mount({ permissions });
    try {
      assert.equal(Boolean(buttonHas(page.container, "Baixa agrupada")), has("financial_entries:create"));
      assert.equal(Boolean(buttonHas(page.container, "Caixa do dia")), CASH_READ.every(has));
      assert.equal(calls.some((c) => c.url.startsWith("/financial-accounts")), has("financial_accounts:read"));
      assert.equal(calls.some((c) => c.url.startsWith("/financial-categories")), has("financial_entries:create") && has("financial_categories:read"));
      if (has("financial_entries:create")) {
        await press(buttonHas(page.container, "Baixa agrupada"));
        assert.equal(Boolean(buttonByText(dialog(), "Baixas feitas")), has("financial_entries:read"));
        if (has("financial_entries:read")) {
          await press(buttonByText(dialog(), "Baixas feitas"));
          await press(rowFor("Pátio Centro"));
          await press(rowFor("NF 101"));
          assert.equal(Boolean(buttonByText(dialog(), "Estornar")), has("financial_entries:reverse"));
          await press(buttonByText(dialog(), "Nova baixa"));
        }
        await pick("patio", "patio-centro");
        await check("NF 101");
        await press(buttonByText(dialog(), "Continuar"));
        assert.equal(Boolean(byName(dialog(), "historico")), has("financial_categories:read"));
        const account = byName(dialog(), "conta");
        assert.ok(account);
        assert.equal(account.options.some((option) => text(option).includes("Banco do Brasil")), has("financial_accounts:read"));
        await press(rowFor("NF 101"));
        const method = byName(dialog(), "modo");
        assert.ok(method);
        assert.equal(method.options.some((option) => text(option).includes("cheque")), has("cheques:create"));
      }
    } finally { await page.unmount(); }
  }
});

test("J1-02 · histórico bancário exige leitura de categorias", async () => {
  for (const read of [false, true]) {
    const page = await mount({ permissions: FULL.filter((p) => read || p !== "financial_categories:read") });
    try {
      assert.equal(calls.some((call) => call.url.startsWith("/financial-categories")), read);
      await openWith(["NF 101"]);
      assert.equal(Boolean(byName(dialog(), "historico")), read);
    } finally { await page.unmount(); }
  }
});

test("J1-02 · matriz de leitura e estorno protege o histórico e a releitura", async () => {
  for (const read of [false, true]) for (const reverse of [false, true]) {
    const permissions = FULL.filter((p) => (read || p !== "financial_entries:read") && (reverse || p !== "financial_entries:reverse"));
    const page = await mount({ permissions });
    try {
      await press(buttonHas(page.container, "Baixa agrupada"));
      assert.equal(Boolean(buttonByText(dialog(), "Baixas feitas")), read, `histórico: read=${read}, reverse=${reverse}`);
      if (read) {
        await press(buttonByText(dialog(), "Baixas feitas"));
        await press(rowFor("Pátio Centro"));
        await press(rowFor("NF 101"));
        assert.equal(Boolean(buttonByText(dialog(), "Estornar")), reverse);
      } else {
        await pick("patio", "patio-centro");
        await check("NF 101");
        await press(buttonByText(dialog(), "Continuar"));
        await fillCommon();
        await press(confirm());
        assert.equal(calls.some((call) => /^\/financial-entries\/e-[12]$/.test(call.url)), false, "sem leitura não consulta lançamentos após gravar");
        assert.equal(Boolean(buttonByText(dialog(), "Tentar de novo")), false);
      }
    } finally { await page.unmount(); }
  }
});

test("âncora do plano (M-J4-07): o portão da baixa agrupada é financial_entries:create", () => {
  assert.match(readFileSync(new URL("../src/modules/finance/settlement-batch/settlement-batch.logic.ts", import.meta.url), "utf8"), /function canOpenBatch[\s\S]*?return access\.permissions\.includes\("financial_entries:create"\) && canConsultBatchTitles\(access, side\)/);
});

for (const [name, sides] of [
  ["só recebíveis", ["receivable"]],
  ["só pagáveis", ["payable"]],
  ["ambos", ["receivable", "payable"]],
  ["nenhum", []],
] as const) {
  test(`J1-02 · ${name}: só oferece os lados autorizados`, async () => {
    const sidePermissions = sides.map((side) => side === "receivable" ? "financial_receivables:read" : "financial_payables:read");
    const page = await mount({ permissions: ["financial_entries:read", "financial_accounts:read", "financial_entries:create", ...sides.map((side) => `screen:finance.${side}s`), ...sidePermissions] });
    try {
      const shortcut = buttonHas(page.container, "Baixa agrupada");
      assert.equal(Boolean(shortcut), sides.length > 0, "atalho acompanha leitura e criação");
      if (shortcut) {
        await press(shortcut);
        assert.equal(Boolean(buttonByText(dialog(), "A receber")), sides.includes("receivable" as never));
        assert.equal(Boolean(buttonByText(dialog(), "A pagar")), sides.includes("payable" as never));
        if (sides.includes("receivable" as never)) await pick("patio", "patio-centro");
        assert.equal(Boolean(rowFor("NF 101")), sides.includes("receivable" as never));
        if (!sides.includes("receivable" as never)) assert.ok(rowFor("BOL 9"), "abre diretamente em pagáveis");
      }
    } finally { await page.unmount(); }
  });
}

test("J1-02 · negativa individual prevalece sobre leitura geral", async () => {
  const page = await mount({ permissions: FULL, override: (call) => call.url.startsWith("/financial-titles?") && call.url.includes("direction=payable") ? apiError(403, "direction_forbidden") : undefined });
  try {
    await press(buttonHas(page.container, "Baixa agrupada"));
    assert.ok(buttonByText(dialog(), "A receber"));
    assert.equal(buttonByText(dialog(), "A pagar"), undefined);
  } finally { await page.unmount(); }
});


test("J1-01e · reenvio mostra a situação atual do Pix após estorno entre as respostas", async () => {
  let recorded = false;
  let reversed = false;
  const statementOffsets: number[] = [];
  const otherEntries = Array.from({ length: 100 }, (_, index) => entry({ id: "e-out-" + index, direction: "out" }));
  const page = await mount({
    override: (call) => {
      if (call.url === BATCH_PATH) {
        if (recorded) return batchResponse(call.body!, true);
        recorded = true;
        return Promise.reject(new TypeError("fetch failed"));
      }
      const url = new URL(call.url, "http://localhost");
      if (reversed && url.pathname === "/financial-entries" && url.searchParams.get("direction") === "out") {
        const offset = Number(url.searchParams.get("offset") ?? 0);
        statementOffsets.push(offset);
        const items = offset === 0 ? otherEntries : [entry({ id: "e-rev", amount: 300, direction: "out", reversalOf: "e-1" })];
        return json(200, { items, pagination: { limit: 100, offset, total: 101 } });
      }
      return undefined;
    },
  });
  try {
    await openWith(["NF 101"]);
    await fillCommon();
    await press(confirm());
    assert.match(text(dialog()), /Não deu para confirmar/);
    reversed = true;
    await press(buttonByText(dialog(), "Conferir e concluir"));
    assert.equal(posts().length, 2);
    assert.deepEqual(posts()[1].body, posts()[0].body);
    assert.match(text(dialog()), /já estava registrada/);
    const pix = rowFor("NF 101");
    assert.match(spaces(text(pix)), /Pix.*R\$ 300,00.*Estornado/);
    assert.doesNotMatch(text(pix), /Lançado/);
    assert.deepEqual(statementOffsets, [0, 100]);
    await press(pix);
    assert.equal(buttonByText(dialog(), "Estornar"), undefined);
  } finally {
    await page.unmount();
  }
});

for (const path of ["primeira confirmação", "reenvio", "histórico"] as const) {
  for (const state of ["ativa", "estornada", "leitura pendente", "falha"] as const) {
    test("J1-01h · " + path + " · " + state, async () => {
      const history = path === "histórico";
      let reading = false;
      let finishPage!: (response: Response) => void;
      const pendingPage = new Promise<Response>((resolve) => { finishPage = resolve; });
      const offsets: number[] = [];
      const originals = history ? [BATCH_ENTRIES[0]] : [];
      const firstPage = [
        ...originals,
        ...Array.from({ length: 100 - originals.length }, (_, index) => entry({ id: "e-out-" + index, direction: "out" })),
      ];
      const lastEntry = state === "estornada"
        ? entry({ id: "e-rev", amount: 300, direction: "out", reversalOf: "e-1" })
        : entry({ id: "e-other", direction: "out" });
      const lastPage = () => json(200, { items: [lastEntry], pagination: { limit: 100, offset: 100, total: 101 } });

      const page = await mount({
        override: (call) => {
          if (call.method === "POST" && call.url === BATCH_PATH) {
            if (path === "reenvio" && posts().length === 1) return Promise.reject(new TypeError("fetch failed"));
            reading = true;
            return batchResponse(call.body!, path === "reenvio");
          }
          const url = new URL(call.url, "http://localhost");
          if (!reading || call.method !== "GET" || url.pathname !== "/financial-entries"
            || url.searchParams.get("direction") !== (history ? null : "out")) return undefined;
          const offset = Number(url.searchParams.get("offset") ?? 0);
          offsets.push(offset);
          if (offset === 0) return json(200, { items: firstPage, pagination: { limit: 100, offset: 0, total: 101 } });
          if (state === "leitura pendente") return pendingPage;
          return state === "falha" ? apiError(503, "unavailable") : lastPage();
        },
      });

      try {
        if (history) {
          await press(buttonHas(dom.doc.body, "Baixa agrupada"));
          reading = true;
          await press(buttonByText(dialog(), "Baixas feitas"));
          if (state !== "leitura pendente") await press(rowFor("Pátio Centro"));
        } else {
          await openWith(["NF 101"]);
          await fillCommon();
          await press(confirm());
          if (path === "reenvio") await press(buttonByText(dialog(), "Conferir e concluir"));
        }

        if (state === "leitura pendente") {
          assert.match(text(dialog()), /Situação ainda não conferida/);
          assert.doesNotMatch(rowFor("NF 101")?.textContent ?? "", /Lançado|Estornado/);
        } else {
          const row = rowFor("NF 101");
          const status = state === "ativa" ? /Lançado/ : state === "estornada" ? /Estornado/ : /Situação ainda não conferida/;
          assert.match(spaces(text(row)), /Pix.*R\$ 300,00/);
          assert.match(text(row), status);
          await press(row);
        }
        assert.equal(Boolean(buttonByText(dialog(), "Estornar")), state === "ativa");
        assert.deepEqual(offsets, [0, 100]);
      } finally {
        if (state === "leitura pendente") await act(async () => finishPage(lastPage()));
        await page.unmount();
      }
    });
  }
}

for (const denial of ["primeira página", "paginação", "releitura"] as const) {
  test("J1-02a · oculta o lado negado na " + denial, async () => {
    const hasFullFirstPage = denial === "releitura";
    const firstPage = hasFullFirstPage
      ? [TITLES[0], ...Array.from({ length: 99 }, (_, index) => title({ id: "paged-" + index, yardId: "patio-norte" }))]
      : [TITLES[0]];
    const nextPage = [TITLES[2]];
    let denied = denial === "primeira página";
    const deniedOffsets: number[] = [];
    const page = await mount({
      override: (call) => {
        const url = new URL(call.url, "http://localhost");
        if (url.pathname !== "/financial-titles" || url.searchParams.get("direction") !== "receivable") return undefined;
        const offset = Number(url.searchParams.get("offset") ?? 0);
        if (denied && (denial !== "releitura" || offset > 0)) {
          deniedOffsets.push(offset);
          return apiError(403, "direction_forbidden");
        }
        if (denied && denial === "releitura") return apiError(503, "unavailable");
        return json(200, { items: offset === 0 ? firstPage : nextPage, pagination: { limit: 100, offset, total: firstPage.length + nextPage.length } });
      },
    });
    try {
      await press(buttonHas(page.container, "Baixa agrupada"));
      if (denial !== "primeira página") {
        assert.ok(buttonByText(dialog(), "A receber"));
        if (hasFullFirstPage) await pick("patio", "patio-centro");
        await check("NF 101");
        assert.match(text(dialog()), /1 parcela marcada/);
        if (denial === "paginação") {
          denied = true;
          await press(buttonHas(dialog(), "Carregar mais"));
        } else {
          await press(buttonHas(dialog(), "Carregar mais"));
          denied = true;
          const refresh = dom.intervals.find(({ fn, ms }) => fn !== null && ms === 30_000)?.fn;
          assert.ok(refresh, "atualização automática do Financeiro");
          await act(async () => refresh());
          await settle();
        }
      }
      assert.deepEqual(deniedOffsets, [denial === "primeira página" ? 0 : firstPage.length]);
      assert.equal(buttonByText(dialog(), "A receber"), undefined);
      assert.ok(buttonByText(dialog(), "A pagar"));
      assert.equal(byLabel(dialog(), "Marcar NF 101"), undefined);
      assert.equal(buttonHas(dialog(), "Carregar mais"), undefined);
      assert.doesNotMatch(text(dialog()), /Transportes Alfa|300,00|1 parcela marcada/);
    } finally {
      await page.unmount();
    }
  });
}

const sideReads = { in: "financial_receivables:read", out: "financial_payables:read" } as const;
const withoutGeneralRead = FULL.filter((permission) => permission !== "financial_titles:read");
const savedKey = `baixa-agrupada:${TENANT_ID}:${mockSession.user.id}`;

function saveBatch(direction: keyof typeof sideReads, cheque: boolean) {
  const saved = JSON.stringify({
    body: {
      direction,
      yard_id: "patio-centro",
      occurred_at: "2026-04-20",
      client_action_id: "envio-salvo",
      titles: [{
        financial_title_id: direction === "in" ? "t-1" : "t-6",
        parts: [{
          account_id: "acc-banco",
          payment_method: cheque ? "check" : "pix",
          amount: direction === "in" ? 300 : 450,
          ...(cheque ? { cheque: { bank: "Banco do Brasil", cheque_number: "123", is_sight: true } } : {}),
        }],
      }],
    },
    yardName: "Pátio Centro",
    labels: {},
  });
  dom.storage.set(savedKey, saved);
  return saved;
}

async function changeBatchPermissions(permissions: readonly string[]) {
  await act(async () => {
    setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant, id: TENANT_ID }, user: { ...mockSession.user, roles: ["Financeiro" as never], permissions: [...permissions] } });
  });
  await settle();
}

for (const [side, titleTab, label, titleId] of [
  ["in", "A receber", "NF 101", "t-1"],
  ["out", "A pagar", "BOL 9", "t-6"],
] as const) {
  const otherSide = side === "in" ? "out" : "in";
  const bothSides = [...withoutGeneralRead, ...Object.values(sideReads)];

  test(`J1-02 · ações e reenvio salvo no lado ${side} por permissão ausente`, async () => {
    for (const missing of [undefined, sideReads[side], sideReads[otherSide], "financial_entries:create", "financial_entries:read", "financial_entries:reverse", "cheques:create"]) {
      const permissions = bothSides.filter((permission) => permission !== missing);
      const page = await mount({
        permissions,
        override: (call) => call.url.startsWith("/financial-entries?") && call.method === "GET"
          ? json(200, {
            items: [entry({ id: "e-matriz", titleId, direction: side, settlement_batch_id: "lote-matriz" })],
            pagination: { limit: 100, offset: 0, total: 1 },
          })
          : undefined,
      });
      try {
        const allowed = missing !== sideReads[side] && missing !== "financial_entries:create";
        const shortcut = buttonHas(page.container, "Baixa agrupada");
        assert.equal(Boolean(shortcut), missing !== "financial_entries:create", `${side}: abertura sem ${missing}`);
        if (!shortcut) continue;
        await press(shortcut);
        assert.equal(Boolean(buttonByText(dialog(), titleTab)), allowed, `${side}: consulta sem ${missing}`);
        const history = buttonByText(dialog(), "Baixas feitas");
        assert.equal(Boolean(history), missing !== "financial_entries:read", `${side}: histórico sem ${missing}`);
        if (history) {
          await press(history);
          await press(rowFor("Pátio Centro"));
          await press(rowFor(missing === sideReads[side] ? "Parcela fora da lista carregada" : label));
          assert.equal(Boolean(buttonByText(dialog(), "Estornar")), missing !== "financial_entries:reverse" && missing !== sideReads[side], `${side}: estorno sem ${missing}`);
          await press(buttonByText(dialog(), "Nova baixa"));
        }
        if (allowed) {
          await press(buttonByText(dialog(), titleTab));
          if (side === "in") await pick("patio", "patio-centro");
          await check(label);
          await press(buttonByText(dialog(), "Continuar"));
          assert.ok(calls.some((call) => call.url === `/financial-titles/${titleId}`));
          await fillCommon();
          await press(confirm());
          assert.equal(posts().at(-1)?.body?.direction, side, `${side}: envio sem ${missing}`);
        }
        await press(buttonByText(dialog(), "Fechar") ?? buttonByText(dialog(), "Cancelar") ?? byLabel(dialog(), "Fechar"));
        const saved = saveBatch(side, true);
        await press(shortcut);
        assert.equal(Boolean(buttonByText(dialog(), "Conferir e concluir")), allowed && missing !== "cheques:create", `${side}: reenvio sem ${missing}`);
        assert.equal(dom.storage.get(savedKey), saved);
      } finally {
        await page.unmount();
      }
    }
  });

  test(`J1-02 · retira e devolve acesso ao pedido salvo com janela aberta (${side})`, async () => {
    const page = await mount({ permissions: bothSides });
    try {
      const saved = saveBatch(side, false);
      await press(buttonHas(page.container, "Baixa agrupada"));
      assert.ok(buttonByText(dialog(), "Conferir e concluir"));
      for (const permission of [sideReads[side], "financial_entries:create"]) {
        const resend = propsOf(buttonByText(dialog(), "Conferir e concluir")).onClick as () => void;
        await changeBatchPermissions(bothSides.filter((key) => key !== permission));
        assert.equal(Boolean(buttonByText(dialog(), "Conferir e concluir")), false, `reenvio visível sem ${permission}`);
        assert.match(text(dialog()), /envio continua guardado/i);
        await act(async () => resend());
        assert.equal(dom.storage.get(savedKey), saved);
        assert.equal(posts().length, 0);
        await changeBatchPermissions(bothSides);
        assert.ok(buttonByText(dialog(), "Conferir e concluir"));
      }
      await press(buttonByText(dialog(), "Conferir e concluir"));
      assert.deepEqual(posts().map((call) => call.body), [JSON.parse(saved).body]);
    } finally {
      await page.unmount();
    }
  });

  test(`J1-02 · retira leitura do rascunho na confirmação (${side})`, async () => {
    const page = await mount({ permissions: bothSides });
    try {
      await press(buttonHas(page.container, "Baixa agrupada"));
      await press(buttonByText(dialog(), titleTab));
      if (side === "in") await pick("patio", "patio-centro");
      await check(label);
      await press(buttonByText(dialog(), "Continuar"));
      await fillCommon();
      const submit = propsOf(confirm()).onClick as () => void;
      await changeBatchPermissions(bothSides.filter((key) => key !== sideReads[side]));
      assert.equal(confirm(), undefined);
      await act(async () => submit());
      assert.equal(posts().length, 0);
    } finally {
      await page.unmount();
    }
  });
}
