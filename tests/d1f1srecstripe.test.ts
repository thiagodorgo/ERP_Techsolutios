import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";

import { emitAsaasWebhook } from "./helpers/fake-providers/asaas.js";
import { AsaasPaymentAdapter } from "../src/modules/subscription-billing/providers/payment/asaas/asaas.adapter.js";
import type { BillingHttpClient } from "../src/modules/subscription-billing/providers/http/billing-http.client.js";
import { createSubscriptionBillingWebhookRouter } from "../src/modules/subscription-billing/webhooks/subscription-billing.webhook.routes.js";
import { InMemoryWebhookEventRepository } from "../src/modules/subscription-billing/webhooks/webhook-events.repository.js";
import { createWebhookRateLimiter } from "../src/modules/subscription-billing/webhooks/webhook.rate-limit.js";

const secret = "fixture-webhook-secret";
const receivedAt = new Date("2026-12-27T12:00:00Z");
const first = { id: "evt_first", event: "PAYMENT_CREATED", payment: { id: "pay_1", externalReference: "ref_1", marker: "private-body-first" } };
const second = { id: "evt_second", event: "PAYMENT_CONFIRMED", payment: { id: "pay_1", externalReference: "ref_1", marker: "private-body-second" } };

async function withIngress(failQueue: boolean, run: (h: { url: string; events: InMemoryWebhookEventRepository; queued: { provider: string; externalEventId: string }[] }) => Promise<void>) {
  const events = new InMemoryWebhookEventRepository();
  const queued: { provider: string; externalEventId: string }[] = [];
  const client = { request: async () => { throw new Error("unexpected provider request"); } } as unknown as BillingHttpClient;
  const adapter = new AsaasPaymentAdapter(client, async (kind) => kind === "webhook_secret" ? secret : null);
  const app = express();
  app.use("/webhooks/billing", createSubscriptionBillingWebhookRouter({
    resolveTarget: async (provider) => provider !== "asaas" ? null : {
      provider,
      verify: async (input) => {
        const result = await adapter.verifyWebhook(input);
        return { ok: result.ok, eventId: result.eventId, externalResourceId: result.chargeId, externalReference: result.externalReference, kind: result.kind };
      },
    },
    events,
    limiter: createWebhookRateLimiter(),
    now: () => receivedAt,
    enqueueReconcile: async (input) => {
      queued.push(input);
      if (failQueue) throw new Error("queue unavailable");
    },
  }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    await run({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/webhooks/billing/asaas`, events, queued });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test("A-SERP-05: ordem inversa e replay preservam recibos globais e uma fila por chave", async () => {
  await withIngress(false, async ({ url, events, queued }) => {
    for (const event of [second, first, second]) {
      const response = await emitAsaasWebhook(url, event, { secret });
      assert.ok(response.status >= 200 && response.status < 300);
    }
    const rows = events.all();
    assert.equal(rows.length, 2);
    assert.deepEqual(queued, [
      { provider: "asaas", externalEventId: second.id },
      { provider: "asaas", externalEventId: first.id },
    ]);
    for (const event of [first, second]) {
      const row = await events.find("asaas", event.id);
      assert.ok(row);
      assert.equal(row.bodyDigest, createHash("sha256").update(JSON.stringify(event)).digest("hex"));
      assert.equal(row.status, "received");
      assert.equal(JSON.stringify(row).includes(event.payment.marker), false);
      assert.equal(Object.hasOwn(row, "body"), false);
      assert.equal(Object.hasOwn(row, "rawBody"), false);
    }
  });
});

test("A-SERP-05: falha da fila retorna 503 e recibo permanece recuperável", async () => {
  await withIngress(true, async ({ url, events, queued }) => {
    const response = await emitAsaasWebhook(url, first, { secret });
    assert.equal(response.status, 503);
    assert.deepEqual(response.body, { error: { code: "temporarily_unavailable" } });
    assert.deepEqual(queued, [{ provider: "asaas", externalEventId: first.id }]);
    const row = await events.find("asaas", first.id);
    assert.ok(row);
    assert.equal(row.status, "received");
    assert.deepEqual(await events.listStale(1000, new Date(receivedAt.getTime() + 1000)), [row]);
  });
});
