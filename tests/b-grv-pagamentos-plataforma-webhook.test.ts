// B-GRV-PAGAMENTOS-PLATAFORMA · CA-06: o aviso do Stripe só prova a assinatura, grava e enfileira. Nenhuma chamada ao
// provedor no ingresso; o job relê o evt_ e decide a cobrança. Provedor dublado, sem rede.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";

import type { TrustedImpoundPayment } from "../src/modules/impound-payments/impound-payment.types.js";
import type { BillingHttpClient, BillingHttpRequest } from "../src/modules/subscription-billing/providers/http/billing-http.client.js";
import { StripePaymentAdapter } from "../src/modules/subscription-billing/providers/payment/stripe/stripe.adapter.js";
import { createPatioRecoveryIngress } from "../src/modules/subscription-billing/webhooks/patio-recovery-ingress.js";
import { reconcileWebhookEvent, type ReconcileDeps } from "../src/modules/subscription-billing/webhooks/reconcile.service.js";
import { InMemoryStatementRefRepository } from "../src/modules/subscription-billing/webhooks/statement-refs.repository.js";
import { createSubscriptionBillingWebhookRouter } from "../src/modules/subscription-billing/webhooks/subscription-billing.webhook.routes.js";
import { InMemoryWebhookEventRepository } from "../src/modules/subscription-billing/webhooks/webhook-events.repository.js";
import { isUnboundStripeAdjustment } from "../src/modules/subscription-billing/webhooks/webhook-events.types.js";
import { createWebhookRateLimiter } from "../src/modules/subscription-billing/webhooks/webhook.rate-limit.js";

const now = new Date("2027-01-10T12:00:00Z");
const seconds = Math.floor(+now / 1000);
const secret = "fixture-secret";
const reference = "patio:11111111-1111-4111-8111-111111111111";
const metadata = { external_reference: reference };

const mac = (rawBody: string, at: number | string = seconds, key = secret) =>
  createHmac("sha256", key).update(`${at}.${rawBody}`).digest("hex");

function harness() {
  const intent = { id: "pi_yard", currency: "brl", amount: 1000, amount_received: 1000, status: "succeeded", metadata: { ...metadata } as Record<string, string> };
  const session = { id: "cs_yard", payment_intent: "pi_yard", currency: "brl", amount_total: 1000, metadata: { ...metadata } as Record<string, string> };
  const charge = { id: "ch_yard", payment_intent: "pi_yard", currency: "brl" };
  const dispute = { id: "dp_yard", charge: "ch_yard", payment_intent: "pi_yard", currency: "brl" };
  const state = { sessions: [session], down: false };
  const atStripe = new Map<string, object>();
  const requests: BillingHttpRequest[] = [];
  const adapter = new StripePaymentAdapter({
    async request(request: BillingHttpRequest) {
      requests.push(request);
      const path = new URL(request.path, "https://example.invalid").pathname;
      const body = path === "/payment_intents/pi_yard" ? intent : path === "/charges/ch_yard" ? charge
        : path === "/disputes/dp_yard" ? dispute : path === "/checkout/sessions" ? { data: state.sessions, has_more: false }
        : path.startsWith("/events/") ? atStripe.get(path.slice(8)) : undefined;
      return { status: state.down ? 503 : body ? 200 : 404, headers: {}, async text() { return ""; }, async json<T>() { return body as T; } };
    },
  } as unknown as BillingHttpClient, async () => secret, () => now);

  const events = new InMemoryWebhookEventRepository();
  const queued: { provider: string; externalEventId: string }[] = [];
  const held: string[] = [];
  const looked: Array<{ id: string; reference?: string }> = [];
  const applied: TrustedImpoundPayment[] = [];
  const resolveReference = async (ref: string) => ref === reference ? { tenantId: "tenant", intentId: "intent" } : null;
  const port = Object.assign(Object.create(adapter) as StripePaymentAdapter, {
    async getCharge(id: string, context?: { externalReference: string }) {
      looked.push({ id, reference: context?.externalReference });
      return { status: "paid" as const, paidCents: 1000, raw: { id, externalReference: context?.externalReference, providerIntentId: "pi_yard", adjustmentPending: false } };
    },
  });
  const deps: ReconcileDeps = {
    events, refs: new InMemoryStatementRefRepository(), ports: {}, patioPorts: { stripe: port }, settlement: {} as ReconcileDeps["settlement"],
    resolveImpoundPaymentReference: resolveReference,
    impoundPayments: { async reconcileTrustedImpoundPayment(input) { applied.push(input); return "applied"; } },
  };
  const verify = (rawBody: string, header?: string) =>
    adapter.verifyWebhook({ rawBody, query: {}, headers: header === undefined ? {} : { "stripe-signature": header } });

  async function serve(run: (post: (event: object) => Promise<number>) => Promise<void>) {
    const app = express();
    app.use("/webhooks/billing", createSubscriptionBillingWebhookRouter({
      events, limiter: createWebhookRateLimiter(), now: () => now,
      holdVerifiedNotice: async (event) => { held.push(event.externalEventId); return false; },
      enqueueReconcile: async (job) => { queued.push(job); },
      resolveTarget: async () => ({
        provider: "stripe",
        async verify({ headers, rawBody }) {
          const result = await adapter.verifyWebhook({ headers, rawBody, query: {} });
          return { ...result, externalResourceId: result.chargeId };
        },
      }),
    }));
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      await run(async (event) => {
        const rawBody = JSON.stringify(event);
        const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/webhooks/billing/stripe`, {
          method: "POST", body: rawBody,
          headers: { "content-type": "application/json", "stripe-signature": `t=${seconds},v1=${mac(rawBody)}` },
        });
        await response.text();
        return response.status;
      });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
  const notice = (id: string, type: string, object: object) => {
    const event = { id, type, created: seconds, data: { object } };
    atStripe.set(id, event);
    return event;
  };
  const run = (id: string, overrides: Partial<ReconcileDeps> = {}) =>
    reconcileWebhookEvent({ ...deps, ...overrides }, { provider: "stripe", externalEventId: id });
  return { intent, session, dispute, state, atStripe, requests, adapter, events, queued, held, looked, applied, resolveReference, verify, serve, notice, run };
}

test("CA-06 · assinatura: vários v1, janela de 300 segundos nos dois sentidos e cabeçalho torto", async () => {
  const h = harness();
  const rawBody = JSON.stringify({ id: "evt_1", type: "payment_intent.succeeded", data: { object: { id: "pi_yard", metadata } } });
  const old = mac(rawBody, seconds, "segredo-anterior");
  const accepted = [
    `t=${seconds},v1=${mac(rawBody)}`,
    `t=${seconds},v1=${old},v1=${mac(rawBody)}`,
    `t=${seconds},v1=${mac(rawBody)},v1=${old},v0=abc`,
    `t=${seconds - 300},v1=${mac(rawBody, seconds - 300)}`,
    `t=${seconds + 300},v1=${mac(rawBody, seconds + 300)}`,
  ];
  for (const header of accepted) assert.equal((await h.verify(rawBody, header)).ok, true, header);
  const refused = [
    undefined, "", "lixo", `v1=${mac(rawBody)}`, `t=${seconds}`, `t=,v1=${mac(rawBody, "")}`, `t=agora,v1=${mac(rawBody, "agora")}`,
    `t=${seconds},v1=`, `t=${seconds},v1=zz`, `t=${seconds},v1=${old}`, `t=${seconds},v0=${mac(rawBody)}`,
    `t=${seconds - 301},v1=${mac(rawBody, seconds - 301)}`,
    `t=${seconds + 301},v1=${mac(rawBody, seconds + 301)}`,
    `t=${seconds - 1},v1=${mac(rawBody)}`,
  ];
  for (const header of refused) assert.deepEqual(await h.verify(rawBody, header), { ok: false }, header);
  assert.equal((await h.verify(rawBody + " ", accepted[0])).ok, false, "o corpo cru é o assinado");
  assert.equal(h.requests.length, 0);
});

test("CA-06 · o ingresso responde 200, grava e enfileira sem tocar o provedor", async () => {
  const h = harness();
  h.state.down = true;
  const paid = h.notice("evt_paid", "payment_intent.succeeded", { id: "pi_yard", metadata });
  const disputed = h.notice("evt_dispute", "charge.dispute.created", h.dispute);
  await h.serve(async (post) => {
    const answers = await Promise.all(Array.from({ length: 20 }, () => post(paid)));
    assert.deepEqual(new Set(answers), new Set([200]));
    assert.equal(await post(disputed), 200);
    assert.equal(await post(disputed), 200);
  });
  assert.equal(h.requests.length, 0);
  assert.deepEqual(h.queued.map(job => job.externalEventId), ["evt_paid", "evt_dispute"]);
  assert.equal(h.held.includes("evt_dispute"), false, "sem organização ainda, a retenção espera o job");
  const row = await h.events.find("stripe", "evt_dispute");
  assert.deepEqual([row?.status, row?.externalReference, row?.externalResourceId], ["received", null, "pi_yard"]);
  assert.equal(h.applied.length, 0);
});

test("CA-06 · o job troca a intenção pela sessão e descobre a referência da contestação", async () => {
  const h = harness();
  const paid = h.notice("evt_paid", "payment_intent.succeeded", { id: "pi_yard", metadata });
  const refunded = h.notice("evt_dispute", "charge.dispute.created", { ...h.dispute, payment_intent: undefined, metadata: { external_reference: "patio:do-corpo" } });
  await h.serve(async (post) => { await post(paid); await post(refunded); });
  assert.equal((await h.events.find("stripe", "evt_dispute"))?.externalResourceId, "ch_yard");

  const held: Array<string | null> = [];
  const holdVerifiedNotice = async (event: { externalReference: string | null }) => { held.push(event.externalReference); return false; };
  assert.equal(await h.run("evt_paid", { holdVerifiedNotice }), "settled");
  assert.equal(await h.run("evt_dispute", { holdVerifiedNotice }), "settled");
  assert.deepEqual(held, [reference, reference], "a retenção só roda com o vínculo provado");
  assert.deepEqual(h.looked, [{ id: "cs_yard", reference }, { id: "pi_yard", reference }]);
  for (const id of ["evt_paid", "evt_dispute"]) {
    const row = await h.events.find("stripe", id);
    assert.deepEqual([row?.status, row?.externalReference, row?.resolvedTenantId], ["processed", reference, "tenant"]);
  }
});

test("CA-06 · provedor fora do ar mantém o recibo e a retomada relê; o vínculo gravado não se relê", async () => {
  const h = harness();
  await h.serve(async (post) => { await post(h.notice("evt_dispute", "charge.dispute.created", h.dispute)); });
  h.state.down = true;
  await assert.rejects(h.run("evt_dispute"));
  assert.equal((await h.events.find("stripe", "evt_dispute"))?.status, "received");
  h.state.down = false;
  h.atStripe.clear();
  assert.equal(await h.run("evt_dispute"), "pending_reconciliation");
  h.notice("evt_dispute", "charge.dispute.created", h.dispute);
  const impoundPayments = { async reconcileTrustedImpoundPayment() { return "pending_reconciliation" as const; } };
  assert.equal(await h.run("evt_dispute", { impoundPayments }), "pending_reconciliation");
  const reads = h.requests.filter(request => request.op === "getCaptureEvent").length;
  assert.equal(await h.run("evt_dispute"), "settled");
  assert.equal(h.requests.filter(request => request.op === "getCaptureEvent").length, reads);
});

test("CA-06 · contestação de fora do pátio é ignorada e referência trocada é rejeitada, sem dinheiro", async () => {
  const h = harness();
  h.intent.metadata = {};
  h.state.sessions = [];
  await h.serve(async (post) => { await post(h.notice("evt_foreign", "charge.dispute.created", h.dispute)); });
  assert.equal(await h.run("evt_foreign"), "ignored");
  assert.equal((await h.events.find("stripe", "evt_foreign"))?.error, "no_reference");
  h.intent.metadata = { external_reference: "patio:22222222-2222-4222-8222-222222222222" };
  await h.serve(async (post) => { await post(h.notice("evt_swap", "payment_intent.succeeded", { id: "pi_yard", metadata })); });
  assert.equal(await h.run("evt_swap"), "rejected");
  assert.equal((await h.events.find("stripe", "evt_swap"))?.error, "reference_mismatch");
  assert.equal(h.looked.length, 0);
  assert.equal(h.applied.length, 0);
});

test("CA-06 · aviso e consulta do mesmo evt_ convivem nas duas ordens", async () => {
  const h = harness();
  const dispute = h.notice("evt_a", "charge.dispute.created", h.dispute);
  await h.events.insertIfAbsent({ provider: "stripe", externalEventId: "evt_a", bodyDigest: "consulta", signatureOk: false,
    provenance: "stripe_api", externalReference: reference, externalResourceId: "cs_yard" }, now);
  await h.serve(async (post) => {
    assert.equal(await post(dispute), 200, "o aviso sem referência não contradiz a consulta");
    assert.equal(await post(h.notice("evt_b", "charge.dispute.created", h.dispute)), 200);
  });
  assert.equal((await h.events.find("stripe", "evt_a"))?.externalReference, reference);
  const id = reference.slice(6);
  const ingress = (providerIntentId: string) => createPatioRecoveryIngress({
    events: h.events, resolveReference: async () => ({ tenantId: "tenant", intentId: id }),
    readBinding: async () => ({
      intent: { id, tenantId: "tenant", provider: "stripe", account: { scope: "organization", ref: null }, externalChargeId: providerIntentId },
      ref: { provider: "stripe", account: { scope: "organization", ref: null }, externalChargeId: providerIntentId }, ledger: null, receipts: [],
    }) as never,
    port: { readPatioEvent: async (target, eventId) => ({ eventId, kind: "charge.dispute.created", occurredAt: now.toISOString(),
      externalReference: reference, chargeId: target.resourceId, providerIntentId, providerChargeId: "ch_other" }) },
  })({ externalReference: reference, externalEventId: "evt_b" });
  assert.equal((await ingress("pi_yard")).kind, "replay");
  assert.equal((await ingress("pi_other")).kind, "conflict");
});

test("CA-06 · só devolução e contestação entram sem referência", () => {
  assert.equal(isUnboundStripeAdjustment("charge.refunded", undefined, "pi_1"), true);
  assert.equal(isUnboundStripeAdjustment("charge.dispute.closed", undefined, "ch_1"), true);
  assert.equal(isUnboundStripeAdjustment("charge.refunded", "patio:x", "pi_1"), false);
  assert.equal(isUnboundStripeAdjustment("payment_intent.succeeded", undefined, "pi_1"), false);
  assert.equal(isUnboundStripeAdjustment("charge.refunded", undefined, "cs_1"), false);
  assert.equal(isUnboundStripeAdjustment("charge.refunded", undefined, undefined), false);
});
