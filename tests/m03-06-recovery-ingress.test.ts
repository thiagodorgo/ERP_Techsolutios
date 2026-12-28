import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";

import express from "express";

import type { PatioProviderEvent, PaymentProviderPort } from "../src/modules/subscription-billing/providers/payment/payment-provider.port.js";
import { InMemoryStatementRepository } from "../src/modules/subscription-billing/statements/statement.repository.js";
import { StatementService } from "../src/modules/subscription-billing/statements/statement.service.js";
import { StatementSettlementService } from "../src/modules/subscription-billing/statements/statement-settlement.service.js";
import { reconcileWebhookEvent } from "../src/modules/subscription-billing/webhooks/reconcile.service.js";
import { InMemoryStatementRefRepository } from "../src/modules/subscription-billing/webhooks/statement-refs.repository.js";
import { createSubscriptionBillingWebhookRouter } from "../src/modules/subscription-billing/webhooks/subscription-billing.webhook.routes.js";
import { InMemoryWebhookEventRepository } from "../src/modules/subscription-billing/webhooks/webhook-events.repository.js";
import { createWebhookRateLimiter } from "../src/modules/subscription-billing/webhooks/webhook.rate-limit.js";

const intentId = "b6e0d945-5af1-493b-b389-43de75579fa1";
const tenantId = "a3761ecd-f227-47f2-a79a-e67b2d547897";
const reference = `patio:${intentId}`;
const session = "cs_ingress";
const fact = {
  eventId: "evt_ingress",
  kind: "payment_intent.succeeded",
  occurredAt: "2026-12-04T23:02:11.000Z",
  externalReference: reference,
  chargeId: session,
  providerIntentId: "pi_ingress",
  providerChargeId: "ch_ingress",
} satisfies PatioProviderEvent;
const receivedAt = new Date("2026-12-06T11:30:00.000Z");
const account = { scope: "organization", connectionId: "connection-current" } as const;
const binding = {
  intent: { id: intentId, tenantId, provider: "stripe", externalChargeId: session, account },
  ref: { provider: "stripe", account },
  ledger: { providerChargeId: session },
  receipts: [],
};

test("T-REC-INGRESS-MEM: consulta seguida de webhook converge no evt_ e preserva a reconsulta e o estado", async () => {
  const { createPatioRecoveryIngress } = await import(
    "../src/modules/subscription-billing/webhooks/patio-recovery-ingress.js"
  );
  const events = new InMemoryWebhookEventRepository();
  const ingest = createPatioRecoveryIngress({
    events,
    resolveReference: async (ref) => ref === reference ? { tenantId, intentId } : null,
    readBinding: async () => binding,
    port: {
      async readPatioEvent(target, id) {
        assert.deepEqual(target, { resourceId: session, externalReference: reference });
        assert.equal(id, fact.eventId);
        return fact;
      },
    },
    now: () => receivedAt,
  });

  assert.equal((await ingest({ externalReference: reference, externalEventId: fact.eventId })).kind, "created");
  const [original] = events.all();
  assert.ok(original);
  await events.markStatus(original.id, { status: "processed", incrementAttempts: true, resolvedTenantId: tenantId });
  const processed = await events.find("stripe", original.externalEventId);
  const enqueued: unknown[] = [];
  const app = express();
  app.use("/webhooks/billing", createSubscriptionBillingWebhookRouter({
    events,
    limiter: createWebhookRateLimiter(),
    clientIp: () => "127.0.0.1",
    enqueueReconcile: async (input) => { enqueued.push(input); },
    resolveTarget: async () => ({
      provider: "stripe",
      verify: async ({ rawBody }) => ({
        ok: true, eventId: fact.eventId, externalResourceId: fact.providerIntentId, externalReference: rawBody,
      }),
    }),
  }));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const { port } = server.address() as AddressInfo;
    const post = (body: string) => fetch(`http://127.0.0.1:${port}/webhooks/billing/stripe`, {
      method: "POST", headers: { "content-type": "application/json" }, body,
    });
    assert.equal((await post(reference)).status, 200);
    assert.equal(events.all().length, 1, "o webhook do mesmo evt_ não bifurca o recibo");
    assert.equal((await post("patio:630bbcf9-c425-4452-a3d5-b59fb158759e")).status, 409);
    assert.deepEqual(enqueued, []);
    assert.deepEqual(await events.find("stripe", fact.eventId), processed);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }

  assert.equal(original.externalEventId, fact.eventId);
  assert.equal(original.externalResourceId, session);
  assert.equal(original.externalReference, reference);
  assert.equal(original.provenance, "stripe_api");
  assert.equal(original.signatureOk, false);
  assert.equal(original.receivedAt, receivedAt);
  assert.equal(original.bodyDigest, "47c5048be449cdfcf2d2cedb24e2456a1377e65b236bab38179d9efda0490365");
  assert.equal((await ingest({ externalReference: reference, externalEventId: fact.eventId })).kind, "replay");
  const statements = new InMemoryStatementRepository();
  const statementService = new StatementService(
    statements,
    { resolve: async () => ({ kind: "skip", reason: "no_subscription" }) },
    { record: async () => {} },
  );
  const reconsulted: (Date | undefined)[] = [];
  const stripe = {
    async getCharge(resource, context) {
      assert.equal(resource, session);
      assert.deepEqual(context, { externalReference: reference, externalEventId: fact.eventId });
      return {
        status: "paid", paidAt: fact.occurredAt,
        raw: { id: session, externalReference: reference, providerIntentId: fact.providerIntentId },
      };
    },
  } satisfies Pick<PaymentProviderPort, "getCharge">;
  assert.equal(await reconcileWebhookEvent({
    events, refs: new InMemoryStatementRefRepository(), ports: {},
    patioPorts: { stripe: stripe as PaymentProviderPort },
    settlement: new StatementSettlementService(statements, statementService),
    resolveImpoundPaymentReference: async () => ({ tenantId, intentId }),
    impoundPayments: {
      reconcileTrustedImpoundPayment: async () => "pending_reconciliation",
      reprojectTrustedImpoundPayment: async (payment) => { reconsulted.push(payment.providerPaidAt); },
    },
  }, { provider: "stripe", externalEventId: fact.eventId }), "no_op");
  assert.deepEqual(reconsulted, [new Date(fact.occurredAt)]);
  assert.deepEqual(await events.find("stripe", fact.eventId), processed);
});

test("T-REC-INGRESS-MEM: sem fato autenticado ou vínculo persistido, não grava", async () => {
  const { createPatioRecoveryIngress } = await import(
    "../src/modules/subscription-billing/webhooks/patio-recovery-ingress.js"
  );
  type Binding = NonNullable<Awaited<ReturnType<Parameters<typeof createPatioRecoveryIngress>[0]["readBinding"]>>>;
  const events = new InMemoryWebhookEventRepository();
  const input = { externalReference: reference, externalEventId: fact.eventId };
  const withoutReference = createPatioRecoveryIngress({
    events,
    resolveReference: async () => null,
    readBinding: async () => { throw new Error("unexpected binding read"); },
    port: { readPatioEvent: async () => { throw new Error("unexpected provider read"); } },
  });
  assert.equal((await withoutReference(input)).kind, "unbound");
  const run = async (authenticated: PatioProviderEvent | null, reading: Binding | null, followup = reading) => {
    let calls = 0;
    return createPatioRecoveryIngress({
      events,
      resolveReference: async () => ({ tenantId, intentId }),
      readBinding: async () => calls++ === 0 ? reading : followup,
      port: { readPatioEvent: async () => authenticated },
    })(input);
  };

  assert.equal((await run(null, binding)).kind, "unproven");
  assert.equal((await run(fact, null)).kind, "unbound");
  assert.equal((await run(fact, { ...binding, ref: { ...binding.ref, account: { ...account, connectionId: "other" } } })).kind, "unbound");
  assert.equal((await run(fact, binding, { ...binding, intent: { ...binding.intent, externalChargeId: "cs_changed" } })).kind, "unbound");
  assert.equal((await run({ ...fact, chargeId: "cs_other" }, binding)).kind, "unbound");
  assert.equal((await run({ ...fact, eventId: "evt_other" }, binding)).kind, "unproven");
  assert.equal((await run({ ...fact, occurredAt: "invalid" }, binding)).kind, "unproven");
  assert.deepEqual(events.all(), []);
});
