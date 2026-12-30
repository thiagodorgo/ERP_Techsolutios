import assert from "node:assert/strict";
import test from "node:test";

import type { BillingHttpRequest } from "../src/modules/subscription-billing/providers/http/billing-http.client.js";
import type { CreateChargeInput } from "../src/modules/subscription-billing/providers/payment/payment-provider.port.js";
import { StripePaymentAdapter } from "../src/modules/subscription-billing/providers/payment/stripe/stripe.adapter.js";

// B-GRV-PAGAMENTOS-PLATAFORMA · CA-05: o formulário do Checkout. O cliente HTTP é um dublê.

const NOW = Date.parse("2027-01-10T12:00:00.500Z");
const MINUTE = 60_000;
const REFERENCE = "patio:intencao-teste";
const INPUT: CreateChargeInput = {
  customerId: "cus_teste", amountCents: 10_350, dueDate: "2027-01-11", externalReference: "pcl_teste",
  reconciliationReference: REFERENCE, method: "pix", idempotencyKey: "pcl_teste",
};

function setup(session: Record<string, unknown> = {}, listed: readonly unknown[] = []) {
  const requests: BillingHttpRequest[] = [];
  const checkout = {
    id: "cs_teste", status: "open", url: "https://checkout.stripe.com/teste", amount_total: 10_350, currency: "brl", created: 1,
    metadata: { external_reference: REFERENCE, ledger_reference: "pcl_teste" }, client_reference_id: REFERENCE, ...session,
  };
  const http = {
    async request(input: BillingHttpRequest) {
      requests.push(input);
      const body = input.op === "listCheckoutSessions" ? { data: listed, has_more: false } : checkout;
      return { status: 200, headers: {}, json: async () => body, text: async () => "{}" };
    },
  };
  const adapter = new StripePaymentAdapter(http as never, async () => "segredo-de-teste", () => new Date(NOW), "https://app.example/volta");
  return { adapter, requests, checkout };
}

test("CA-05 · a sessão leva a referência da intenção e vence junto com ela", async () => {
  for (const [expiresAt, seconds] of [
    [NOW + 24 * 60 * MINUTE, Math.floor(NOW / 1000) + 86_400],
    [NOW + 48 * 60 * MINUTE, Math.floor(NOW / 1000) + 86_400],
    [NOW + 90 * MINUTE, Math.floor(NOW / 1000) + 5_400],
    [NOW + 31 * MINUTE, Math.floor(NOW / 1000) + 1_860],
  ] as const) {
    const { adapter, requests } = setup();
    await adapter.createCharge({ ...INPUT, expiresAt: new Date(expiresAt) });
    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.formBody?.client_reference_id, REFERENCE);
    assert.equal(requests[0]?.formBody?.expires_at, String(seconds));
    assert.equal(requests[0]?.body, undefined);
  }
});

test("CA-05 · com menos de 30 minutos de validade a criação é recusada antes da rede", async () => {
  const { adapter, requests } = setup();
  await assert.rejects(adapter.createCharge({ ...INPUT, expiresAt: new Date(NOW + 30 * MINUTE - 1) }), { code: "checkout_window_too_short" });
  await assert.rejects(adapter.createCharge({ ...INPUT, expiresAt: new Date(Number.NaN) }), { code: "checkout_window_too_short" });
  assert.equal(requests.length, 0);
});

test("CA-05 · a sessão que já existe é adotada mesmo perto do vencimento e duas param", async () => {
  const one = setup();
  const near = { ...INPUT, recoverFromReference: true, expiresAt: new Date(NOW + 5 * MINUTE) };
  const found = setup({}, [one.checkout]);
  assert.equal((await found.adapter.createCharge(near)).chargeId, "cs_teste");
  assert.equal(found.requests.some(request => request.method === "POST"), false);
  const two = setup({}, [one.checkout, { ...one.checkout, id: "cs_outra" }]);
  await assert.rejects(two.adapter.createCharge(near), { code: "ambiguous_charge_reference" });
  assert.equal(two.requests.some(request => request.method === "POST"), false);
});

test("CA-05 · a sessão devolvida com a referência de outra intenção é recusada", async () => {
  const { adapter } = setup({ client_reference_id: "patio:outra" });
  await assert.rejects(adapter.createCharge(INPUT), { code: "provider_unavailable" });
});

test("CA-AVISTA: Checkout de cartão do pátio desliga explicitamente o parcelamento", async () => {
  const { adapter, requests } = setup({ payment_method_types: ["card"] });
  await adapter.createCharge({ ...INPUT, method: "credit_card" });
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.formBody?.["payment_method_options[card][installments][enabled]"], "false");
  assert.equal(requests[0]?.formBody?.["payment_method_types[0]"], "card");
});
