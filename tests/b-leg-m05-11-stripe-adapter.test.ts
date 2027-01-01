import { createServer } from "node:http";
import { once } from "node:events";
import { createHmac, randomUUID } from "node:crypto";
import { BillingHttpClient } from "../src/modules/subscription-billing/providers/http/billing-http.client.js";
import assert from "node:assert/strict";
import test from "node:test";

import type { BillingHttpRequest, BillingHttpResponse } from "../src/modules/subscription-billing/providers/http/billing-http.client.js";
import { ProviderUnavailableError, ProviderValidationError } from "../src/modules/subscription-billing/providers/http/billing-errors.js";
import { SplitCapabilityError } from "../src/modules/subscription-billing/providers/payment/payment-errors.js";
import { StripePaymentAdapter } from "../src/modules/subscription-billing/providers/payment/stripe/stripe.adapter.js";
import { reconcileWebhookEvent } from "../src/modules/subscription-billing/webhooks/reconcile.service.js";
import { stripeStatusToOurs } from "../src/modules/subscription-billing/providers/payment/stripe/stripe.state-map.js";
import { chargeId as refundChargeId, fakeStripe } from "./helpers/n8-stripe-refund-server.js";

class FakeHttpClient {
  readonly requests: BillingHttpRequest[] = [];

  async request(input: BillingHttpRequest): Promise<BillingHttpResponse> {
    this.requests.push(input);
    return {
      status: 200,
      headers: {},
      async json<T>() {
        return { id: "cs_test", status: "open", url: "https://checkout.stripe.com/test", amount_total: 10_616, currency: "brl", metadata: { external_reference: "opaque-ref" } } as T;
      },
      async text() {
        return "{}";
      },
    };
  }
}

test("T-F2-01 conta unica cobra uma vez e usa idempotencia estavel no header", async () => {
  const http = new FakeHttpClient();
  const adapter = new StripePaymentAdapter(http as never, async () => "test-secret", undefined, "https://app.example/volta");

  const first = await adapter.createCharge({
    customerId: "cus_test",
    amountCents: 10_616,
    dueDate: "2026-12-31",
    externalReference: "opaque-ref",
    method: "pix",
    idempotencyKey: "opaque-idempotency",
  });

  assert.equal(first.chargeId, "cs_test");
  assert.equal(first.payUrl, "https://checkout.stripe.com/test");
  assert.equal(http.requests[0]?.path, "/checkout/sessions");
  assert.equal(http.requests.length, 1);
  assert.equal(http.requests[0]?.headers?.["Idempotency-Key"], "opaque-idempotency");
  assert.deepEqual(http.requests[0]?.formBody, {
    mode: "payment",
    success_url: "https://app.example/volta",
    cancel_url: "https://app.example/volta",
    "adaptive_pricing[enabled]": "false",
    "line_items[0][price_data][unit_amount]": "10616",
    "line_items[0][price_data][currency]": "brl",
    "line_items[0][price_data][product_data][name]": "Pagamento",
    "line_items[0][quantity]": "1",
    "payment_intent_data[metadata][external_reference]": "opaque-ref",
    customer: "cus_test",
    "metadata[external_reference]": "opaque-ref",
    "payment_method_types[0]": "pix",
  });
});

test("A-SERP-01 Checkout usa o meio escolhido e o retorno configurado", async () => {
  const http = new FakeHttpClient();
  const adapter = new StripePaymentAdapter(http as never, async () => "test-secret", undefined, "https://app.example/volta");
  for (const [method, stripeMethod] of [
    ["pix", "pix"], ["boleto", "boleto"], ["credit_card", "card"],
  ] as const) {
    await adapter.createCharge({ customerId: "cus_test", amountCents: 10_616, dueDate: "2026-12-31", externalReference: "opaque-ref", method });
    const request = http.requests.at(-1);
    assert.equal(request?.formBody?.["payment_method_types[0]"], stripeMethod);
    // Limite de uma vez à vista: nenhuma opção de parcelamento sai para o provedor.
    assert.deepEqual(Object.keys(request?.formBody ?? {}).filter((key) => key.includes("installments")), []);
    assert.equal(request?.formBody?.success_url, "https://app.example/volta");
    assert.equal(request?.formBody?.cancel_url, "https://app.example/volta");
  }
  const invalidReturn = new StripePaymentAdapter(http as never, async () => "test-secret", undefined, "http://app.example/volta");
  await assert.rejects(invalidReturn.createCharge({
    customerId: "cus_test", amountCents: 10_616, dueDate: "2026-12-31", externalReference: "opaque-ref", method: "pix",
  }), { code: "provider_not_configured" });
  assert.equal(http.requests.length, 3);
});

test("G1 Stripe recusa débito antes da reconsulta ou criação e anuncia os três meios permitidos", async () => {
  const http = new FakeHttpClient();
  const adapter = new StripePaymentAdapter(http as never, async () => "test-secret", undefined, "https://app.example/volta");
  await assert.rejects(adapter.createCharge({
    customerId: "cus_test", amountCents: 10_616, dueDate: "2026-12-31",
    externalReference: "opaque-ref", method: "debit_card",
  }), { code: "provider_validation", message: "Payment method is not available." });
  await assert.rejects(adapter.createCharge({
    customerId: "cus_test", amountCents: 10_616, dueDate: "2026-12-31",
    externalReference: "opaque-ref", method: "debit_card", recoverFromReference: true,
  }), { code: "provider_validation", message: "Payment method is not available." });
  assert.deepEqual(http.requests, []);
  assert.deepEqual([...adapter.supportedMethods()].sort(), ["boleto", "credit_card", "pix"]);
});

test("T-F2-03 split nativo desligado falha tipado antes da rede", async (t) => {
  const http = new FakeHttpClient();
  let secretReads = 0;
  const adapter = new StripePaymentAdapter(http as never, async () => {
    secretReads++;
    throw new Error("Credencial não configurada para operação desligada.");
  });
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

  const operations = [
    ["criação do split", () => adapter.createSplitCharge(input)],
    ["confirmação por recebedor", () => adapter.getSplitStatus("pi_test")],
    ["acerto da retenção", () => adapter.transferBetweenRecipients({
      tenantId: "tenant-interno",
      fromRecipientRef: "from",
      toRecipientRef: "to",
      amountCents: 1,
      idempotencyKey: "opaque-key",
    })],
    ["confirmação do acerto", () => adapter.getTransferStatus("tr_test")],
    ["reversão por recebedor", () => adapter.refundSplit({
      tenantId: "tenant-interno", chargeId: "pi_test", refundCents: 1, idempotencyKey: "opaque-key",
    })],
    ["confirmação da reversão", () => adapter.getRefundStatus("pi_test", "opaque-key")],
  ] as const;
  for (const [name, operation] of operations) {
    await t.test(name, async () => {
      await assert.rejects(operation, (error: unknown) => {
        assert.ok(error instanceof SplitCapabilityError);
        assert.equal(error.code, "split_capability_unavailable");
        assert.equal(error.message, "The provider did not prove the required split capability: native_split_disabled_mvp.");
        return true;
      });
      assert.equal(secretReads, 0);
      assert.equal(http.requests.length, 0);
    });
  }
  assert.deepEqual(adapter.describeSplitCapabilities(), {
    provider: "stripe",
    split: false,
    perRecipientConfirmation: false,
    transferBetweenRecipients: false,
    proportionalRefund: false,
    pendingHomologation: ["native_split_disabled_mvp"],
  });
});

/** Falso por operação: cada `op` tem a sua resposta e chamada inesperada derruba o teste. */
class ScriptedHttpClient {
  readonly requests: BillingHttpRequest[] = [];

  constructor(private readonly script: Readonly<Record<string, (request: BillingHttpRequest) => unknown>>) {}

  async request(input: BillingHttpRequest): Promise<BillingHttpResponse> {
    this.requests.push(input);
    const respond = this.script[input.op];
    if (!respond) throw new Error(`chamada inesperada: ${input.op} ${input.method} ${input.path}`);
    const payload = respond(input);
    return {
      status: 200,
      headers: {},
      async json<T>() {
        return payload as T;
      },
      async text() {
        return JSON.stringify(payload);
      },
    };
  }

  posts(): readonly BillingHttpRequest[] {
    return this.requests.filter((request) => request.method === "POST");
  }
}

function scripted(script: Readonly<Record<string, (request: BillingHttpRequest) => unknown>>) {
  const http = new ScriptedHttpClient(script);
  return { http, adapter: new StripePaymentAdapter(http as never, async () => "test-secret") };
}

const PAID_INTENT = { id: "pi_test", status: "succeeded", currency: "brl", amount: 10_000, amount_received: 10_000 };

test("T-957-01 tarifa expandida e latest_charge nulo", async () => {
  const lookup = async (latestCharge: unknown) => {
    const { http, adapter } = scripted({ getCharge: () => ({ ...PAID_INTENT, latest_charge: latestCharge }) });
    const result = await adapter.getCharge("pi_test");
    assert.equal(http.requests.length, 1);
    return result;
  };

  // Como a API real: sem a expansão pedida, `latest_charge` é só o id e a tarifa não aparece.
  const { http, adapter } = scripted({
    getCharge: ({ path }) => ({
      ...PAID_INTENT,
      latest_charge: path.endsWith("?expand[]=latest_charge.balance_transaction")
        ? { balance_transaction: { fee: 389, currency: "brl" } }
        : "ch_test",
    }),
  });
  assert.equal((await adapter.getCharge("pi_test")).providerFeeCents, 389);
  assert.equal(http.requests.length, 1);
  assert.equal(http.requests[0]?.path, "/payment_intents/pi_test?expand[]=latest_charge.balance_transaction");

  assert.equal((await lookup({ balance_transaction: { fee: 0, currency: "brl" } })).providerFeeCents, 0);

  const unknownFee: Record<string, unknown> = {
    "latest_charge nulo": null,
    "latest_charge como id": "ch_test",
    "balance_transaction nulo": { balance_transaction: null },
    "fee ausente": { balance_transaction: { currency: "brl" } },
    "fee negativa": { balance_transaction: { fee: -1, currency: "brl" } },
    "fee fracionária": { balance_transaction: { fee: 1.5, currency: "brl" } },
    "fee em outra moeda": { balance_transaction: { fee: 389, currency: "usd" } },
  };
  for (const [label, latestCharge] of Object.entries(unknownFee)) {
    const result = await lookup(latestCharge);
    assert.equal(result.paidCents, 10_000, label);
    assert.equal("providerFeeCents" in result, false, label);
  }

  assert.deepEqual(adapter.describe().pendingHomologation, ["confirmation_event_delay"]);
});

test("T-957-02 reembolso valida centavos e BRL antes do POST", async () => {
  const attempt = (intent: Record<string, unknown>) =>
    scripted({
      "refund.getCharge": ({ path }) =>
        path.endsWith("?expand[]=latest_charge") ? intent : { ...intent, latest_charge: "ch_test" },
      "refund.list": () => ({ data: [], has_more: false }),
      refund: ({ formBody }) => {
        const { amount_refunded: previous } = intent.latest_charge as { amount_refunded: number };
        const amount = formBody?.amount === undefined ? PAID_INTENT.amount_received - previous : Number(formBody.amount);
        return { payment_intent: "pi_test", amount, status: "succeeded", charge: { id: "ch_test", amount_refunded: previous + amount } };
      },
    });
  const withRefunded = (amountRefunded: unknown) => ({
    ...PAID_INTENT, latest_charge: { id: "ch_test", amount_refunded: amountRefunded, disputed: false },
  });

  const refused: readonly (readonly [string, Record<string, unknown>, number | undefined])[] = [
    ["zero", withRefunded(0), 0],
    ["negativo", withRefunded(0), -1],
    ["fracionário", withRefunded(0), 10.5],
    ["inseguro", withRefunded(0), Number.MAX_SAFE_INTEGER + 1],
    ["NaN", withRefunded(0), Number.NaN],
    ["acima do recebido", withRefunded(0), 10_001],
    ["dólar, parcial", { ...withRefunded(0), currency: "usd" }, 100],
    ["dólar, total", { ...withRefunded(0), currency: "usd" }, undefined],
    ["moeda ausente", { ...withRefunded(0), currency: undefined }, 100],
    ["nada recebido", { ...withRefunded(0), amount_received: 0 }, undefined],
    ["recebido ausente", { ...withRefunded(0), amount_received: undefined }, 100],
    ["recebido fracionário", { ...withRefunded(0), amount_received: 10_000.5 }, 100],
    ["reembolsado ausente", withRefunded(undefined), 100],
    ["reembolsado negativo", withRefunded(-5_000), 12_000],
    ["cobrança nula", { ...PAID_INTENT, latest_charge: null }, 100],
    ["cobrança não expandida", { ...PAID_INTENT, latest_charge: "ch_test" }, 100],
  ];
  for (const [label, intent, amountCents] of refused) {
    const { http, adapter } = attempt(intent);
    const options = amountCents === undefined ? undefined : { idempotencyKey: "invalid-refund" };
    await assert.rejects(adapter.refund("pi_test", amountCents, options), ProviderValidationError, label);
    assert.equal(http.posts().length, 0, `${label}: houve POST`);
  }

  const invalidId = attempt(withRefunded(0));
  await assert.rejects(invalidId.adapter.refund("pi_test/../x", 100, { idempotencyKey: "invalid-payment" }), ProviderValidationError);
  assert.equal(invalidId.http.requests.length, 0);

  const accepted: readonly (readonly [string, number, number | undefined, Record<string, string>, string])[] = [
    ["parcial", 0, 2_500, { payment_intent: "pi_test", amount: "2500" }, "partially_refunded"],
    ["exatamente o que resta", 6_000, 4_000, { payment_intent: "pi_test", amount: "4000" }, "refunded"],
    ["total do que resta", 6_000, undefined, { payment_intent: "pi_test" }, "refunded"],
  ];
  for (const [label, amountRefunded, amountCents, form, status] of accepted) {
    const { http, adapter } = attempt(withRefunded(amountRefunded));
    const options = amountCents === undefined ? undefined : { idempotencyKey: "valid-refund" };
    assert.deepEqual(await adapter.refund("pi_test", amountCents, options), { chargeId: "pi_test", status }, label);
    assert.deepEqual(
      http.requests.map(({ method, path }) => `${method} ${path}`),
      ["GET /payment_intents/pi_test?expand[]=latest_charge", "GET /refunds?payment_intent=pi_test", "POST /refunds"],
      label,
    );
    const post = http.posts()[0]?.formBody;
    assert.match(post?.["metadata[refund_key_hash]"] ?? "", /^[a-f0-9]{64}$/, label);
    assert.deepEqual(post, {
      ...form, "expand[]": "charge", "metadata[refund_key_hash]": post?.["metadata[refund_key_hash]"],
      "metadata[refund_kind]": amountCents === undefined ? "total" : "partial",
    }, label);
  }
});

test("T-957-02b parciais repetidos somados não passam do recebido", async (t) => {
  const stripe = await fakeStripe(t);
  const adapter = stripe.newAdapter();
  await adapter.refund(refundChargeId, 4_000, { idempotencyKey: "first-partial" });
  await adapter.refund(refundChargeId, 4_000, { idempotencyKey: "second-partial" });
  await assert.rejects(adapter.refund(refundChargeId, 4_000, { idempotencyKey: "above-balance" }), ProviderValidationError);
  assert.equal(stripe.refunded(), 8_000);
  await adapter.refund(refundChargeId, 2_000, { idempotencyKey: "last-partial" });
  await assert.rejects(adapter.refund(refundChargeId, 1, { idempotencyKey: "partial-without-balance" }), ProviderValidationError);
  await assert.rejects(adapter.refund(refundChargeId), ProviderValidationError);
  assert.equal(stripe.refunded(), 10_000);
  assert.equal(stripe.applied(), 3);
  assert.equal(stripe.posts.length, 6);
});

function searchLegacyCharges(page: unknown) {
  return scripted({
    listCheckoutSessions: () => ({ data: [], has_more: false }),
    listChargesByExternalReference: () => page,
  }).adapter.listChargesByExternalReference("opaque-ref");
}

const VALID_LEGACY_INTENT = {
  id: "pi_ok", status: "succeeded", amount: 10_616, currency: "brl", created: 1_800_000_000,
};

test("T-957-03 busca rejeita valor inválido sem zero implícito", async () => {
  const search = searchLegacyCharges;
  const valid = VALID_LEGACY_INTENT;

  for (const amount of [undefined, null, 0, -1, 10.5, Number.MAX_SAFE_INTEGER + 1, "10616"]) {
    const invalid = { ...valid, id: "pi_invalido", amount };
    await assert.rejects(search({ data: [invalid] }), ProviderUnavailableError, `só o inválido: ${String(amount)}`);
    await assert.rejects(search({ data: [valid, invalid] }), ProviderUnavailableError, `página mista: ${String(amount)}`);
  }
  await assert.rejects(search({}), ProviderUnavailableError, "resposta sem lista não prova ausência de cobrança");

  assert.deepEqual(await search({ data: [] }), []);
  assert.deepEqual(await search({ data: [valid], has_more: false }), [
    { chargeId: "pi_ok", status: stripeStatusToOurs("succeeded"), amountCents: 10_616, createdAt: "2027-01-15T08:00:00.000Z" },
  ]);
});

test("T-STRIPE-ID busca antiga exige identidade de PaymentIntent e BRL", async (t) => {
  const valid = VALID_LEGACY_INTENT;
  const cases = [
    ["ID ausente", { ...valid, id: undefined }],
    ["ID de outro recurso", { ...valid, id: "cs_outro" }],
    ["moeda ausente", { ...valid, currency: undefined }],
    ["moeda divergente", { ...valid, currency: "usd" }],
  ] as const;

  for (const [label, invalid] of cases) {
    await t.test(label, async () => {
      await assert.rejects(
        searchLegacyCharges({ data: [valid, invalid], has_more: false }),
        ProviderUnavailableError,
        "página mista",
      );
      await assert.rejects(
        searchLegacyCharges({ data: [invalid], has_more: false }),
        ProviderUnavailableError,
        "só o inválido",
      );
    });
  }

  await t.test("página vazia e PaymentIntent válido em BRL", async () => {
    assert.deepEqual(await searchLegacyCharges({ data: [], has_more: false }), []);
    assert.deepEqual(await searchLegacyCharges({ data: [valid], has_more: false }), [
      { chargeId: "pi_ok", status: "paid", amountCents: 10_616, createdAt: "2027-01-15T08:00:00.000Z" },
    ]);
  });
});

test("T-10 tarifa da porta tem prioridade, preserva zero e ausência", async () => {
  const cases = [
    { provider: "stripe", fee: 37, legacy: 9, expected: 37 },
    { provider: "stripe", fee: 0, legacy: 9, expected: 0 },
    { provider: "stripe", fee: -1 },
    { provider: "stripe" },
    { provider: "asaas", legacy: 9, expected: 9 },
    { provider: "asaas" },
  ];
  for (const { provider, fee, legacy, expected } of cases) {
    const received: (number | undefined)[] = [];
    const outcome = await reconcileWebhookEvent({
      events: {
        find: async () => ({ status: "received", provider, receivedAt: new Date("2027-01-01T00:00:00Z"),
          externalResourceId: "pi_test", externalReference: "patio:test" }),
        markStatus: async () => {},
      },
      resolveImpoundPaymentReference: async () => ({ tenantId: "tenant", intentId: "test" }),
      ports: { [provider]: { getCharge: async () => ({
        status: "paid", paidCents: 100, providerFeeCents: fee,
        raw: { id: "pi_test", externalReference: "patio:test", providerIntentId: "pi_test", providerFeeCents: legacy },
      }) } },
      impoundPayments: { reconcileTrustedImpoundPayment: async (payment: { providerFeeCents?: number }) => {
        assert.equal(Object.hasOwn(payment, "providerFeeCents"), expected !== undefined);
        received.push(payment.providerFeeCents);
        return "applied";
      } },
    } as never, { provider, externalEventId: "event" });
    assert.equal(outcome, "settled");
    assert.deepEqual(received, [expected]);
  }
});

test("A-SERP-01 Checkout local: repetição, consulta, busca, expiração, aviso e estorno", async (t) => {
  const intent = {
    ...PAID_INTENT,
    metadata: { external_reference: "patio:segunda" },
    latest_charge: { id: "ch_test", amount_refunded: 0, disputed: false, balance_transaction: { fee: 31, currency: "brl" } },
  };
  type FakeSession = {
    id: string;
    status: "open" | "expired" | "complete";
    currency: string;
    amount_total: number;
    created: number;
    metadata: { external_reference: string | null; ledger_reference: string | null };
    payment_status: "unpaid" | "paid";
    payment_intent: typeof intent | null;
    url: string;
    intentReference: string | null;
  };
  const sessions = new Map<string, FakeSession>();
  const customers = new Map<string, string>();
  const forms: URLSearchParams[] = [];
  const checkoutKeys: string[] = [];
  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, "http://127.0.0.1");
    let body = "";
    for await (const chunk of request) body += chunk;
    const form = new URLSearchParams(body);
    const key = String(request.headers["idempotency-key"] ?? "");
    const session = [...sessions.values()].find((value) => url.pathname.startsWith(`/checkout/sessions/${value.id}`));
    let result: unknown;
    if (url.pathname === "/customers" && key) {
      if (!customers.has(key)) customers.set(key, `cus_${customers.size + 1}`);
      result = { id: customers.get(key) };
    } else if (url.pathname === "/checkout/sessions" && request.method === "POST" && key) {
      checkoutKeys.push(key);
      forms.push(form);
      if (!sessions.has(key)) {
        const id = `cs_${sessions.size + 1}`;
        sessions.set(key, {
          id, status: "open", amount_total: Number(form.get("line_items[0][price_data][unit_amount]")),
          currency: form.get("line_items[0][price_data][currency]") ?? "", created: 1_800_000_000,
          metadata: {
            external_reference: form.get("metadata[external_reference]"),
            ledger_reference: form.get("metadata[ledger_reference]"),
          },
          intentReference: form.get("payment_intent_data[metadata][external_reference]"),
          payment_status: "unpaid", payment_intent: null, url: `https://checkout.stripe.com/${id}`,
        });
      }
      result = sessions.get(key);
    } else if (url.pathname === "/checkout/sessions" && request.method === "GET") {
      const paymentIntent = url.searchParams.get("payment_intent");
      if (paymentIntent) {
        const data = [...sessions.values()].filter((value) => value.payment_intent?.id === paymentIntent)
          .map((value) => ({ ...value, payment_intent: value.payment_intent?.id }));
        result = { data, has_more: false };
      } else {
        const all = [...sessions.values()];
        const offset = all.findIndex((value) => value.id === url.searchParams.get("starting_after")) + 1;
        result = { data: all.slice(offset, offset + 1), has_more: offset + 1 < all.length };
      }
    } else if (session && url.pathname.endsWith("/expire") && session.status === "open") {
      session.status = "expired";
      result = session;
    } else if (session && request.method === "GET") {
      result = session;
    } else if (url.pathname === "/payment_intents/pi_test") {
      result = intent;
    } else if (url.pathname === "/refunds" && request.method === "GET" && url.searchParams.get("payment_intent") === intent.id) {
      result = { data: [], has_more: false };
    } else if (url.pathname === "/refunds" && form.get("payment_intent") === intent.id) {
      result = {
        payment_intent: intent.id, amount: intent.amount_received, status: "succeeded",
        charge: { id: "ch_test", amount_refunded: intent.amount_received },
      };
    }
    response.statusCode = result ? 200 : 404;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(result ?? {}));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const logs: unknown[] = [];
  const client = new BillingHttpClient({
    provider: "stripe", environment: "sandbox", channelEnabled: true, allowLocalHosts: true, nodeEnv: "test",
    baseUrl: `http://127.0.0.1:${address.port}`, log: (entry) => logs.push(entry),
  });
  const secret = randomUUID();
  const clock = () => new Date(1_800_000_000_000);
  const adapter = new StripePaymentAdapter(client, async () => secret, clock, "https://app.example/volta");
  const newAdapter = new StripePaymentAdapter(client, async () => secret, clock, "https://app.example/volta");
  const profile = { name: "Pagador sintético", document: "documento-sintético", idempotencyKey: "pcl_primeira" };
  const { customerId } = await adapter.ensureCustomer(profile);
  const input = {
    amountCents: PAID_INTENT.amount, method: "pix" as const, customerId, dueDate: "2026-12-31",
    externalReference: "pcl_primeira", reconciliationReference: "patio:primeira",
  };

  const first = await adapter.createCharge(input);
  assert.equal((await newAdapter.ensureCustomer(profile)).customerId, customerId);
  assert.deepEqual(await newAdapter.createCharge(input), first);
  assert.deepEqual(await newAdapter.createCharge({ ...input, recoverFromReference: true }), first);
  assert.equal(customers.size, 1);
  assert.equal(sessions.size, 1);
  assert.equal(first.chargeId, "cs_1");
  assert.equal(first.payUrl, "https://checkout.stripe.com/cs_1");
  assert.deepEqual(checkoutKeys, ["pcl_primeira", "pcl_primeira"]);
  assert.equal(forms[0]?.get("metadata[ledger_reference]"), "pcl_primeira");
  assert.equal(forms[0]?.get("payment_intent_data[metadata][external_reference]"), "patio:primeira");
  assert.equal((await adapter.getCharge(first.chargeId)).status, "pending");
  assert.equal((await adapter.listChargesByExternalReference("pcl_primeira"))[0]?.chargeId, first.chargeId);
  assert.equal((await adapter.cancelCharge(first.chargeId)).status, "cancelled");
  assert.equal((await adapter.cancelCharge(first.chargeId)).status, "cancelled");
  assert.equal((await adapter.listChargesByExternalReference("pcl_primeira"))[0]?.status, "cancelled");
  assert.equal((await adapter.getCharge(first.chargeId)).paidCents, undefined);
  assert.deepEqual(await newAdapter.createCharge({ ...input, recoverFromReference: true }), {
    chargeId: first.chargeId, status: "cancelled",
  });
  assert.deepEqual(checkoutKeys, ["pcl_primeira", "pcl_primeira"]);
  await assert.rejects(adapter.refund(first.chargeId), ProviderValidationError);

  const second = await adapter.createCharge({ ...input, externalReference: "pcl_segunda", reconciliationReference: "patio:segunda" });
  assert.notEqual(second.chargeId, first.chargeId);
  const session = sessions.get("pcl_segunda")!;
  assert.equal(session.intentReference, "patio:segunda");
  const candidates = () => adapter.listChargesByExternalReference("pcl_segunda");
  assert.deepEqual((await candidates()).map(({ chargeId, status }) => ({ chargeId, status })), [{ chargeId: second.chargeId, status: "pending" }]);

  session.status = "complete";
  session.payment_intent = { ...intent, status: "processing", amount_received: 0 };
  assert.equal((await adapter.getCharge(second.chargeId)).status, "pending");
  assert.equal((await adapter.getCharge(second.chargeId)).paidCents, undefined);
  await assert.rejects(adapter.cancelCharge(second.chargeId), ProviderValidationError);
  session.payment_status = "paid";
  session.payment_intent = intent;
  const paid = await adapter.getCharge(second.chargeId);
  assert.equal(paid.paidCents, PAID_INTENT.amount);
  assert.equal(paid.providerFeeCents, 31);
  assert.deepEqual((await candidates()).map(({ chargeId, status }) => ({ chargeId, status })), [{ chargeId: second.chargeId, status: "paid" }]);
  await assert.rejects(adapter.cancelCharge(second.chargeId), ProviderValidationError);

  const signed = (type: string, object: unknown) => {
    const rawBody = JSON.stringify({ id: "evt_test", type, data: { object } });
    const signature = createHmac("sha256", secret).update("1800000000." + rawBody).digest("hex");
    return adapter.verifyWebhook({ rawBody, query: {}, headers: { "stripe-signature": "t=1800000000,v1=" + signature } });
  };
  const captureUpdate = {
    id: "ch_capture", payment_intent: intent.id, metadata: { external_reference: "patio:segunda" },
  };
  // A verificação só prova a assinatura; a troca da intenção pela sessão é do job (b-grv-pagamentos-plataforma-webhook).
  for (const [event, resource] of [
    [await signed("payment_intent.succeeded", intent), intent.id],
    [await signed("checkout.session.async_payment_succeeded", session), second.chargeId],
    [await signed("charge.updated", captureUpdate), intent.id],
  ] as const) {
    assert.equal(event.chargeId, resource);
    assert.equal(event.externalReference, "patio:segunda");
  }
  assert.deepEqual(await adapter.refund(second.chargeId), { chargeId: second.chargeId, status: "refunded" });
  session.amount_total++;
  await assert.rejects(adapter.getCharge(second.chargeId), ProviderValidationError);
  session.amount_total--;
  session.currency = "usd";
  await assert.rejects(adapter.getCharge(second.chargeId), ProviderValidationError);
  assert.equal(JSON.stringify(logs).includes(second.payUrl!), false);
});
