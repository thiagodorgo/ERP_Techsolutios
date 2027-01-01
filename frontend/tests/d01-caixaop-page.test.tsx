import assert from "node:assert/strict";
import test from "node:test";
import { COUNTER, day, find, mountPage, ok, plain } from "./helpers/caixa-page";

test("D01-T-UI-03 página do Caixa apresenta pessoas e valores recebidos do servidor", async () => {
  const byMethod = { pix: "1.00", card: "2.00", cash: "3.00", transfer: "0.00", boleto: "0.00", counter_received: "0.00" };
  const page = await mountPage({ permissions: COUNTER, routes: {
    "GET /yard-cash-sessions/movements": () => ok({ ...day(), totals: {
      received: "6.00", byMethod,
      byPerson: [{ userId: "recebedor-compartilhado", name: "Recebedor Compartilhado", received: "6.00", byMethod }],
    } }),
  } });
  try {
    const table = find(page.container, "table", (node) => node.getAttribute("aria-label") === "Recebimentos por pessoa e forma");
    assert.ok(table, "o resumo é parte da página real");
    assert.match(plain(table), /Recebedor Compartilhado/);
    assert.match(plain(table), /6,00/);
    assert.ok(plain(table).indexOf("Pix") < plain(table).indexOf("Dinheiro"));
  } finally {
    await page.unmount();
  }
});
