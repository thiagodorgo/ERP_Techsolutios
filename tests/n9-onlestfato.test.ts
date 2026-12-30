import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { createImpoundSettlementAdapter } from "../src/modules/impound-payments/impound-payment.provider-event.js";
import type { TrustedImpoundPayment } from "../src/modules/impound-payments/impound-payment.types.js";
import type { BillingHttpClient, BillingHttpRequest } from "../src/modules/subscription-billing/providers/http/billing-http.client.js";
import { StripePaymentAdapter } from "../src/modules/subscription-billing/providers/payment/stripe/stripe.adapter.js";
import {
  applyReconsultedChargeState, reconcileWebhookEvent, type ReconcileDeps,
} from "../src/modules/subscription-billing/webhooks/reconcile.service.js";
import { InMemoryStatementRefRepository } from "../src/modules/subscription-billing/webhooks/statement-refs.repository.js";
import { InMemoryWebhookEventRepository } from "../src/modules/subscription-billing/webhooks/webhook-events.repository.js";

const reference = "patio:yard_intent";
const paidAt = new Date("2027-01-20T15:00:00Z");
const january = new Date("2027-01-31T15:00:00Z");
const february = new Date("2027-02-02T15:00:00Z");
const march = new Date("2027-03-01T15:00:00Z");
const epoch = (at: Date) => at.getTime() / 1000;
const binding = { currency: "brl", payment_intent: "pi_yard" };

function fixture() {
  const charge = {
    ...binding, id: "ch_first", paid: true, captured: true, amount_captured: 1000,
    amount_refunded: 250 as number | undefined, disputed: false,
    balance_transaction: { id: "txn_capture", source: "ch_first", currency: "brl", amount: 1000, created: epoch(paidAt) },
    payment_method_details: { type: "card" },
  };
  const latest = {
    ...charge, id: "ch_latest", amount_captured: 1400, amount_refunded: 0, disputed: false, balance_transaction: null,
  };
  const intent = {
    id: "pi_yard", currency: "brl", status: "succeeded", amount: 1400, amount_received: 1400,
    metadata: { external_reference: reference }, latest_charge: latest as typeof latest | typeof charge,
  };
  const dispute = {
    ...binding, id: "dp_card", charge: charge.id, amount: 700, status: "needs_response", created: epoch(february),
    balance_transactions: [
      { id: "txn_debit", source: "dp_card", currency: "brl", amount: -700, created: epoch(february) },
    ],
  };
  function refund(id: string, amount: number, at: Date) {
    return {
      ...binding, charge: charge.id, id, amount, status: "succeeded",
      created: epoch(paidAt),
      balance_transaction: { id: "txn_" + id, source: id, currency: "brl", amount: -amount, created: epoch(at) },
    };
  }
  const jan = refund("re_jan", 100, january);
  const feb = refund("re_fev", 150, february);
  const pending = { ...refund("re_pending", 50, march), status: "pending", balance_transaction: null };
  const pages = new Map<string, { data: unknown[]; has_more: boolean }>([
    ["", { data: [feb, pending], has_more: true }],
    [pending.id, { data: [jan], has_more: false }],
  ]);
  const eventsAtStripe = new Map<string, object>();
  const checkout = { data: [] as object[], has_more: false };
  const requests: BillingHttpRequest[] = [];
  const http = {
    async request(request: BillingHttpRequest) {
      requests.push(request);
      const url = new URL(request.path, "https://example.invalid");
      const path = url.pathname;
      const payload = path === "/payment_intents/pi_yard" ? intent
        : path === "/charges/ch_first" ? charge
        : path === "/charges/ch_latest" ? latest
        : path === "/charges" ? { data: [latest, charge], has_more: false }
        : path === "/disputes/dp_card" ? dispute
        : path === "/disputes" ? { data: [dispute], has_more: false }
        : path === "/refunds" ? pages.get(url.searchParams.get("starting_after") ?? "")
        : path === "/checkout/sessions" ? checkout
        : path.startsWith("/events/") ? eventsAtStripe.get(path.split("/").at(-1)!)
        : undefined;
      if (path === "/refunds") assert.equal(url.searchParams.get("charge"), charge.id);
      return { status: payload === undefined ? 404 : 200, headers: {},
        async json<T>() { return payload as T; }, async text() { return ""; } };
    },
  } satisfies Pick<BillingHttpClient, "request">;
  const adapter = new StripePaymentAdapter(http as BillingHttpClient, async () => "test-secret", () => march);
  const events = new InMemoryWebhookEventRepository();
  const writes = { adjustments: [] as TrustedImpoundPayment[], ordinary: [] as TrustedImpoundPayment[] };
  const resolveReference = async (ref: string) => ref === reference ? { tenantId: "tenant", intentId: "yard_intent" } : null;
  const deps: ReconcileDeps = {
    events, refs: new InMemoryStatementRefRepository(), ports: { stripe: adapter }, settlement: {} as ReconcileDeps["settlement"],
    resolveImpoundPaymentReference: resolveReference,
    impoundPayments: createImpoundSettlementAdapter({
      resolveReference,
      apply: async input => { writes.ordinary.push(input); return "applied"; },
      applyAdjustment: async input => { writes.adjustments.push(input); return "pending_reconciliation"; },
    }),
  };

  function makeEvent(id: string, type: string, object: object, account?: string) {
    const event = { id, type, created: epoch(february), ...(account ? { account } : {}), data: { object } };
    eventsAtStripe.set(id, event);
    return event;
  }

  async function verify(event: object, timestamp = epoch(march)) {
    const rawBody = JSON.stringify(event);
    const signature = createHmac("sha256", "test-secret").update(timestamp + "." + rawBody).digest("hex");
    return adapter.verifyWebhook({ rawBody, query: {}, headers: { "stripe-signature": "t=" + timestamp + ",v1=" + signature } });
  }

  async function insert(id: string, type: string, object: object, at = february) {
    const verified = await verify(makeEvent(id, type, object));
    assert.deepEqual(verified, { ok: true, eventId: id, chargeId: intent.id, kind: type });
    await persist(id, at);
  }

  async function persist(id: string, at = february) {
    await events.insertIfAbsent({
      provider: "stripe", externalEventId: id, bodyDigest: "digest", signatureOk: true,
      externalResourceId: intent.id, externalReference: reference,
    }, at);
  }

  const run = (id: string, overrides: Partial<ReconcileDeps> = {}) =>
    reconcileWebhookEvent({ ...deps, ...overrides }, { provider: "stripe", externalEventId: id });

  return { charge, latest, intent, dispute, checkout, pages, jan, feb, eventsAtStripe, requests,
    adapter, events, writes, makeEvent, verify, insert, persist, run };
}

test("o vínculo vem do Stripe, aceita cobrança direta e exige sessão única quando existe", async () => {
  const f = fixture();
  const object = { id: f.charge.id, payment_intent: f.intent.id, metadata: { external_reference: "patio:body" } };
  const event = f.makeEvent("evt_refund", "charge.refunded", object);
  assert.equal((await f.verify(event, epoch(march) - 301)).ok, false);
  assert.deepEqual(await f.verify(event), { ok: true, eventId: event.id, chargeId: f.intent.id, kind: event.type });
  assert.equal(f.requests.length, 0);
  const bound = { kind: "bound", resourceId: f.intent.id, externalReference: reference };
  assert.deepEqual(await f.adapter.resolvePatioNotice(event.id), bound);
  f.checkout.data.push({
    id: "cs_yard", payment_intent: f.intent.id, currency: "brl", amount_total: f.intent.amount,
    metadata: { external_reference: reference },
  });
  delete (f.intent.metadata as { external_reference?: string }).external_reference;
  assert.deepEqual(await f.adapter.resolvePatioNotice(event.id), bound);
  f.checkout.data.push({ ...f.checkout.data[0], id: "cs_duplicate" });
  assert.deepEqual(await f.adapter.resolvePatioNotice(event.id), { kind: "pending" });
  const connect = f.makeEvent("evt_connect", event.type, object, "acct_other");
  assert.equal((await f.verify(connect)).ok, false);
  assert.ok(f.requests.every(({ headers }) => !headers?.["Stripe-Account"]));
});

test("CA-3/T-3: primeiro aviso traz dois refunds em competências diferentes e replay em março mantém os fatos", async () => {
  const f = fixture();
  const event = f.makeEvent("evt_refund", "charge.refunded", {
    id: f.charge.id, payment_intent: f.intent.id, amount_refunded: 100,
  });
  await f.persist(event.id);
  const lookup = await f.adapter.getCharge(f.intent.id, { externalReference: reference, externalEventId: event.id });
  assert.equal(lookup.status, "partially_refunded");
  assert.equal(await f.run(event.id), "pending_reconciliation");
  assert.equal((await f.events.find("stripe", event.id))?.status, "received");
  const replay = f.makeEvent("evt_refund_replay", event.type, event.data.object);
  await f.persist(replay.id, march);
  assert.equal(await f.run(replay.id), "pending_reconciliation");
  assert.deepEqual(f.writes.adjustments.map(fact => fact.receivedAt), [february, march]);
  for (const fact of f.writes.adjustments) {
    assert.equal(fact.stripeCharge?.chargeId, f.charge.id);
    assert.equal(fact.paidCents, 1000);
    assert.equal(fact.refundedCents, 250);
    assert.deepEqual(fact.refunds, [
      { refundId: "re_jan", movementId: "txn_re_jan", amountCents: 100, refundedAt: january.toISOString() },
      { refundId: "re_fev", movementId: "txn_re_fev", amountCents: 150, refundedAt: february.toISOString() },
    ]);
  }
  assert.equal(f.writes.ordinary.length, 0);
  // Uma releitura a mais por recibo: a do vínculo, que não se repete depois de gravada.
  assert.equal(f.requests.filter(r => r.path.startsWith("/events/")).length, 5);
  assert.equal(f.requests.filter(r => r.path.includes("starting_after=re_pending")).length, 3);
});

test("devolução incompleta ou incoerente fica received e pode ser retomada", async () => {
  const f = fixture();
  const id = "evt_refund";
  f.makeEvent(id, "charge.refunded", f.charge);
  await f.persist(id);
  const second = f.pages.get("re_pending")!;
  f.pages.delete("re_pending");
  assert.equal(await f.run(id), "pending_reconciliation");
  f.pages.set("re_pending", second);
  const stamp = f.jan.balance_transaction.created;
  f.jan.balance_transaction.created = 0;
  assert.equal(await f.run(id), "pending_reconciliation");
  f.jan.balance_transaction.created = stamp;
  const movementId = f.jan.balance_transaction.id;
  f.jan.balance_transaction.id = f.feb.balance_transaction.id;
  assert.equal(await f.run(id), "pending_reconciliation");
  f.jan.balance_transaction.id = movementId;
  second.data.push({ ...f.feb, amount: 151, balance_transaction: { ...f.feb.balance_transaction, amount: -151 } });
  assert.equal(await f.run(id), "pending_reconciliation");
  second.data.pop();
  f.charge.amount_refunded = 249;
  assert.equal(await f.run(id), "pending_reconciliation");
  f.charge.amount_refunded = undefined;
  assert.equal(await f.run(id), "pending_reconciliation");
  assert.equal((await f.events.find("stripe", id))?.status, "received");
  assert.equal(f.writes.adjustments.length, 0);
  assert.equal(f.writes.ordinary.length, 0);
  f.charge.amount_refunded = 250;
  second.data.push(f.feb);
  Object.assign(f.charge, { balance_transaction: null });
  assert.equal(await f.run(id), "pending_reconciliation");
  assert.equal(f.writes.adjustments.length, 1);
  assert.equal(f.writes.adjustments[0]?.providerPaidAt, undefined);
  assert.equal(f.writes.adjustments[0]?.refunds?.length, 2);
});

test("ordem invertida: devolução total ou parcial antecede pagamento e nunca chama baixa ordinária", async () => {
  for (const refunded of [250, 1000]) {
    const f = fixture();
    f.charge.amount_refunded = refunded;
    if (refunded === 1000) {
      f.feb.amount = 900;
      f.feb.balance_transaction.amount = -900;
    }
    await f.insert("evt_refund", "charge.refunded", f.charge);
    const lookup = await f.adapter.getCharge("pi_yard", { externalReference: reference, externalEventId: "evt_refund" });
    assert.equal(lookup.status, refunded === 1000 ? "refunded" : "partially_refunded");
    await f.persist("evt_payment");
    f.makeEvent("evt_payment", "payment_intent.succeeded", { ...f.intent, latest_charge: f.charge.id });
    assert.equal(await f.run("evt_refund"), "pending_reconciliation");
    assert.equal(await f.run("evt_payment"), "pending_reconciliation");
    assert.deepEqual(f.writes.adjustments.map(fact => [fact.paidCents, fact.refundedCents]), [[1000, refunded], [1000, refunded]]);
    assert.equal(f.writes.ordinary.length, 0);
    assert.deepEqual((await f.events.listByProvider("stripe")).map(event => event.status), ["received", "received"]);
  }
});

test("ordem invertida: disputa aberta ou perdida confirma a primeira cobrança, com débito independente do dp_", async () => {
  for (const outcome of ["needs_response", "lost"]) {
    const f = fixture();
    f.charge.disputed = true;
    f.charge.amount_refunded = 0;
    f.dispute.status = outcome;
    f.pages.set("", { data: [], has_more: false });
    const kind = outcome === "lost" ? "charge.dispute.closed" : "charge.dispute.created";
    await f.insert("evt_dispute", kind, f.dispute);
    const lookup = await f.adapter.getCharge("pi_yard", { externalReference: reference, externalEventId: "evt_dispute" });
    assert.equal(lookup.status, outcome === "lost" ? "charged_back" : "chargeback_disputed");
    await f.persist("evt_payment");
    f.makeEvent("evt_payment", "payment_intent.succeeded", { ...f.intent, latest_charge: f.charge.id });
    assert.equal(await f.run("evt_dispute"), "pending_reconciliation");
    assert.equal(await f.run("evt_payment"), "pending_reconciliation");
    assert.equal(f.writes.adjustments.length, 2);
    for (const fact of f.writes.adjustments) {
      assert.equal(fact.stripeCharge?.chargeId, f.charge.id);
      assert.equal(fact.paidCents, 1000);
      assert.equal(fact.disputed, true);
      assert.equal(fact.disputeResult, outcome === "lost" ? "lost" : undefined);
      assert.equal(fact.disputeId, "dp_card");
      assert.equal(fact.disputedCents, 700);
      assert.equal(fact.disputedAt, february.toISOString());
      assert.deepEqual(fact.disputeMovements, [
        { movementId: "txn_debit", kind: "debit", amountCents: 700, occurredAt: february.toISOString() },
      ]);
    }
    assert.equal(f.writes.ordinary.length, 0);
  }
});

test("disputa ganha exige crédito comprovado e depende da cobrança, evento e conta confirmados", async () => {
  const f = fixture();
  f.charge.disputed = true;
  f.charge.amount_refunded = 0;
  f.dispute.status = "won";
  f.pages.set("", { data: [], has_more: false });
  const id = "evt_won";
  const historical = { ...f.dispute, status: "needs_response" };
  const event = f.makeEvent(id, "charge.dispute.created", historical);
  await f.persist(id);
  assert.equal(await f.run(id), "pending_reconciliation");
  f.dispute.balance_transactions.push({
    id: "txn_credit", source: "dp_card", currency: "brl", amount: 700, created: epoch(march),
  });
  f.eventsAtStripe.set(id, { ...event, account: "acct_other" });
  assert.equal(await f.run(id), "pending_reconciliation");
  f.eventsAtStripe.delete(id);
  assert.equal(await f.run(id), "pending_reconciliation");
  f.eventsAtStripe.set(id, event);
  f.dispute.charge = f.latest.id;
  assert.equal(await f.run(id), "pending_reconciliation");
  assert.equal(f.writes.adjustments.length, 0);
  f.dispute.charge = f.charge.id;
  assert.equal(await f.run(id), "pending_reconciliation");
  assert.equal(f.writes.adjustments[0]?.disputeResult, "won");
  assert.deepEqual(f.writes.adjustments[0]?.disputeMovements?.map(m => [m.movementId, m.kind, m.occurredAt]), [
    ["txn_debit", "debit", february.toISOString()], ["txn_credit", "credit", march.toISOString()],
  ]);
});

for (const order of [["refund", "lost"], ["lost", "refund"]] as const) {
  test(`excesso de 50 centavos fica recebido na ordem ${order.join("/")} e no reenvio`, async () => {
    const f = fixture();
    f.charge.disputed = true;
    f.dispute.status = "lost";
    f.dispute.amount = 800;
    f.dispute.balance_transactions[0]!.amount = -800;
    const notices = {
      refund: ["evt_refund", "charge.refunded", f.charge],
      lost: ["evt_lost", "charge.dispute.closed", f.dispute],
    } as const;
    for (const key of order) {
      const [id, kind, object] = notices[key];
      await f.insert(id, kind, object);
      assert.equal(await f.run(id), "pending_reconciliation");
      await f.insert(id, kind, object, march);
      assert.equal(await f.run(id), "pending_reconciliation");
      assert.equal((await f.events.find("stripe", id))?.status, "received");
    }
    assert.deepEqual(f.writes.adjustments.map(fact => ({
      paid: fact.paidCents, refunded: fact.refundedCents, disputed: fact.disputedCents,
      balance: fact.paidCents! - fact.refundedCents! - fact.disputedCents!,
    })), []);
    assert.deepEqual(f.writes.ordinary, []);
  });
}

test("devoluções e disputa perdida podem consumir exatamente o capturado", async () => {
  const f = fixture();
  f.charge.disputed = true;
  f.dispute.status = "lost";
  f.dispute.amount = 750;
  f.dispute.balance_transactions[0]!.amount = -750;
  await f.insert("evt_lost", "charge.dispute.closed", f.dispute);
  await f.run("evt_lost");
  assert.equal(f.writes.adjustments.length, 1);
  const [fact] = f.writes.adjustments;
  assert.deepEqual([fact!.paidCents, fact!.refundedCents, fact!.disputedCents], [1000, 250, 750]);
  assert.equal(fact!.disputeMovements?.[0]?.amountCents, 750);
});

for (const amount of [750, 800]) {
  test(`disputa ganha após devoluções: débito de ${amount} deve caber antes do crédito`, async () => {
    const f = fixture();
    f.charge.disputed = true;
    f.dispute.status = "won";
    f.dispute.amount = amount;
    const debit = f.dispute.balance_transactions[0]!;
    debit.amount = -amount;
    debit.created = epoch(march);
    f.dispute.balance_transactions.unshift({
      id: "txn_credit", source: "dp_card", currency: "brl", amount, created: epoch(march) + 1,
    });
    await f.insert("evt_won", "charge.dispute.closed", f.dispute);
    assert.equal(await f.run("evt_won"), "pending_reconciliation");
    assert.equal((await f.events.find("stripe", "evt_won"))?.status, "received");
    assert.equal(f.writes.adjustments.length, amount === 750 ? 1 : 0);
    if (amount === 750) {
      const [fact] = f.writes.adjustments;
      assert.equal(fact!.refundedCents, 250);
      assert.deepEqual(fact!.disputeMovements?.map(movement => [movement.kind, movement.amountCents]), [
        ["debit", 750], ["credit", 750],
      ]);
    }
  });
}

test("crédito de disputa ganha libera saldo para devolução posterior", async () => {
  const f = fixture();
  f.charge.disputed = true;
  f.dispute.status = "won";
  f.dispute.amount = 950;
  const debit = f.dispute.balance_transactions[0]!;
  debit.amount = -950;
  debit.created = epoch(paidAt) + 1;
  f.dispute.balance_transactions.push({
    id: "txn_credit", source: "dp_card", currency: "brl", amount: 950, created: epoch(paidAt) + 2,
  });
  await f.insert("evt_won", "charge.dispute.closed", f.dispute);
  await f.run("evt_won");
  assert.equal(f.writes.adjustments.length, 1);
  assert.equal(f.writes.adjustments[0]?.refundedCents, 250);
  assert.equal(f.writes.adjustments[0]?.disputedCents, 950);
});

test("valor devolvido ausente em aviso de pagamento nunca vira zero", async () => {
  const f = fixture();
  f.charge.amount_refunded = undefined;
  f.pages.set("", { data: [], has_more: false });
  f.intent.latest_charge = f.charge;
  f.intent.amount_received = f.charge.amount_captured;
  f.makeEvent("evt_payment", "payment_intent.succeeded", { ...f.intent, latest_charge: f.charge.id });
  await f.persist("evt_payment");
  assert.equal(await f.run("evt_payment"), "pending_reconciliation");
  assert.equal((await f.events.find("stripe", "evt_payment"))?.status, "received");
  assert.deepEqual(f.writes, { adjustments: [], ordinary: [] });
});

test("sem consumidor de estorno instalado, o aviso continua received sem baixa", async () => {
  const f = fixture();
  f.makeEvent("evt_refund", "charge.refunded", f.charge);
  await f.persist("evt_refund");
  const ordinary = createImpoundSettlementAdapter({
    resolveReference: async () => ({ tenantId: "tenant", intentId: "yard_intent" }),
    apply: async input => { f.writes.ordinary.push(input); return "applied"; },
  });
  assert.equal(await f.run("evt_refund", { impoundPayments: ordinary }), "pending_reconciliation");
  assert.equal((await f.events.find("stripe", "evt_refund"))?.status, "received");
  assert.equal(f.writes.ordinary.length, 0);
});

test("a assinatura mantém o contrato exato de consulta e baixa de uma cobrança só paga", async () => {
  const f = fixture();
  f.intent.metadata.external_reference = "statement";
  const payments: unknown[] = [];
  assert.deepEqual(await f.adapter.getCharge("pi_yard"), {
    status: "paid", paidCents: 1400, raw: { id: "pi_yard", status: "succeeded" },
  });
  const lookup = await f.adapter.getCharge("pi_yard");
  const port = Object.create(f.adapter) as StripePaymentAdapter;
  port.getCharge = async (...args) => {
    assert.deepEqual(args, ["pi_yard"]);
    return { ...lookup, raw: { ...lookup.raw, externalReference: "statement" } };
  };
  const result = await applyReconsultedChargeState({
    ports: { stripe: port }, now: () => march,
    settlement: {
      async settle(input: Parameters<ReconcileDeps["settlement"]["settle"]>[0]) { payments.push(input); },
    } as unknown as ReconcileDeps["settlement"],
  }, { provider: "stripe", tenantId: "tenant", statementId: "statement", chargeId: "pi_yard" });
  assert.deepEqual(result, { outcome: "settled" });
  assert.deepEqual(payments, [{
    tenantId: "tenant", statementId: "statement", source: "stripe", externalChargeId: "pi_yard",
    paidCents: 1400, method: null, now: march,
  }]);
});


const crossedOrders = [
  ["jan", "feb", "refund"], ["jan", "refund", "feb"],
  ["feb", "jan", "refund"], ["feb", "refund", "jan"],
  ["refund", "jan", "feb"], ["refund", "feb", "jan"],
] as const;

for (const order of crossedOrders) {
  test("união Stripe: captura, incremento e devolução na ordem " + order.join("/"), async () => {
    const f = fixture();
    const arrival = new Date("2027-04-01T15:00:00Z");
    Object.assign(f.charge, { amount_captured: 1150, amount_refunded: 150 });
    Object.assign(f.charge.balance_transaction, { amount: 1150, created: epoch(february), fee: 38 });
    Object.assign(f.intent, { amount: 1150, amount_received: 1150, latest_charge: f.charge });
    f.pages.set("", { data: [{
      ...f.feb, id: "re_mar", balance_transaction: {
        ...f.feb.balance_transaction, id: "txn_re_mar", source: "re_mar", created: epoch(march),
      },
    }], has_more: false });

    const jan = f.makeEvent("evt_jan", "payment_intent.succeeded", {
      ...f.intent, amount_received: 1100, latest_charge: f.charge.id,
    });
    f.eventsAtStripe.set(jan.id, { ...jan, created: epoch(january) });
    const feb = f.makeEvent("evt_feb", "charge.updated", { ...f.charge, amount_refunded: 0 });
    f.eventsAtStripe.set(feb.id, { ...feb, data: {
      ...feb.data, previous_attributes: { amount_captured: 1100 },
    } });
    const refund = f.makeEvent("evt_mar", "charge.refunded", f.charge);
    f.eventsAtStripe.set(refund.id, { ...refund, created: epoch(march) });
    const notices = {
      jan: { id: jan.id, at: january, captured: 1100, previous: undefined },
      feb: { id: feb.id, at: february, captured: 1150, previous: 1100 },
      refund: { id: refund.id, at: february, captured: undefined, previous: undefined },
    };

    // O Stripe já tem a devolução quando os três avisos atrasados chegam.
    for (const [index, key] of order.entries()) {
      const notice = notices[key];
      await f.persist(notice.id, arrival);
      assert.equal(await f.run(notice.id), "pending_reconciliation");
      assert.equal((await f.events.find("stripe", notice.id))?.status, "received");
      assert.equal(f.writes.ordinary.length, 0);
      assert.equal(f.writes.adjustments.length, index + 1);
      const fact = f.writes.adjustments[index]!;
      assert.equal(fact.paidCents, 1150);
      assert.equal(fact.refundedCents, 150);
      assert.deepEqual(fact.refunds, [
        { refundId: "re_mar", movementId: "txn_re_mar", amountCents: 150, refundedAt: march.toISOString() },
      ]);
      assert.deepEqual(fact.receivedAt, arrival);
      assert.deepEqual(fact.providerPaidAt, notice.at);
      assert.equal(fact.stripeCharge?.capturedOnEventCents, notice.captured);
      assert.equal(fact.stripeCharge?.previousCapturedCents, notice.previous);
      assert.equal(fact.providerFeeCents, key === "refund" ? 38 : undefined);
      assert.equal(fact.stripeCharge?.feeMovementId, key === "refund" ? "txn_capture" : undefined);
    }

    // Sem a prova do evento, não há como associar o recibo à cobrança do ajuste.
    f.eventsAtStripe.delete(jan.id);
    assert.equal(await f.run(jan.id), "pending_reconciliation");
    assert.equal((await f.events.find("stripe", jan.id))?.status, "received");
    assert.equal(f.writes.adjustments.length, 3);
    assert.equal(f.writes.ordinary.length, 0);
  });
}
