import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { createMemorySettlementUnitRunner } from "../src/modules/charging/charge.repository.js";
import { getMemoryChargeRepositoryForTests } from "../src/modules/charging/charge.service.js";
import type { SettlementUnitRunner } from "../src/modules/charging/charge.types.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { getMemoryFinancialEntryRepositoryForTests } from "../src/modules/financial-entries/financial-entry.service.js";
import { createMemoryFinancialPeriodCloseStore } from "../src/modules/financial-period-closes/financial-period-close.repository.js";
import { FinancialPeriodCloseService } from "../src/modules/financial-period-closes/financial-period-close.service.js";
import { getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundPaymentLedgerSnapshot } from "../src/modules/impound-payments/impound-payment-ledger.service.js";
import type { OnlinePaymentInput } from "../src/modules/impound-payments/impound-payment.online-apply.js";
import { createImpoundSettlementAdapter } from "../src/modules/impound-payments/impound-payment.provider-event.js";
import { InMemoryImpoundPaymentRepository } from "../src/modules/impound-payments/impound-payment.repository.js";
import { composePatioSettlement, type ConfirmedStripePatioSettlement } from "../src/modules/subscription-billing/outbox/channel.runtime.js";
import type { BillingHttpClient, BillingHttpRequest } from "../src/modules/subscription-billing/providers/http/billing-http.client.js";
import { StripePaymentAdapter } from "../src/modules/subscription-billing/providers/payment/stripe/stripe.adapter.js";
import { InMemoryStatementRepository } from "../src/modules/subscription-billing/statements/statement.repository.js";
import { StatementService } from "../src/modules/subscription-billing/statements/statement.service.js";
import { StatementSettlementService } from "../src/modules/subscription-billing/statements/statement-settlement.service.js";
import { reconcileWebhookEvent } from "../src/modules/subscription-billing/webhooks/reconcile.service.js";
import { InMemoryStatementRefRepository } from "../src/modules/subscription-billing/webhooks/statement-refs.repository.js";
import { InMemoryWebhookEventRepository } from "../src/modules/subscription-billing/webhooks/webhook-events.repository.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";

const created = new Date("2027-01-12T15:00:00Z");
const captured = new Date("2027-02-13T15:00:00Z");
const received = new Date("2027-03-14T15:00:00Z");
const queued = new Date("2027-04-15T15:00:00Z");
const reference = "patio:4efec62a-710c-43f2-bcd7-e97d2beac91d";
const epoch = (at: Date) => at.getTime() / 1000;

function stripeFixture(reference: string, captureAt = captured, ids = { intent: "pi_yard", charge: "ch_yard" }) {
  const state = {
    amount: 1100, fee: undefined as number | undefined, proof: true, unavailable: false,
    captureAt, eventCapturedAmount: undefined as number | null | undefined, eventId: undefined as string | undefined,
    eventType: undefined as string | undefined, eventChargeId: undefined as string | undefined,
    refunded: 0, disputed: false, currentStatus: "succeeded", previousCaptured: undefined as number | undefined,
    intentId: ids.intent, chargeIntentId: ids.intent, chargeId: ids.charge,
    capturedAmount: undefined as number | undefined, reference, method: "pix", ledgerReference: "pcl_demo",
  };
  const requests: BillingHttpRequest[] = [];
  const http = {
    async request(request: BillingHttpRequest) {
      requests.push(request);
      const status = state.unavailable ? 503 : request.op === "getCaptureEvent" && !state.proof ? 404 : 200;
      const charge = {
        id: state.chargeId, payment_intent: state.chargeIntentId, currency: "brl", captured: true, paid: true,
        amount_captured: state.capturedAmount ?? state.amount, amount_refunded: state.refunded, disputed: state.disputed,
        created: epoch(created), payment_method_details: { type: state.method },
        balance_transaction: state.fee === undefined ? null : { id: "txn_yard", source: state.chargeId, currency: "brl", fee: state.fee },
      };
      const intent = { id: state.intentId, status: state.currentStatus, currency: "brl", amount_received: state.amount,
        amount: 1100, created: epoch(created), metadata: { external_reference: state.reference }, latest_charge: charge };
      const eventAmount = state.eventCapturedAmount === undefined ? state.amount : state.eventCapturedAmount ?? undefined;
      const eventChargeId = state.eventChargeId ?? charge.id;
      const payload = request.op === "getSession"
        ? { id: "cs_yard", currency: "brl", amount_total: 1100, metadata: {
            external_reference: state.reference, ledger_reference: state.ledgerReference,
          }, payment_intent: intent.id }
        : request.op === "resolveSession" ? { data: [], has_more: false }
        : request.op === "getCaptureEvent"
        ? { id: state.eventId ?? request.path.split("/").at(-1),
            type: state.eventType ?? (state.previousCaptured === undefined ? "payment_intent.succeeded" : "charge.updated"),
            created: epoch(state.captureAt),
            data: state.previousCaptured === undefined ? { object: { ...intent, status: "succeeded", amount_received: eventAmount, latest_charge: eventChargeId } }
              : { object: { ...charge, id: eventChargeId, amount_captured: eventAmount }, previous_attributes: { amount_captured: state.previousCaptured } } }
        : intent;
      return { status, headers: {}, async json<T>() { return payload as T; }, async text() { return ""; } };
    },
  } satisfies Pick<BillingHttpClient, "request">;
  return { state, requests, adapter: new StripePaymentAdapter(http as BillingHttpClient, async () => "test-secret") };
}

test("Stripe confirma pi_, ch_ e instante explícito da entrada, sem inferir a criação", async () => {
  const stripe = stripeFixture(reference);
  const context = { externalReference: reference, externalEventId: "evt_proof" };
  const proof = await stripe.adapter.getCharge("pi_yard", context);
  assert.equal(proof.raw.providerIntentId, "pi_yard");
  assert.equal(proof.raw.providerChargeId, "ch_yard");
  assert.equal(proof.paidAt, captured.toISOString());
  stripe.state.proof = false;
  assert.equal((await stripe.adapter.getCharge("pi_yard", context)).paidAt, undefined);
});

test("Stripe mantém bruto positivo pendente sem correspondência da cobrança, referência ou valor", async () => {
  const stripe = stripeFixture(reference);
  const context = { externalReference: reference, externalEventId: "evt_proof" };
  for (const mismatch of [
    { intentId: "pi_other" }, { chargeIntentId: "pi_other" }, { reference: "patio:other" },
    { capturedAmount: 1099 }, { chargeId: "" },
  ]) {
    const original = { ...stripe.state };
    Object.assign(stripe.state, mismatch);
    assert.equal((await stripe.adapter.getCharge("pi_yard", context)).paidCents, undefined, JSON.stringify(mismatch));
    Object.assign(stripe.state, original);
  }
});

test("Checkout reconfirma a sessão e consulta o PaymentIntent separadamente", async () => {
  const stripe = stripeFixture(reference);
  const context = { externalReference: reference, externalEventId: "evt_proof" };
  const confirmed = await stripe.adapter.getCharge("cs_yard", context);
  assert.equal(confirmed.raw.id, "cs_yard");
  assert.equal(confirmed.raw.providerIntentId, "pi_yard");
  assert.equal(confirmed.raw.providerChargeId, "ch_yard");
  assert.equal(confirmed.raw.ledgerReference, "pcl_demo");
  assert.deepEqual(stripe.requests.map(request => request.op), ["getSession", "getCharge", "getCaptureEvent"]);
});

async function world(paidAt = created, dueCents = 1000, tenantId = randomUUID()) {
  const impound = getMemoryImpoundRepositoryForTests();
  const actor = { userId: randomUUID(), tenantId, roles: ["tenant_admin" as const], permissions: [] };
  const process = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietaria", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintetico", vehicleColor: "Prata",
    tenantId, actorId: actor.userId, serviceOrderId: randomUUID(), profileId: randomUUID(), completedAt: paidAt,
    originAuthority: "Autoridade", unidentifiedReason: "Aguardando vistoria",
  });
  impound.seedProcessForTests({ ...process, status: "ACTIVE_CUSTODY" });
  const accounts = getMemoryFinancialAccountRepositoryForTests();
  for (const label of ["Conta A", "Conta B"]) {
    await accounts.create({ tenantId, name: label + " " + process.id, kind: "bank", currency: "BRL", openingBalance: 0, status: "active" });
  }
  const { items: [other, account] } = await accounts.list({ tenantId, search: process.id, limit: 2, offset: 0, includeInactive: false });
  assert.ok(other && account);
  const yards = getMemoryYardRepositoryForTests();
  const yard = await yards.createYard({
    tenantId, name: "Pátio " + process.id, address: "Rua", branchId: randomUUID(), timezone: "America/Sao_Paulo",
  });
  await yards.updateYard({ tenantId, yardId: yard.id, financialAccountId: account.id });
  const area = await yards.createArea({ tenantId, yardId: yard.id, kind: "BLOCK", name: "Quadra" });
  const spot = await yards.createSpot({ tenantId, areaId: area.id, code: "V1" });
  await impound.assignSpotAtomic({ tenantId, processId: process.id, spotId: spot.id, occurredAt: paidAt });
  const yardId = yard.id;
  const charges = getMemoryChargeRepositoryForTests();
  const addCharge = (cents: number) => charges.createManualCharge({
    tenantId, actorId: actor.userId, processId: process.id, kind: "ADDITIONAL", quantity: "1.00",
    totalAmount: (cents / 100).toFixed(2), unitAmount: (cents / 100).toFixed(2), currency: "BRL", occurredAt: paidAt,
  });
  const line = await addCharge(dueCents);
  const intents = new InMemoryImpoundPaymentRepository({
    async processState() { return { processStatus: "ACTIVE_CUSTODY" }; },
    async settleableDue() { return { dueCents, overAccruedUnreconciled: false, currency: "BRL" }; },
  });
  const connection = { scope: "organization", connectionId: randomUUID() } as const;
  const intent = await intents.withProcessLock(tenantId, process.id, async scope => {
    const created = await scope.insertIntent({
      tenantId, processId: process.id, amountCents: 1100, currency: "BRL", methods: ["pix"], payerName: "Pagador",
      payerDocument: "00000000000", provider: "stripe", account: connection, actorId: actor.userId, occurredAt: paidAt,
      expiresAt: queued,
    });
    await scope.insertRef({ intentId: created.id, tenantId, provider: "stripe", account: connection, watch: "open" });
    const ledger = {
      id: randomUUID(), tenantId, yardId, intentId: created.id, operation: "charge:pix", provider: "stripe",
      externalReference: "pcl_" + created.id, currency: "BRL", amountCents: 1100, serviceDueCents: 1000,
    } as ImpoundPaymentLedgerSnapshot;
    await scope.enqueue({ tenantId, intentId: created.id, kind: "patio_charge_create", reference: "patio:" + created.id, ledgers: [ledger] });
    return created;
  });
  assert.ok(intent);
  const runner = createMemorySettlementUnitRunner(charges, impound,
    async () => ({ examined: false, accrued: 0, errors: 0 }), undefined, getMemoryYardRepositoryForTests(),
    undefined, undefined, intents);
  const chargeId = "ch_" + randomUUID();
  const input: OnlinePaymentInput = {
    intentId: intent.id, tenantId, provider: "stripe", chargeId, reference: "patio:" + intent.id,
    providerIntentId: "pi_" + randomUUID(), account: connection, grossCents: 1100,
    method: "pix", registeredAt: queued, captures: [{ providerFactKey: chargeId, grossCents: 1100, occurredAt: paidAt }],
  };
  const entries = (month: string) => getMemoryFinancialEntryRepositoryForTests().findByCompetencia(tenantId, month);
  const read = () => runner.run(tenantId, unit => unit.onlinePayments.read(input, false));
  const acts = () => runner.listSettlementsByProcess(tenantId, process.id);
  return { tenantId, actor, process, impound, yardId, other, account, intent, intents, charges, addCharge, line, runner, input, entries, read, acts };
}


async function notice(w: Awaited<ReturnType<typeof world>>, options: {
  captureAt?: Date; receiptAt?: Date; calendar?: Pick<SettlementUnitRunner, "run">; checkout?: boolean;
  eventId?: string; events?: InMemoryWebhookEventRepository;
} = {}) {
  const stripe = stripeFixture(w.input.reference, options.captureAt, { intent: w.input.providerIntentId, charge: w.input.chargeId });
  const eventId = options.eventId ?? "evt_original";
  stripe.state.ledgerReference = "pcl_" + w.intent.id;
  const resourceId = options.checkout ? "cs_yard" : w.input.providerIntentId;
  const events = options.events ?? new InMemoryWebhookEventRepository();
  const resolveReference = w.intents.resolveImpoundPaymentReference.bind(w.intents);
  const original = options.calendar ?? w.runner;
  let unitCalls = 0;
  const runner: Pick<SettlementUnitRunner, "run"> = {
    run: (tenantId, work) => {
      unitCalls++;
      return original.run(tenantId, work);
    },
  };
  const projections: ConfirmedStripePatioSettlement[] = [];
  const projection = { unavailable: false };
  const impoundPayments = composePatioSettlement({
    runner, resolveReference, findIntent: w.intents.findById.bind(w.intents), now: () => queued, payoutAllocation: "outside_provider",
    async projectConfirmedStripe05bFee(confirmed) {
      if (projection.unavailable) throw new Error("projeção indisponível");
      projections.push(confirmed);
    },
  });
  const statements = new InMemoryStatementRepository(() => queued);
  const service = new StatementService(statements, { resolve: async () => ({ kind: "skip", reason: "no_subscription" }) },
    { record: async () => {} });
  const deps = {
    events, refs: new InMemoryStatementRefRepository(), ports: {}, patioPorts: { stripe: stripe.adapter },
    settlement: new StatementSettlementService(statements, service), impoundPayments,
    resolveImpoundPaymentReference: resolveReference, now: () => queued,
  };
  const insert = (externalEventId: string) => events.insertIfAbsent({
    provider: "stripe", externalEventId, bodyDigest: "digest", signatureOk: true,
    externalResourceId: resourceId, externalReference: w.input.reference,
  }, options.receiptAt ?? received);
  await insert(eventId);
  return {
    stripe, events, insert, projection, projections,
    run: (externalEventId = eventId) => reconcileWebhookEvent(deps, { provider: "stripe", externalEventId }),
    status: async (externalEventId = eventId) => (await events.find("stripe", externalEventId))?.status,
    calls: () => unitCalls,
  };
}

test("aviso sem tarifa quita uma vez na competência da captura comprovada", async t => {
  const w = await world();
  const n = await notice(w);
  const expected = captured;
  const month = expected.toISOString().slice(0, 7);
  const markStatus = n.events.markStatus.bind(n.events);
  t.mock.method(n.events, "markStatus", async (...args: Parameters<typeof markStatus>) => {
    if (args[1].status === "processed") assert.equal((await w.entries(month)).length, 1, "o aviso só conclui depois do commit");
    return markStatus(...args);
  });
  assert.equal(await n.run(), "settled");
  assert.equal(await n.status(), "processed");
  assert.equal((await w.entries(month)).length, 1);
  assert.equal((await w.acts()).length, 1);
  assert.equal((await w.read())?.receipts[0]?.providerPaidAt.toISOString(), expected.toISOString());
  for (const other of ["2027-01", "2027-02", "2027-03", "2027-04"].filter(candidate => candidate !== month)) {
    assert.equal((await w.entries(other)).length, 0, other);
  }
  assert.equal(n.projections.length, 1);
  const [first] = n.projections;
  assert.equal(first.settlementId, (await w.acts())[0]?.id);
  assert.equal(first.ledgerId, (await w.read())?.ledger?.id);
  assert.equal(first.facts.length, 1);
  assert.equal(first.facts[0]?.factKey, w.input.chargeId);
  assert.equal(first.facts[0]?.fee, undefined);
  const callsAfterCommit = n.calls();
  n.stripe.state.fee = 0;
  assert.equal(await n.run(), "no_op");
  assert.equal(n.calls() - callsAfterCommit, 1, "replay do aviso processado só relê lastro");
  assert.equal(n.projections.length, 2);
  assert.equal(n.projections[1]?.settlementId, first.settlementId);
  assert.deepEqual(n.projections[1]?.facts[0]?.fee, { movementId: "txn_yard", cents: 0 });
  await n.insert("evt_repeat");
  assert.equal(await n.run("evt_repeat"), "settled");
  assert.equal(await n.status("evt_repeat"), "processed");
  assert.equal((await w.entries(month)).length, 1);
  assert.equal((await w.acts()).length, 1);
  assert.equal(n.stripe.requests.filter(request => request.op === "getCharge").length, 3);
  const projectionsBeforeMismatch = n.projections.length;
  n.stripe.state.chargeIntentId = "pi_other";
  assert.equal(await n.run(), "no_op");
  assert.equal(await n.status(), "processed");
  assert.equal(n.projections.length, projectionsBeforeMismatch);
});

test("aviso de excedente em fevereiro conserva a quitação de janeiro", async () => {
  const january = new Date("2027-02-01T01:40:00Z");
  const february = new Date("2027-02-02T12:00:00Z");
  const w = await world();
  const n = await notice(w, { captureAt: january });
  assert.equal(await n.run(), "settled");
  const act = structuredClone((await w.acts())[0]);
  assert.ok(act);
  assert.equal(act.paidAt.toISOString(), january.toISOString());

  n.stripe.state.amount = 1150;
  n.stripe.state.captureAt = february;
  await n.insert("evt_sem_prova_do_incremento");
  assert.equal(await n.run("evt_sem_prova_do_incremento"), "pending_reconciliation");
  assert.equal(await n.status("evt_sem_prova_do_incremento"), "received");
  n.stripe.state.previousCaptured = 1099;
  await n.insert("evt_com_lacuna_no_incremento");
  assert.equal(await n.run("evt_com_lacuna_no_incremento"), "pending_reconciliation");
  assert.equal((await w.entries("2027-02")).length, 0);

  n.stripe.state.previousCaptured = 1100;
  await n.insert("evt_excedente");
  assert.equal(await n.run("evt_excedente"), "settled");
  assert.equal(await n.run("evt_excedente"), "no_op");
  assert.equal(await n.status("evt_excedente"), "processed");
  await n.insert("evt_excedente_repetido");
  assert.equal(await n.run("evt_excedente_repetido"), "settled");
  assert.deepEqual(await w.acts(), [act]);
  assert.deepEqual((await w.entries("2027-01")).map(entry => entry.amount), [10]);
  assert.deepEqual((await w.entries("2027-02")).map(entry => entry.amount), [0.5]);
  const state = await w.read();
  assert.equal(state?.intent.appliedCents, 1000);
  assert.equal(state?.intent.heldCents, 50);
});

test("provedor indisponível e bruto zero deixam recebido sem sequer chamar a unidade, até confirmar valor positivo", async () => {
  const w = await world();
  const n = await notice(w);
  n.stripe.state.unavailable = true;
  await assert.rejects(n.run(), { code: "provider_unavailable" });
  assert.equal(await n.status(), "received");
  assert.equal(n.calls(), 0);
  n.stripe.state.unavailable = false;
  n.stripe.state.amount = 0;
  assert.equal(await n.run(), "pending_reconciliation");
  assert.equal(await n.status(), "received");
  assert.equal(n.calls(), 0);
  assert.equal((await w.read())?.receipts.length, 0);
  assert.equal((await w.entries("2027-02")).length, 0);
  assert.equal(n.projections.length, 0);
  n.stripe.state.amount = 1100;
  assert.equal(await n.run(), "settled");
  assert.equal(await n.status(), "processed");
  // A 1ª tentativa parou na releitura do vínculo, antes da cobrança.
  assert.equal(n.stripe.requests.filter(request => request.op === "getCharge").length, 2);
  assert.equal((await w.entries("2027-02")).length, 1);
});

test("retenção efetivada conclui o aviso sem encaminhar tarifa, inclusive em replay", async () => {
  const w = await world(created, 1200);
  const n = await notice(w);
  n.stripe.state.fee = 30;
  assert.equal(await n.run(), "settled");
  assert.equal(await n.status(), "processed");
  assert.equal(await n.run(), "no_op");
  assert.equal(n.projections.length, 0);
  assert.equal((await w.entries("2027-02")).length, 1);
  assert.equal((await w.acts()).length, 0);
  assert.equal((await w.read())?.receipts[0]?.heldCents, 1000);
});

test("BO38: janeiro fechado mantém recebido e reabertura retoma o ingresso para E8, sem ato", async () => {
  const january = "9999-01";
  const captureAt = new Date("9999-01-18T15:00:00Z");
  const w = await world();
  const periods = new FinancialPeriodCloseService(createMemoryFinancialPeriodCloseStore());
  await periods.close(w.actor, january, {});
  // Só janeiro pode abrir neste calendário. O store real guarda o fechamento e a reabertura de janeiro.
  const calendar: Pick<SettlementUnitRunner, "run"> = {
    run: (tenantId, work) => w.runner.run(tenantId, unit => work({
      ...unit,
      fin: { ...unit.fin, async assertPeriodOpenShared(month, blocked) {
        if (month !== january) throw blocked(month);
        return unit.fin.assertPeriodOpenShared(month, blocked);
      } },
      onlinePayments: { ...unit.onlinePayments, async isPeriodOpen(month) {
        return month === january && await unit.onlinePayments.isPeriodOpen(month);
      } },
    })),
  };
  const n = await notice(w, { captureAt, calendar });
  const firstOutcome = await n.run();
  const firstStatus = await n.status();
  const blocked = await w.read();
  assert.equal(blocked?.receipts[0]?.pendingCode, "no_open_day");
  assert.equal(blocked?.events[0]?.state, "observed");
  assert.equal((await w.entries(january)).length, 0);
  await periods.reopen(w.actor, january, { reason: "Período disponível para conciliação do pátio" });
  const resumedOutcome = await n.run();
  const resumed = await w.read();
  assert.equal((await w.entries(january)).length, 1, "replay do aviso original efetiva o ingresso em janeiro");
  assert.equal(firstOutcome, "pending_reconciliation");
  assert.equal(firstStatus, "received");
  assert.equal(resumedOutcome, "settled");
  assert.equal(await n.status(), "processed");
  assert.equal(resumed?.receipts[0]?.id, blocked?.receipts[0]?.id);
  assert.equal(resumed?.receipts[0]?.pendingCode, null);
  assert.equal(resumed?.receipts[0]?.heldCents, 1000);
  assert.equal(resumed?.receipts[0]?.providerPaidAt.toISOString(), captureAt.toISOString());
  assert.equal(resumed?.events[0]?.id, blocked?.events[0]?.id);
  assert.equal(resumed?.events[0]?.state, "posted");
  assert.equal((await w.entries(january)).length, 1);
  assert.equal((await w.acts()).length, 0);
  assert.equal(await n.run(), "no_op");
  assert.equal((await w.entries(january)).length, 1);
  assert.equal(n.projections.length, 0);
});

test("BO20: apenas inteiro seguro positivo chega à porta apply", async () => {
  const w = await world();
  let calls = 0;
  const port = createImpoundSettlementAdapter({
    resolveReference: w.intents.resolveImpoundPaymentReference.bind(w.intents),
    async apply() { calls++; return "applied"; },
  });
  for (const paidCents of [undefined, 0, -1, NaN, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    const outcome = await port.reconcileTrustedImpoundPayment({
      tenantId: w.tenantId, intentId: w.intent.id, provider: "stripe", externalEventId: "evt_bad",
      externalResourceId: w.input.providerIntentId, receivedAt: received, paidCents,
    });
    assert.equal(calls, 0, String(paidCents));
    assert.equal(outcome, "pending_reconciliation");
  }
});

test("Checkout mantém cs_ original da intenção e referência, com pi_ e ch_ no fato de pagamento", async () => {
  const w = await world();
  w.intents.replaceOnlineIntent({ ...w.intent, externalChargeId: "cs_yard" }, "cs_yard");
  const n = await notice(w, { checkout: true });
  assert.equal(await n.run(), "settled");
  assert.equal(await n.status(), "processed");
  const stored = await w.read();
  assert.equal(stored?.intent.externalChargeId, "cs_yard");
  assert.equal(stored?.ref?.externalChargeId, "cs_yard");
  assert.equal(stored?.receipts[0]?.providerIntentId, w.input.providerIntentId);
  assert.equal(stored?.receipts[0]?.chargeId, w.input.chargeId);
  assert.equal((await w.entries("2027-02")).length, 1);
  assert.equal(n.projections[0]?.providerIntentId, w.input.providerIntentId);
  assert.equal(n.projections[0]?.providerChargeId, w.input.chargeId);
});

test("falha da projeção pós-commit retoma a confirmação do mesmo ato sem novo lançamento", async () => {
  const w = await world();
  const n = await notice(w);
  n.projection.unavailable = true;
  await assert.rejects(n.run(), /projeção indisponível/);
  assert.equal(await n.status(), "received");
  assert.equal((await w.entries("2027-02")).length, 1);
  const firstActId = (await w.acts())[0]?.id;
  n.projection.unavailable = false;
  assert.equal(await n.run(), "settled");
  assert.equal(await n.status(), "processed");
  assert.equal((await w.entries("2027-02")).length, 1);
  assert.equal((await w.acts()).length, 1);
  assert.equal(n.projections[0]?.settlementId, firstActId);
});

test("J9: aviso de janeiro recebido depois da captura de fevereiro quita pelo fato de janeiro", async () => {
  const january = new Date("2027-02-01T01:40:00Z");
  const february = new Date("2027-02-02T12:00:00Z");
  const w = await world();
  const n = await notice(w, { captureAt: january, receiptAt: february });
  n.stripe.state.amount = 1150;
  n.stripe.state.eventCapturedAmount = 1100;
  n.stripe.state.fee = 37;

  assert.equal(await n.run(), "settled");
  assert.equal(await n.status(), "processed");
  assert.deepEqual((await w.acts()).map(act => act.paidAt), [january]);
  assert.deepEqual((await w.read())?.events.filter(fact => fact.kind === "capture").map(fact => fact.grossCents), [1100]);

  assert.deepEqual(n.projections[0]?.facts.map(fact => fact.fee), [undefined]);

  n.stripe.state.captureAt = february;
  n.stripe.state.eventCapturedAmount = 1150;
  n.stripe.state.previousCaptured = 1100;
  await n.insert("evt_february");
  assert.equal(await n.run("evt_february"), "settled");
  assert.deepEqual((await w.acts()).map(act => act.paidAt), [january]);
  assert.deepEqual((await w.read())?.events.filter(fact => fact.kind === "capture")
    .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime()).map(fact => [fact.grossCents, fact.occurredAt]), [
    [1100, january], [50, february],
  ]);
  assert.deepEqual((await w.entries("2027-01")).map(entry => entry.amount), [10]);
  assert.deepEqual((await w.entries("2027-02")).map(entry => entry.amount), [0.5]);
  assert.equal((await w.read())?.intent.heldCents, 50);
});

const unprovenNotices = [
  { name: "evento ausente no provedor (404)", state: { proof: false } },
  { name: "evento devolvido com outro ID", state: { eventId: "evt_other" } },
  { name: "evento de outro tipo", state: { eventType: "payment_intent.created" } },
  { name: "evento de outra cobrança", state: { eventChargeId: "ch_other" } },
  { name: "evento sem valor", state: { eventCapturedAmount: null } },
  { name: "acumulado atual menor que o evento", state: { amount: 1099, eventCapturedAmount: 1100 } },
  { name: "estorno", state: { refunded: 1 } },
  { name: "contestação", state: { disputed: true } },
  { name: "situação atual não confirma pagamento", state: { currentStatus: "canceled" } },
];

for (const { name, state } of unprovenNotices) {
  test(`J9: ${name} deixa o aviso recebido sem ato`, async () => {
    const w = await world();
    const n = await notice(w);
    Object.assign(n.stripe.state, state);
    assert.equal(await n.run(), "pending_reconciliation");
    assert.equal(await n.status(), "received");
    assert.equal(n.calls(), 0);
    assert.deepEqual(await w.acts(), []);
    assert.deepEqual((await w.read())?.events, []);
  });
}

test("J9: ausência do identificador impede a prova de captura", async () => {
  const stripe = stripeFixture(reference);
  const lookup = await stripe.adapter.getCharge("pi_yard", { externalReference: reference });
  assert.equal(lookup.status, "pending");
  assert.equal(lookup.paidAt, undefined);
  assert.equal(lookup.paidCents, undefined);
  assert.deepEqual(stripe.requests.map(request => request.op), ["getCharge"]);
});

for (const { name, firstCents, total, order } of [
  { name: "aviso exato", firstCents: 1100, total: 1100, order: "exact" },
  { name: "repetido depois do excedente", firstCents: 1100, total: 1150, order: "repeat" },
  { name: "segundo antes do primeiro", firstCents: 1100, total: 1150, order: "reverse" },
  { name: "dois simultâneos", firstCents: 1100, total: 1150, order: "parallel" },
  { name: "duas parcelas que sozinhas não quitam", firstCents: 550, total: 1100, order: "partial" },
]) {
  test(`J9: ${name}`, async () => {
    const january = new Date("2027-02-01T01:40:00Z");
    const february = new Date("2027-02-02T12:00:00Z");
    const w = await world();
    const first = await notice(w, { captureAt: january, receiptAt: february });
    const second = await notice(w, { captureAt: february, eventId: "evt_second", events: first.events });
    Object.assign(first.stripe.state, { amount: total, eventCapturedAmount: firstCents });
    Object.assign(second.stripe.state, { amount: total, previousCaptured: firstCents });

    if (order === "reverse") {
      assert.equal(await second.run(), "pending_reconciliation");
      assert.equal(await second.status(), "received");
      assert.deepEqual(await w.acts(), []);
      assert.deepEqual((await w.read())?.events, []);
    }

    if (order === "parallel") {
      const [firstOutcome, secondOutcome] = await Promise.all([first.run(), second.run()]);
      assert.equal(firstOutcome, "settled");
      assert.ok(secondOutcome === "pending_reconciliation" || secondOutcome === "settled", secondOutcome);
      if (secondOutcome === "pending_reconciliation") assert.equal(await second.run(), "settled");
    } else {
      assert.equal(await first.run(), order === "partial" ? "pending_reconciliation" : "settled");
      if (order === "partial") {
        assert.equal(await first.status(), "received");
        assert.deepEqual(await w.acts(), []);
        assert.deepEqual((await w.read())?.events.map(fact => fact.grossCents), [550]);
      }
      if (order !== "exact") assert.equal(await second.run(), "settled");
    }

    if (order === "partial") assert.equal(await first.run(), "settled");
    assert.equal(await first.status(), "processed");
    if (order !== "exact") assert.equal(await second.status(), "processed");
    assert.deepEqual((await w.acts()).map(act => act.paidAt), [order === "partial" ? february : january]);
    const before = await w.read();
    const expectedGrosses = total === firstCents ? [firstCents] : [firstCents, total - firstCents];
    assert.deepEqual(before?.events.filter(fact => fact.kind === "capture")
      .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime()).map(fact => fact.grossCents), expectedGrosses);
    if (order === "repeat") {
      assert.equal(await first.run(), "no_op");
      assert.equal(await second.run(), "no_op");
      await first.insert("evt_same_fact");
      assert.equal(await first.run("evt_same_fact"), "settled");
      assert.deepEqual(await w.read(), before);
    }
  });
}

test("J9: composição do pátio não atribui a chegada se a porta omitir a data", async t => {
  const w = await world();
  const n = await notice(w);
  const paid = await n.stripe.adapter.getCharge(w.input.providerIntentId, {
    externalReference: w.input.reference, externalEventId: "evt_original",
  });
  assert.equal(paid.paidCents, 1100);
  t.mock.method(n.stripe.adapter, "getCharge", async () => ({ ...paid, paidAt: undefined }));
  assert.equal(await n.run(), "pending_reconciliation");
  assert.equal(await n.status(), "received");
  assert.equal(n.calls(), 0);
  assert.deepEqual(await w.acts(), []);
});

test("J9: charge.updated antigo comprova seu incremento e não traz tarifa do acumulado", async () => {
  const stripe = stripeFixture(reference);
  Object.assign(stripe.state, { amount: 1200, eventCapturedAmount: 1150, previousCaptured: 1100, fee: 38 });
  const context = { externalReference: reference, externalEventId: "evt_increment" };
  const result = await stripe.adapter.getCharge("pi_yard", context);
  assert.equal(result.paidCents, 1150);
  assert.equal(result.paidAt, captured.toISOString());
  assert.equal(result.raw.previousCapturedCents, 1100);
  assert.equal(result.providerFeeCents, undefined);
  assert.equal(result.raw.feeMovementId, undefined);
  const [current, event] = stripe.requests;
  assert.deepEqual(event.headers, current.headers);

  stripe.state.previousCaptured = 1150;
  assert.equal((await stripe.adapter.getCharge("pi_yard", context)).paidCents, undefined);
});
