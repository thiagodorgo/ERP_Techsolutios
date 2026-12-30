import assert from "node:assert/strict";
import test from "node:test";

import { fetchPaymentIntent, type PaymentIntent } from "../portals/owner-portal/src/api.js";
import { classifyPayment } from "../portals/owner-portal/src/payment-view-model.js";

test("T-R1-E2E · o cliente só confirma a situação retornada após aplicação no servidor", async t => {
  const pending: PaymentIntent = {
    status: "pending", method: "pix", expiresAt: "2027-01-01T12:00:00Z", checkoutAvailable: false,
    yardAmountLabel: "R$ 100,00", platformFeeLabel: "R$ 0,00", providerFeeLabel: "R$ 1,43", totalPayableLabel: "R$ 101,43",
  };
  const confirmed = { ...pending, status: "settled", paidAt: "2027-01-01T11:55:00Z", paidAmountLabel: "R$ 101,43" };
  const responses = [pending, confirmed];
  const previous = Object.getOwnPropertyDescriptor(globalThis, "location");
  Object.defineProperty(globalThis, "location", { configurable: true, value: new URL("https://portal.example/?paid=true") });
  try {
    t.mock.method(globalThis, "fetch", async (url, options) => {
      assert.equal(url, "/portal/v1/owner/payment-intent");
      assert.equal(options.cache, "no-store");
      assert.equal(options.headers.authorization, "Bearer sessao-sintetica");
      const data = responses.shift();
      assert.ok(data, "o cliente deve consultar apenas o BFF público");
      return Response.json({ data });
    });
    const signal = new AbortController().signal;
    const first = await fetchPaymentIntent("sessao-sintetica", signal);
    assert.equal(first.kind, "ok");
    assert.equal(classifyPayment(first.data), "pending");
    const second = await fetchPaymentIntent("sessao-sintetica", signal);
    assert.equal(second.kind, "ok");
    assert.equal(classifyPayment(second.data), "confirmed");
    assert.equal(second.data.paidAmountLabel, "R$ 101,43");
  } finally {
    if (previous) Object.defineProperty(globalThis, "location", previous);
    else Reflect.deleteProperty(globalThis, "location");
  }
});
