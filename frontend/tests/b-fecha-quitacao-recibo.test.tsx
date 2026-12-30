import { fixtureMenuResponse } from "./helpers/fixture-menu";
import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement, type MiniDomNode } from "./helpers/mini-dom";

// B-FECHA-BALCAO-QUITACAO-TELA (fatia C2) — a etapa final da quitação abre o recibo daquele ato. Painel REAL com os
// provedores; o `fetch` é o único dublê, no contrato de charge.dto.ts. Dados fictícios (repositório público).

process.env.VITE_USE_MOCKS = "false";
const dom = installMiniDom();
const tabStorage = new Map<string, string>();
(dom.win as unknown as { sessionStorage: unknown }).sessionStorage = {
  getItem: (key: string) => tabStorage.get(key) ?? null,
  setItem: (key: string, value: unknown) => void tabStorage.set(key, String(value)),
  removeItem: (key: string) => void tabStorage.delete(key),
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
const { AuthProvider } = await import("../src/providers/AuthProvider");
const { TenantProvider } = await import("../src/providers/TenantProvider");
const { PermissionProvider } = await import("../src/providers/PermissionProvider");
const { setStoredAuthSession } = await import("../src/modules/auth/auth.storage");
const { mockSession } = await import("../src/mocks/auth/context");
const { LiberacaoPanel } = await import("../src/modules/patios/release/components/LiberacaoPanel");
const { adaptSettleResult } = await import("../src/modules/patios/release/release.adapter");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const idle = async () => {
  for (let i = 0; i < 8; i++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
};

const PID = "550e8400-e29b-41d4-a716-446655440000";
const OTHER = "00000000-0000-4000-8000-00000000a001"; // recibo mais novo da lista, de outro ato
const MINE = "00000000-0000-4000-8000-00000000a002";
const BASE = ["impound:read", "charging:read", "charging:settle", "screen:impound_settlement"];
const ALL = [...BASE, "screen:financial_receipt_detail"];

const PREVIEW = {
  kind: "payment", amount: "150.00", currency: "BRL", chargeCount: 1, reversedDailyCount: 0,
  account: { id: "a1", name: "Conta do pátio" }, accountProblem: null, today: "2026-12-22", earliestPaidOn: "2026-12-20", cashSessionOpen: null,
};
const NOTHING = { ...PREVIEW, kind: "nothing_due", amount: "0.00", chargeCount: 0 };
const RECONCILE = { ...PREVIEW, kind: "reconciliation", amount: "0.00", chargeCount: 0, reversedDailyCount: 2 };
const SETTLEMENT = { id: MINE, titleId: "t2", entryId: "e2", accountId: "a1", paymentMethod: "pix", amount: "150.00", currency: "BRL", paidAt: "2026-12-22T12:00:00.000Z" };
const settled = (over: Record<string, unknown> = {}) => ({
  data: { settledTotal: "150.00", settledCount: 1, estornoCount: 0, chargeIds: ["c1"], replayed: false, settlement: SETTLEMENT, ...over },
});
const RECEIPT = {
  version: 1, id: MINE, processId: PID, titleId: "t2", entryId: "e2", originalAmount: "150.00", paidAmount: "150.00", paidAt: "2026-12-22T12:00:00.000Z",
  paymentMethod: "pix", accountId: "a1", currency: "BRL", partyName: "PESSOA FICTÍCIA", note: null, settledTotal: "150.00",
  lines: [{ chargeId: "c1", kind: "REMOVAL", kindLabel: "Remoção", refDate: null, description: "Remoção do veículo", amount: "150.00" }],
  reversal: null,
};
const RELEASE = {
  id: "rel-1", processId: PID, kind: "STANDARD", status: "IN_PROGRESS", createdAt: "2026-12-20T10:00:00.000Z", updatedAt: "2026-12-20T10:00:00.000Z",
};
const PROCESS = {
  id: PID, vehiclePlate: "TST0A00", yardId: "yard-1", profileId: "p-1", status: "RELEASE_IN_PROGRESS", statusLabel: "Em liberação",
  enteredAt: "2026-12-10T10:00:00.000Z", createdAt: "2026-12-10T10:00:00.000Z", updatedAt: "2026-12-19T13:00:00.000Z",
};

type Reply = { readonly status: number; readonly body: unknown } | "offline";
const ok = (body: unknown): Reply => ({ status: 200, body });
let previews: Reply[] = [];
let settles: Reply[] = [];
let calls: string[] = [];

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const menuResponse = fixtureMenuResponse(input, init?.method);
  if (menuResponse) return menuResponse;
  const method = init?.method ?? "GET";
  const path = new URL(String(input).replace(/^.*\/api\/v1/, ""), "http://x").pathname;
  calls.push(`${method} ${path}`);
  const answer = (queue: Reply[]) => {
    const reply = queue.length > 1 ? queue.shift() : queue[0];
    if (!reply) throw new Error(`sem resposta prevista: ${method} ${path}`);
    if (reply === "offline") throw new TypeError("Failed to fetch");
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "content-type": "application/json" } });
  };
  if (path === `/impound-processes/${PID}/release`) return answer([ok({ data: RELEASE, checks: [] })]);
  if (path === `/impound-processes/${PID}/charges/settlement-preview`) return answer(previews);
  if (path === `/impound-processes/${PID}/charges/settle`) return answer(settles);
  if (path === `/impound-processes/${PID}/settlement-receipts`) {
    const item = (id: string, paidAt: string) => ({ id, paidAt, amount: "150.00", currency: "BRL", paymentMethod: "pix", reversedAt: null });
    return answer([ok({ data: [item(OTHER, "2026-12-23T12:00:00.000Z"), item(MINE, "2026-12-22T12:00:00.000Z")] })]);
  }
  if (path.endsWith(`/settlement-receipt/${MINE}`)) return answer([ok({ data: RECEIPT })]);
  return answer([{ status: 404, body: { error: { code: "NOT_FOUND", reason: "not_found", message: "x" } } }]);
}) as typeof fetch;

async function mountPanel(permissions: readonly string[]) {
  dom.storage.clear();
  tabStorage.clear();
  calls = [];
  setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant, id: "org-1" }, user: { ...mockSession.user, id: "user-1", roles: ["manager" as never], permissions: [...permissions] as never } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({
    tenantId: "org-1", tenantName: "Organização de Teste", tenantStatus: "active", branchId: "fil-1", branchName: "Matriz", role: "manager", permissions, enabledModules: ["patios"], scope: "tenant",
  }));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const node = h(LiberacaoPanel, { process: PROCESS as never, statement: null, context: {}, onDone: () => undefined });
  await act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, node))))));
  await idle();
  return {
    container,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.doc.body.removeChild(container);
    },
  };
}

const buttons = (root: MiniDomNode, label: RegExp) => elements(root, (el) => el.localName === "button" && label.test((el.getAttribute("aria-label") ?? text(el)).trim()));
const dialogs = () => elements(dom.doc.body, (el) => el.getAttribute("role") === "dialog");
const dialogNames = () => dialogs().map((el) => el.getAttribute("aria-label"));
const openButton = () => dialogs().flatMap((dialog) => buttons(dialog, /^Abrir recibo$/))[0];
const receiptReads = () => calls.filter((call) => call.includes("/settlement-receipt/"));

async function press(el: MiniDomElement | undefined, what: string) {
  assert.ok(el, `não achei: ${what}`);
  await act(async () => (propsOf(el).onClick as (event: unknown) => void)({ preventDefault() {}, stopPropagation() {} }));
  await idle();
}
async function escape() {
  await act(async () => void (dom.win.dispatchEvent as (event: unknown) => void)({ type: "keydown", key: "Escape" }));
  await idle();
}

/** Abre a janela, escolhe o recebido no balcão (se for pagamento) e envia. */
async function register(permissions: readonly string[] = ALL, options: { previews?: Reply[]; settles?: Reply[] } = {}) {
  previews = options.previews ?? [ok({ data: PREVIEW }), ok({ data: NOTHING })];
  settles = options.settles ?? [ok(settled())];
  const view = await mountPanel(permissions);
  await press(buttons(view.container, /^Registrar quitação$/)[0], "o botão da quitação no cartão");
  const radio = elements(view.container, (el) => el.localName === "input" && propsOf(el).value === "counter_received")[0];
  if (radio) await act(async () => (propsOf(radio).onChange as (event: unknown) => void)({ target: { value: "counter_received" } }));
  const form = elements(view.container, (el) => el.localName === "form" && el.getAttribute("aria-label") === "Registrar quitação")[0];
  await act(async () => (propsOf(form!).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
  await idle();
  return view;
}

test("o adaptador lê o número do ato, e fica sem número no acerto e na resposta antiga", () => {
  assert.equal(adaptSettleResult(settled()).settlementId, MINE);
  assert.equal(adaptSettleResult(settled({ settlement: null })).settlementId, null);
  assert.equal(adaptSettleResult({ data: { settledTotal: "10.00", settledCount: 1, estornoCount: 0, chargeIds: [] } }).settlementId, null);
});

test("Abrir recibo pede o recibo do ato, toma o lugar da janela e volta para a etapa final com o foco no botão", async () => {
  const view = await register();
  assert.deepEqual(receiptReads(), [], "nada é lido antes do clique");
  await press(openButton(), "Abrir recibo");
  assert.deepEqual(receiptReads(), [`GET /impound-processes/${PID}/settlement-receipt/${MINE}`], "o recibo do ato, não o primeiro da lista");
  assert.deepEqual(dialogNames(), ["Recibo de quitação"], "uma janela só");

  await press(buttons(dialogs()[0]!, /^Fechar$/)[0], "o fechar do recibo");
  assert.deepEqual(dialogNames(), ["Quitação"]);
  assert.match(text(dialogs()[0]!), /Quitação registrada/);
  assert.equal(dom.doc.activeElement, openButton(), "o foco volta ao botão");

  await press(openButton(), "Abrir recibo");
  await escape();
  assert.deepEqual(dialogNames(), ["Quitação"], "Esc fecha só o recibo");
  await escape();
  assert.deepEqual(dialogNames(), [], "o Esc seguinte fecha a janela");
  await view.unmount();
});

test("envio repetido e envio que chegou atrasado abrem o recibo daquele ato", async () => {
  const view = await register(ALL, { previews: [ok({ data: PREVIEW })], settles: ["offline", ok(settled({ replayed: true }))] });
  await press(dialogs().flatMap((dialog) => buttons(dialog, /^Enviar de novo$/))[0], "Enviar de novo");
  await press(openButton(), "Abrir recibo");
  assert.deepEqual(receiptReads(), [`GET /impound-processes/${PID}/settlement-receipt/${MINE}`]);
  await view.unmount();
});

test("sem dinheiro, sem cada permissão do recibo ou sem número: não há botão", async (t) => {
  const cases: readonly [string, readonly string[], Parameters<typeof register>[1]][] = [
    ["acerto sem dinheiro", ALL, { previews: [ok({ data: RECONCILE }), ok({ data: NOTHING })], settles: [ok(settled({ settledTotal: "0.00", settledCount: 0, estornoCount: 2, settlement: null }))] }],
    ["sem screen:financial_receipt_detail", BASE, {}],
    ["resposta sem o número", ALL, { settles: [ok(settled({ settlement: { ...SETTLEMENT, id: undefined } }))] }],
  ];
  for (const [name, permissions, options] of cases) {
    await t.test(name, async () => {
      const view = await register(permissions, options);
      assert.match(text(dialogs()[0]!), /Quitação registrada|Acerto registrado/);
      assert.equal(openButton(), undefined);
      assert.ok(buttons(dialogs()[0]!, /^Fechar$/).length > 0, "Fechar continua");
      await view.unmount();
    });
  }
});

// Sem `impound:read` o painel de Liberação não mostra a quitação; a condição é provada na janela, montada direto.
test("sem impound:read não há botão", async () => {
  const { QuitacaoModal } = await import("../src/modules/patios/release/components/QuitacaoModal");
  previews = [ok({ data: PREVIEW }), ok({ data: NOTHING })];
  settles = [ok(settled())];
  const permissions = ALL.filter((permission) => permission !== "impound:read");
  calls = [];
  tabStorage.clear();
  setStoredAuthSession({ ...mockSession, tenant: { ...mockSession.tenant, id: "org-1" }, user: { ...mockSession.user, id: "user-1", roles: ["manager" as never], permissions: [...permissions] as never } });
  dom.storage.set("erp-techsolutions.active-context", JSON.stringify({ tenantId: "org-1", tenantName: "Org", tenantStatus: "active", role: "manager", permissions, enabledModules: ["patios"], scope: "tenant" }));
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  const node = h(QuitacaoModal, { process: PROCESS as never, context: {}, canOpenStatement: false, canViewReceipt: false, canSeeOnlinePayment: false, onChanged: () => undefined, onClose: () => undefined });
  await act(async () => root.render(h(MemoryRouter, null, h(AuthProvider, null, h(TenantProvider, null, h(PermissionProvider, null, node))))));
  await idle();
  const radio = elements(container, (el) => el.localName === "input" && propsOf(el).value === "counter_received")[0]!;
  await act(async () => (propsOf(radio).onChange as (event: unknown) => void)({ target: { value: "counter_received" } }));
  const form = elements(container, (el) => el.localName === "form")[0]!;
  await act(async () => (propsOf(form).onSubmit as (event: unknown) => void)({ preventDefault() {} }));
  await idle();
  assert.match(text(container), /Quitação registrada/);
  assert.equal(openButton(), undefined);
  await act(async () => root.unmount());
  dom.doc.body.removeChild(container);
});
