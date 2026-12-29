import assert from "node:assert/strict";
import test from "node:test";
import { adaptAuctionPickupPage } from "../src/modules/patios/auction/auction-pickups.adapter";
import { formatMoney } from "../src/modules/patios/charges/charges.adapter";

test("P-VALOR-ACIMA-DE-TRILHOES preserva os centavos do decimal BRL do servidor", () => {
  const amount = "90071992547409.93";
  const expected = "R$\u00a090.071.992.547.409,93";
  assert.equal(formatMoney(amount), expected);

  const { items, totalSold } = adaptAuctionPickupPage({
    items: [{ id: "pickup", process_id: "process", sold_amount: amount, currency: "BRL" }],
    total: 1,
    total_sold_amount: amount,
    money_restricted: false,
  });
  assert.deepEqual(items[0]?.amount, { kind: "value", text: expected });
  assert.equal(totalSold, expected);
});

test("formatação mantém ajuste negativo, ausência e moeda alternativa", () => {
  assert.equal(formatMoney("-0.01"), "-R$\u00a00,01");
  assert.equal(formatMoney("1.2"), "R$\u00a01,20");
  assert.equal(formatMoney(null), "—");
  assert.equal(formatMoney("12.30", "USD"), "US$\u00a012,30");
});
