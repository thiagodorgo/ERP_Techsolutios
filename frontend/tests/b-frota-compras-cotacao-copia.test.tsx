import assert from "node:assert/strict";
import test from "node:test";

import type { PurchaseQuoteRow } from "../src/modules/fleet/purchasing/purchase-quotes.service";
import { elements, installMiniDom, propsOf, text } from "./helpers/mini-dom";

process.env.VITE_USE_MOCKS = "false";
process.env.VITE_API_BASE_URL = "/api/v1";

const dom = installMiniDom();
Object.defineProperty(dom.win.location, "origin", { value: "https://erp.example.test" });
const { act, createElement: h } = await import("react");
const { createRoot } = await import("react-dom/client");
const { PurchaseQuotesPanel } = await import("../src/modules/fleet/purchasing/pages/PurchaseQuotesPanel");

test("T-07-ESTADO copia a URL emitida e descarta a cópia ao fechar ou trocar de cotação", async (t) => {
  const quotes: PurchaseQuoteRow[] = [
    { id: "q-a", title: "Cotação A", status: "submitted", supplierName: "Fornecedor de teste", total: "100.00", items: [] },
    { id: "q-b", title: "Cotação B", status: "submitted", supplierName: "Fornecedor de teste", total: "100.00", items: [] },
  ];
  const expiresAt = "2027-01-05T12:00:00Z";
  let stateA = "used";
  let issues = 0;
  const copied: string[] = [];
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { async writeText(value: string) { copied.push(value); } },
  });
  t.after(() => {
    if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
  });

  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), "http://localhost");
    const base = "/api/v1/purchase-quotes";
    if (pathname === base) return Response.json({ data: { items: quotes } });
    if (pathname === `${base}/q-a/share` && init?.method === "POST") {
      stateA = "active";
      issues += 1;
      return Response.json({ data: { token: `codigo-sintetico-${issues}`, expiresAt } });
    }
    if (pathname === `${base}/q-a`) {
      return Response.json({ data: { ...quotes[0], costsVisible: true, shareLink: { status: stateA, expiresAt } } });
    }
    if (pathname === `${base}/q-b`) {
      return Response.json({ data: { ...quotes[1], costsVisible: true, shareLink: { status: "expired", expiresAt } } });
    }
    assert.fail(`Requisição inesperada: ${init?.method ?? "GET"} ${pathname}`);
  });

  const container = dom.doc.body.appendChild(dom.doc.createElement("div"));
  const root = createRoot(container as unknown as Element);
  t.after(async () => {
    await act(async () => root.unmount());
    dom.doc.body.removeChild(container);
  });

  const button = (label: string) =>
    elements(container, (el) => el.localName === "button" && text(el).trim() === label)[0];
  const click = async (label: string) => {
    const target = button(label);
    assert.ok(target, `botão ${label}`);
    await act(async () => (propsOf(target).onClick as () => void)());
  };
  const toggle = async (id: string) => {
    const [row] = elements(container, (el) => el.getAttribute("data-row-key") === id);
    assert.ok(row, `cotação ${id}`);
    await act(async () => (propsOf(row).onClick as () => void)());
  };

  await act(async () => root.render(h(PurchaseQuotesPanel, { context: { tenantId: "org-a" }, canShare: true })));
  await toggle("q-a");
  assert.match(text(container), /Link já usado/);
  assert.equal(button("Copiar link"), undefined);

  await click("Gerar link");
  await click("Copiar link");
  assert.deepEqual(copied, [`https://erp.example.test/cotacao#t=codigo-sintetico-1`]);
  assert.match(text(container), /Link copiado\./);

  await toggle("q-a");
  assert.equal(button("Copiar link"), undefined);
  await toggle("q-a");
  assert.match(text(container), /Link ativo/);
  assert.doesNotMatch(text(container), /codigo-sintetico-1/);
  assert.equal(button("Copiar link"), undefined);

  await click("Gerar novo link");
  assert.match(text(container), /codigo-sintetico-2/);
  await toggle("q-b");
  assert.match(text(container), /Link vencido/);
  assert.doesNotMatch(text(container), /codigo-sintetico-[12]/);
  assert.equal(button("Copiar link"), undefined);
  assert.equal(copied.length, 1);
});
