import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import ts from "typescript";

// O portal da autoridade REAL (main.ts + api.ts), executado num DOM mínimo com a rede dublada.
export const portal = (file: string) => readFileSync(new URL(`../../portals/authority-portal/${file}`, import.meta.url), "utf8");
export const SESSION = "sessao-de-teste";

export class El {
  [key: string]: unknown;
  children: (El | string)[] = [];
  attrs = new Map<string, string>();
  events = new Map<string, ((event: unknown) => void)[]>();
  style: Record<string, string> = {};
  className = "";
  value = "";
  parent: El | null = null;
  constructor(readonly tag: string, readonly page: { focused: El | null }) {}
  get parentElement() { return this.parent; }
  get classes() { return this.className.split(/\s+/).filter(Boolean); }
  get classList() {
    return {
      add: (name: string) => { this.className = [...this.classes, name].join(" "); },
      remove: (name: string) => { this.className = this.classes.filter((item) => item !== name).join(" "); },
    };
  }
  private adopt(nodes: (El | string)[]) { for (const node of nodes) if (typeof node !== "string") node.parent = this; return nodes; }
  append(...nodes: (El | string)[]) { this.children.push(...this.adopt(nodes)); }
  prepend(...nodes: (El | string)[]) { this.children.unshift(...this.adopt(nodes)); }
  replaceChildren(...nodes: (El | string)[]) { this.children = this.adopt(nodes); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((node) => node !== this); }
  get textContent(): string { return this.children.map((node) => (typeof node === "string" ? node : node.textContent)).join(""); }
  set textContent(value: string) { this.children = [value]; }
  /** O que se vê: o detalhe fechado (`hidden`) não conta. */
  get visible(): string { return this.hidden ? "" : this.children.map((node) => (typeof node === "string" ? node : node.visible)).join(" "); }
  setAttribute(name: string, value: string) { this.attrs.set(name, value); }
  getAttribute(name: string) { return this.attrs.get(name) ?? null; }
  querySelectorAll(tag: string) { return this.all((el) => el.tag === tag); }
  all(match: (el: El) => boolean): El[] { return this.children.flatMap((node) => (typeof node === "string" ? [] : [...(match(node) ? [node] : []), ...node.all(match)])); }
  querySelector(selector: string) { return this.all((el) => (selector.startsWith(".") ? el.classes.includes(selector.slice(1)) : el.id === selector.slice(1)))[0] ?? null; }
  addEventListener(type: string, listener: (event: unknown) => void) { this.events.set(type, [...(this.events.get(type) ?? []), listener]); }
  fire(type: string, extra: object = {}) { for (const listener of this.events.get(type) ?? []) listener({ preventDefault() {}, ...extra }); }
  click() { if (this.disabled) return; (this.onclick as (() => void) | undefined)?.(); this.fire("click"); }
  focus() { this.page.focused = this; }
  scrollIntoView() {}
}

const JS = ["api", "main"].map((name) => ts.transpileModule(portal(`src/${name}.ts`).replaceAll("import.meta.url", '"http://portal.test/"'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText);

export type Reply = { readonly status?: number; readonly data?: unknown; readonly error?: unknown; readonly uploadAvailability?: "allowed" | "closed" | "forbidden" };
export type Server = (path: string, query: URLSearchParams, method: string) => Reply | Promise<Reply>;
export const settle = async () => { for (let i = 0; i < 12; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

export type Extras = {
  /** O aparelho: sem isto o navegador não tem posição. */
  readonly geolocation?: { getCurrentPosition(ok: (position: unknown) => void, fail: (error: { code: number }) => void): void };
  /** A chave de mapa do build e o módulo do mapa, que no navegador só é baixado quando o Início o pede. */
  readonly mapKey?: string;
  readonly map?: unknown;
  readonly apiBase?: string;
  /** O link de criar senha: com ele a tela não é a de acesso, e ninguém entra. */
  readonly hash?: string;
  readonly now?: () => number;
};

export async function abrir(reply: Server, extras: Extras = {}) {
  const page: { focused: El | null } = { focused: null };
  const root = new El("div", page);
  const calls: { origin: string; path: string; auth: string | undefined; method: string; body: unknown }[] = [];
  const timers = new Map<number, { fn: () => void; ms: number }>();
  let timerId = 0;
  const stored = new Map<string, string>();
  const logs: string[] = [];
  const log = (...args: unknown[]) => void logs.push(args.map(String).join(" "));
  const ambient = {
    document: { createElement: (tag: string) => new El(tag, page), createElementNS: (_ns: string, tag: string) => new El(tag, page), createTextNode: (value: string) => value, querySelector: () => root, documentElement: new El("html", page), get activeElement() { return page.focused; } },
    navigator: { onLine: true, permissions: { query: async () => ({ state: "granted" }) }, geolocation: extras.geolocation },
    __AUTHORITY_MAP_KEY__: extras.mapKey,
    __AUTHORITY_MAP_REGION__: extras.mapKey ? "sa-east-1" : undefined,
    __AUTHORITY_API_BASE__: extras.apiBase,
    ...(extras.now ? { Date: class extends Date { static override now() { return extras.now!(); } } } : {}),
    location: { hash: extras.hash ?? "", pathname: "/", search: "" },
    history: { replaceState() {} },
    window: { addEventListener() {}, scrollY: 0, scrollTo() {} },
    setTimeout: (fn: () => void, ms: number) => { timerId += 1; timers.set(timerId, { fn, ms }); return timerId; },
    clearTimeout: (id: number) => void timers.delete(id),
    localStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value) },
    Worker: class { onmessage?: (event: unknown) => void; terminate() {} postMessage() { queueMicrotask(() => this.onmessage?.({ data: { ok: true, solution: "1" } })); } },
    console: { log, info: log, warn: log, error: log, debug: log },
    fetch: async (url: string, init?: { headers?: Record<string, string>; method?: string; body?: unknown }) => {
      const { pathname, searchParams, origin } = new URL(url, "http://portal.test");
      calls.push({ origin, path: pathname + (searchParams.size ? `?${searchParams}` : ""), auth: init?.headers?.authorization, method: init?.method ?? "GET", body: init?.body });
      const answer = await reply(pathname, searchParams, init?.method ?? "GET");
      return new Response(JSON.stringify({ data: answer.data, error: answer.error, uploadAvailability: answer.uploadAvailability }), { status: answer.status ?? 200 });
    },
  };
  const run = (code: string, load: (name: string) => unknown) => {
    const exports = {};
    new Function("exports", "require", ...Object.keys(ambient), code)(exports, load, ...Object.values(ambient));
    return exports;
  };
  const api = run(JS[0]!, () => ({}));
  run(JS[1]!, (name) => (name === "./api.js" ? api : name === "./map.js" && extras.map ? extras.map : {}));
  if (!extras.hash) {
    root.querySelector("#username")!.value = "usuario.orgao";
    root.querySelector("#password")!.value = "senha-de-teste";
    root.all((el) => el.tag === "form")[0]!.fire("submit");
  }
  await settle();
  const button = (label: string | RegExp) => root.all((el) => el.tag === "button" && (typeof label === "string" ? el.textContent === label : label.test(el.attrs.get("aria-label") ?? String(el.ariaLabel ?? ""))))[0];
  return {
    root, calls, stored, logs, page, button, navigator: ambient.navigator,
    /** Dispara os temporizadores deste prazo que ainda estão armados. */
    tick: async (ms: number) => { for (const [id, timer] of [...timers]) if (timer.ms === ms) { timers.delete(id); timer.fn(); } await settle(); },
    tabs: () => root.all((el) => el.classes.includes("nav-tab")).map((el) => el.textContent),
    active: () => root.querySelector(".nav-tab-active")?.textContent,
    title: () => root.querySelector(".screen-title")?.textContent,
    rows: () => root.all((el) => el.classes.includes("row")),
    details: () => root.all((el) => el.classes.includes("row-detail") && !el.hidden),
    press: async (label: string | RegExp) => { const found = button(label); assert.ok(found, `botão ${label}`); found.click(); await settle(); },
  };
}
