import assert from "node:assert/strict";
import test from "node:test";

import type { BillingHttpRequest, BillingHttpResponse } from "../src/modules/subscription-billing/providers/http/billing-http.client.js";
import { SplitCapabilityError } from "../src/modules/subscription-billing/providers/payment/payment-errors.js";
import { StripePaymentAdapter } from "../src/modules/subscription-billing/providers/payment/stripe/stripe.adapter.js";

class FakeHttpClient {
  readonly requests: BillingHttpRequest[] = [];

  async request(input: BillingHttpRequest): Promise<BillingHttpResponse> {
    this.requests.push(input);
    return {
      status: 200,
      headers: {},
      async json<T>() {
        return { id: "pi_test", status: "requires_payment_method", amount: 10_616 } as T;
      },
      async text() {
        return "{}";
      },
    };
  }
}

test("T-F2-01 conta unica cobra uma vez e usa idempotencia estavel no header", async () => {
  const http = new FakeHttpClient();
  const adapter = new StripePaymentAdapter(http as never, async () => "test-secret");

  const first = await adapter.createCharge({
    customerId: "cus_test",
    amountCents: 10_616,
    dueDate: "2026-12-31",
    externalReference: "opaque-ref",
    method: "pix",
    idempotencyKey: "opaque-idempotency",
  });

  assert.equal(first.chargeId, "pi_test");
  assert.equal(http.requests.length, 1);
  assert.equal(http.requests[0]?.headers?.["Idempotency-Key"], "opaque-idempotency");
  assert.deepEqual(http.requests[0]?.formBody, {
    amount: "10616",
    currency: "brl",
    customer: "cus_test",
    "metadata[external_reference]": "opaque-ref",
    "payment_method_types[0]": "pix",
  });
});

test("T-F2-03 split nativo desligado falha tipado antes da rede", async () => {
  const http = new FakeHttpClient();
  const adapter = new StripePaymentAdapter(http as never, async () => "test-secret");
  const input = {
    tenantId: "tenant-interno",
    intentId: "intent-interno",
    customerId: "cus_test",
    amountCents: 100,
    dueDate: "2026-12-31",
    externalReference: "opaque-ref",
    method: "pix" as const,
    idempotencyKey: "opaque-key",
    destinations: [{ role: "YARD" as const, recipientRef: "opaque", amountCents: 100 }],
    providerFeeCents: 0,
    serviceDueCents: 100,
    platformMarginPercentage: null,
  };

  await assert.rejects(adapter.createSplitCharge(input), SplitCapabilityError);
  await assert.rejects(adapter.getSplitStatus("pi_test"), SplitCapabilityError);
  await assert.rejects(
    adapter.transferBetweenRecipients({
      tenantId: "tenant-interno",
      fromRecipientRef: "from",
      toRecipientRef: "to",
      amountCents: 1,
      idempotencyKey: "opaque-key",
    }),
    SplitCapabilityError,
  );
  await assert.rejects(adapter.getTransferStatus("tr_test"), SplitCapabilityError);
  await assert.rejects(
    adapter.refundSplit({ tenantId: "tenant-interno", chargeId: "pi_test", refundCents: 1, idempotencyKey: "opaque-key" }),
    SplitCapabilityError,
  );
  await assert.rejects(adapter.getRefundStatus("pi_test", "opaque-key"), SplitCapabilityError);
  assert.equal(http.requests.length, 0);
  assert.equal(adapter.describeSplitCapabilities().split, false);
});
