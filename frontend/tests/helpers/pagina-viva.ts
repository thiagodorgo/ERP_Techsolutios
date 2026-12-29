import { getMockNavigationMenu } from "../../src/modules/navigation/navigation.mock";
import { fixtureMenuMetadata } from "./fixture-menu";
import assert from "node:assert/strict";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./mini-dom";

// Página REAL no DOM mínimo, com os provedores reais e a rede (`fetch`) como único dublê. Usado pelas suítes do
// console de pátios (B-LEG-M10-05).
process.env.VITE_USE_MOCKS = "false";
export const dom = installMiniDom();

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => {
  consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));
};
export function assertSemErroNoConsole() {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
}

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter, Routes, Route, useLocation } = await import("react-router-dom");
const { AppearanceChoices } = await import("../../src/modules/appearance");
const { AuthProvider } = await import("../../src/providers/AuthProvider");
const { TenantProvider } = await import("../../src/providers/TenantProvider");
const { PermissionProvider } = await import("../../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../../src/modules/auth/auth.storage");
const { mockSession } = await import("../../src/mocks/auth/context");

export const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
export const act: ActFn = (callback) => (React as unknown as { act: ActFn }).act(callback);
export const settle = async (rounds = 10) => {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};

export type Call = { readonly method: string; readonly url: string; readonly path: string; readonly query: URLSearchParams; readonly body: unknown; readonly organization: string | null };
type Answer = { readonly status?: number; readonly body: unknown; readonly headers?: Record<string, string> };
export type Reply = Answer | Promise<Answer> | null;
export const calls: Call[] = [];

export function servidor(reply: (call: Call) => Reply) {
  calls.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace(/^.*\/api\/v1/, "");
    const parsed = new URL(`http://x${url}`);
    const call: Call = {
      method: init?.method ?? "GET", url, path: parsed.pathname, query: parsed.searchParams,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      organization: new Headers(init?.headers).get("x-screen-organization"),
    };
    if (call.method === "GET" && call.path === "/navigation/menu") return Response.json({ data: getMockNavigationMenu().data, metadata: fixtureMenuMetadata() });
    calls.push(call);
    const answer = (await reply(call)) ?? { status: 404, body: { error: { code: "NOT_FOUND", reason: "not_found", message: "não previsto no teste" } } };
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200, headers: { "content-type": "application/json", ...answer.headers } });
  }) as typeof fetch;
}
export const recusa = (status: number) => ({ status, body: { error: { code: "X", reason: "x", message: "recusa do servidor" } } });

export const all = (root: MiniDomNode, match: (el: MiniDomElement) => boolean) => elements(root, match);
export const event = (el: MiniDomElement, extra: object = {}) => ({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el, ...extra });

export async function montar(options: {
  readonly page: React.ComponentType; readonly route: string; readonly url?: string; readonly permissions: readonly string[];
  readonly organization?: string; readonly keepStorage?: boolean;
}) {
  if (!options.keepStorage) dom.storage.clear();
  const { permissions } = options;
  setStoredAuthSession({ ...mockSession, user: { ...mockSession.user, roles: ["Gestor Operacional"], permissions: [...permissions] } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({
    tenantId: options.organization ?? "org-console", tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz",
    role: "Gestor Operacional", permissions, enabledModules: ["dashboard", "patios"], scope: "tenant",
  }));
  dom.intervals.length = 0;
  let address = "";
  function Address() {
    const location = useLocation();
    address = `${location.pathname}${location.search}`;
    return null;
  }
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(
      h(MemoryRouter, { initialEntries: [options.url ?? options.route] },
        h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null,
          h("div", { "data-menu": "" }, h(AppearanceChoices, { onChosen: () => undefined })),
          h("main", null, h(Routes, null, h(Route, { path: options.route, element: h(options.page) }), h(Route, { path: "*", element: null }))),
          h(Address)))))
    );
  });
  await settle();

  const main = () => all(container, (el) => el.localName === "main")[0]!;
  const rows = () => all(main(), (el) => el.localName === "tr" && el.hasAttribute("data-row-key"));
  const press = async (el: MiniDomElement | undefined, label = "") => {
    assert.ok(el, `elemento a acionar não encontrado: ${label}`);
    const onClick = propsOf(el).onClick as ((ev: unknown) => void) | undefined;
    assert.equal(typeof onClick, "function", `onClick ausente: ${label}`);
    await act(async () => onClick!(event(el)));
    await settle();
  };
  return {
    container, main, rows, press,
    rowKeys: () => rows().map((el) => el.getAttribute("data-row-key")!),
    row: (key: string) => rows().find((el) => el.getAttribute("data-row-key") === key),
    key: async (el: MiniDomElement | undefined, key: string) => {
      assert.ok(el, `linha para a tecla ${key}`);
      await act(async () => (propsOf(el).onKeyDown as (ev: unknown) => void)(event(el, { key })));
      await settle();
    },
    change: async (el: MiniDomElement | undefined, target: object) => {
      assert.ok(el, "campo não encontrado");
      await act(async () => (propsOf(el).onChange as (ev: unknown) => void)({ target, currentTarget: target }));
      await settle();
    },
    byLabel: (label: string | RegExp) => all(dom.doc.body, (el) => { const value = el.getAttribute("aria-label"); return value !== null && (typeof label === "string" ? value === label : label.test(value)); })[0],
    button: (label: string | RegExp, scope?: MiniDomNode) => all(scope ?? dom.doc.body, (el) => el.localName === "button" && (typeof label === "string" ? text(el).trim() === label : label.test(text(el))))[0],
    bar: (key: string) => all(main(), (el) => el.getAttribute("data-alvo") === key)[0],
    kpi: (label: string) => all(main(), (el) => (el.getAttribute("class") ?? "").split(/\s+/).includes("pat-kpi") && all(el, (child) => child.getAttribute("class") === "pat-kpi__label" && text(child).trim() === label).length > 0)[0],
    kpiValue(label: string) {
      const card = this.kpi(label);
      assert.ok(card, `cartão ${label}`);
      return text(all(card, (el) => (el.getAttribute("class") ?? "").includes("pat-kpi__value"))[0]!).trim();
    },
    state: (name: string) => all(main(), (el) => el.getAttribute("data-state") === name).length,
    dialogs: () => all(dom.doc.body, (el) => el.getAttribute("role") === "dialog"),
    details: () => all(main(), (el) => (el.getAttribute("class") ?? "").split(/\s+/).includes("pat-ab-detail-row") || (el.getAttribute("class") ?? "").includes("detail-row")),
    appearance: async (label: string) => press(all(container, (el) => el.getAttribute("role") === "menuitemradio" && text(el).includes(label))[0], label),
    text: () => text(main()).replace(/\s+/g, " "),
    address: () => address,
    background: async () => {
      await act(async () => { for (const interval of [...dom.intervals]) (interval as { fn?: () => void }).fn?.(); });
      await settle();
    },
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}
