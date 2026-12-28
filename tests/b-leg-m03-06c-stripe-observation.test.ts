import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { BillingHttpClient, type BillingHttpRequest } from "../src/modules/subscription-billing/providers/http/billing-http.client.js";
import { StripePaymentAdapter } from "../src/modules/subscription-billing/providers/payment/stripe/stripe.adapter.js";

const paidAt = new Date("2027-01-31T23:50:00Z");
const now = new Date("2027-02-01T01:45:00Z");
const target = {
  resourceId: "cs_test_patio",
  externalReference: "patio:intent",
  providerIntentId: "pi_patio",
  providerChargeId: "ch_patio",
};
const search = { ...target, from: new Date("2027-01-31T23:00:00Z"), through: now };
const session = {
  id: target.resourceId, payment_intent: target.providerIntentId, currency: "brl", amount_total: 1100,
  metadata: { external_reference: target.externalReference },
};
const intent = {
  id: target.providerIntentId, status: "succeeded", currency: "brl", amount: 1100, amount_received: 1100,
  latest_charge: target.providerChargeId, metadata: session.metadata,
};
const charge = {
  id: target.providerChargeId, payment_intent: intent.id, currency: "brl",
  paid: true, captured: true, amount_captured: 1100, amount_refunded: 0, disputed: false,
};
const event = {
  id: "evt_capture", type: "charge.captured", created: +paidAt / 1000, livemode: false,
  data: { object: charge },
};

function fixture(t: TestContext) {
  const client = new BillingHttpClient({
    provider: "stripe", environment: "sandbox", channelEnabled: true, allowLocalHosts: false, nodeEnv: "test",
  });
  const resources = new Map<string, unknown>([
    ["/events", { data: [event], has_more: false }],
    ["/events/evt_capture", event],
    ["/checkout/sessions/cs_test_patio", session],
    ["/payment_intents/pi_patio", intent],
    ["/charges/ch_patio", charge],
  ]);
  const requests: BillingHttpRequest[] = [];
  t.mock.method(client, "request", async (request: BillingHttpRequest) => {
    requests.push(request);
    assert.equal(request.method, "GET");
    assert.deepEqual(request.headers, { Authorization: "Bearer test-token" });
    const body = resources.get(new URL(request.path, "https://example.invalid").pathname);
    return { status: body === undefined ? 404 : 200, headers: {}, json: async () => body, text: async () => "" };
  });
  return { stripe: new StripePaymentAdapter(client, async () => "test-token", () => now), resources, requests };
}

test("T-1 · confirma o evt_ real da agenda, com data e valor originais, inclusive na releitura", async t => {
  const { stripe, requests } = fixture(t);
  const page = await stripe.listPatioEvents(search);
  assert.equal(page.events.length, 1);
  const [candidate] = page.events;
  const observed = await stripe.observePatioPayment(target, candidate.eventId);
  assert.equal(observed.status, "confirmed");
  assert.deepEqual(observed.event, candidate);
  assert.equal(observed.charge.paidAt, paidAt.toISOString());
  assert.equal(observed.charge.paidCents, 1100);
  assert.equal(observed.charge.providerFeeCents, undefined);
  assert.deepEqual(await stripe.observePatioPayment(target, candidate.eventId), observed);
  assert.equal(requests.filter(request => request.op === "listPatioEvents").length, 1);
  assert.equal(requests.filter(request => request.path === "/events/evt_capture").length, 2);
});

test("T-1 · conserva pendente quando a releitura perde a prova monetária", async t => {
  const { stripe, resources, requests } = fixture(t);
  const [candidate] = (await stripe.listPatioEvents(search)).events;
  resources.set("/events/evt_capture", { ...event, data: { object: { ...charge, amount_captured: undefined } } });
  assert.deepEqual(await stripe.observePatioPayment(target, candidate.eventId), { status: "pending" });
  assert.ok(requests.some(request => request.path === "/events/evt_capture"));
  resources.set("/events/evt_capture", event);
  resources.set("/charges/ch_patio", { ...charge, paid: false });
  assert.deepEqual(await stripe.observePatioPayment(target, candidate.eventId), { status: "pending" });
  resources.delete("/charges/ch_patio");
  assert.deepEqual(await stripe.observePatioPayment(target, candidate.eventId), { status: "pending" });
});

test("T-1 · conserva pendente sem evento, fora da cobrança ou fora da conta e do modo", async t => {
  const { stripe, resources, requests } = fixture(t);
  assert.deepEqual(await stripe.observePatioPayment(target), { status: "pending" });
  assert.deepEqual(await stripe.observePatioPayment(target, target.resourceId), { status: "pending" });
  assert.equal(requests.length, 0);
  for (const snapshot of [
    undefined,
    { ...event, account: "acct_other" },
    { ...event, livemode: true },
    { ...event, type: "charge.refunded" },
    { ...event, data: { object: { ...charge, id: "ch_other" } } },
    { ...event, data: { object: { ...charge, payment_intent: "pi_other" } } },
  ]) {
    resources.set("/events/evt_capture", snapshot);
    assert.deepEqual(await stripe.observePatioPayment(target, event.id), { status: "pending" });
  }
  assert.ok(!requests.some(request => request.path.startsWith("/charges/")));
  resources.set("/checkout/sessions/cs_test_patio", { ...session, metadata: { external_reference: "patio:other" } });
  await assert.rejects(() => stripe.observePatioPayment(target, event.id), { code: "provider_validation" });
});

test("T-1 · canal Stripe desligado mantém o erro 503 antes de tocar a rede", async () => {
  const client = new BillingHttpClient({
    provider: "stripe", environment: "sandbox", channelEnabled: false, allowLocalHosts: false, nodeEnv: "test",
  });
  const stripe = new StripePaymentAdapter(client, async () => "test-token", () => now);
  await assert.rejects(() => stripe.observePatioPayment(target, event.id), { code: "channel_disabled", statusCode: 503 });
});
