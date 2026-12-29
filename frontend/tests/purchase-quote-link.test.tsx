import assert from "node:assert/strict";
import test from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

// Compras: envio do link de cotação. Servidor de mentira, dados sintéticos.
process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";
const dom = installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { QuoteDetail } = await import("../src/modules/fleet/purchasing/pages/PurchaseQuotesPanel");
const { orderTotalLabel } = await import("../src/modules/fleet/purchasing/total");
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;
const settle = async () => {
  for (let i = 0; i < 8; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
};

let calls: string[] = [];
let link: { status: string; expiresAt: string } | null = null;
let costsVisible = true;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = String(input).replace(/^.*\/api\/v1/, "");
  const method = init?.method ?? "GET";
  calls.push(`${method} ${path}`);
  let data: unknown = { id: "q-1", shareLink: link, costsVisible };
  if (path.endsWith("/share/revoke")) { link = { status: "revoked", expiresAt: "2027-01-05T12:00:00Z" }; data = { revoked: true }; }
  else if (path.endsWith("/share")) { link = { status: "active", expiresAt: "2027-01-05T12:00:00Z" }; data = { token: "codigo-ficticio", expiresAt: link.expiresAt }; }
  return new Response(JSON.stringify({ data }), { status: 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;

const quote = { id: "q-1", title: "Cotação de pneus", supplierName: "Fornecedor Exemplo", status: "submitted", total: "100.00", items: [] };

async function mount(canShare: boolean, existing: typeof link = null) {
  calls = []; link = existing;
  const container = dom.doc.createElement("div");
  dom.doc.body.appendChild(container);
  const root = createRoot(container as never);
  await act(async () => root.render(<QuoteDetail context={{ tenantId: "org-a" }} quote={quote} canShare={canShare} />));
  await settle();
  const button = (label: string) => elements(container as unknown as MiniDomElement, (el) => el.localName === "button" && text(el).trim() === label)[0];
  const click = async (label: string) => {
    const found = button(label);
    assert.ok(found, `botão ${label}`);
    await act(async () => (propsOf(found).onClick as () => void)());
    await settle();
  };
  const screen = () => text(container as unknown as MiniDomElement);
  return { button, click, screen, unmount: async () => { await act(async () => root.unmount()); dom.doc.body.removeChild(container); } };
}

test("sem a permissão de enviar não há consulta nem botão", async () => {
  const view = await mount(false);
  assert.equal(view.button("Gerar link"), undefined);
  assert.deepEqual(calls, []);
  await view.unmount();
});

test("gera, mostra só o link recém-emitido, revoga e relê a situação", async () => {
  const view = await mount(true);
  assert.ok(view.screen().includes("Nenhum link enviado"));
  assert.equal(view.button("Copiar link"), undefined);
  await view.click("Gerar link");
  assert.ok(view.screen().includes("/api/v1/purchase-quotes/shared/codigo-ficticio"), view.screen());
  assert.ok(view.screen().includes("Link ativo"));
  assert.ok(view.button("Copiar link"));
  await view.click("Revogar link");
  assert.ok(view.screen().includes("Link revogado"), view.screen());
  assert.ok(!view.screen().includes("codigo-ficticio"));
  assert.equal(view.button("Copiar link"), undefined);
  assert.equal(calls.at(-1), "GET /purchase-quotes/q-1");
  await view.unmount();
});

test("sem ver o custo não há como emitir; revogar o link ativo continua", async () => {
  costsVisible = false;
  const view = await mount(true);
  link = { status: "active", expiresAt: "2027-01-05T12:00:00Z" };
  assert.equal(view.button("Gerar link"), undefined);
  await view.unmount();
  const again = await mount(true, { status: "active", expiresAt: "2027-01-05T12:00:00Z" });
  assert.equal(again.button("Gerar novo link"), undefined);
  assert.ok(again.button("Revogar link"));
  await again.unmount();
  costsVisible = true;
});

test("o total do pedido é exato e some quando falta valor", () => {
  assert.equal(orderTotalLabel([{ quantity: "3", unitValue: "0.10" }, { quantity: "1.5", unitValue: "1000.00" }]), "R$ 1.500,30");
  assert.equal(orderTotalLabel([{ quantity: "1", unitValue: null }]), "—");
});
