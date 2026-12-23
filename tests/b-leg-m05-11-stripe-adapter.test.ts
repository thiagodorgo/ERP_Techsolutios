import assert from "node:assert/strict";
import test from "node:test";

import type { BillingHttpRequest, BillingHttpResponse } from "../src/modules/subscription-billing/providers/http/billing-http.client.js";
import { ProviderUnavailableError, ProviderValidationError } from "../src/modules/subscription-billing/providers/http/billing-errors.js";
import { SplitCapabilityError } from "../src/modules/subscription-billing/providers/payment/payment-errors.js";
import { StripePaymentAdapter } from "../src/modules/subscription-billing/providers/payment/stripe/stripe.adapter.js";
import { stripeStatusToOurs } from "../src/modules/subscription-billing/providers/payment/stripe/stripe.state-map.js";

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
      refund: () => ({ payment_intent: "pi_test", status: "succeeded" }),
    });
  const withRefunded = (amountRefunded: unknown) => ({ ...PAID_INTENT, latest_charge: { amount_refunded: amountRefunded } });

  const refused: readonly (readonly [string, Record<string, unknown>, number | undefined])[] = [
    ["zero", withRefunded(0), 0],
    ["negativo", withRefunded(0), -1],
    ["fracionário", withRefunded(0), 10.5],
    ["inseguro", withRefunded(0), Number.MAX_SAFE_INTEGER + 1],
    ["NaN", withRefunded(0), Number.NaN],
    ["acima do recebido", withRefunded(0), 10_001],
    ["acima do que resta", withRefunded(6_000), 4_001],
    ["parcial de cobrança já toda reembolsada", withRefunded(10_000), 1],
    ["total de cobrança já toda reembolsada", withRefunded(10_000), undefined],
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
    await assert.rejects(adapter.refund("pi_test", amountCents), ProviderValidationError, label);
    assert.equal(http.posts().length, 0, `${label}: houve POST`);
  }

  const invalidId = attempt(withRefunded(0));
  await assert.rejects(invalidId.adapter.refund("pi_test/../x", 100), ProviderValidationError);
  assert.equal(invalidId.http.requests.length, 0);

  const accepted: readonly (readonly [string, number, number | undefined, Record<string, string>, string])[] = [
    ["parcial", 0, 2_500, { payment_intent: "pi_test", amount: "2500" }, "partially_refunded"],
    ["exatamente o que resta", 6_000, 4_000, { payment_intent: "pi_test", amount: "4000" }, "refunded"],
    ["total do que resta", 6_000, undefined, { payment_intent: "pi_test" }, "refunded"],
  ];
  for (const [label, amountRefunded, amountCents, form, status] of accepted) {
    const { http, adapter } = attempt(withRefunded(amountRefunded));
    assert.deepEqual(await adapter.refund("pi_test", amountCents), { chargeId: "pi_test", status }, label);
    assert.deepEqual(
      http.requests.map(({ method, path }) => `${method} ${path}`),
      ["GET /payment_intents/pi_test?expand[]=latest_charge", "POST /refunds"],
      label,
    );
    assert.deepEqual(http.posts()[0]?.formBody, form, label);
  }
});

test("T-957-02b parciais repetidos somados não passam do recebido", async () => {
  let refunded = 0;
  const { http, adapter } = scripted({
    "refund.getCharge": () => ({ ...PAID_INTENT, latest_charge: { amount_refunded: refunded } }),
    refund: ({ formBody }) => {
      refunded += Number(formBody?.amount);
      return { payment_intent: "pi_test", status: "succeeded" };
    },
  });

  await adapter.refund("pi_test", 4_000);
  await adapter.refund("pi_test", 4_000);
  await assert.rejects(adapter.refund("pi_test", 4_000), ProviderValidationError);
  assert.equal(refunded, 8_000);
  await adapter.refund("pi_test", 2_000);
  await assert.rejects(adapter.refund("pi_test", 1), ProviderValidationError);
  assert.equal(refunded, 10_000);
  assert.equal(http.posts().length, 3);
});

test("T-957-03 busca rejeita valor inválido sem zero implícito", async () => {
  const search = (page: unknown) =>
    scripted({ listChargesByExternalReference: () => page }).adapter.listChargesByExternalReference("opaque-ref");
  const valid = { id: "pi_ok", status: "succeeded", amount: 10_616, created: 1_800_000_000 };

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
