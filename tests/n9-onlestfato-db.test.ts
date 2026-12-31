import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import test from "node:test";
import { prisma } from "../src/database/prisma.js";
import { createImpoundSettlementAdapter } from "../src/modules/impound-payments/impound-payment.provider-event.js";
import type { TrustedImpoundPayment } from "../src/modules/impound-payments/impound-payment.types.js";
import { runBillingPollPending } from "../src/modules/subscription-billing/outbox/channel.jobs.js";
import type { BillingHttpClient, BillingHttpRequest } from "../src/modules/subscription-billing/providers/http/billing-http.client.js";
import { StripePaymentAdapter } from "../src/modules/subscription-billing/providers/payment/stripe/stripe.adapter.js";
import { reconcileWebhookEvent, type ReconcileDeps } from "../src/modules/subscription-billing/webhooks/reconcile.service.js";
import { InMemoryStatementRefRepository } from "../src/modules/subscription-billing/webhooks/statement-refs.repository.js";
import { PrismaWebhookEventRepository } from "../src/modules/subscription-billing/webhooks/webhook-events.prisma.js";

test.after(() => prisma.$disconnect());

test("o recibo Prisma retoma o evento Stripe e preserva os refunds confirmados por competência", async () => {
  const intentId = randomUUID();
  const tenantId = randomUUID();
  const reference = "patio:" + intentId;
  const paymentIntent = "pi_" + intentId;
  const chargeId = "ch_" + intentId;
  const eventId = "evt_" + intentId;
  const captured = new Date("2027-01-15T16:00:00Z");
  const january = new Date("2027-01-31T16:00:00Z");
  const february = new Date("2027-02-02T16:00:00Z");
  const now = new Date("2027-03-01T16:00:00Z");
  const epoch = (date: Date) => date.getTime() / 1000;
  const charge = {
    id: chargeId, payment_intent: paymentIntent, currency: "brl", paid: true, captured: true,
    amount_captured: 1000, amount_refunded: 250, disputed: false,
    balance_transaction: { id: "txn_capture", source: chargeId, currency: "brl", amount: 1000, created: epoch(captured) },
  };
  const intent = {
    id: paymentIntent, currency: "brl", amount: 1000, amount_received: 1000, status: "succeeded",
    latest_charge: charge, metadata: { external_reference: reference },
  };
  const event = {
    id: eventId, type: "charge.refunded", created: epoch(january),
    data: { object: { id: chargeId, payment_intent: paymentIntent, amount_refunded: 100 } },
  };
  const refund = (id: string, amount: number) => ({
    id, payment_intent: paymentIntent, currency: "brl", charge: chargeId,
    status: "succeeded", amount, balance_transaction: "txn_" + id,
  });
  const movement = (source: string, amount: number, date: Date) => ({
    id: "txn_" + source, source, currency: "brl", amount, created: epoch(date),
  });
  const dispute = {
    id: "dp_test", payment_intent: paymentIntent, currency: "brl", charge: chargeId,
    amount: 800, status: "lost", created: epoch(february), balance_transactions: [movement("dp_test", -800, february)],
  };
  const paths: string[] = [];
  const http = {
    async request(request: BillingHttpRequest) {
      const url = new URL(request.path, "https://example.invalid");
      paths.push(url.pathname);
      const payload = url.pathname === "/charges/" + chargeId ? charge
        : url.pathname === "/payment_intents/" + paymentIntent ? intent
        : url.pathname === "/events/" + eventId ? event
        : url.pathname === "/checkout/sessions" ? { data: [], has_more: false }
        : url.pathname === "/disputes" ? { data: [dispute], has_more: false }
        : url.pathname === "/balance_transactions/txn_re_jan" ? movement("re_jan", -100, january)
        : url.pathname === "/balance_transactions/txn_re_fev" ? movement("re_fev", -150, february)
        : url.pathname === "/refunds" && url.searchParams.get("starting_after") === "re_fev"
          ? { data: [refund("re_jan", 100)], has_more: false }
        : url.pathname === "/refunds" && !url.searchParams.has("starting_after")
          ? { data: [refund("re_fev", 150)], has_more: true }
        : undefined;
      return { status: payload === undefined ? 404 : 200, headers: {},
        async json<T>() { return payload as T; }, async text() { return ""; } };
    },
  } satisfies Pick<BillingHttpClient, "request">;
  const adapter = new StripePaymentAdapter(http as BillingHttpClient, async () => "test-secret", () => now);
  const rawBody = JSON.stringify(event);
  const time = epoch(now);
  const signature = createHmac("sha256", "test-secret").update(time + "." + rawBody).digest("hex");
  const verified = await adapter.verifyWebhook({
    rawBody, query: {}, headers: { "stripe-signature": "t=" + time + ",v1=" + signature },
  });
  assert.deepEqual(verified, {
    ok: true, chargeId: paymentIntent, eventId, kind: "charge.refunded",
  });

  await new PrismaWebhookEventRepository(prisma).insertIfAbsent({
    provider: "stripe", externalEventId: verified.eventId!, externalResourceId: verified.chargeId!,
    externalReference: null, signatureOk: true,
    bodyDigest: createHash("sha256").update(rawBody).digest("hex"),
  }, now);
  const events = new PrismaWebhookEventRepository(prisma);
  const resolveReference = async (value: string) => value === reference ? { tenantId, intentId } : null;
  const observed: TrustedImpoundPayment[] = [];
  const ordinary: TrustedImpoundPayment[] = [];
  const deps = {
    events, refs: new InMemoryStatementRefRepository(), ports: { stripe: adapter },
    now: () => new Date(now.getTime() + 60 * 60 * 1000),
    settlement: {} as ReconcileDeps["settlement"], resolveImpoundPaymentReference: resolveReference,
    impoundPayments: createImpoundSettlementAdapter({
      resolveReference,
      async apply(input) { ordinary.push(input); return "applied"; },
      async applyAdjustment(input) { observed.push(input); return "pending_reconciliation"; },
    }),
  } satisfies ReconcileDeps;
  const result = await reconcileWebhookEvent(deps, { provider: "stripe", externalEventId: eventId });
  const row = await events.find("stripe", eventId);
  assert.equal(result, "pending_reconciliation");
  assert.equal(row?.status, "received");
  assert.equal(row?.externalResourceId, paymentIntent);
  assert.equal(row?.externalReference, reference, "o job grava o vínculo que releu no provedor");
  assert.equal(row?.resolvedTenantId, tenantId);
  assert.equal(row?.externalEventId, eventId);
  assert.equal(ordinary.length, 0);
  assert.equal(observed.length, 1);
  assert.equal(observed[0]?.stripeCharge?.chargeId, chargeId);
  assert.equal(observed[0]?.paidCents, 1000);
  assert.equal(observed[0]?.refundedCents, 250);
  assert.deepEqual(observed[0]?.refunds, [
    { refundId: "re_jan", movementId: "txn_re_jan", amountCents: 100, refundedAt: january.toISOString() },
    { refundId: "re_fev", movementId: "txn_re_fev", amountCents: 150, refundedAt: february.toISOString() },
  ]);
  assert.equal(paths.filter(path => path === "/events/" + eventId).length, 2);

  // Quando o poll retoma o recibo, o Stripe já confirmou também a perda da disputa.
  charge.disputed = true;
  const polled = await runBillingPollPending(deps as Parameters<typeof runBillingPollPending>[0]);
  assert.ok((polled.outcomes.pending_reconciliation ?? 0) >= 1);
  assert.equal((await events.find("stripe", eventId))?.status, "received");
  assert.equal(paths.filter(path => path === "/events/" + eventId).length, 3);
  assert.equal(ordinary.length, 0);
  assert.equal(observed.length, 1);
});
