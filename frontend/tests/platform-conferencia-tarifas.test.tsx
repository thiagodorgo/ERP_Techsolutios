import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// GRV F3 — conferência de tarifas da plataforma. Servidor de mentira, no molde da resposta real das rotas
// `/platform/billing/reconciliations`; dados sintéticos.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { ReconciliationsDialog } = await import("../src/modules/platform/billing-operations/components/ReconciliationsDialog");
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let i = 0; i < 8; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};

const row = (over: Record<string, unknown> = {}) => ({
  id: "rec-1", provider: "stripe", ledgerId: "led-1", tenantId: "org-x", yardId: "yard-1", intentId: "int-1", settlementId: null,
  providerChargeId: "ch_segredo", providerIntentId: null, platformAdjustmentCents: null, platformPositionCents: null, feeLabel: null,
  evidenceStatus: "linked", expectedProviderFeeCents: 150, actualProviderFeeCents: 175, differenceCents: 25,
  reason: "provider_fee_mismatch", status: "OPEN", openedAt: "2026-12-20T15:00:00.000Z", closedAt: null, ...over,
});

let rows: Record<string, unknown>[] = [];
let posts: { path: string; body: unknown }[] = [];
let decision: () => Response = () => json(200, { data: row({ status: "CLOSED" }) });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = String(input).replace(/^.*\/api\/v1/, "");
  if (init?.method === "POST") { posts.push({ path, body: JSON.parse(String(init.body)) }); return decision(); }
  return json(200, { data: rows });
}) as typeof fetch;

async function mount(canDecide: boolean) {
  posts = [];
  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as never);
  await act(async () => root.render(<ReconciliationsDialog canDecide={canDecide} canReadOrganizations={false} onClose={() => undefined} />));
  await settle();
  const all = (match: (el: MiniDomElement) => boolean) => elements(dom.doc.body as never, match);
  const press = async (el: MiniDomElement | undefined, prop = "onClick") => {
    assert.ok(el, "elemento");
    await act(async () => (propsOf(el)[prop] as (event: unknown) => void)({ preventDefault() {} }));
    await settle();
  };
  const screen = () => text(dom.doc.body as never);
  const line = () => all((el) => el.localName === "tr" && el.getAttribute("aria-expanded") !== null)[0];
  const button = (label: string) => all((el) => el.localName === "button" && text(el).trim() === label)[0];
  const type = async (value: string) => {
    const input = all((el) => el.localName === "input")[0]!;
    await act(async () => (propsOf(input).onChange as (event: unknown) => void)({ target: { value } }));
  };
  const unmount = async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); };
  return { all, press, screen, line, button, type, unmount };
}

test("mostra a diferença do servidor em reais, sem identificador técnico, e registra o parecer", async () => {
  rows = [row()];
  const view = await mount(true);
  assert.match(view.screen(), /R\$\s1,50/);
  assert.match(view.screen(), /R\$\s0,25/);
  assert.doesNotMatch(view.screen(), /ch_segredo|provider_fee|org-x|led-1/);
  await view.press(view.line());
  await view.type("ok");
  await view.press(view.all((el) => el.localName === "form")[0], "onSubmit");
  assert.deepEqual(posts, [], "parecer curto não sai");
  await view.type("Tarifa conferida no extrato.");
  rows = [row({ status: "CLOSED" })];
  await view.press(view.all((el) => el.localName === "form")[0], "onSubmit");
  assert.deepEqual(posts, [{ path: "/platform/billing/reconciliations/rec-1/decision", body: { note: "Tarifa conferida no extrato." } }]);
  assert.match(view.screen(), /Parecer registrado/);
  await view.unmount();
});

test("sem a chave de decidir só consulta; tarifa real ausente aparece como pendente", async () => {
  rows = [row({ actualProviderFeeCents: null, differenceCents: null })];
  const view = await mount(false);
  assert.match(view.screen(), /Pendente/);
  await view.press(view.line());
  assert.equal(view.button("Registrar parecer"), undefined);
  assert.match(view.screen(), /só consulta/);
  await view.unmount();
});

test("conferência já encerrada por outra pessoa vira mensagem clara", async () => {
  rows = [row()];
  decision = () => json(409, { error: { code: "reconciliation_already_closed", reason: "reconciliation_already_closed", message: "x" } });
  const view = await mount(true);
  await view.press(view.line());
  await view.type("Conferido.");
  await view.press(view.all((el) => el.localName === "form")[0], "onSubmit");
  assert.match(view.screen(), /já recebeu parecer/);
  await view.unmount();
});
