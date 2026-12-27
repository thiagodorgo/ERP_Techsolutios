import assert from "node:assert/strict";
import test, { after } from "node:test";

// B-USUARIO-CONVITE-EMAIL (F4) — as páginas públicas do link do e-mail montadas DE VERDADE: o `App` real (rotas e
// provedores) dentro de um MemoryRouter, com o arnês de DOM mínimo de `troca-senha-live.test.tsx` (zero dependência nova;
// DOM antes de react-dom; handlers reais chamados pelo `__reactProps$`), mais `window.history.replaceState` e o fragmento
// da URL. O backend é dublado pelo CONTRATO (`POST /auth/invitations/accept` e `POST /auth/password-recovery/complete`,
// corpo `{token, password}`; 400 `invalid_or_expired_token` / `invalid_password`).
//   T-11 · CA-11 — `/accept-invitation`: o token sai da URL ANTES de qualquer requisição, fica só em memória e cria a senha.
//   T-12 · CA-12 — `/reset-password`: a mesma coisa pela rota de recuperação (e nunca pela do convite).
//   T-13 · CA-13 — as páginas abrem sem sessão, fora do shell, na aparência A, com os estados obrigatórios.
// Vermelho-controle: M-11 (sem o `replaceState`), M-12 (a recuperação chamando a rota do convite), M-13 (rota protegida).
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

//   E4.5 — a linha "Entrando como" mostra o e-mail da sessão e nenhum outro texto.
//   E4.3 — a sessão restrita abre na A mesmo com organização velha e preferência "C" guardadas.
//   + sessão vencida, "Sair", acesso não permitido, validação local e os desvios da rota (sem sessão, sessão inteira).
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

const historyCalls: string[] = [];
const events: string[] = [];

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
    history: {
      replaceState: (_state: unknown, _title: string, url?: string | null) => {
        historyCalls.push(String(url));
        events.push("replaceState");
        (win.location as { hash: string }).hash = "";
      },
    },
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
const { MemoryRouter, useLocation } = await import("react-router-dom");
const { App } = await import("../src/App");
const { getStoredAuthSession } = await import("../src/modules/auth/auth.storage");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const reactAct = (React as unknown as { act?: ActFn }).act;
const act: ActFn = (callback) => {
  if (typeof reactAct !== "function") {
    throw new Error("React.act ausente: o build de produção do React não exporta `act`");
  }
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

// =============================== Dublês pelo contrato ===============================

const TOKEN = "TOKEN-DO-LINK-SEGREDO-123";
const NEXT = "Senha-Nova-Do-Link-1";
const SERVER_TEXT = "RAW-SERVER-TEXT";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Route = (init?: RequestInit) => Response | Promise<Response>;

let calls: Array<{ key: string; body: unknown; hashAtCall: string; authorization: string | null }> = [];

/** O backend dublado pelo contrato: rota prevista responde; toda outra é 404 (e fica registrada). */
function stubFetch(routes: Record<string, Route>) {
  calls = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace(/^.*\/api\/v1/, "").replace(/\?.*$/, "");
    const key = `${init?.method ?? "GET"} ${path}`;
    events.push(`fetch ${key}`);
    const headers = new Headers(init?.headers);
    calls.push({ key, body: init?.body ? JSON.parse(String(init.body)) : undefined, hashAtCall: dom.win.location.hash, authorization: headers.get("authorization") });
    const route = routes[key];
    if (route) return route(init);
    return json(404, { error: { code: "NOT_FOUND", reason: "not_found", message: SERVER_TEXT } });
  }) as typeof fetch;
}

const linkError = (reason: string) => () => json(400, { error: { code: "BAD_REQUEST", reason, message: `Server says no. ${SERVER_TEXT}` } });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function openLink(hash: string) {
  historyCalls.length = 0;
  events.length = 0;
  (dom.win.location as { hash: string }).hash = hash;
}

// =============================== Arnês ===============================

function LocationProbe() {
  const loc = useLocation();
  return h("span", { "data-path": loc.pathname, "data-probe": "" });
}

type Mounted = {
  readonly container: MiniElement;
  readonly path: () => string | null;
  readonly html: () => string;
};

async function withRoot(tree: unknown, run: (mounted: Mounted) => Promise<void>) {
  consoleErrors.length = 0;
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  let ok = false;
  try {
    await act(async () => {
      root.render(tree as Parameters<typeof root.render>[0]);
    });
    await settle();
    await run({
      container,
      path: () => elements(container, (el) => el.hasAttribute("data-probe"))[0]?.getAttribute("data-path") ?? null,
      html: () => serialize(container),
    });
    ok = true;
  } finally {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
    const stored = [...dom.storage.values()].join("\n");
    dom.storage.clear();
    if (ok) {
      assert.equal(stored.includes(TOKEN) || stored.includes(NEXT), false, "nem o token nem a senha no armazenamento do navegador");
      const errors = consoleErrors.splice(0);
      assert.deepEqual(errors, [], "nenhum console.error do React/da página durante o caso");
    } else {
      consoleErrors.length = 0;
    }
  }
}

const withApp = (initialPath: string, run: (mounted: Mounted) => Promise<void>) =>
  withRoot(h(MemoryRouter, { initialEntries: [initialPath] }, h(App), h(LocationProbe)), run);

const withStrictApp = (initialPath: string, run: (mounted: Mounted) => Promise<void>) =>
  withRoot(h(React.StrictMode, null, h(MemoryRouter, { initialEntries: [initialPath] }, h(App), h(LocationProbe))), run);

function propsOf(el: MiniElement): Record<string, unknown> {
  const key = Object.keys(el).find((candidate) => candidate.startsWith("__reactProps$"));
  assert.ok(key, `__reactProps$ ausente em <${el.localName}>`);
  return (el as unknown as Record<string, Record<string, unknown>>)[key];
}

/**
 * Atributo ou propriedade: no `<input>` o React 19 põe `name` e `type` como PROPRIEDADE do elemento, e grava alguns
 * atributos com a grafia do JSX (`autoComplete`, `readOnly`); o HTML não diferencia maiúsculas, então a leitura também não.
 */
function read(el: MiniElement, key: string): string | null {
  for (const [name, value] of el.attributes) if (name.toLowerCase() === key.toLowerCase()) return value;
  const property = (el as unknown as Record<string, unknown>)[key];
  return typeof property === "string" ? property : null;
}

const byName = (root: MiniNode, name: string) => elements(root, (el) => el.localName === "input" && read(el, "name") === name)[0];
const byAttr = (root: MiniNode, attr: string, value?: string) =>
  elements(root, (el) => read(el, attr) !== null && (value === undefined || read(el, attr) === value))[0];
const buttonLabeled = (root: MiniNode, label: string) =>
  elements(root, (el) => el.localName === "button" && (text(el).trim() === label || el.getAttribute("aria-label") === label))[0];

async function typeInto(input: MiniElement | undefined, value: string) {
  assert.ok(input, "campo ausente");
  await act(async () => {
    (propsOf(input).onChange as (event: unknown) => void)({ target: { value }, currentTarget: { value } });
  });
}

async function submit(root: MiniNode) {
  const form = elements(root, (el) => el.localName === "form")[0];
  assert.ok(form, "formulário ausente");
  await act(async () => {
    (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} });
  });
  await settle();
}

async function click(button: MiniElement | undefined) {
  assert.ok(button, "botão ausente");
  await act(async () => {
    (propsOf(button).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {} });
  });
  await settle();
}

async function fillAndSubmit(root: MiniNode, next: string, confirm = next) {
  await typeInto(byName(root, "next"), next);
  await typeInto(byName(root, "confirm"), confirm);
  await submit(root);
}

const banner = (root: MiniNode) => elements(root, (el) => el.getAttribute("role") === "alert")[0];
/** Ficha de estado (`data-state`) e o seu texto: título e detalhe exatos, e nenhuma outra ficha na tela. */
const assertPanel = (root: MiniNode, tone: string, title: string, detail: string) => {
  const panels = elements(root, (el) => el.getAttribute("data-state") !== null);
  assert.deepEqual(panels.map((el) => el.getAttribute("data-state")), [tone]);
  assert.equal(text(panels[0]!), `${title}${detail}`);
  assert.ok(text(banner(root)!).includes(detail), "o motivo é anunciado (role=alert)");
};
const assertNoPanel = (root: MiniNode) => assert.equal(byAttr(root, "data-state"), undefined);
const form = (root: MiniNode) => elements(root, (el) => el.localName === "form")[0];

// =============================== T-11 — /accept-invitation ===============================

test("T-11 · CA-11: aceitar convite apaga o fragmento antes de enviar e cria a senha", async () => {
  stubFetch({ "POST /auth/invitations/accept": () => json(200, { data: { invitation_accepted: true, revoked_sessions: 0 } }) });
  openLink(`#t=${encodeURIComponent(TOKEN)}`);
  await withStrictApp("/accept-invitation", async (app) => {
    // StrictMode roda o efeito duas vezes: o token lido na 1ª passada continua valendo (nada de "link inválido").
    assert.equal(app.path(), "/accept-invitation");
    assert.ok(form(app.container), "o formulário aparece com o token lido");
    assert.equal(dom.win.location.hash, "", "o token saiu da barra de endereço");
    assert.deepEqual(historyCalls, ["/"], "replaceState sem o fragmento");
    assert.deepEqual(calls, [], "nenhuma requisição só por abrir o link");
    assert.equal(app.html().includes(TOKEN), false, "o token não aparece na tela");

    await fillAndSubmit(app.container, NEXT);
    assert.deepEqual(calls.map((call) => call.key), ["POST /auth/invitations/accept"]);
    assert.deepEqual(calls[0]!.body, { token: TOKEN, password: NEXT });
    assert.equal(calls[0]!.hashAtCall, "", "no momento do envio o token já não estava na URL");
    assert.equal(calls[0]!.authorization, null, "a página pública não manda sessão");
    assert.ok(events.indexOf("replaceState") < events.indexOf("fetch POST /auth/invitations/accept"), "o fragmento sai ANTES da requisição");
    assert.equal(app.path(), "/login");
    assert.match(app.html(), /data-aviso="senha-criada"/);
    assert.equal(getStoredAuthSession(), null, "nenhuma sessão é criada pelo link");
  });
});

test("T-11 · CA-11: link vencido some com o formulario e senha fora da regra mostra o texto fixo", async () => {
  stubFetch({ "POST /auth/invitations/accept": linkError("invalid_password") });
  openLink(`#t=${TOKEN}`);
  await withApp("/accept-invitation", async (app) => {
    await fillAndSubmit(app.container, NEXT);
    assert.equal(text(banner(app.container)!), "A senha precisa ter pelo menos 8 caracteres e ser diferente do seu e-mail.");
    assert.ok(form(app.container), "senha recusada mantém o formulário");
    assert.equal(app.html().includes(SERVER_TEXT), false, "a mensagem do servidor nunca aparece");

    stubFetch({ "POST /auth/invitations/accept": linkError("invalid_or_expired_token") });
    await fillAndSubmit(app.container, NEXT);
    assertPanel(app.container, "forbidden", "Link recusado", "Link inválido ou vencido. Peça um novo convite ao administrador.");
    assert.equal(form(app.container), undefined, "link inválido: sem formulário");
    assert.equal(app.path(), "/accept-invitation");
  });
});

// =============================== T-12 — /reset-password ===============================

test("T-12 · CA-12: redefinir senha pelo link usa a rota de recuperacao", async () => {
  stubFetch({ "POST /auth/password-recovery/complete": () => json(200, { data: { password_changed: true, revoked_sessions: 2 } }) });
  openLink(`#t=${TOKEN}`);
  await withApp("/reset-password", async (app) => {
    assert.equal(dom.win.location.hash, "");
    assert.match(app.html(), />Crie uma nova senha</);
    await fillAndSubmit(app.container, NEXT);
    assert.deepEqual(calls.map((call) => call.key), ["POST /auth/password-recovery/complete"]);
    assert.deepEqual(calls[0]!.body, { token: TOKEN, password: NEXT });
    assert.equal(calls[0]!.hashAtCall, "");
    assert.equal(app.path(), "/login");
    assert.match(app.html(), /data-aviso="senha-alterada"/);
  });

  stubFetch({ "POST /auth/password-recovery/complete": linkError("invalid_or_expired_token") });
  openLink(`#t=${TOKEN}`);
  await withApp("/reset-password", async (app) => {
    await fillAndSubmit(app.container, NEXT);
    assertPanel(app.container, "forbidden", "Link recusado", "Link inválido ou vencido. Peça uma nova recuperação ao administrador.");
    assert.equal(form(app.container), undefined);
    assert.equal(calls.some((call) => call.key.includes("/invitations/accept")), false, "a recuperação nunca chama o convite");
  });
});

// =============================== T-13 — sem sessão, estados e aparência A ===============================

test("T-13 · CA-13: paginas do link abrem sem sessao, com estados e aparencia A", async () => {
  // Sem `#t=`: estado de link inválido, sem formulário e sem requisição.
  for (const [path, message] of [
    ["/accept-invitation", "Link inválido ou vencido. Peça um novo convite ao administrador."],
    ["/reset-password", "Link inválido ou vencido. Peça uma nova recuperação ao administrador."],
  ] as const) {
    stubFetch({});
    openLink("");
    await withApp(path, async (app) => {
      assert.equal(app.path(), path, "a página pública não manda ao login");
      assert.match(app.html(), /data-aparencia="A"/);
      assert.equal(form(app.container), undefined);
      assertPanel(app.container, "empty", "Endereço sem o código do link", message);
      assert.deepEqual(calls, []);
      await click(buttonLabeled(app.container, "Ir para o login"));
      assert.equal(app.path(), "/login");
    });
  }

  // Validação local: nada sai sem os dois campos, com senha curta ou com confirmação diferente.
  stubFetch({});
  openLink(`#t=${TOKEN}`);
  await withApp("/accept-invitation", async (app) => {
    assert.match(app.html(), /data-aparencia="A"/);
    assert.match(app.html(), />Crie sua senha</);
    await submit(app.container);
    assert.equal(text(banner(app.container)!), "Preencha os dois campos.");
    await fillAndSubmit(app.container, "curta1");
    assert.equal(text(banner(app.container)!), "A senha precisa ter pelo menos 8 caracteres e ser diferente do seu e-mail.");
    await fillAndSubmit(app.container, NEXT, `${NEXT}x`);
    assert.equal(text(banner(app.container)!), "A confirmação não é igual à nova senha.");
    assertNoPanel(app.container);
    assert.deepEqual(calls, [], "a validação local não chama o servidor");
  });

  // Carregando: botão "Enviando…" desabilitado e um envio só; erro de rede mantém o formulário com o texto fixo.
  const pending = deferred<Response>();
  stubFetch({ "POST /auth/invitations/accept": () => pending.promise });
  openLink(`#t=${TOKEN}`);
  await withApp("/accept-invitation", async (app) => {
    await fillAndSubmit(app.container, NEXT);
    const button = elements(app.container, (el) => el.localName === "button" && read(el, "type") === "submit")[0]!;
    assert.match(text(button), /Enviando…/);
    assert.equal(propsOf(button).disabled, true);
    await submit(app.container);
    assert.equal(calls.length, 1, "duplo envio bloqueado");
    await act(async () => {
      pending.resolve(json(503, { error: { code: "SERVICE_UNAVAILABLE", reason: "x", message: SERVER_TEXT } }));
    });
    await settle();
    assertPanel(app.container, "error", "Serviço indisponível", "Não foi possível concluir agora. Tente de novo.");
    assert.ok(form(app.container), "o formulário fica");
    assert.equal(read(byName(app.container, "next")!, "value") ?? byName(app.container, "next")!.value, NEXT, "o valor digitado fica");
  });

  globalThis.fetch = (async () => {
    throw new TypeError("rede caída");
  }) as typeof fetch;
  openLink(`#t=${TOKEN}`);
  await withApp("/reset-password", async (app) => {
    await fillAndSubmit(app.container, NEXT);
    assertPanel(app.container, "error", "Serviço indisponível", "Não foi possível concluir agora. Tente de novo.");
    assert.ok(form(app.container));
  });
});

test("T-13 · CA-13: carregando mostra o esqueleto e o cabecalho e do padrao nas duas paginas", async () => {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { AccountLinkPage } = await import("../src/pages/AccountLinkPage");
  for (const [kind, title] of [
    ["invitation", "Crie sua senha"],
    ["recovery", "Crie uma nova senha"],
  ] as const) {
    // Sem efeitos (1ª pintura): o fragmento ainda não foi lido, então não há formulário nem ficha de link.
    const html = renderToStaticMarkup(h(MemoryRouter, null, h(AccountLinkPage, { kind })));
    assert.match(html, /class="ui-skeleton" aria-busy="true"/);
    assert.equal(html.includes("<form"), false);
    assert.equal(html.includes("data-state"), false);
    assert.match(html, /class="pat-page-header"/);
    assert.match(html, new RegExp(`<h1[^>]*><span id="al-tit">${title}</span></h1>`));
  }
});

test("T-13 · CA-13: depois da falha, tentar de novo tira a ficha de erro e conclui com a mesma senha", async () => {
  stubFetch({ "POST /auth/password-recovery/complete": () => json(503, {}) });
  openLink(`#t=${TOKEN}`);
  await withApp("/reset-password", async (app) => {
    assert.equal(app.html().includes("ui-skeleton"), false, "link lido: o esqueleto sai");
    await fillAndSubmit(app.container, NEXT);
    assertPanel(app.container, "error", "Serviço indisponível", "Não foi possível concluir agora. Tente de novo.");
    const pending = deferred<Response>();
    stubFetch({ "POST /auth/password-recovery/complete": () => pending.promise });
    await submit(app.container);
    assertNoPanel(app.container);
    await act(async () => {
      pending.resolve(json(200, { data: { password_changed: true, revoked_sessions: 0 } }));
    });
    await settle();
    assert.deepEqual(calls[0]!.body, { token: TOKEN, password: NEXT });
    assert.equal(app.path(), "/login");
  });
});

// =============================== B-06 — link novo na mesma aba ===============================

/** O navegador troca só o fragmento da página aberta: a URL muda e sai um `hashchange`, sem recarregar. */
async function openLinkInSameTab(hash: string) {
  openLink(hash);
  await act(async () => {
    dom.win.dispatchEvent({ type: "hashchange" });
  });
  await settle();
}

test("T-11/T-12 · B-06: link novo na mesma aba e relido, sai da barra e troca o token em uso", async () => {
  const NEW_TOKEN = "TOKEN-NOVO-456";
  for (const [path, key] of [
    ["/accept-invitation", "POST /auth/invitations/accept"],
    ["/reset-password", "POST /auth/password-recovery/complete"],
  ] as const) {
    // Página aberta sem o código, e depois o link certo.
    stubFetch({ [key]: linkError("invalid_or_expired_token") });
    openLink("");
    await withStrictApp(path, async (app) => {
      assert.equal(form(app.container), undefined);
      await openLinkInSameTab(`#t=${TOKEN}`);
      assert.equal(dom.win.location.hash, "", "o token saiu da barra de endereço");
      assert.deepEqual(historyCalls, ["/"], "a entrada nova do histórico foi trocada, uma vez só");
      assertNoPanel(app.container);
      assert.ok(form(app.container), "o formulário aparece");
      assert.deepEqual(calls, []);

      // Link recusado, e depois um link novo: vale o token novo, com o formulário do zero.
      await fillAndSubmit(app.container, NEXT);
      assert.ok(byAttr(app.container, "data-state", "forbidden"));
      stubFetch({ [key]: () => json(200, { data: {} }) });
      await openLinkInSameTab(`#t=${NEW_TOKEN}`);
      assertNoPanel(app.container);
      assert.equal(byName(app.container, "next")!.value ?? "", "", "a senha digitada para o outro link não fica");
      await fillAndSubmit(app.container, NEXT);
      assert.deepEqual(calls[0]!.body, { token: NEW_TOKEN, password: NEXT });
      assert.equal(calls[0]!.hashAtCall, "");
      assert.equal(app.path(), "/login");
    });
  }
});

test("T-11 · B-06: a resposta do link anterior nao mexe no link novo", async () => {
  for (const late of [linkError("invalid_or_expired_token"), () => json(200, { data: {} })]) {
    const pending = deferred<Response>();
    stubFetch({ "POST /auth/invitations/accept": () => pending.promise });
    openLink(`#t=${TOKEN}`);
    await withApp("/accept-invitation", async (app) => {
      await fillAndSubmit(app.container, NEXT);
      await openLinkInSameTab("#t=TOKEN-NOVO-456");
      await act(async () => {
        pending.resolve(late() as Response);
      });
      await settle();
      assert.equal(app.path(), "/accept-invitation");
      assertNoPanel(app.container);
      stubFetch({ "POST /auth/invitations/accept": () => json(200, { data: {} }) });
      await fillAndSubmit(app.container, NEXT);
      assert.deepEqual(calls.map((call) => call.body), [{ token: "TOKEN-NOVO-456", password: NEXT }]);
      assert.equal(app.path(), "/login");
    });
  }
});

test("confirmação de e-mail usa o link público sem pedir senha", async () => {
  stubFetch({ "POST /auth/email-change/confirm": () => json(200, { data: { email_changed: true } }) });
  openLink(`#t=${TOKEN}`);
  await withApp("/confirm-email-change", async (app) => {
    assert.equal(dom.win.location.hash, "");
    assert.equal(byName(app.container, "next"), undefined);
    assert.ok(form(app.container));
    await submit(app.container);
    assert.deepEqual(calls[0]!.body, { token: TOKEN });
    assert.equal(app.path(), "/login");
  });
});
