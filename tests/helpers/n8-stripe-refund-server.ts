import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { TestContext } from "node:test";

import { BillingHttpClient } from "../../src/modules/subscription-billing/providers/http/billing-http.client.js";
import { StripePaymentAdapter } from "../../src/modules/subscription-billing/providers/payment/stripe/stripe.adapter.js";

export const chargeId = "pi_refund";
export const received = 10_000;

type Scenario = "ok" | "lost" | "5xx" | "cached-5xx" | "amount" | "payment" | "pending" |
  "failed" | "other-charge" | "missing-charge-id" | "list-down" | "paged" | "list-other-charge";

export async function fakeStripe(t: TestContext, scenario: Scenario = "ok") {
  const requests: string[] = [];
  const posts: { key: string | undefined; body: string }[] = [];
  const refunds = new Map<string, { body: string; result: object; status: number }>();
  const history: { id: string; charge: string; metadata: Record<string, string | null> }[] = [];
  let refunded = 0;
  let applied = 0;
  let disputed: boolean | undefined = false;
  let disputeStatus: string | undefined;
  const server = createServer(async (request, response) => {
    requests.push(request.url!);
    if (request.headers.authorization !== "Bearer test-secret") {
      response.writeHead(401).end("{}");
      return;
    }
    response.setHeader("content-type", "application/json");
    if (request.method === "GET" && request.url?.startsWith("/payment_intents/")) {
      response.end(JSON.stringify({
        id: chargeId, currency: "brl", amount_received: received,
        latest_charge: { id: "ch_refund", amount_refunded: refunded, disputed },
      }));
      return;
    }
    const url = new URL(request.url!, "http://stripe.test");
    if (request.method === "GET" && url.pathname === "/disputes" && url.searchParams.get("charge") === "ch_refund") {
      response.end(JSON.stringify({
        data: [{ id: "dp_refund", charge: "ch_refund", payment_intent: chargeId, currency: "brl", status: disputeStatus }],
        has_more: false,
      }));
      return;
    }
    if (request.method === "GET" && url.pathname === "/refunds") {
      if (scenario === "list-down" || url.searchParams.get("payment_intent") !== chargeId) {
        response.writeHead(503).end("{}");
        return;
      }
      const cursor = url.searchParams.get("starting_after");
      const start = cursor === null ? 0 : history.findIndex(({ id }) => id === cursor) + 1;
      if (cursor !== null && start === 0) {
        response.writeHead(400).end("{}");
        return;
      }
      const data = scenario === "paged" ? history.slice(start, start + 1) : history;
      response.end(JSON.stringify({ data, has_more: scenario === "paged" && start + data.length < history.length }));
      return;
    }
    if (request.method !== "POST" || request.url !== "/refunds") {
      response.writeHead(404).end("{}");
      return;
    }

    let body = "";
    for await (const chunk of request) body += chunk;
    const key = request.headers["idempotency-key"] as string | undefined;
    posts.push({ key, body });
    const cached = key ? refunds.get(key) : undefined;
    if (cached) {
      if (cached.body !== body) {
        response.writeHead(400).end(JSON.stringify({ error: { code: "idempotency_key_in_use" } }));
        return;
      }
      response.writeHead(cached.status).end(JSON.stringify(cached.result));
      return;
    }

    if (posts.length === 1 && scenario === "5xx") {
      response.writeHead(503).end("{}");
      return;
    }
    const form = new URLSearchParams(body);
    const amount = form.has("amount") ? Number(form.get("amount")) : received - refunded;
    if (amount <= 0 || amount > received - refunded) {
      const code = refunded === received ? "charge_already_refunded" : "amount_too_large";
      response.writeHead(400).end(JSON.stringify({ error: { code } }));
      return;
    }
    applied++;
    refunded += amount;
    const result = {
      payment_intent: scenario === "payment" ? "pi_other" : form.get("payment_intent"),
      amount: scenario === "amount" ? amount - 1 : amount,
      status: scenario === "pending" || scenario === "failed" ? scenario : "succeeded",
      charge: form.get("expand[]") === "charge" ? {
        id: scenario === "missing-charge-id" ? undefined : scenario === "other-charge" ? "ch_other" : "ch_refund",
        amount_refunded: refunded,
      } : "ch_refund",
    };
    history.unshift({
      ...result,
      id: `re_${applied}`,
      charge: scenario === "list-other-charge" ? "ch_other" : "ch_refund",
      metadata: {
        refund_key_hash: form.get("metadata[refund_key_hash]"),
        refund_kind: form.get("metadata[refund_kind]"),
      },
    });
    const status = scenario === "cached-5xx" ? 500 : 200;
    const responseBody = status === 500 ? {} : result;
    if (key) refunds.set(key, { body, result: responseBody, status });
    if (posts.length === 1 && scenario === "lost") {
      request.socket.destroy();
      return;
    }
    response.writeHead(status).end(JSON.stringify(responseBody));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const newClient = () => new BillingHttpClient({
    provider: "stripe", environment: "sandbox", channelEnabled: true, allowLocalHosts: true, nodeEnv: "test",
    baseUrl: `http://127.0.0.1:${address.port}`,
  });
  const newAdapter = () => new StripePaymentAdapter(newClient(), async () => "test-secret");
  return {
    newAdapter, requests, posts, forgetKeys: () => refunds.clear(), applied: () => applied, refunded: () => refunded,
    setDispute: (flag: boolean | undefined, status?: string) => {
      disputed = flag;
      disputeStatus = status;
    },
  };
}
