import { fixtureMenuMetadata as individualGrantFixtureMetadata } from "./fixture-menu";
import assert from "node:assert/strict";
import { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./mini-dom";
import { withOpenBalance } from "./title-wire";

// B-LEG-M04-07 — monta uma tela do Financeiro com os provedores e os serviços reais. A rede é o único dublê: cada teste diz
// o que o servidor responde, e o padrão abaixo cobre o que a página do Financeiro sempre lê.
process.env.VITE_USE_MOCKS = "false";

export const dom = installMiniDom();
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
const { AuthProvider } = await import("../../src/providers/AuthProvider");
const { TenantProvider } = await import("../../src/providers/TenantProvider");
const { PermissionProvider } = await import("../../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../../src/modules/auth/auth.storage");
const { mockSession } = await import("../../src/mocks/auth/context");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
export const settle = async () => {
  for (let i = 0; i < 8; i++) await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 0)));
};

export const TENANT_ID = "org-financeiro";
export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const ACC_BANCO = uuid(901);
export const ACC_CAIXA = uuid(902);
/** Perfil Financeiro completo. */
export const FINANCE = [
  "financial_titles:read",
  "financial_titles:create",
  "financial_titles:update",
  "financial_entries:read",
  "financial_entries:create",
  "financial_entries:update",
  "financial_entries:reverse",
  "financial_accounts:read",
  "screen:finance.accounts",
  "screen:finance.statement",
  "screen:finance.reconciliation",
  "screen:finance.receivables",
  "screen:finance.payables",
  "financial_accounts:create",
  "financial_accounts:update",
  "financial_categories:read",
  "reports:read",
  "reports:money:read",
];

export type Call = { readonly method: string; readonly path: string; readonly query: URLSearchParams; readonly screenPath: string | null; readonly body: any };
export type Respond = (call: Call) => Response | Promise<Response> | null | undefined;
export const calls: Call[] = [];
export const json = (status: number, body: unknown) => new Response(JSON.stringify(withOpenBalance(body)), { status, headers: { "content-type": "application/json" } });
export const refuse = (status: number, reason: string) => json(status, { error: { code: "REFUSED", reason, message: "corpo cru do servidor" } });
export const writes = () => calls.filter((call) => call.method !== "GET");

/** Vence em 3 dias: as três aparências mostram (a C só lista até 7 dias). */
export const DUE_SOON = `${new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10)}T00:00:00.000Z`;
export const title = (over: Record<string, unknown> = {}) => ({
  id: uuid(1),
  direction: "receivable",
  partyType: "customer",
  partyName: "Cliente Alfa",
  partyId: null,
  document: "NF 0001",
  category: null,
  amount: 1000,
  currency: "BRL",
  dueDate: DUE_SOON,
  paidAmount: 0,
  abatementAmount: 0,
  status: "open",
  competencia: "2030-01",
  accountId: null,
  workOrderId: null,
  installment: null,
  overdue: false,
  active: true,
  createdAt: "2026-10-01T12:00:00.000Z",
  ...over,
});
export const TITLES = [
  title(),
  title({ id: uuid(2), partyName: "Cliente Beta", document: "NF 0002", amount: 500, paidAmount: 100, abatementAmount: 50, status: "partially_paid", installment: { launchId: uuid(77), number: 2, total: 5, label: "02/05" } }),
  title({ id: uuid(3), direction: "payable", partyType: "supplier", partyName: "Fornecedor Gama", document: "BOL 3", amount: 320 }),
];

const account = (id: string, name: string, kind: string) => ({ id, name, kind, currency: "BRL", openingBalance: 0, bankName: kind === "bank" ? "Banco Um" : null, agency: kind === "bank" ? "0001" : null, accountNumber: kind === "bank" ? "12345-6" : null, active: true, createdAt: "2026-01-01T00:00:00.000Z" });
export const ACCOUNTS = [account(ACC_BANCO, "Banco Um Matriz", "bank"), account(ACC_CAIXA, "Caixa da sede", "cash")];
const side = { openAmount: 1350, openCount: 2, overdueAmount: 0, overdueCount: 0, inDisputeCount: 0 };
export const SUMMARY = {
  receivable: side,
  payable: { ...side, openAmount: 320, openCount: 1 },
  settledThisMonth: { competencia: "2026-12", inflow: 0, outflow: 0 },
  cash: { totalBalance: 0, accountCount: 2, currency: "BRL" },
  cheques: { pendingReceivedCount: 0, pendingReceivedAmount: 0, pendingIssuedCount: 0, pendingIssuedAmount: 0, linkedPendingCount: 0, linkedPendingAmount: 0 },
  cashFlow: [],
  recentTitles: [],
};

/** O que a página do Financeiro sempre lê; o resto é 404, e o teste que precisa responde. */
export function financeServer(call: Call): Response {
  const { path, query, method } = call;
  if (method !== "GET") return refuse(404, "not_found");
  if (path === "/me") return json(200, { data: { accessScope: { organizationWide: true } } });
  if (path === "/financial-summary") return json(200, { data: SUMMARY });
  if (path === "/financial-accounts") return json(200, { items: ACCOUNTS, pagination: { limit: 100, offset: 0, total: ACCOUNTS.length } });
  const balance = /^\/financial-accounts\/([^/]+)\/balance$/.exec(path);
  if (balance) return json(200, { data: { accountId: balance[1], currency: "BRL", openingBalance: 0, in: 0, out: 0, balance: 0 } });
  const oneAccount = /^\/financial-accounts\/([^/]+)$/.exec(path);
  if (oneAccount) return json(200, { data: ACCOUNTS.find((item) => item.id === oneAccount[1]) });
  if (path === "/financial-titles") {
    const items = TITLES.filter((item) => item.direction === (query.get("direction") ?? "receivable"));
    return json(200, { items, pagination: { limit: 100, offset: 0, total: items.length } });
  }
  const oneTitle = /^\/financial-titles\/([^/]+)$/.exec(path);
  if (oneTitle) return json(200, { data: { ...TITLES.find((item) => item.id === oneTitle[1]), description: "Remoção na rodovia", issueDate: "2026-11-05T00:00:00.000Z" } });
  if (path === "/financial-entries/reconciliation-policy") return json(200, { data: { canUnreconcile: false, delegatedToFinance: false } });
  if (path === "/financial-entries/aggregate") return json(200, { data: { groupBy: query.get("group_by") ?? "none", currency: "BRL", timezone: "America/Sao_Paulo", items: [{ bucket: null, count: 0, inflow: 0, outflow: 0, net: 0 }] } });
  if (path === "/financial-entries") return json(200, { items: [], pagination: { limit: 100, offset: 0, total: 0 } });
  if (path === "/financial-categories") return json(200, { data: { items: [{ id: uuid(801), name: "Recebimento de cliente", kind: "history", isActive: true }], pagination: { limit: 100, offset: 0, total: 1 } } });
  return refuse(404, "not_found");
}

export async function mount(
  component: Parameters<typeof React.createElement>[0],
  options: { readonly url: string; readonly permissions?: readonly string[]; readonly backendRoles?: string[]; readonly respond?: Respond; readonly appearance?: "A" | "B" | "C"; readonly screen?: string; readonly tenantId?: string; readonly modules?: readonly string[]; readonly keep?: boolean },
) {
  const permissions = [...(options.permissions ?? FINANCE)];
  const tenantId = options.tenantId ?? TENANT_ID;
  if (!options.keep) dom.storage.clear();
  setStoredAuthSession({
    ...mockSession,
    tenant: { id: tenantId, name: "Organização de Teste" },
    user: { ...mockSession.user, roles: ["Financeiro" as never], backendRoles: options.backendRoles, permissions },
  });
  dom.storage.set(
    "erp-techsolutions.active-context",
    JSON.stringify({ tenantId, tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "Financeiro", permissions, enabledModules: options.modules ?? ["dashboard", "finance"], scope: "tenant" }),
  );
  if (options.appearance) dom.storage.set(`techsol.aparencia.${tenantId}.${mockSession.user.id}`, JSON.stringify({ [options.screen ?? "financeiro"]: options.appearance }));
  calls.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(`http://x${String(input).replace(/^.*\/api\/v1/, "")}`);
    const call: Call = { method: init?.method ?? "GET", path: url.pathname, query: url.searchParams, screenPath: new Headers(init?.headers).get("X-Screen-Path"), body: init?.body ? JSON.parse(String(init.body)) : null };
    calls.push(call);
    const reply = await options.respond?.(call);
    if (reply) return reply;
    if (call.method === "GET" && call.path === "/navigation/menu") {
      return json(200, {
        data: [{
          id: "finance.dashboard", label: "Financeiro", path: "/finance", icon: "ChartNoAxesCombined",
          group: "finance", order: 400, status: "implemented", requiredPermissions: [],
        }],
        metadata: { get effectivePermissions() { return individualGrantFixtureMetadata().effectivePermissions; },
          enabledModules: options.modules ?? ["dashboard", "finance"],
          allowedScreenPermissions: permissions.filter((key) => key.startsWith("screen:")),
        },
      });
    }
    return financeServer(call);
  }) as typeof fetch;
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: [options.url] }, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, h(component))))));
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

export const all = (root: MiniDomNode, tag: string) => elements(root, (el) => el.localName === tag);
export const plain = (el: MiniDomNode) => text(el).replace(/\u00a0/g, " ");
export const button = (root: MiniDomNode, label: string | RegExp) =>
  all(root, "button").find((el) => (typeof label === "string" ? plain(el).trim() === label : label.test((el.getAttribute("aria-label") ?? "").replace(/\u00a0/g, " "))));
export const link = (root: MiniDomNode, label: string) => all(root, "a").find((el) => plain(el).trim() === label);
export const rows = (root: MiniDomNode) => all(root, "tr").filter((el) => el.hasAttribute("data-row-key"));
export const row = (root: MiniDomNode, key: string) => rows(root).find((el) => el.getAttribute("data-row-key") === key);
export const details = (root: MiniDomNode) => elements(root, (el) => el.getAttribute("class") === "pat-ab-detail-row");
export const dialog = (root: MiniDomNode) => elements(root, (el) => el.getAttribute("role") === "dialog")[0];
const nameOf = (el: MiniDomElement) => el.getAttribute("name") ?? ((el as unknown as { name?: string }).name ?? null);
export const field = (root: MiniDomNode, name: string) => elements(root, (el) => nameOf(el) === name || el.getAttribute("aria-label") === name)[0];

async function fire(el: MiniDomElement | undefined, handler: string, event: Record<string, unknown>) {
  assert.ok(el, `elemento para ${handler} não encontrado`);
  assert.equal(el.hasAttribute("disabled"), false, `"${plain(el)}" está desabilitado`);
  const callback = propsOf(el)[handler] as ((event: unknown) => void) | undefined;
  assert.equal(typeof callback, "function", `${handler} ausente em <${el.localName}> "${plain(el).slice(0, 60)}"`);
  // Sem devolver a promessa do tratador: o `act` não pode esperar uma resposta que o teste segura de propósito.
  await act(async () => {
    callback!({ preventDefault() {}, stopPropagation() {}, target: el, currentTarget: el, ...event });
  });
  await settle();
}
/** Solta uma resposta presa dentro do `act`. */
export async function release(run: () => void) {
  await act(async () => run());
  await settle();
}
export const press = (el: MiniDomElement | undefined) => fire(el, "onClick", {});
export const key = (el: MiniDomElement | undefined, name: string) => fire(el, "onKeyDown", { key: name });
export const type = (el: MiniDomElement | undefined, value: string) => fire(el, "onChange", { target: { value }, currentTarget: { value } });
export const submit = (el: MiniDomElement | undefined) => fire(el, "onSubmit", {});
export async function refreshAll() {
  await act(async () => {
    for (const interval of dom.intervals) interval.fn?.();
  });
  await settle();
}
