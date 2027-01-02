import assert from "node:assert/strict";
import test, { after } from "node:test";

// B-APARENCIA-USUARIO — Pátios REAL montada com o menu de aparência REAL, no arnês de DOM mínimo do repositório
// (copiado de context-selection-page-live.test.tsx, que o herdou de work-orders-page-live.test.tsx):
// ZERO dependência nova; DOM instalado ANTES de react-dom/client; clique real pelo handler em __reactProps$.
// Prende por comportamento executado:
//   (1) sem nada guardado, Pátios abre na B (D-APARENCIA-RESPOSTAS (b));
//   (2) a escolha no menu troca a aparência da página aberta e fica guardada na chave da organização e do usuário;
//   (3) "um fetch só": o cadastro e o resumo são pedidos UMA vez cada, e trocar de aparência não pede de novo;
//   (4) B: o KPI clicável filtra a lista, o filtro aparece e sai com um clique; a linha abre o detalhe embaixo, um
//       por vez (D-PADRAO-BLOCOS-CLICAVEIS); o detalhe busca as vagas só daquele pátio;
//   (5) C: o bloco clicável filtra; o quadro de vagas mostra o pátio escolhido.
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
const { MemoryRouter } = await import("react-router-dom");
const { PatiosPage } = await import("../src/modules/patios/yards/pages/PatiosPage");
const { PatioDetailPage } = await import("../src/modules/patios/yards/pages/PatioDetailPage");
const { Routes, Route } = await import("react-router-dom");
const { AppearanceChoices } = await import("./helpers/appearance-choices");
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
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

// =============================== Dados (contrato real de /yards e /patios/dashboard/summary) ===============================

const TENANT_ID = "org-aparencia";
const PERMISSIONS = ["yard:read", "yard:create", "yard:update", "impound:read"];

const YARDS = [
  { id: "yard-centro", name: "Pátio Centro", address: "Rua A, 10", capacityHint: 100, timezone: "America/Sao_Paulo", active: true },
  { id: "yard-norte", name: "Pátio Norte", address: "Rua B, 20", capacityHint: 50, timezone: "America/Sao_Paulo", active: true },
  { id: "yard-sul", name: "Pátio Sul", address: "Rua C, 30", capacityHint: 40, timezone: "America/Sao_Paulo", active: true },
  { id: "yard-velho", name: "Pátio Velho", address: "Rua D, 40", capacityHint: null, timezone: "America/Sao_Paulo", active: false },
];

const YARD_CENTRO_DETAIL = {
  id: "yard-centro",
  // B-PATIO-FILIAL-OBRIGATORIA: o pátio tem filial (o modal exige o campo).
  branchId: "fil-1",
  name: "Pátio Centro",
  address: "Rua A, 10",
  capacityHint: 100,
  timezone: "America/Sao_Paulo",
  active: true,
  document: "11222333000181",
  legalName: "Pátio Centro Ltda",
  tradeName: "Pátio Centro",
  cityIbgeCode: "3550308",
  street: "Rua A",
  addressNumber: "10",
  addressComplement: null,
  addressNeighborhood: "Centro",
  addressCity: "São Paulo",
  addressState: "SP",
  zipCode: "01001000",
  phone: "1130000000",
  email: "patio@example.com",
  managerName: "João Gestor",
  managerDocument: "52998224725",
  bankCode: "001",
  bankAgency: "0001",
  bankAgencyDigit: "9",
  bankAccount: "123456",
  bankAccountDigit: "0",
  bankAccountType: "CONTA_CORRENTE",
  latitude: -23.5,
  longitude: -46.6,
};

const SUMMARY = {
  occupancy: [
    { yardId: "yard-centro", yardName: "Pátio Centro", totalSpots: 100, occupiedSpots: 92, freeSpots: 6, blockedSpots: 2 },
    { yardId: "yard-norte", yardName: "Pátio Norte", totalSpots: 50, occupiedSpots: 35, freeSpots: 15, blockedSpots: 0 },
    { yardId: "yard-sul", yardName: "Pátio Sul", totalSpots: 40, occupiedSpots: 8, freeSpots: 30, blockedSpots: 2 },
  ],
  totalProcesses: 140,
  activeProcesses: 138,
  processesByPhase: { RECEPTION: 5, CUSTODY: 120, RELEASE: 9, AUCTION: 4, CLOSED: 2 },
  overdueNotifications: 0,
  releaseQueueDepth: 9,
  openLots: 0,
  auctionRevenue: { currentMonthTotal: "0.00", grandTotal: "0.00", byBeneficiary: [] },
  deadlineAlerts: [],
};

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const calls: string[] = [];
const patchBodies: Record<string, unknown>[] = [];
const postBodies: { url: string; body: Record<string, unknown> }[] = [];
// B-LEG-M01-10 (volta cl-16) — respostas trocáveis por teste (falha do filtro fiscal, planilha, vínculos).
type FetchOverride = (url: string, init?: RequestInit) => Response | undefined;
let fetchOverrides: FetchOverride[] = [];

function installFetch(overrides: FetchOverride[] = []) {
  calls.length = 0;
  patchBodies.length = 0;
  postBodies.length = 0;
  fetchOverrides = overrides;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace(/^.*\/api\/v1/, "");
    calls.push(`${init?.method ?? "GET"} ${url}`);
    if (init?.method === "POST") postBodies.push({ url, body: JSON.parse(String(init.body ?? "{}")) });
    for (const override of fetchOverrides) {
      const response = override(url, init);
      if (response) return response;
    }
    if (/^\/yards\?.*missing_fiscal=true/.test(url)) return json(200, { data: YARDS.slice(0, 2), pagination: { limit: 100, offset: 0, total: 2 } });
    if (init?.method === "GET" && /^\/yards\/yard-centro$/.test(url)) return json(200, { data: YARD_CENTRO_DETAIL });
    if (init?.method === "PATCH" && /^\/yards\/yard-centro$/.test(url)) { const patch = JSON.parse(String(init.body)); patchBodies.push(patch); return json(200, { data: { ...YARD_CENTRO_DETAIL, ...patch } }); }
    if (/^\/yards(\?|$)/.test(url)) return json(200, { data: YARDS, pagination: { limit: 100, offset: 0, total: YARDS.length } });
    if (/^\/patios\/dashboard\/summary/.test(url)) return json(200, { data: SUMMARY });
    if (/^\/yards\/[^/]+\/areas/.test(url)) return json(200, { data: { items: [{ id: "area-1", yardId: "yard-centro", parentId: null, kind: "BLOCK", kindLabel: "Quadra", name: "Quadra A", covered: false, vehicleClass: "ANY", vehicleClassLabel: "Qualquer" }] } });
    if (/^\/yards\/[^/]+\/occupancy/.test(url)) {
      return json(200, {
        data: {
          summary: { total: 2, free: 1, occupied: 1, blocked: 0 },
          items: [
            { id: "spot-1", areaId: "area-1", code: "A-01", covered: false, vehicleClass: "ANY", vehicleClassLabel: "Qualquer", status: "OCCUPIED", statusLabel: "Ocupada", currentProcessId: "proc-1" },
            { id: "spot-2", areaId: "area-1", code: "A-02", covered: false, vehicleClass: "ANY", vehicleClassLabel: "Qualquer", status: "FREE", statusLabel: "Livre", currentProcessId: null },
          ],
        },
      });
    }
    if (/^\/impound-processes/.test(url)) return json(200, { data: [], pagination: { limit: 200, offset: 0, total: 0 } });
    return json(404, { error: { message: "não previsto no teste" } });
  }) as typeof fetch;
}

function seedSessionAndContext(permissions: readonly string[] = PERMISSIONS, roles: readonly string[] = mockSession.user.roles) {
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: [...roles] as typeof mockSession.user.roles, permissions: [...permissions] } });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({
      tenantId: TENANT_ID,
      tenantName: "Organização de Teste",
      tenantStatus: "active",
      branchId: "fil-1",
      branchName: "Matriz",
      role: "Gestor Operacional",
      permissions: [...permissions],
      enabledModules: ["dashboard"],
      scope: "tenant",
    }),
  );
}

const appearanceKey = () => `techsol.aparencia.${TENANT_ID}.${mockSession.user.id}`;

function propsOf(el: MiniElement): Record<string, unknown> {
  const key = Object.keys(el).find((name) => name.startsWith("__reactProps$"));
  assert.ok(key, `__reactProps$ ausente em <${el.localName}>`);
  return (el as unknown as Record<string, Record<string, unknown>>)[key];
}

async function press(el: MiniElement) {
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

async function typeField(el: MiniElement, value: string) {
  const onChange = propsOf(el).onChange as ((ev: unknown) => void) | undefined;
  assert.equal(typeof onChange, "function", `onChange ausente em <${el.localName}>`);
  await act(async () => {
    onChange!({ currentTarget: { value }, target: { value } });
  });
  await settle();
}

async function submitForm(form: MiniElement) {
  const onSubmit = propsOf(form).onSubmit as ((ev: unknown) => void) | undefined;
  assert.equal(typeof onSubmit, "function", "onSubmit ausente no formulário");
  await act(async () => {
    onSubmit!({ preventDefault() {}, stopPropagation() {} });
  });
  await settle();
}

const byText = (root: MiniNode, tag: string, needle: string) => elements(root, (el) => el.localName === tag && text(el).includes(needle));
const pageRoot = (container: MiniNode) => elements(container, (el) => el.hasAttribute("data-aparencia"))[0];
const rows = (container: MiniNode) => elements(container, (el) => el.localName === "tr" && el.getAttribute("class") === "pat-ab-row" && el.getAttribute("aria-hidden") !== "true");
const detailRows = (container: MiniNode) => elements(container, (el) => el.localName === "tr" && el.getAttribute("class") === "pat-ab-detail-row");
const countCalls = (pattern: RegExp) => calls.filter((call) => pattern.test(call)).length;

async function mount(options: { readonly overrides?: FetchOverride[]; readonly permissions?: readonly string[] } = {}) {
  seedSessionAndContext(options.permissions);
  installFetch(options.overrides);
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      h(MemoryRouter, { initialEntries: ["/patios/patios"] },
        h(AuthProvider, null,
          h(TenantProvider, null,
            h(PermissionProvider, null, h("div", { "data-menu": "" }, h(AppearanceChoices, { onChosen: () => undefined })), h(PatiosPage))))),
    );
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

const menuItem = (container: MiniNode, label: string) =>
  elements(container, (el) => el.getAttribute("role") === "menuitemradio" && text(el).includes(label))[0];

test("Pátios tem um só desenho: abre no analítico, sem opção de aparência, e traz o que só as outras tinham", async () => {
  const { container, unmount } = await mount();
  try {
    assert.equal(pageRoot(container)?.getAttribute("data-aparencia"), "B", serialize(container).slice(0, 400));
    assert.equal(elements(container, (el) => el.getAttribute("id") === "aparencia-patios").length, 0);
    assert.match(text(container), /120 em custódia · \d+ veículos nos pátios/);
  } finally {
    await unmount();
  }
});

test("a ordenação por endereço e por fuso reordena a lista (veio da antiga aparência A)", async () => {
  const inverted = YARDS.map((yard, index) => ({ ...yard, address: `Rua ${"DCBA"[index]}, 1` }));
  const override: FetchOverride = (url) => (/^\/yards\?limit=/.test(url) ? json(200, { data: inverted, pagination: { limit: 100, offset: 0, total: 4 } }) : undefined);
  const { container, unmount } = await mount({ overrides: [override] });
  try {
    const nomes = () => rows(container).map((row) => ["Centro", "Norte", "Sul", "Velho"].find((nome) => text(row).includes(`Pátio ${nome}`)));
    assert.deepEqual(nomes(), ["Centro", "Norte", "Sul", "Velho"]);
    const ordem = elements(container, (el) => el.localName === "select" && el.getAttribute("id") === "patios-ordenar")[0];
    assert.ok(ordem, "há a escolha de ordenação");
    assert.match(text(ordem), /Endereço/);
    assert.match(text(ordem), /Fuso horário/);
    await typeField(ordem, "address");
    assert.deepEqual(nomes(), ["Velho", "Sul", "Norte", "Centro"]);
  } finally {
    await unmount();
  }
});

test("com um único pátio no servidor aparece o convite para cadastrar os demais (veio da antiga A)", async () => {
  const override: FetchOverride = (url) => (/^\/yards\?limit=/.test(url) ? json(200, { data: YARDS.slice(0, 1), pagination: { limit: 100, offset: 0, total: 1 } }) : undefined);
  const { container, unmount } = await mount({ overrides: [override] });
  try {
    assert.match(text(container), /apenas 1 pátio cadastrado/);
  } finally {
    await unmount();
  }
});

test("B: o KPI 'Pátios em nível crítico' filtra a lista, o filtro aparece e sai com um clique", async () => {
  const { container, unmount } = await mount();
  try {
    assert.equal(rows(container).length, 4, "4 pátios na lista");
    const kpi = elements(container, (el) => el.localName === "button" && (el.getAttribute("aria-label") ?? "").startsWith("Pátios em nível crítico"))[0];
    assert.ok(kpi, "KPI de crítico é um botão");
    await press(kpi);
    assert.deepEqual(rows(container).map((row) => text(row).includes("Pátio Centro")), [true], "só o Pátio Centro (92%) é crítico");
    assert.match(text(container), /Filtro: Ocupação crítica/);
    await press(elements(container, (el) => el.getAttribute("aria-label") === "Limpar filtro")[0]);
    assert.equal(rows(container).length, 4);
    assert.doesNotMatch(text(container), /Filtro: /);
  } finally {
    await unmount();
  }
});

test("a busca da barra lateral encontra pátios por endereço e abre o detalhe na lista", async () => {
  const { findPaletteItems } = await import("../src/components/command-palette/sources");
  const { container, unmount } = await mount();
  try {
    const found = await findPaletteItems("rua b");
    assert.deepEqual(found.map((result) => result.id), ["yard-norte"]);
    assert.equal(elements(container, (el) => el.localName === "input" && el.getAttribute("type") === "search").length, 0);
    await act(async () => found[0]!.open());
    await settle();
    assert.equal(rows(container).length, 1);
    assert.match(text(rows(container)[0]), /Pátio Norte/);
    assert.equal(rows(container)[0].getAttribute("aria-expanded"), "true");
    assert.equal(detailRows(container).length, 1);
    await press(elements(container, (el) => el.getAttribute("aria-label") === "Limpar pátio encontrado")[0]);
    assert.equal(rows(container).length, 4);
  } finally {
    await unmount();
  }
});

test("Pátios mostra quatro indicadores e filtra vagas bloqueadas pelo gráfico", async () => {
  const { container, unmount } = await mount();
  try {
    const cards = elements(pageRoot(container), (el) => (el.getAttribute("class") ?? "").split(" ").includes("pat-kpi"));
    assert.equal(cards.length, 4);
    const bloqueadas = elements(container, (el) => el.localName === "button" && (el.getAttribute("aria-label") ?? "").startsWith("Vagas bloqueadas:"))[0];
    assert.ok(bloqueadas, "o gráfico mantém o filtro de vagas bloqueadas");
    await press(bloqueadas);
    assert.equal(bloqueadas.getAttribute("aria-pressed"), "true");
    assert.match(text(container), /Filtro: Com vagas bloqueadas/);
    const names = rows(container).map((row) => text(row));
    assert.equal(names.length, 2);
    assert.ok(names.some((name) => name.includes("Pátio Centro")));
    assert.ok(names.some((name) => name.includes("Pátio Sul")));
    await press(bloqueadas);
    assert.equal(rows(container).length, 4);
  } finally {
    await unmount();
  }
});

test("B: a linha abre o detalhe embaixo dela, um por vez, e só então busca as vagas daquele pátio", async () => {
  const { container, unmount } = await mount();
  try {
    assert.equal(countCalls(/\/occupancy/), 0, "a lista não busca vagas");
    const centro = rows(container).find((row) => text(row).includes("Pátio Centro"))!;
    await press(centro);
    assert.equal(detailRows(container).length, 1);
    assert.equal(centro.getAttribute("aria-expanded"), "true");
    assert.match(text(detailRows(container)[0]), /Abrir vagas/);
    assert.equal(countCalls(/^GET \/yards\/yard-centro\/occupancy/), 1, "o detalhe busca as vagas do pátio aberto");
    const dossie = elements(container, (el) => el.localName === "a" && (el.getAttribute("href") ?? "").includes("dossie=proc-1"));
    assert.equal(dossie.length, 1, "a vaga ocupada leva ao dossiê do veículo");

    const norte = rows(container).find((row) => text(row).includes("Pátio Norte"))!;
    await pressKey(norte, "Enter");
    assert.equal(detailRows(container).length, 1, "um detalhe aberto por vez");
    assert.equal(norte.getAttribute("aria-expanded"), "true");
    assert.equal(rows(container).find((row) => text(row).includes("Pátio Centro"))!.getAttribute("aria-expanded"), "false");

    await pressKey(norte, " ");
    assert.equal(detailRows(container).length, 0, "Espaço fecha o detalhe aberto");
  } finally {
    await unmount();
  }
});

test("B: o KPI 'Sem dado fiscal' mostra a contagem real do servidor já na abertura (N2)", async () => {
  const { container, unmount } = await mount();
  try {
    const kpi = elements(container, (el) => el.localName === "button" && (el.getAttribute("aria-label") ?? "").startsWith("Pátios sem dado fiscal"))[0];
    assert.ok(kpi, "KPI de sem dado fiscal é um botão");
    assert.match(kpi.getAttribute("aria-label") ?? "", /Pátios sem dado fiscal: 2 — filtrar a lista/, "o KPI mostra 2 (total do servidor), não o zero falso");
    assert.equal(countCalls(/^GET \/yards\?.*missing_fiscal=true/), 1, "a contagem é pedida na abertura");
  } finally {
    await unmount();
  }
});

test("A2 (grave): editar só o nome preserva CNPJ, IBGE, banco e coordenadas — PATCH manda só o que mudou", async () => {
  const { container, unmount } = await mount();
  try {
    const centro = rows(container).find((row) => text(row).includes("Pátio Centro"))!;
    await press(centro);
    const editBtn = elements(container, (el) => el.localName === "button" && text(el).includes("Editar pátio"))[0];
    assert.ok(editBtn, "botão Editar pátio presente no detalhe");
    await press(editBtn);
    assert.equal(countCalls(/^GET \/yards\/yard-centro$/), 1, "abrir a edição busca o pátio COMPLETO (GET do detalhe)");
    const nameInput = elements(container, (el) => el.getAttribute("id") === "yard-field-name")[0];
    assert.ok(nameInput, "campo nome presente no formulário");
    await typeField(nameInput, "Pátio Centro Renomeado");
    const form = elements(container, (el) => el.localName === "form")[0];
    assert.ok(form, "formulário presente");
    await submitForm(form);
    assert.equal(patchBodies.length, 1, "um PATCH enviado");
    assert.deepEqual(patchBodies[0], { name: "Pátio Centro Renomeado" }, "o PATCH carrega SÓ o nome alterado — nada de document/bank/latitude null");
  } finally {
    await unmount();
  }
});

// B-PATIO-FILIAL-OBRIGATORIA (A1 da junta do #1006): pátio legado SEM filial continua editável até a F2/F3.
// A filial é obrigatória na criação; na edição de pátio cujo branchId atual é nulo, o modal avisa e não bloqueia.
const legacyWithoutBranch: FetchOverride = (url, init) =>
  init?.method === "GET" && /^\/yards\/yard-centro$/.test(url) ? json(200, { data: { ...YARD_CENTRO_DETAIL, branchId: null } }) : undefined;

test("A1-filial: editar pátio legado sem filial chega ao PATCH (sem bloquear), com aviso e sem mandar branchId", async () => {
  const { container, unmount } = await mount({ overrides: [legacyWithoutBranch] });
  try {
    const centro = rows(container).find((row) => text(row).includes("Pátio Centro"))!;
    await press(centro);
    const editBtn = elements(container, (el) => el.localName === "button" && text(el).includes("Editar pátio"))[0];
    await press(editBtn);
    assert.match(text(container), /Este pátio ainda não tem filial/, "o modal avisa que falta a filial");
    const nameInput = elements(container, (el) => el.getAttribute("id") === "yard-field-name")[0];
    await typeField(nameInput, "Pátio Centro Legado");
    await submitForm(elements(container, (el) => el.localName === "form")[0]);
    assert.doesNotMatch(text(container), /Informe a filial do pátio\./, "a edição do legado não é bloqueada pela filial");
    assert.equal(patchBodies.length, 1, "um PATCH enviado (chegou ao updateYard)");
    assert.deepEqual(patchBodies[0], { name: "Pátio Centro Legado" }, "o PATCH não manda branchId: o servidor preserva o nulo");
  } finally {
    await unmount();
  }
});

// =============================== B-LEG-M01-10 — conserto do VOLTA (volta-pr666-cl-16) ===============================

const failMissingFiscal: FetchOverride = (url) => (/^\/yards\?.*missing_fiscal=true/.test(url) ? json(500, { error: { message: "falha sintética" } }) : undefined);
const kpiButton = (container: MiniNode, prefix: string) => elements(container, (el) => el.localName === "button" && (el.getAttribute("aria-label") ?? "").startsWith(prefix))[0];

test("B: com o filtro fiscal ligado, escolher outro bloco limpa o filtro fiscal (o chip mostra o bloco novo)", async () => {
  const { container, unmount } = await mount();
  try {
    await press(kpiButton(container, "Pátios sem dado fiscal"));
    assert.equal(rows(container).length, 2, "lista do servidor: 2 sem dado fiscal");
    await press(kpiButton(container, "Pátios em nível crítico"));
    assert.match(text(container), /Filtro: Ocupação crítica/);
    assert.equal(kpiButton(container, "Pátios sem dado fiscal").getAttribute("aria-pressed"), "false", "o fiscal desligou");
    await press(elements(container, (el) => el.getAttribute("aria-label") === "Limpar filtro")[0]);
    assert.equal(rows(container).length, 4, "sem filtro nenhum: os 4 pátios");
  } finally {
    await unmount();
  }
});

test("V8: com a consulta fiscal em erro, o bloco não afirma 0 e a lista filtrada mostra o erro com 'Tentar de novo' (nunca 'Nenhum pátio')", async () => {
  for (const appearance of ["B"]) {
    const { container, unmount } = await mount({ overrides: [failMissingFiscal] });
    try {
      const kpi = kpiButton(container, "Pátios sem dado fiscal");
      assert.ok(kpi, `${appearance}: bloco fiscal presente`);
      assert.match(kpi.getAttribute("aria-label") ?? "", /indispon[íi]vel|—/, `${appearance}: o bloco não afirma 0`);
      await press(kpi);
      assert.match(text(container), /Não foi possível consultar os pátios sem dado fiscal/, `${appearance}: estado de erro`);
      assert.doesNotMatch(text(container), /Nenhum pátio encontrado/, `${appearance}: não afirma lista vazia`);
      const retry = elements(container, (el) => el.localName === "button" && text(el) === "Tentar de novo")[0];
      assert.ok(retry, `${appearance}: botão Tentar de novo`);
      fetchOverrides = [];
      await press(retry);
      assert.doesNotMatch(text(container), /Não foi possível consultar os pátios sem dado fiscal/, `${appearance}: a nova tentativa volta a lista`);
    } finally {
      await unmount();
    }
  }
});

test("V8: salvar o pátio e a auto-atualização recarregam a contagem 'Sem dado fiscal'", async () => {
  const { container, unmount } = await mount();
  try {
    assert.equal(countCalls(/^GET \/yards\?.*missing_fiscal=true/), 1, "na abertura");
    const centro = rows(container).find((row) => text(row).includes("Pátio Centro"))!;
    await press(centro);
    await press(elements(container, (el) => el.localName === "button" && text(el).includes("Editar pátio"))[0]);
    await typeField(elements(container, (el) => el.getAttribute("id") === "yard-field-name")[0], "Pátio Centro Novo");
    await submitForm(elements(container, (el) => el.localName === "form")[0]);
    assert.equal(countCalls(/^GET \/yards\?.*missing_fiscal=true/), 2, "depois de salvar, a contagem é pedida de novo");

    const live = dom.intervals.filter((interval) => interval.fn && interval.ms === 30_000);
    assert.ok(live.length > 0, "há auto-atualização ativa");
    await act(async () => {
      for (const interval of live) interval.fn?.();
    });
    await settle();
    assert.ok(countCalls(/^GET \/yards\?.*missing_fiscal=true/) >= 3, `a auto-atualização inclui a contagem fiscal: ${calls.join(" | ")}`);
  } finally {
    await unmount();
  }
});

test("o fuso aparece pelo nome (Brasília (UTC−3)) no detalhe, nunca o identificador técnico", async () => {
  const { container, unmount } = await mount();
  try {
    await press(rows(container).find((row) => text(row).includes("Pátio Centro"))!);
    assert.match(text(pageRoot(container)), /Brasília \(UTC−3\)/);
    assert.doesNotMatch(text(pageRoot(container)), /America\/Sao_Paulo/);
  } finally {
    await unmount();
  }
});

// ------------------------------- Detalhe do pátio -------------------------------

const SHEET = { id: "sheet-1", yardId: "yard-centro", vehicleCategory: "CARRO", createdAt: "2026-11-30T00:00:00.000Z", updatedAt: "2026-11-30T00:00:00.000Z" };
const detailOverrides: FetchOverride[] = [
  (url, init) => {
    if (url === "/yard-areas/area-1/spots") {
      return json(200, { data: { items: [
        { id: "vaga-ocupada", areaId: "area-1", code: "OC-01", vehicleClass: "ANY", status: "OCCUPIED" },
        { id: "vaga-livre", areaId: "area-1", code: "LI-01", vehicleClass: "ANY", status: "FREE" },
      ] } });
    }
    if (/^\/price-tables\/yard-sheets\?yard_id=yard-centro/.test(url)) return json(200, { items: [SHEET], pagination: { limit: 20, offset: 0, total: 1 } });
    if (/^\/price-tables\/yard-sheets\/sheet-1\/items$/.test(url) && init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      return json(201, { data: { id: "item-novo", yardPriceSheetId: "sheet-1", name: body.name, pricingMode: body.pricingMode, pricingModeLabel: "Valor", value: body.value } });
    }
    if (/^\/price-tables\/yard-sheets\/sheet-1\/items$/.test(url)) return json(200, { items: [] });
    if (/^\/pois/.test(url)) return json(200, { data: [{ id: "poi-1", name: "Delegacia Sintética Centro", latitude: -23.5, longitude: -46.6, isActive: true, createdAt: "2026-11-30T00:00:00.000Z" }], pagination: { limit: 100, offset: 0, total: 1 } });
    if (/^\/financial-accounts/.test(url)) return json(200, { items: [{ id: "acc-1", name: "Caixa do pátio", kind: "cash", currency: "BRL", openingBalance: 0, active: true, createdAt: "2026-11-30T00:00:00.000Z" }], pagination: { limit: 100, offset: 0, total: 1 } });
    if (init?.method === "GET" && /^\/yards\/yard-centro$/.test(url)) return json(200, { data: { ...YARD_CENTRO_DETAIL, policeStationId: "poi-1", financialAccountId: "acc-1" } });
    return undefined;
  },
];

// Perfil sem "Super Admin" (que libera tudo): a tela é moldada SÓ pelas permissões da sessão.
async function mountDetail(permissions: readonly string[] = [...PERMISSIONS, "price_tables:read", "price_tables:create", "price_tables:update"]) {
  seedSessionAndContext(permissions, ["Gestor Operacional"]);
  installFetch(detailOverrides);
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      h(MemoryRouter, { initialEntries: ["/patios/patios/yard-centro"] },
        h(AuthProvider, null,
          h(TenantProvider, null,
            h(PermissionProvider, null, h(Routes, null, h(Route, { path: "/patios/patios/:yardId", element: h(PatioDetailPage) })))))),
    );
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

test("detalhe: cabeçalho do padrão (título e subtítulo à esquerda, 'Editar pátio' à direita), fuso pelo nome e CNPJ/CEP/telefone com máscara", async () => {
  const { container, unmount } = await mountDetail();
  try {
    const header = elements(container, (el) => el.localName === "header" && el.getAttribute("class") === "pat-page-header")[0];
    assert.ok(header, `usa o PageHeader do sistema: ${serialize(container).slice(0, 600)}`);
    const lead = elements(header, (el) => el.getAttribute("class") === "pat-page-header__lead")[0];
    const actions = elements(header, (el) => el.getAttribute("class") === "pat-page-header__actions")[0];
    assert.match(text(lead), /Pátio Centro/);
    assert.match(text(lead), /Fuso horário: Brasília \(UTC−3\)/);
    assert.match(text(actions), /Editar pátio/, "a ação fica no bloco da direita");
    const page = text(container);
    assert.doesNotMatch(page, /America\/Sao_Paulo/, "sem o identificador técnico do fuso");
    assert.match(page, /11\.222\.333\/0001-81/);
    assert.match(page, /01001-000/);
    assert.match(page, /\(11\) 3000-0000/);
    assert.match(page, /529\.982\.247-25/);
  } finally {
    await unmount();
  }
});

test("detalhe: os indicadores filtram as vagas da área selecionada", async () => {
  const { container, unmount } = await mountDetail();
  try {
    assert.match(text(container), /OC-01/);
    assert.match(text(container), /LI-01/);
    const free = elements(container, (el) => el.localName === "button" && el.getAttribute("aria-label") === "Livres")[0];
    assert.ok(free);
    const reads = countCalls(/^GET \/yard-areas\/area-1\/spots/);
    await press(free);
    assert.equal(free.getAttribute("aria-pressed"), "true");
    assert.match(text(container), /LI-01/);
    assert.doesNotMatch(text(container), /OC-01/);
    await press(free);
    assert.match(text(container), /OC-01/);
    assert.equal(countCalls(/^GET \/yard-areas\/area-1\/spots/), reads);
  } finally {
    await unmount();
  }
});

test("detalhe: delegacia e caixa vinculados aparecem pelo nome", async () => {
  const { container, unmount } = await mountDetail();
  try {
    const page = text(container);
    assert.match(page, /Delegacia de referência\s*Delegacia Sintética Centro/);
    assert.match(page, /Caixa \(conta financeira\)\s*Caixa do pátio/);
  } finally {
    await unmount();
  }
});

test("planilha (achado 1): '120,50' no campo Valor sai como 120.5 no POST do item; negativo não sai", async () => {
  const { container, unmount } = await mountDetail();
  try {
    const inputs = () => elements(container, (el) => el.localName === "input");
    const itemInput = () => inputs().find((el) => el.getAttribute("placeholder") === "Ex.: Diária")!;
    const valueInput = () => inputs().find((el) => el.getAttribute("placeholder") === "0,00")!;
    const addButton = () => elements(container, (el) => el.localName === "button" && text(el).trim().endsWith("Item"))[0];
    assert.ok(itemInput() && valueInput(), `campos do item presentes: ${calls.join(" | ")}`);
    await typeField(itemInput(), "Diária");
    await typeField(valueInput(), "120,50");
    await press(addButton());
    const posted = postBodies.filter((entry) => /\/items$/.test(entry.url));
    assert.equal(posted.length, 1, `um POST de item: ${calls.join(" | ")}`);
    assert.deepEqual(posted[0].body, { name: "Diária", pricingMode: "VALUE", value: 120.5 });

    await typeField(itemInput(), "Taxa");
    await typeField(valueInput(), "-3");
    await press(addButton());
    assert.equal(postBodies.filter((entry) => /\/items$/.test(entry.url)).length, 1, "valor negativo não sai do formulário");
    assert.match(text(container), /não pode ser negativo/);
  } finally {
    await unmount();
  }
});

test("planilha (achado 4): segue price_tables — sem price_tables:read diz que não há acesso; sem create não oferece criar", async () => {
  const semLeitura = await mountDetail([...PERMISSIONS]);
  try {
    assert.match(text(semLeitura.container), /Seu perfil não tem acesso à planilha de custos/);
    assert.equal(countCalls(/^GET \/price-tables\/yard-sheets/), 0, "nem pede a planilha");
  } finally {
    await semLeitura.unmount();
  }
  const soLeitura = await mountDetail([...PERMISSIONS, "price_tables:read"]);
  try {
    assert.match(text(soLeitura.container), /CARRO/);
    const inputs = elements(soLeitura.container, (el) => el.localName === "input");
    assert.equal(inputs.some((el) => el.getAttribute("placeholder") === "0,00"), false, "sem price_tables:create, sem campo de item (mesmo com yard:update)");
    assert.equal(inputs.some((el) => el.getAttribute("placeholder") === "Ex.: CARRO, MOTO, PESADO"), false, "sem price_tables:create, sem nova planilha");
  } finally {
    await soLeitura.unmount();
  }
});
