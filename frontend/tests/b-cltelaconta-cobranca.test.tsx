import { fixtureMenuMetadata as individualGrantFixtureMetadata } from "./helpers/fixture-menu";
import { fixtureNavigationMenu as getMockNavigationMenu } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => consoleErrors.push(args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : String(arg))).join(" "));

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { MemoryRouter } = await import("react-router-dom");
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { OnlinePaymentPanel } = await import("../src/modules/patios/payments/OnlinePaymentPanel");

const h = React.createElement;
type ActFn = (callback: () => Promise<void> | void) => Promise<void>;
const act = (React as unknown as { act: ActFn }).act;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, [], "nenhum console.error em todo o arquivo");
});

async function settle(rounds = 8) {
  for (let step = 0; step < rounds; step += 1) {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  }
}

function payment(overrides: Record<string, unknown> = {}) {
  return {
    id: "pix-1", status: "pending", cancelReason: null, currency: "BRL", amountCents: 123456,
    amountLabel: "R$ 9.876,54", paidCents: 1, appliedCents: 0, heldCents: 0, heldReason: null,
    refundedCents: 0, methods: ["PIX"], payerName: "Pagador Mascarado", payerDocument: "***.***.***-10",
    accountScope: "organization", payUrl: null, pixCopyPaste: null, expiresAt: "2026-12-21T12:00:00.000Z",
    settledAt: null, reversedAt: null, createdAt: "2026-12-20T12:00:00.000Z", ...overrides,
  };
}

const all = (root: MiniDomNode, match: (el: MiniDomElement) => boolean) => elements(root, match);
const button = (root: MiniDomNode, pattern: RegExp) => all(root, (el) => el.localName === "button" && pattern.test(text(el)))[0];

async function press(el: MiniDomElement | undefined, label: string) {
  assert.ok(el, `elemento não encontrado: ${label}`);
  const onClick = propsOf(el).onClick as ((event: unknown) => void) | undefined;
  assert.equal(typeof onClick, "function", `onClick ausente: ${label}`);
  await act(async () => onClick!({ preventDefault() {}, stopPropagation() {}, currentTarget: el, target: el }));
  await settle();
}

async function mount(node: React.ReactElement) {
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(node));
  await settle();
  return {
    container,
    render: async (next: React.ReactElement) => { await act(async () => root.render(next)); await settle(); },
    unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); },
  };
}

let allowedScreens: string[] = [];
function seed(permissions: readonly string[]) {
  allowedScreens = permissions.filter((key) => key.startsWith("screen:"));
  dom.storage.clear();
  setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant, id: "org-pix" }, user: { ...mockSession.user, roles: ["operator" as never], permissions: [...permissions] as never } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "org-pix", tenantName: "Organização de Teste", tenantStatus: "active", branchId: "patio-1",
    branchName: "Pátio de Teste", role: "operator", permissions, enabledModules: ["dashboard", "patios"], scope: "tenant",
  }));
}

const providers = (child: React.ReactElement) => h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, child))));
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const apiError = (status: number, reason: string) => json(status, { error: { code: "ERR", reason, message: reason } });


// M03-05c — gerar, consultar e reemitir: quem pode, o que vai no pedido e o que nunca vai.
const READ = ["impound_payments:read", "screen:impound_online_payment"];
const FULL = [...READ, "charging:online_payment", "impound_payments:requery"];
type Call = { readonly method: string; readonly path: string; readonly body?: Record<string, unknown> };
const calls: Call[] = [];
let live: Record<string, unknown> | null = null;
let history: Record<string, unknown>[] = [];
const pendingRequery = () => json(200, { data: { status: "pending_reconciliation" } });
let requeryReply = pendingRequery;
let createReply: () => Response = () => json(202, { intent: payment() });

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://x").pathname;
  const method = init?.method ?? "GET";
  if (method === "GET" && path === "/navigation/menu") return json(200, { data: getMockNavigationMenu().data, metadata: { get effectivePermissions() { return individualGrantFixtureMetadata().effectivePermissions; }, allowedScreenPermissions: allowedScreens } });
  calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
  if (method === "GET" && path.endsWith("/online-payment")) return json(200, { data: { intent: live } });
  if (method === "GET" && path.endsWith("/online-payments")) return json(200, { data: history });
  if (path.endsWith("/requery")) return requeryReply();
  if (method === "POST") return createReply();
  return apiError(404, "not_found");
}) as typeof fetch;

const posts = () => calls.filter((call) => call.method === "POST");
const inputs = (root: MiniDomNode, type?: string) => all(root, (el) => el.localName === "input" && (type ? propsOf(el).type === type : propsOf(el).type === undefined));
async function change(el: MiniDomElement, value = "") {
  await act(async () => (propsOf(el).onChange as (e: unknown) => void)({ target: { value }, currentTarget: el }));
}
async function submit(root: MiniDomNode) {
  const form = all(root, (el) => el.localName === "form")[0]!;
  await act(async () => (propsOf(form).onSubmit as (e: unknown) => void)({ preventDefault() {} }));
  await settle();
}
async function fillForm(root: MiniDomNode, methodIndex: number) {
  await change(inputs(root, "radio")[methodIndex]!);
  await change(inputs(root)[0]!, "Pessoa Pagadora");
  await change(inputs(root)[1]!, "000.000.000-00");
}
const open = async (permissions: readonly string[]) => {
  seed(permissions);
  calls.length = 0;
  return mount(providers(h(OnlinePaymentPanel, { processId: "proc-a" })));
};

test("só leitura: nenhum botão de gerar, consultar ou trocar", async () => {
  live = payment();
  const view = await open(READ);
  assert.equal(all(view.container, (el) => el.localName === "form").length, 0);
  assert.equal(button(view.container, /Consultar (o )?pagamento|nova cobrança|Gerar/), undefined);
  await view.unmount();
});

test("sem a chave da tela não há ação, mesmo com a chave de gerar", async () => {
  live = null;
  const view = await open(["impound_payments:read", "charging:online_payment", "impound_payments:requery"]);
  assert.equal(all(view.container, (el) => el.localName === "form").length, 0);
  await view.unmount();
});

test("gerar: forma escolhida antes, sem valor no pedido; a chave se repete só enquanto o servidor não responde", async () => {
  live = null;
  let attempt = 0;
  createReply = () => {
    attempt += 1;
    if (attempt === 1) throw new TypeError("rede");
    return json(202, { intent: payment() });
  };
  const view = await open(FULL);
  await change(inputs(view.container)[0]!, "Pessoa Pagadora");
  await change(inputs(view.container)[1]!, "000.000.000-00");
  await submit(view.container);
  assert.equal(posts().length, 0, "sem a forma escolhida nada é enviado");
  await change(inputs(view.container, "radio")[1]!);
  await submit(view.container);
  await submit(view.container);
  const [first, second] = posts();
  assert.equal(first!.path, "/impound-processes/proc-a/online-payment");
  assert.deepEqual(Object.keys(first!.body!).sort(), ["clientActionId", "methods", "payerDocument", "payerName"]);
  assert.deepEqual(first!.body!.methods, ["credit_card"]);
  assert.equal(second!.body!.clientActionId, first!.body!.clientActionId, "queda de rede: mesma chave");
  await view.unmount();
});

test("recusa do servidor aparece em português", async () => {
  live = null;
  createReply = () => apiError(409, "payment_already_pending");
  const view = await open(FULL);
  await fillForm(view.container, 0);
  await submit(view.container);
  assert.match(text(view.container), /Já existe uma cobrança em andamento/);
  assert.doesNotMatch(text(view.container), /payment_already_pending/);
  await view.unmount();
});

test("trocar a cobrança pendente manda a anterior; consultar não manda corpo", async () => {
  live = payment({ id: "pix-antiga" });
  createReply = () => json(202, { intent: payment({ id: "pix-nova" }) });
  const view = await open(FULL);
  try {
    assert.equal(all(view.container, (el) => el.localName === "form").length, 0, "com cobrança em andamento não se gera outra direto");
    await press(button(view.container, /Consultar pagamento/), "consultar");
    assert.equal(posts()[0]!.path, "/impound-processes/proc-a/online-payment/requery");
    assert.equal(posts()[0]!.body, undefined);
    assert.match(text(view.container), /Pagamento ainda pendente/);
    await press(button(view.container, /Trocar por uma nova/), "trocar");
    await fillForm(view.container, 0);
    await submit(view.container);
    const reissue = posts()[1]!;
    assert.equal(reissue.path, "/impound-processes/proc-a/online-payment/reissue");
    assert.equal(reissue.body!.intentId, "pix-antiga");
  } finally {
    await view.unmount();
  }
});

test("consulta confirmada informa que o pagamento foi aplicado", async () => {
  live = payment();
  requeryReply = () => {
    live = null;
    history = [payment({ status: "settled", paidCents: 123456, appliedCents: 123456 })];
    return json(200, { data: { status: "confirmed" } });
  };
  const view = await open(FULL);
  try {
    await press(button(view.container, /Consultar pagamento/), "consultar");
    assert.match(text(view.container), /Pagamento confirmado e aplicado/);
  } finally {
    history = [];
    requeryReply = pendingRequery;
    await view.unmount();
  }
});

test("consulta confirmada de valor retido não anuncia aplicação", async () => {
  live = payment();
  requeryReply = () => {
    live = payment({ status: "funds_held", paidCents: 123456, heldCents: 123456 });
    return json(200, { data: { status: "confirmed" } });
  };
  const view = await open(FULL);
  try {
    await press(button(view.container, /Consultar pagamento/), "consultar");
    assert.match(text(view.container), /Pagamento confirmado/);
    assert.doesNotMatch(text(view.container), /Pagamento confirmado e aplicado/);
  } finally {
    requeryReply = pendingRequery;
    await view.unmount();
  }
});

test("consulta permanece disponível para cobrança em aberto ou liquidada somente no histórico", async () => {
  live = null;
  for (const status of ["pending", "settled"]) {
    history = [payment({ status })];
    const view = await open([...READ, "impound_payments:requery"]);
    try {
      await press(button(view.container, /Consultar o pagamento/), `consultar histórico ${status}`);
      assert.doesNotMatch(text(view.container), /Nenhuma cobrança on-line foi encontrada/);
      assert.deepEqual(posts(), [{
        method: "POST", path: "/impound-processes/proc-a/online-payment/requery", body: undefined,
      }]);
      assert.match(text(view.container), /Pagamento em conferência/);
    } finally {
      history = [];
      await view.unmount();
    }
  }
});

test("histórico não libera consulta sem a permissão ou quando a última cobrança foi cancelada", async () => {
  live = null;
  for (const [status, permissions] of [["pending", READ], ["cancelled", FULL]] as const) {
    history = [payment(), payment({ id: "mais-recente", status })];
    const view = await open(permissions);
    try {
      assert.equal(button(view.container, /Consultar (o )?pagamento/), undefined);
      assert.deepEqual(posts(), []);
    } finally {
      history = [];
      await view.unmount();
    }
  }
});
