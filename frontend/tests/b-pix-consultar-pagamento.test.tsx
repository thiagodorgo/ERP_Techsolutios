import { fixtureMenuResponse } from "./helpers/fixture-menu";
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
const byTestId = (root: MiniDomNode, id: string) => all(root, (el) => el.getAttribute("data-testid") === id)[0];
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

function seed(permissions: readonly string[]) {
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

const BOTH = ["impound_payments:read", "screen:impound_online_payment"];
const requests: { method: string; path: string; body: unknown }[] = [];
let requeryReply: () => Response = () => json(200, { data: { status: "pending_reconciliation" } });

function server(status: string | (() => string)) {
  requests.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const menuResponse = fixtureMenuResponse(input, init?.method);
    if (menuResponse) return menuResponse;
    const path = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://x").pathname;
    requests.push({ method: init?.method ?? "GET", path, body: init?.body });
    if (path.endsWith("/online-payment/requery")) return requeryReply();
    const currentStatus = typeof status === "string" ? status : status();
    if (path.endsWith("/online-payment")) {
      return json(200, { data: { intent: currentStatus === "settled" ? null : payment({ status: currentStatus }) } });
    }
    if (path.endsWith("/online-payments") && currentStatus === "settled") {
      return json(200, { data: [payment({ status: currentStatus, appliedCents: 123456 })] });
    }
    return json(200, { data: [] });
  }) as typeof fetch;
}

test("[M03-06c] sem a permissão de consultar, o botão não existe", async () => {
  seed(BOTH);
  server("pending");
  const view = await mount(providers(h(OnlinePaymentPanel, { processId: "proc-a" })));
  assert.equal(button(view.container, /Consultar pagamento/), undefined);
  await view.unmount();
});

test("[M03-06c] pendente, confirmado e indisponível; só a confirmação relê o dossiê", async () => {
  seed([...BOTH, "impound_payments:requery"]);
  server("pending");
  let dossier = 0;
  const view = await mount(providers(h(OnlinePaymentPanel, { processId: "proc-a", onConfirmed: () => { dossier += 1; } })));

  requeryReply = () => json(200, { data: { status: "pending_reconciliation" } });
  await press(button(view.container, /Consultar pagamento/), "Consultar pagamento");
  assert.match(text(view.container), /O banco ainda não confirmou o pagamento/);
  assert.equal(dossier, 0);
  const posted = requests.find((entry) => entry.method === "POST");
  assert.equal(posted?.path, "/impound-processes/proc-a/online-payment/requery");
  assert.equal(posted?.body, undefined, "corpo vazio");

  requeryReply = () => apiError(503, "requery_unavailable");
  await press(button(view.container, /Consultar pagamento/), "Consultar pagamento");
  assert.match(text(view.container), /Não foi possível consultar o pagamento agora\. Nada foi alterado\./);
  assert.doesNotMatch(text(view.container), /requery_unavailable/);
  assert.equal(dossier, 0);

  requeryReply = () => json(200, { data: { status: "confirmed" } });
  await press(button(view.container, /Consultar pagamento/), "Consultar pagamento");
  assert.match(text(view.container), /O pagamento foi confirmado/);
  assert.equal(dossier, 1);

  requeryReply = () => apiError(403, "permission_required");
  await press(button(view.container, /Consultar pagamento/), "Consultar pagamento com permissão retirada");
  assert.match(text(view.container), /Seu perfil não pode consultar este pagamento/);
  assert.equal(button(view.container, /Consultar pagamento/), undefined);
  assert.equal(dossier, 1);
  await view.unmount();
});

test("[M03-06c] cobrança liquidada não oferece consulta", async () => {
  seed([...BOTH, "impound_payments:requery"]);
  server("settled");
  const view = await mount(providers(h(OnlinePaymentPanel, { processId: "proc-a" })));
  assert.equal(button(view.container, /Consultar pagamento/), undefined);
  await view.unmount();
});

test("[M03-06c] resposta perdida relê a cobrança e não afirma que nada mudou", async () => {
  seed([...BOTH, "impound_payments:requery"]);
  let status = "pending";
  let dossier = 0;
  server(() => status);
  requeryReply = () => {
    status = "settled";
    throw new TypeError("Failed to fetch");
  };
  const view = await mount(providers(h(OnlinePaymentPanel, { processId: "proc-a", onConfirmed: () => { dossier += 1; } })));
  try {
    await press(button(view.container, /Consultar pagamento/), "Consultar pagamento");
    assert.doesNotMatch(text(view.container), /Nada foi alterado/);
    assert.match(text(view.container), /A cobrança aparece como liquidada na última leitura do sistema/);
    const time = all(view.container, (el) => el.localName === "time")[0];
    assert.ok(time);
    const timestamp = propsOf(time).dateTime;
    assert.ok(typeof timestamp === "string", "o aviso informa quando a situação foi lida");
    assert.ok(Number.isFinite(Date.parse(timestamp)));
    assert.match(text(view.container), /A resposta da consulta não chegou/);
    const postIndex = requests.findIndex((entry) => entry.method === "POST");
    assert.notEqual(postIndex, -1);
    assert.ok(requests.slice(postIndex + 1).some((entry) => entry.method === "GET" && entry.path.endsWith("/online-payment")));
    assert.equal(button(view.container, /Consultar pagamento/), undefined, "a cobrança relida já foi quitada");
    assert.equal(dossier, 1, "a baixa verificada pela leitura atualiza também o saldo do processo");
  } finally {
    await view.unmount();
  }
});
