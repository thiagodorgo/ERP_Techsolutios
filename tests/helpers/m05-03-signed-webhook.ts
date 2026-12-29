import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import express from "express";

import type { BillingHttpClient } from "../../src/modules/subscription-billing/providers/http/billing-http.client.js";
import type { PaymentProviderPort } from "../../src/modules/subscription-billing/providers/payment/payment-provider.port.js";
import { StripePaymentAdapter } from "../../src/modules/subscription-billing/providers/payment/stripe/stripe.adapter.js";
import { reconcileWebhookEvent, type ReconcileDeps } from "../../src/modules/subscription-billing/webhooks/reconcile.service.js";
import { InMemoryStatementRefRepository } from "../../src/modules/subscription-billing/webhooks/statement-refs.repository.js";
import { BILLING_WEBHOOK_MOUNT_PATH, createSubscriptionBillingWebhookRouter } from "../../src/modules/subscription-billing/webhooks/subscription-billing.webhook.routes.js";
import { createWebhookRateLimiter } from "../../src/modules/subscription-billing/webhooks/webhook.rate-limit.js";

type Capture = {
  reference: string;
  chargeId: string;
  resourceId: string;
  ledgerReference: string;
  paidAt: Date;
  receivedAt: Date;
};

export async function withSignedF1Webhook(
  deps: Pick<ReconcileDeps, "events" | "impoundPayments" | "resolveImpoundPaymentReference">,
  capture: Capture,
  check: (delivery: { post: (signed: boolean) => Promise<number>; drain: () => ReturnType<typeof reconcileWebhookEvent>; eventId: string }) => Promise<void>,
) {
  const { reference, chargeId, resourceId, ledgerReference, paidAt, receivedAt } = capture;
  const eventId = "evt_f1_" + chargeId.slice(3);
  const metadata = { external_reference: reference };
  const providerFixture = new Map<string, unknown>([
    ["/checkout/sessions", { data: [], has_more: false }],
    ["/payment_intents/" + resourceId, { id: resourceId, currency: "brl", metadata }],
  ]);
  const transport: Pick<BillingHttpClient, "request"> = {
    async request(request) {
      const path = new URL(request.path, "https://example.invalid").pathname;
      assert.ok(providerFixture.has(path), path);
      return { status: 200, headers: {}, async text() { return ""; },
        async json<T>() { return providerFixture.get(path) as T; } };
    },
  };
  const fixtureSecret = "m05-03-webhook-test-fixture";
  const stripe = new StripePaymentAdapter(transport as BillingHttpClient, async () => fixtureSecret, () => receivedAt);
  const port = {
    async getCharge(id, context) {
      assert.equal(id, resourceId);
      assert.deepEqual(context, { externalReference: reference, externalEventId: eventId });
      return {
        status: "paid", paidCents: 1100, paidAt: paidAt.toISOString(),
        raw: { id, externalReference: reference, providerIntentId: resourceId, providerChargeId: chargeId,
          method: "pix", ledgerReference, adjustmentPending: false },
      };
    },
  } satisfies Pick<PaymentProviderPort, "getCharge">;

  const queue: Array<{ provider: string; externalEventId: string }> = [];
  const app = express();
  app.use(BILLING_WEBHOOK_MOUNT_PATH, createSubscriptionBillingWebhookRouter({
    events: deps.events, limiter: createWebhookRateLimiter(), now: () => receivedAt,
    async enqueueReconcile(job) { queue.push(job); },
    async resolveTarget() {
      return {
        provider: "stripe",
        async verify({ headers, rawBody, query }) {
          const result = await stripe.verifyWebhook({ headers, rawBody, query });
          return { ...result, externalResourceId: result.chargeId };
        },
      };
    },
  }));
  const rawBody = JSON.stringify({
    id: eventId, type: "payment_intent.succeeded",
    data: { object: { id: resourceId, metadata, amount_received: 1 } },
  });
  const timestamp = Math.floor(receivedAt.getTime() / 1000);
  const signature = createHmac("sha256", fixtureSecret).update(timestamp + "." + rawBody).digest("hex");
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${BILLING_WEBHOOK_MOUNT_PATH}/stripe`;
    await check({
      eventId,
      async post(signed) {
        const headers: Record<string, string> = { "content-type": "application/json" };
        if (signed) headers["stripe-signature"] = `t=${timestamp},v1=${signature}`;
        const response = await fetch(url, { method: "POST", body: rawBody, headers });
        await response.text();
        return response.status;
      },
      async drain() {
        const job = queue.shift();
        assert.deepEqual(job, { provider: "stripe", externalEventId: eventId });
        return reconcileWebhookEvent({
          ...deps, ports: {}, patioPorts: { stripe: port as PaymentProviderPort }, refs: new InMemoryStatementRefRepository(),
          settlement: {} as ReconcileDeps["settlement"],
        }, job!);
      },
    });
    assert.deepEqual(queue, []);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}
