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
const { adaptImpoundPayment, impoundPaymentStatusLabel } = await import("../src/modules/patios/payments/impound-payments.adapter");
const { formatCents } = await import("../src/modules/patios/payments/impound-payments.format");
const { NO_CHARGE_NOTICE, OnlinePaymentPanel, OnlinePaymentView, PENDING_NO_CODE_NOTICE } = await import("../src/modules/patios/payments/OnlinePaymentPanel");
const { LiberacaoPanel } = await import("../src/modules/patios/release/components/LiberacaoPanel");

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

const adaptedPayment = (overrides: Record<string, unknown> = {}) => adaptImpoundPayment(payment(overrides));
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

test("[CA-R1] 8 estados, amountLabel como veio e centavos inteiros", async () => {
  const states = ["pending", "cancel_requested", "cancelled", "expired", "settled", "funds_held", "disputed", "reversed"];
  assert.deepEqual(states.map((status) => impoundPaymentStatusLabel(adaptedPayment({ status }).status)), [
    "Pendente", "Cancelamento solicitado", "Cancelada", "Expirada", "Liquidada", "Valor retido", "Em contestação", "Devolvida",
  ]);
  const unknown = adaptedPayment({ status: "paid" });
  assert.equal(unknown.status, "unknown");
  assert.equal(impoundPaymentStatusLabel(unknown.status), "Situação desconhecida");
  assert.equal(formatCents(1), "R$ 0,01");
  assert.equal(formatCents(123456789), "R$ 1.234.567,89");
  const view = await mount(h(OnlinePaymentView, { payment: adaptedPayment(), history: [], loading: false, loaded: true, error: null, reload: () => undefined }));
  assert.equal(text(byTestId(view.container, "pix-valor")), "R$ 9.876,54", "amountLabel vem literalmente do servidor");
  assert.doesNotMatch(text(byTestId(view.container, "pix-valor")), /1234\.56/, "não usa float");
  assert.equal(text(byTestId(view.container, "pix-pago")), "R$ 0,01", "paidCents usa centavos inteiros");
  await view.unmount();
});

test("[CA-R3] allowlist do adapter", async () => {
  const adapted = adaptImpoundPayment(payment({ tenantId: "SENTINELA-ORG", externalId: "SENTINELA-EXT", cardNumber: "4111111111111111" }));
  assert.deepEqual(Object.keys(adapted).sort(), [
    "accountScope", "amountCents", "amountLabel", "appliedCents", "cancelReason", "createdAt", "currency", "expiresAt",
    "heldCents", "heldReason", "id", "methods", "paidCents", "payerDocument", "payerName", "payUrl", "pixCopyPaste",
    "refundedCents", "reversedAt", "settledAt", "status",
  ].sort());
  const view = await mount(h(OnlinePaymentView, { payment: adapted, history: [], loading: false, loaded: true, error: null, reload: () => undefined }));
  assert.doesNotMatch(text(view.container), /SENTINELA|4111111111111111/);
  await view.unmount();
});

test("[CA-R5] ausência de cobrança, pending sem código e estados obrigatórios", async () => {
  const empty = await mount(h(OnlinePaymentView, { payment: null, history: [], loading: false, loaded: true, error: null, reload: () => undefined }));
  assert.match(text(empty.container), new RegExp(NO_CHARGE_NOTICE));
  assert.doesNotMatch(text(empty.container), new RegExp(["canal", "desligado"].join(" "), "i"));
  assert.equal(all(empty.container, (el) => el.localName === "button").length, 1, "vazio tem apenas Atualizar situação");
  await empty.unmount();
  const pending = await mount(h(OnlinePaymentView, { payment: adaptedPayment(), history: [], loading: false, loaded: true, error: null, reload: () => undefined }));
  assert.match(text(pending.container), new RegExp(PENDING_NO_CODE_NOTICE));
  await pending.unmount();
  const loading = await mount(h(OnlinePaymentView, { payment: null, history: [], loading: true, loaded: false, error: null, reload: () => undefined }));
  assert.ok(all(loading.container, (el) => String(el.getAttribute("class") ?? "").includes("skeleton")).length > 0);
  await loading.unmount();
});

type DeferredResponse = { readonly promise: Promise<Response>; readonly resolve: (response: Response) => void };
function deferredResponse(): DeferredResponse {
  let resolve!: (response: Response) => void;
  return { promise: new Promise<Response>((done) => { resolve = done; }), resolve };
}

test("[CA-R4] erro na releitura e resposta atrasada preservam o estado", async () => {
  seed(["impound_payments:read", "screen:impound_online_payment"]);
  let mode: "ok" | "fail" = "ok";
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const menuResponse = fixtureMenuResponse(input);
    if (menuResponse) return menuResponse;
    const path = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://x").pathname;
    if (mode === "fail") return apiError(503, "scope_reader_unavailable");
    if (path.endsWith("/online-payment")) return json(200, { data: { intent: payment({ amountLabel: "R$ 111,00" }) } });
    if (path.endsWith("/online-payments")) return json(200, { data: [] });
    return apiError(404, "not_found");
  }) as typeof fetch;
  const view = await mount(providers(h(OnlinePaymentPanel, { processId: "proc-a" })));
  assert.match(text(view.container), /R\$ 111,00/);
  mode = "fail";
  await press(button(view.container, /Atualizar situação/), "Atualizar situação");
  assert.match(text(view.container), /R\$ 111,00/, "503 preserva a cobrança já mostrada");
  assert.match(text(view.container), /Não foi possível carregar a cobrança agora/);
  await view.unmount();

  const delayedCurrent = deferredResponse();
  const delayedHistory = deferredResponse();
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://x").pathname;
    if (path.includes("proc-a") && path.endsWith("/online-payment")) return delayedCurrent.promise;
    if (path.includes("proc-a") && path.endsWith("/online-payments")) return delayedHistory.promise;
    if (path.includes("proc-b") && path.endsWith("/online-payment")) return json(200, { data: { intent: payment({ id: "pix-b", amountLabel: "R$ 222,00" }) } });
    if (path.includes("proc-b") && path.endsWith("/online-payments")) return json(200, { data: [] });
    return apiError(404, "not_found");
  }) as typeof fetch;
  const stale = await mount(providers(h(OnlinePaymentPanel, { processId: "proc-a" })));
  await stale.render(providers(h(OnlinePaymentPanel, { processId: "proc-b" })));
  assert.match(text(stale.container), /R\$ 222,00/);
  delayedCurrent.resolve(json(200, { data: { intent: payment({ id: "pix-a", amountLabel: "R$ 999,00" }) } }));
  delayedHistory.resolve(json(200, { data: [] }));
  await settle();
  assert.match(text(stale.container), /R\$ 222,00/);
  assert.doesNotMatch(text(stale.container), /R\$ 999,00/, "resposta velha de A não substitui B");
  await stale.unmount();
});

const PROCESS_ID = "550e8400-e29b-41d4-a716-446655440000";
const processView = {
  id: PROCESS_ID, vehiclePlate: "ABC1D23", vehicleUnidentified: false, yardId: "yard-1", profileId: "profile-1",
  status: "RELEASE_IN_PROGRESS", statusLabel: "Liberação em andamento", enteredAt: "2026-12-19T10:00:00.000Z",
  frozenAt: null, originAuthority: "Autoridade de Teste", custodySeqHead: 1, createdAt: "2026-12-19T10:00:00.000Z",
  updatedAt: "2026-12-20T10:00:00.000Z",
} as never;
const release = {
  id: "rel-1", processId: PROCESS_ID, kind: "STANDARD", status: "IN_PROGRESS", authorityApprovedAt: null,
  recipientName: "Pessoa Mascarada", recipientDocument: "***.***.***-10", recipientRelationship: "OWNER",
  repairDeadline: null, releasedAt: null, settledTotal: null, createdAt: "2026-12-20T10:00:00.000Z",
  updatedAt: "2026-12-20T10:00:00.000Z",
};
const statement = {
  processId: PROCESS_ID, currency: "BRL", lines: [], subtotals: [], total: "100.00", paidTotal: "0.00",
  balance: "100.00", asOfSource: "frozen", projectedLines: null, projectedTotal: null, projectedBalance: null,
  projectionBlocked: null, cap: null, asOf: "2026-12-20T10:00:00.000Z", reconciliationPending: false,
  overAccruedDailies: 0,
} as never;

function installReleaseFetch() {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const menuResponse = fixtureMenuResponse(input, init?.method);
    if (menuResponse) return menuResponse;
    const method = init?.method ?? "GET";
    const path = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://x").pathname;
    calls.push(`${method} ${path}`);
    if (method !== "GET") return apiError(405, "method_not_allowed");
    if (path === `/impound-processes/${PROCESS_ID}/release`) return json(200, { data: release, checks: [] });
    if (path === `/impound-processes/${PROCESS_ID}/online-payment`) return json(200, { data: { intent: null } });
    if (path === `/impound-processes/${PROCESS_ID}/online-payments`) return json(200, { data: [] });
    return apiError(404, "not_found");
  }) as typeof fetch;
  return calls;
}

async function mountRelease(permissions: readonly string[]) {
  const effectivePermissions = [...permissions, "impound:read"];
  await act(async () => seed(effectivePermissions));
  const calls = installReleaseFetch();
  const view = await mount(providers(h(LiberacaoPanel, { process: processView, statement, context: {}, onDone: () => undefined })));
  return { ...view, calls };
}

test("[CA-R2] cartão só com os dois predicados e nenhum controle de criar", async () => {
  const combinations = [
    [[], false], [["impound_payments:read"], false], [["screen:impound_online_payment"], false],
    [["impound_payments:read", "screen:impound_online_payment"], true],
  ] as const;
  for (const [permissions, visible] of combinations) {
    const view = await mountRelease([...permissions, "charging:online_payment"]);
    assert.equal(text(view.container).includes("Pagamento on-line"), visible, permissions.join(" + ") || "nenhuma");
    assert.doesNotMatch(text(view.container), /Cobrar on-line/i, "nenhuma combinação cria controle de cobrança");
    assert.equal(view.calls.some((call) => call.startsWith("POST ")), false, "tela somente leitura");
    await view.unmount();
  }
});

test("[CA-R6] quitação manual intacta", async () => {
  const withoutScreen = await mountRelease(["charging:settle"]);
  assert.equal(button(withoutScreen.container, /Registrar quitação/), undefined, "sem screen:impound_settlement, ação oculta");
  await withoutScreen.unmount();
  const withBoth = await mountRelease(["charging:settle", "screen:impound_settlement"]);
  const settleButton = button(withBoth.container, /Registrar quitação/);
  assert.ok(settleButton, "com as duas chaves, quitação manual continua operacional");
  assert.equal(Boolean(propsOf(settleButton).disabled), false);
  assert.match(text(withBoth.container), /A quitação registra o pagamento presencial/);
  await withBoth.unmount();
});

// fix1012-claude — consertos P1–P4 e P6 da revisão rev1012-claude-1635; cada teste fica vermelho sem o conserto.
test("[fix1012-P1] painel sem cor hex: só tokens do design system", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("../src/modules/patios/payments/OnlinePaymentPanel.tsx", import.meta.url), "utf8");
  assert.deepEqual(source.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [], [], "cor escrita em hex no painel");
});

test("[fix1012-P2] valor pago usa o mesmo estilo dos demais valores", async () => {
  const view = await mount(h(OnlinePaymentView, { payment: adaptedPayment(), history: [], loading: false, loaded: true, error: null, reload: () => undefined }));
  const valor = byTestId(view.container, "pix-valor");
  const pago = byTestId(view.container, "pix-pago");
  assert.ok(valor && pago);
  assert.deepEqual(propsOf(pago).style, propsOf(valor).style, "pix-pago com o mesmo estilo de pix-valor");
  await view.unmount();
});

test("[fix1012-P3] 'Tentar de novo' tem alvo de 44 px", async () => {
  const error = { title: "Não foi possível carregar a cobrança", message: "Não foi possível carregar a cobrança agora.", retryable: true, denied: false };
  const view = await mount(h(OnlinePaymentView, { payment: null, history: [], loading: false, loaded: true, error, reload: () => undefined }));
  const retry = button(view.container, /Tentar de novo/);
  assert.ok(retry, "botão Tentar de novo");
  const style = (propsOf(retry).style ?? {}) as { minHeight?: number };
  assert.ok((style.minHeight ?? 0) >= 44, `minHeight ${style.minHeight}`);
  await view.unmount();
});

test("[fix1012-P4] 'Válida até' só aparece em cobrança pendente", async () => {
  for (const status of ["pending", "settled", "expired", "funds_held", "cancelled", "reversed", "disputed", "cancel_requested", "paid"]) {
    const view = await mount(h(OnlinePaymentView, { payment: adaptedPayment({ status }), history: [], loading: false, loaded: true, error: null, reload: () => undefined }));
    assert.equal(/Válida até/.test(text(view.container)), status === "pending", status);
    await view.unmount();
  }
});

test("[fix1012-P6] link de pagamento só com https", () => {
  assert.equal(adaptedPayment({ payUrl: "http://pagamento.exemplo.invalid/c/1" }).payUrl, null);
  assert.equal(adaptedPayment({ payUrl: "javascript:alert(1)" }).payUrl, null);
  assert.equal(adaptedPayment({ payUrl: "https://pagamento.exemplo.invalid/c/1" }).payUrl, "https://pagamento.exemplo.invalid/c/1");
});
