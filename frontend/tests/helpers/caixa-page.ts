import { fixtureMenuMetadata as individualGrantFixtureMetadata } from "./fixture-menu";
import { fixtureNavigationMenu as getMockNavigationMenu } from "./fixture-menu";
import assert from "node:assert/strict";
import { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./mini-dom";

// Página Caixa montada de verdade, com o `fetch` como único dublê. Usada pelos testes dos botões de movimentar o caixa
// (receber, pagar despesa e retirada). Dados fictícios (repositório público).

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
export const tab = new Map<string, string>();
(dom.win as unknown as { sessionStorage: unknown }).sessionStorage = {
  getItem: (key: string) => tab.get(key) ?? null,
  setItem: (key: string, value: string) => void tab.set(key, value),
  removeItem: (key: string) => void tab.delete(key),
};

const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => void consoleErrors.push(args.map(String).join(" "));
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { AuthProvider } = await import("../../src/providers/AuthProvider");
const { TenantProvider } = await import("../../src/providers/TenantProvider");
const { PermissionProvider } = await import("../../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../../src/modules/auth/auth.storage");
const { mockSession } = await import("../../src/mocks/auth/context");
const { CaixaPage } = await import("../../src/modules/patios/cash/pages/CaixaPage");

const h = React.createElement;
export const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
export const idle = async () => {
  for (let i = 0; i < 8; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};

export const COUNTER = ["impound:read", "charging:settle", "screen:impound_settlement", "screen:patios.cash"];
export const PAYER = [...COUNTER, "charging:cash_out"];
export const MANAGER = [...PAYER, "charging:cash_out_approve"];
export const CASH_ID = "11111111-1111-4111-8111-111111111111";
export const YARD_ID = "22222222-2222-4222-8222-222222222222";
export const REQUEST_ID = "33333333-3333-4333-8333-333333333333";
export const RECEIPT_ID = "44444444-4444-4444-8444-444444444444";
export const PROCESS_ID = "55555555-5555-4555-8555-555555555555";
export const NOW = new Date().toISOString();

export const current = (over: Record<string, unknown> = {}) => ({ id: CASH_ID, openedAt: NOW, openedBy: "Ana", received: "300.00", expected: "350.00", ...over });
export const line = (over: Record<string, unknown> = {}) => ({ yardId: YARD_ID, yardName: "Pátio Norte", accountName: "Conta do Norte", problem: null, current: current(), previous: null, others: [], ...over });
export const movement = (over: Record<string, unknown> = {}) => ({
  id: "m-1", kind: "settlement", at: NOW, yardId: YARD_ID, method: "cash", amount: "300.00", receivedBy: "Ana", inDrawer: true, paidOn: NOW,
  processId: "proc-1", receiptId: "rec-1", vehicle: { plate: "EXE1A11", model: "Modelo Um" }, ...over,
});
export const cashOutRow = (over: Record<string, unknown> = {}) =>
  movement({ id: "m-out", kind: "other_out", amount: "-35.00", receivedBy: "Ana", paidOn: null, processId: null, receiptId: null, vehicle: null, cashOutRequestId: REQUEST_ID, cashOutKind: "expense", destination: "Loja da Esquina", registeredBy: "Ana", ...over });
export const day = (items: readonly unknown[] = [movement()]) => ({
  day: "2026-12-27", totals: { received: "5235.00", byMethod: { cash: "1105.00", pix: "2140.00", card: "640.00", transfer: "1350.00", boleto: "0.00", counter_received: "0.00" } }, total: items.length, items,
});

export type Reply = { readonly status: number; readonly body: unknown } | "offline" | "never" | Promise<unknown>;
export type Call = { readonly method: string; readonly path: string; readonly query: URLSearchParams; readonly body: unknown };
export const ok = (data: unknown, status = 200): Reply => ({ status, body: { data } });
export const refusal = (status: number, reason: string): Reply => ({ status, body: { error: { code: "X", reason, message: "technical message" } } });

/** Resposta por "MÉTODO caminho"; o que o teste não diz tem a resposta comum. */
export type Server = Record<string, (call: Call) => Reply>;
let allowedScreens: string[] = [];
let server: Server = {};
export let calls: Call[] = [];
export const callsTo = (route: string) => calls.filter((call) => `${call.method} ${call.path}` === route);
const common: Server = {
  "GET /yard-cash-sessions": () => ok([line()]),
  "GET /yard-cash-sessions/movements": () => ok(day()),
  "GET /yard-cash-sessions/history": () => ok({ total: 0, people: [], toReview: { count: 0, short: "0.00", over: "0.00" }, items: [] }),
  "GET /yard-cash-sessions/cash-outs/pending": () => ok({ total: 0, limit: 50, offset: 0, items: [] }),
  "GET /yard-cash-sessions/cash-out-limit": () => ok({ limit_cents: 5000 }),
  "POST /attachments": () => ok({ id: RECEIPT_ID, status: "stored", entityType: "financial_cash_session", entityId: CASH_ID, fileName: "nota.png" }, 201),
};

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://x");
  const body = typeof init?.body === "string" ? JSON.parse(init.body) : init?.body;
  const call: Call = { method: init?.method ?? "GET", path: url.pathname, query: url.searchParams, body };
  if (call.method === "GET" && call.path === "/navigation/menu") return Response.json({ data: getMockNavigationMenu().data, metadata: { get effectivePermissions() { return individualGrantFixtureMetadata().effectivePermissions; }, allowedScreenPermissions: allowedScreens } });
  calls.push(call);
  const route = `${call.method} ${call.path}`;
  const reply = await (server[route] ?? common[route] ?? (() => ok(null)))(call);
  if (reply === "never") return new Promise<Response>(() => undefined);
  if (reply === "offline") throw new TypeError("Failed to fetch");
  const answer = reply as { status: number; body: unknown };
  return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { "content-type": "application/json" } });
}) as typeof fetch;

export async function mountPage({ permissions = MANAGER, routes = {}, url = "/patios/caixa", keepTab = false }: { readonly permissions?: readonly string[]; readonly routes?: Server; readonly url?: string; readonly keepTab?: boolean } = {}) {
  if (!keepTab) {
    dom.storage.clear();
    tab.clear();
  }
  calls = [];
  server = routes;
  allowedScreens = permissions.filter((key) => key.startsWith("screen:"));
  setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant, id: "org-1" }, user: { ...mockSession.user, id: "user-1", name: "Ana", roles: ["manager" as never], permissions: [...permissions] as never } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "org-1", tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "manager", permissions, enabledModules: ["patios"], scope: "tenant",
  }));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(h(MemoryRouter, { initialEntries: [url] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(CaixaPage)))))));
  await idle();
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

const event = { preventDefault() {}, stopPropagation() {} };
export const plain = (el: MiniDomNode) => text(el).replace(/\u00a0/g, " ");
export const find = (root: MiniDomNode, tag: string, match: (el: MiniDomElement) => boolean) => elements(root, (el) => el.localName === tag && match(el))[0];
export const button = (root: MiniDomNode, label: RegExp) => find(root, "button", (el) => label.test((el.getAttribute("aria-label") ?? plain(el)).trim()));
export const dialog = (root: MiniDomNode) => find(root, "section", (el) => el.getAttribute("role") === "dialog");
export const rows = (root: MiniDomNode) => elements(root, (el) => el.localName === "tr" && propsOf(el).onKeyDown !== undefined);
export const isDisabled = (el: MiniDomElement | undefined) => propsOf(el!).disabled === true;
/** Nada técnico na tela: nem nome de campo, nem mensagem do servidor, nem identificador. */
export const TECHNICAL = /[a-z]+_[a-z_]+|undefined|null|NaN|tenant|technical message|[0-9a-f]{8}-[0-9a-f]{4}/;

export async function press(el: MiniDomElement | undefined, what: string) {
  assert.ok(el, `não achei: ${what}`);
  await act(async () => (propsOf(el).onClick as (event: unknown) => void)(event));
  await idle();
}
const fieldNamed = (root: MiniDomNode, name: string) => elements(root, (el) => propsOf(el).name === name)[0];
export async function type(root: MiniDomNode, name: string, value: string) {
  const el = fieldNamed(root, name);
  assert.ok(el, `não achei o campo ${name}`);
  await act(async () => (propsOf(el).onChange as (event: unknown) => void)({ target: { value } }));
}
export async function attach(root: MiniDomNode, file = new File(["x"], "nota.png", { type: "image/png" })) {
  const el = fieldNamed(root, "comprovante");
  assert.ok(el, "não achei o comprovante");
  await act(async () => (propsOf(el).onChange as (event: unknown) => void)({ target: { files: [file] } }));
  await idle();
}
/** Envia o formulário da janela `times` vezes no mesmo instante. */
export async function send(root: MiniDomNode, times = 1) {
  const form = find(root, "form", () => true);
  assert.ok(form, "não achei o formulário");
  const onSubmit = propsOf(form).onSubmit as (event: unknown) => void;
  await act(async () => { for (let i = 0; i < times; i++) onSubmit(event); });
  await idle();
}
