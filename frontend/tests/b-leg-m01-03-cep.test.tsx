import assert from "node:assert/strict";
import test, { after } from "node:test";

// B-LEG-M01-03 (A4) — AddressFields REAL no arnês de DOM mínimo do repositório: exercita a busca de CEP 01001-000
// (preenche os campos) e o fallback manual (provedor fora do ar → mensagem e campos continuam editáveis).
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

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
  get firstChild(): MiniNode | null { return this.childNodes[0] ?? null; }
  get lastChild(): MiniNode | null { return this.childNodes[this.childNodes.length - 1] ?? null; }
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
  get nodeValue(): string { return this.data; }
  set nodeValue(value: string) { this.data = String(value); }
  override get textContent(): string { return this.data; }
  override set textContent(value: string | null) { this.data = String(value); }
}

class MiniComment extends MiniNode {
  data: string;
  constructor(data: string, doc: MiniDocument) {
    super(8, "#comment", doc);
    this.data = data;
  }
  override get textContent(): string { return ""; }
  override set textContent(_value: string | null) { /* sem texto visível */ }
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
  selected = false;
  defaultSelected = false;
  get options(): MiniElement[] { return elements(this, (el) => el.localName === "option"); }

  constructor(tag: string, doc: MiniDocument, ns = HTML_NS) {
    super(1, ns === HTML_NS ? tag.toUpperCase() : tag, doc);
    this.tagName = this.nodeName;
    this.localName = tag;
    this.namespaceURI = ns;
  }
  setAttribute(name: string, value: unknown): void { this.attributes.set(name, String(value)); }
  getAttribute(name: string): string | null { return this.attributes.has(name) ? this.attributes.get(name)! : null; }
  hasAttribute(name: string): boolean { return this.attributes.has(name); }
  removeAttribute(name: string): void { this.attributes.delete(name); }
  setAttributeNS(_ns: string | null, name: string, value: unknown): void { this.setAttribute(name, value); }
  removeAttributeNS(_ns: string | null, name: string): void { this.removeAttribute(name); }
  focus(): void {}
  blur(): void {}
  get value(): string {
    return this.storedValue ?? (this.localName === "option" ? (this.getAttribute("value") ?? this.textContent) : "");
  }
  set value(value: unknown) { this.storedValue = String(value); }
}

class MiniDocument extends MiniNode {
  documentElement!: MiniElement;
  body!: MiniElement;
  activeElement!: MiniElement;
  hidden = false;
  defaultView: unknown = null;
  constructor() { super(9, "#document", null); }
  createElement(tag: string): MiniElement { return new MiniElement(tag, this); }
  createElementNS(ns: string, tag: string): MiniElement { return new MiniElement(tag, this, ns); }
  createTextNode(text: unknown): MiniText { return new MiniText(text, this); }
  createComment(text: string): MiniComment { return new MiniComment(text, this); }
}

function installMiniDom() {
  const doc = new MiniDocument();
  doc.documentElement = doc.appendChild(new MiniElement("html", doc));
  doc.body = doc.documentElement.appendChild(new MiniElement("body", doc));
  doc.activeElement = doc.body;
  const intervals: { fn: (() => void) | null; ms: number }[] = [];
  const win = {
    document: doc,
    event: undefined as unknown,
    HTMLIFrameElement: class {},
    navigator: { userAgent: "node" },
    location: { href: "http://localhost/", pathname: "/", search: "", hash: "" },
    localStorage: {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
      clear: () => undefined,
    },
    addEventListener: (type: string, listener: Listener) => doc.addEventListener(type, listener),
    removeEventListener: (type: string, listener: Listener) => doc.removeEventListener(type, listener),
    dispatchEvent: (event: { type: string }) => {
      for (const listener of doc.listeners.get(event.type) ?? []) listener(event);
      return true;
    },
    setInterval: (fn: () => void, ms: number) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: (id: number) => { if (intervals[id - 1]) intervals[id - 1].fn = null; },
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
  return { doc, win };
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

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { AddressFields } = await import("../src/components/patterns/AddressFields");
type AddressValue = { postalCode: string; street: string; number: string; complement: string; neighborhood: string; city: string; state: string; ibge: string };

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
  delete (globalThis as { window?: unknown }).window;
  delete (globalThis as { document?: unknown }).document;
  delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: unknown }).IS_REACT_ACT_ENVIRONMENT;
});

function propsOf(el: MiniElement): Record<string, unknown> {
  const key = Object.keys(el).find((name) => name.startsWith("__reactProps$"));
  if (!key) throw new Error(`__reactProps$ ausente em <${el.localName}>`);
  return (el as unknown as Record<string, Record<string, unknown>>)[key];
}

async function press(el: MiniElement) {
  const onClick = propsOf(el).onClick as ((ev: unknown) => void) | undefined;
  if (typeof onClick !== "function") throw new Error(`onClick ausente em <${el.localName}> "${text(el)}"`);
  await act(async () => {
    onClick!({ preventDefault() {}, stopPropagation() {} });
  });
  await settle();
}

async function typeField(el: MiniElement, value: string) {
  const onChange = propsOf(el).onChange as ((ev: unknown) => void) | undefined;
  if (typeof onChange !== "function") throw new Error(`onChange ausente em <${el.localName}>`);
  await act(async () => {
    onChange!({ currentTarget: { value }, target: { value } });
  });
  await settle();
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const CEP_ADDRESS = { cep: "01001-000", logradouro: "Praça da Sé", complemento: "", bairro: "Sé", cidade: "São Paulo", uf: "SP", ibge: "3550308" };

async function mount() {
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  let latest: AddressValue = { postalCode: "", street: "", number: "", complement: "", neighborhood: "", city: "", state: "", ibge: "" };
  const render = () => root.render(React.createElement(AddressFields, { value: latest, onChange: (value) => { latest = value; render(); }, context: {} }));
  await act(async () => {
    render();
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

function inputByLabel(root: MiniNode, labelText: string): MiniElement {
  const label = elements(root, (el) => el.localName === "label" && elements(el, (child) => child.localName === "span" && text(child) === labelText).length > 0)[0];
  if (!label) throw new Error(`label não encontrado: ${labelText}`);
  const input = elements(label, (el) => el.localName === "input")[0];
  if (!input) throw new Error(`input não encontrado para: ${labelText}`);
  return input;
}

function buttonByText(root: MiniNode, needle: string): MiniElement {
  const button = elements(root, (el) => el.localName === "button" && text(el).includes(needle))[0];
  if (!button) throw new Error(`botão não encontrado: ${needle}`);
  return button;
}

test("B-LEG-M01-03 (A4): CEP 01001-000 preenche os campos; provedor fora do ar deixa o endereço digitável", async () => {
  let fetchBehaviour: "success" | "offline" = "success";
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (fetchBehaviour === "offline") throw new TypeError("network error");
    const url = String(input);
    if (url.includes("/geo/cep/01001-000")) return json(200, { data: CEP_ADDRESS });
    return json(404, { error: { message: "não previsto" } });
  }) as typeof fetch;
  const { container, unmount } = await mount();
  try {
    await typeField(inputByLabel(container, "CEP"), "01001-000");
    await press(buttonByText(container, "Buscar CEP"));
    assert.equal(inputByLabel(container, "Logradouro").value, "Praça da Sé");
    assert.equal(inputByLabel(container, "Bairro").value, "Sé");
    assert.equal(inputByLabel(container, "Cidade").value, "São Paulo");
    assert.equal(inputByLabel(container, "UF").value, "SP");
    assert.equal(inputByLabel(container, "IBGE").value, "3550308");

    // Provedor fora do ar: a mensagem aparece e os campos continuam editáveis (fallback manual).
    fetchBehaviour = "offline";
    await typeField(inputByLabel(container, "Logradouro"), "Rua digitada à mão");
    await press(buttonByText(container, "Buscar CEP"));
    assert.match(text(container), /Não foi possível consultar o CEP/);
    assert.equal(inputByLabel(container, "Logradouro").value, "Rua digitada à mão", "o valor manual não some no fallback");
  } finally {
    await unmount();
    globalThis.fetch = originalFetch;
  }
});