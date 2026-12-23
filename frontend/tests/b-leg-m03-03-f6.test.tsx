import assert from "node:assert/strict";
import test, { after } from "node:test";

import { elements, installMiniDom, propsOf, text, type MiniDomElement } from "./helpers/mini-dom";

const dom = installMiniDom();
const consoleErrors: string[] = [];
const originalConsoleError = console.error;
console.error = (...args: unknown[]) => consoleErrors.push(args.map(String).join(" "));
after(() => {
  console.error = originalConsoleError;
  assert.deepEqual(consoleErrors, []);
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { adaptStatement } = await import("../src/modules/patios/charges/charges.adapter");
const { GuiaDebitos } = await import("../src/modules/patios/charges/components/GuiaDebitos");
const h = React.createElement;
type Act = (callback: () => Promise<void> | void) => Promise<void>;
const act = (React as unknown as { act: Act }).act;

async function settle() {
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

test("T-F6-07 guia mostra nome e snapshot do servidor, com fallback neutro e sem UUID", async () => {
  const authorId = "550e8400-e29b-41d4-a716-446655440000";
  const statement = adaptStatement({
    processId: "p1", currency: "BRL",
    lines: [
      { id: "nova", kind: "ADDITIONAL", kindLabel: "Adicional", quantity: "8.00", unitAmount: "10.00", totalAmount: "80.00", currency: "BRL", authorName: "Operador do pátio", capBaseQuantity: "8.00" },
      { id: "legada", kind: "ADDITIONAL", kindLabel: "Adicional", quantity: "1.00", unitAmount: "10.00", totalAmount: "10.00", currency: "BRL", createdBy: authorId },
    ],
    subtotals: [{ kind: "ADDITIONAL", total: "90.00", paid: "0.00", balance: "90.00" }],
    total: "90.00", paidTotal: "0.00", balance: "90.00", asOfSource: "now", projectedLines: null,
    projectedTotal: null, projectedBalance: null, projectionBlocked: null, cap: null,
    asOf: "2026-12-19T20:00:00.000Z", reconciliationPending: false, overAccruedDailies: 0,
  });
  assert.ok(statement);
  const container = dom.doc.createElement("div") as MiniDomElement;
  dom.doc.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => root.render(h(GuiaDebitos, { statement, loading: false, error: null, denied: false, canCreate: false, onRetry: () => {}, onLaunch: () => {} })));
  await settle();
  try {
    const rows = elements(container, (element) => element.localName === "tr" && element.getAttribute("data-row-key") !== null);
    for (const row of rows) {
      await act(async () => (propsOf(row).onClick as () => void)());
      await settle();
      const visible = text(container);
      if (row.getAttribute("data-row-key") === "nova") {
        assert.match(visible, /Lançado por\s*Operador do pátio/);
        assert.match(visible, /Base do teto neste lançamento\s*8\.00/);
      } else {
        assert.match(visible, /Lançado por\s*não registrado/);
        assert.match(visible, /Base do teto neste lançamento\s*não registrado/);
      }
      assert.equal(visible.includes(authorId), false);
    }
  } finally {
    await act(async () => root.unmount());
    container.parentNode?.removeChild(container);
  }
});
