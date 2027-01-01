import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createMemorySettlementUnitRunner, getMemoryManualSettlementStoreForTests } from "../src/modules/charging/charge.repository.js";
import { getMemoryChargeRepositoryForTests } from "../src/modules/charging/charge.service.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { getMemoryFinancialEntryRepositoryForTests } from "../src/modules/financial-entries/financial-entry.service.js";
import { getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundPaymentLedgerSnapshot } from "../src/modules/impound-payments/impound-payment-ledger.service.js";
import { applyOnlinePayment, type OnlinePaymentInput } from "../src/modules/impound-payments/impound-payment.online-apply.js";
import { InMemoryImpoundPaymentRepository } from "../src/modules/impound-payments/impound-payment.repository.js";
import type { ChargeLookup, PaymentProviderPort, ProviderRefundFact } from "../src/modules/subscription-billing/providers/payment/payment-provider.port.js";
import { InMemoryStatementRepository } from "../src/modules/subscription-billing/statements/statement.repository.js";
import { StatementService } from "../src/modules/subscription-billing/statements/statement.service.js";
import { StatementSettlementService } from "../src/modules/subscription-billing/statements/statement-settlement.service.js";
import { reconcileWebhookEvent } from "../src/modules/subscription-billing/webhooks/reconcile.service.js";
import { InMemoryStatementRefRepository } from "../src/modules/subscription-billing/webhooks/statement-refs.repository.js";
import { InMemoryWebhookEventRepository } from "../src/modules/subscription-billing/webhooks/webhook-events.repository.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";
import { toHeldPaymentDto } from "../src/modules/impound-payments/impound-payment.dto.js";
import { getMemoryFinancialPeriodCloseRepositoryForTests } from "../src/modules/financial-titles/financial-title.service.js";
import { ImpoundPaymentService } from "../src/modules/impound-payments/impound-payment.service.js";
import { ImpoundService } from "../src/modules/impound/impound.service.js";
import { composePatioSettlement } from "../src/modules/subscription-billing/outbox/channel.runtime.js";

const paidAt = new Date("2027-02-01T01:40:00.000Z");
const registeredAt = new Date("2027-02-20T12:00:00.000Z");

async function world(tenantId: string = randomUUID(), dueCents = 1000, captureAt = paidAt) {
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
  await accounts.replaceLinkedYards({ tenantId, actor, financialAccountId: account.id, yardIds: [yard.id] });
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
      tenantId, processId: process.id, amountCents: 1100, currency: "BRL", methods: ["pix", "boleto"], payerName: "Pagador",
      payerDocument: "00000000000", provider: "stripe", account: connection, actorId: actor.userId, occurredAt: paidAt,
      expiresAt: registeredAt,
    });
    await scope.insertRef({ intentId: created.id, tenantId, provider: "stripe", account: connection, watch: "open" });
    const ledger = {
      id: randomUUID(), tenantId, yardId, intentId: created.id, operation: "charge:pix", provider: "stripe",
      externalReference: "pcl_" + created.id, currency: "BRL", amountCents: 1100, serviceDueCents: 1000,
    } as ImpoundPaymentLedgerSnapshot;
    await scope.enqueue({ tenantId, intentId: created.id, kind: "patio_charge_create", reference: "patio:" + created.id, ledgers: [ledger, { ...ledger, id: randomUUID(), operation: "charge:boleto", amountCents: 500, serviceDueCents: 500 }] });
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
    method: "pix", registeredAt, captures: [{ providerFactKey: chargeId, grossCents: 1100, occurredAt: captureAt }],
  };
  const entries = (month: string) => getMemoryFinancialEntryRepositoryForTests().findByCompetencia(tenantId, month);
  const read = () => runner.run(tenantId, unit => unit.onlinePayments.read(input, false));
  const acts = () => runner.listSettlementsByProcess(tenantId, process.id);
  return { tenantId, actor, process, impound, yardId, other, account, intent, intents, charges, addCharge, line, runner, input, entries, read, acts };
}

const jan = "2027-01";
const feb = "2027-02";
const mar = "2027-03";

async function setup(dueCents = 600, captureAt = paidAt, confirmedAt = registeredAt) {
  const w = await world(randomUUID(), dueCents, captureAt);
  const { tenantId, input, intent, runner, process } = w;
  const resolveReference = w.intents.resolveImpoundPaymentReference.bind(w.intents);
  const impoundPayments = composePatioSettlement({
    runner, resolveReference, findIntent: w.intents.findById.bind(w.intents), now: () => registeredAt,
    async projectConfirmedStripe05bFee() {}, payoutAllocation: "outside_provider",
  });
  const events = new InMemoryWebhookEventRepository();
  const statements = new InMemoryStatementRepository(() => registeredAt);
  const statementService = new StatementService(statements, { resolve: async () => ({ kind: "skip", reason: "no_subscription" }) },
    { record: async () => {} });
  let lookup: ChargeLookup;
  const provider = {
    async getCharge(resourceId, context) {
      assert.equal(resourceId, input.providerIntentId);
      assert.equal(context?.externalReference, input.reference);
      return lookup;
    },
  } satisfies Pick<PaymentProviderPort, "getCharge">;
  const refund = async (...refunds: ProviderRefundFact[]) => {
    const externalEventId = "evt_" + randomUUID();
    lookup = {
      status: "partially_refunded", paidCents: input.grossCents, paidAt: captureAt.toISOString(), refunds,
      refundedCents: refunds.reduce((sum, row) => sum + row.amountCents, 0),
      raw: { id: input.providerIntentId, externalReference: input.reference, providerIntentId: input.providerIntentId,
        providerChargeId: input.chargeId, method: "pix", adjustmentPending: true },
    };
    await events.insertIfAbsent({
      provider: "stripe", externalEventId, bodyDigest: "digest", signatureOk: true,
      externalResourceId: input.providerIntentId, externalReference: input.reference,
    }, registeredAt);
    const outcome = await reconcileWebhookEvent({
      events, refs: new InMemoryStatementRefRepository(), ports: {}, patioPorts: { stripe: provider as PaymentProviderPort },
      impoundPayments, resolveImpoundPaymentReference: resolveReference,
      settlement: new StatementSettlementService(statements, statementService), now: () => registeredAt,
    }, { provider: "stripe", externalEventId });
    const persisted = await events.find("stripe", externalEventId);
    assert.equal(persisted?.status, outcome === "settled" ? "processed" : "received");
    return outcome;
  };
  const swap = () => getMemoryYardRepositoryForTests().updateYard({ tenantId, yardId: w.yardId, financialAccountId: w.other.id });
  const debt = async () => (await w.charges.listCharges({ tenantId, processId: process.id })).find(row => row.id === w.line.id);
  const act = (id: string) => getMemoryManualSettlementStoreForTests().findById(tenantId, id);
  const cash = async () => {
    const entries = (await Promise.all([jan, feb, mar].map(w.entries))).flat();
    return entries.map(row => [row.competencia, row.accountId, (row.direction === "in" ? 1 : -1) * Math.round(row.amount * 100)]);
  };
  const operator = { ...w.actor, userId: randomUUID() };
  const scopes = { listByUserForTenant: async (userId: string) => [w.actor.userId, operator.userId].includes(userId)
    ? [{ scope_type: "YARD", yard_id: w.yardId }] : [] };
  const processReader = new ImpoundService(w.impound, undefined, scopes);
  const service = new ImpoundPaymentService(w.intents, undefined, undefined, () => confirmedAt, scopes, processReader, undefined, w.runner);
  const apply = (key = "operator-confirmation") => service.applyHeld(operator, process.id, intent.id, { client_action_id: key, note: "Confirmado pelo financeiro" });
  const duplicate = () => {
    const id = "ch_duplicate_" + randomUUID();
    return applyOnlinePayment(runner, {
      ...input, method: "boleto", chargeId: id, grossCents: 500,
      captures: [{ providerFactKey: id, grossCents: 500, occurredAt: new Date(refund400.refundedAt) }],
    });
  };
  return { ...w, refund, swap, debt, act, cash, service, apply, duplicate, scopes, processReader, operator };
}


const refund400 = { refundId: "re_feb", movementId: "txn_feb", amountCents: 400, refundedAt: "2027-02-15T15:00:00Z" };
const refund100 = { refundId: "re_mar", movementId: "txn_mar", amountCents: 100, refundedAt: "2027-03-15T15:00:00Z" };

test("pagamento retido usa a data do pagamento quando há diária posterior", async () => {
  const w = await setup(600, paidAt, new Date("2027-02-03T01:40:00Z"));
  assert.equal(await w.refund(refund400), "settled");
  const process = await w.impound.findProcessById(w.tenantId, w.process.id);
  assert.ok(process);
  w.impound.seedProcessForTests({ ...process, enteredAt: paidAt });
  await w.charges.accrueDailyCharge({ tenantId: w.tenantId, processId: w.process.id,
    refDate: "2027-02-01", unitAmount: "2.00", currency: "BRL", periodSeq: 1,
    occurredAt: new Date("2027-02-02T01:40:00Z") });
  const result = await w.apply();
  assert.equal(result.paidAt, paidAt.toISOString());
  assert.deepEqual(await w.apply(), result);
});

test("congelamento posterior ao pagamento continua recusado", async () => {
  const w = await setup(600, paidAt, new Date("2027-02-03T12:00:00Z"));
  assert.equal(await w.refund(refund400), "settled");
  const process = await w.impound.findProcessById(w.tenantId, w.process.id);
  assert.ok(process);
  w.impound.seedProcessForTests({ ...process, frozenAt: new Date("2027-02-02T12:00:00Z") });
  await assert.rejects(w.apply(), { statusCode: 422, reason: "settlement_date_before_freeze" });
  assert.equal((await w.acts()).length, 0);
});

test("pagamento retido aplicado no mesmo dia usa a data do ingresso", async () => {
  const w = await setup(600, paidAt, new Date("2027-02-01T12:00:00Z"));
  assert.equal(await w.refund(refund400), "settled");
  const result = await w.apply();
  assert.equal(result.paidAt, paidAt.toISOString());
  assert.deepEqual(await w.apply(), result);
});

for (const januaryClosed of [false, true]) test(
  `T-7 CA-7: aviso com devolução, E8 em A após troca para B e nova devolução${januaryClosed ? " (ON-1)" : ""}`, async () => {
  const w = await setup();
  if (januaryClosed) getMemoryFinancialPeriodCloseRepositoryForTests().setPeriodStatus(w.tenantId, jan, "closed");
  assert.equal(await w.refund(refund400), "settled");
  const before = await w.cash();
  const captureMonth = januaryClosed ? feb : jan;
  const postingDate = januaryClosed ? "2027-02-01" : "2027-01-31";
  assert.deepEqual(before, [[captureMonth, w.account.id, 1000], [feb, w.account.id, -400]]);
  const page = await w.service.listHeld(w.actor, { page_size: "1" });
  assert.deepEqual([page.total, page.items.length], [1, 1]);
  const item = toHeldPaymentDto(page.items[0]!);
  assert.deepEqual(item.facts[0]?.movements.map(row => [row.kind, row.posting_date, row.occurred_at, row.serviceCents]), [
    ["capture", postingDate, paidAt.toISOString(), 1000],
    ["refund", "2027-02-15", new Date(refund400.refundedAt).toISOString(), 400],
  ]);
  assert.doesNotMatch(JSON.stringify(item), /payer|payUrl|ch_|pi_|txn_|re_feb/);
  assert.equal((await w.read())!.intent.heldCents, 600);
  assert.equal((await w.acts()).length, 0);
  await w.swap();
  const result = await w.apply();
  assert.equal(result.version, 2);
  assert.equal(result.accountId, w.account.id);
  assert.equal(result.postingDate, postingDate);
  assert.equal(result.paidAt, paidAt.toISOString());
  assert.equal(result.allocations?.[0]?.serviceCents, 600);
  assert.equal(result.allocations?.[0]?.entryId, (await w.entries(captureMonth)).find(row => row.direction === "in")?.id);
  assert.deepEqual(await w.cash(), before);
  assert.equal((await w.acts()).length, 1);
  assert.equal((await w.act(result.settlementId))?.actorUserId, w.operator.userId);
  assert.deepEqual(await w.apply(), result);
  if (januaryClosed) assert.deepEqual(await w.entries(jan), []);
  const history = await w.service.listWithFacts(w.actor, w.process.id);
  assert.equal(history[0]?.intent.heldCents, 0);
  assert.ok(history[0]?.facts[0]?.events.some(event => event.kind === "refund" && event.state === "posted"));
  assert.equal(await w.refund(refund400), "settled");
  assert.deepEqual(await w.cash(), before);
  assert.equal((await w.acts()).length, 1);
  assert.equal(await w.refund(refund400, refund100), "settled");
  assert.deepEqual(await w.cash(), [...before, [mar, w.account.id, -100]]);
  assert.equal((await w.debt())?.settledAt, undefined);
  assert.equal((await w.read())!.intent.heldCents, 500);
  assert.equal((await w.act(result.settlementId))?.onlineUnlinked, true);
  assert.equal(await w.refund(refund400, refund100), "settled");
  assert.deepEqual(await w.apply(), result);
  assert.deepEqual(await w.cash(), [...before, [mar, w.account.id, -100]]);
  assert.equal((await w.acts()).length, 1);
});

test("T-7: mês do ingresso fecha após pré-leitura e E8 trava os meses pulados antes do processo", async () => {
  const w = await setup();
  assert.equal(await w.refund(refund400), "settled");
  const original = await w.cash();
  const closes = getMemoryFinancialPeriodCloseRepositoryForTests();
  const periods: string[] = [];
  let units = 0;
  const service = new ImpoundPaymentService(w.intents, undefined, undefined, () => registeredAt, w.scopes, w.processReader, undefined, {
    ...w.runner,
    run(tenantId, work) {
      if (++units === 2) {
        closes.setPeriodStatus(tenantId, jan, "closed");
        closes.setPeriodStatus(tenantId, feb, "closed");
      }
      return w.runner.run(tenantId, unit => work({
        ...unit,
        fin: { ...unit.fin, assertPeriodOpenShared(month, onBlocked) {
          periods.push(month);
          return unit.fin.assertPeriodOpenShared(month, onBlocked);
        } },
        async findProcessForUpdate(tenant, process) {
          periods.push("process");
          return unit.findProcessForUpdate(tenant, process);
        },
      }));
    },
  });
  const result = await service.applyHeld(w.actor, w.process.id, w.intent.id, { client_action_id: "roll-forward" });
  assert.equal(result.version === 2 ? result.postingDate : null, "2027-03-01");
  assert.deepEqual(periods.slice(0, 6), [jan, "process", jan, feb, mar, "process"]);
  assert.deepEqual(await w.cash(), original);
});

test("T-7: 600 de principal e 500 duplicados não cobrem dívida de 1000", async () => {
  const w = await setup(1000);
  assert.equal(await w.refund(refund400), "settled");
  assert.equal((await w.duplicate()).outcome, "applied");
  const page = await w.service.listHeld(w.actor, {});
  const [item] = page.items.map(toHeldPaymentDto);
  assert.equal(item?.heldCents, 1100);
  assert.deepEqual(item?.facts.map(fact => [fact.heldCents, fact.reason]).sort(), [[500, "duplicate_payment"], [600, "reversal_remainder"]]);
  await assert.rejects(w.apply(), { statusCode: 409, reason: "held_amount_short" });
  assert.equal((await w.acts()).length, 0);
});

test("T-7: ingresso pendente responde 409 sem caixa, depois só o aviso efetiva", async () => {
  const w = await setup();
  const accounts = getMemoryFinancialAccountRepositoryForTests();
  await accounts.update({ tenantId: w.tenantId, financialAccountId: w.account.id, currency: "USD" });
  assert.equal(await w.refund(refund400), "pending_reconciliation");
  assert.deepEqual(await w.cash(), []);
  await assert.rejects(w.apply(), { statusCode: 409, reason: "online_ingress_pending" });
  assert.deepEqual(await w.cash(), []);
  assert.equal((await w.acts()).length, 0);
  await accounts.update({ tenantId: w.tenantId, financialAccountId: w.account.id, currency: "BRL" });
  await assert.rejects(w.apply(), { statusCode: 409, reason: "online_ingress_pending" });
  assert.deepEqual(await w.cash(), []);
  assert.equal(await w.refund(refund400), "settled");
  assert.equal((await w.duplicate()).outcome, "applied");
  const before = await w.cash();
  await w.swap();
  const receipt = await w.apply();
  assert.equal(receipt.accountId, w.account.id);
  assert.deepEqual(await w.cash(), before);
  assert.deepEqual((await w.service.listHeld(w.actor, {})).items.map(toHeldPaymentDto)
    .map(row => [row.heldCents, row.reason]), [[500, "duplicate_payment"]]);
});

test("T-7: dois pedidos para a mesma dívida criam um ato e mantêm o resultado no replay", async () => {
  const w = await setup();
  assert.equal(await w.refund(refund400), "settled");
  const results = await Promise.allSettled([w.apply("dois-pedidos-a"), w.apply("dois-pedidos-b")]);
  const success = results.find(result => result.status === "fulfilled");
  const refusal = results.find(result => result.status === "rejected");
  assert.ok(success && refusal);
  assert.equal(refusal.reason.reason, "nothing_due");
  assert.equal((await w.acts()).length, 1);
  assert.deepEqual(await w.apply(results[0]?.status === "fulfilled" ? "dois-pedidos-a" : "dois-pedidos-b"), success.value);
});

test("T-7: lista e ato aplicam o alcance do pátio antes de expor qualquer fato", async () => {
  const w = await setup();
  assert.equal(await w.refund(refund400), "settled");
  const restricted = { ...w.actor, userId: randomUUID(), roles: ["manager" as const] };
  assert.deepEqual(await w.service.listHeld(restricted, { page: "2", page_size: "1" }), { items: [], total: 0, page: 2, pageSize: 1 });
  await assert.rejects(w.service.applyHeld(restricted, w.process.id, w.intent.id, { client_action_id: "scope" }),
    { statusCode: 404, reason: "process_not_found" });
});

test("T-7: calendário no limite fechado responde 422 sem ato ou mudança de caixa", async () => {
  const captureAt = new Date("9999-12-02T15:00:00Z");
  const w = await setup(600, captureAt, new Date("9999-12-20T15:00:00Z"));
  assert.equal(await w.refund({ ...refund400, refundedAt: "9999-12-15T15:00:00Z" }), "settled");
  const original = await w.entries("9999-12");
  assert.equal(original.length, 2);
  getMemoryFinancialPeriodCloseRepositoryForTests().setPeriodStatus(w.tenantId, "9999-12", "closed");
  await assert.rejects(w.apply(), { statusCode: 422, reason: "period_closed" });
  assert.equal((await w.acts()).length, 0);
  assert.deepEqual(await w.entries("9999-12"), original);
});

test("T-7: amount_short é exclusivo do complemento e o cliente não fornece seleção", async () => {
  const w = await setup(500);
  assert.equal((await applyOnlinePayment(w.runner, {
    ...w.input, grossCents: 500, captures: [{ ...w.input.captures[0]!, grossCents: 500 }],
  })).outcome, "pending_reconciliation");
  assert.equal((await w.read())?.intent.heldReason, "amount_short");
  await assert.rejects(w.apply(), { statusCode: 409, reason: "held_amount_short" });
  await assert.rejects(w.service.applyHeld(w.actor, w.process.id, w.intent.id, {
    client_action_id: "seleção-client", charge_ids: [w.line.id],
  }), { statusCode: 400, reason: "unknown_field" });
  assert.deepEqual(await w.cash(), []);
  assert.equal((await w.acts()).length, 0);
});

test("T-7: aplica o corte do leilão sobre um saldo já lançado", async () => {
  const w = await setup();
  assert.equal(await w.refund(refund400), "settled");
  const process = await w.impound.findProcessById(w.tenantId, w.process.id);
  assert.ok(process);
  w.impound.seedProcessForTests({ ...process, status: "LOTTED" });
  await assert.rejects(w.apply(), { statusCode: 409, reason: "settle_after_auction_list" });
  assert.equal((await w.acts()).length, 0);
  assert.equal((await w.read())?.intent.heldCents, 600);
});

test("T-7: diferença do principal fica em overpayment e duplicado conserva destino próprio", async () => {
  const w = await setup(400);
  assert.equal(await w.refund(refund400), "settled");
  assert.equal((await w.duplicate()).outcome, "applied");
  const cash = await w.cash();
  const result = await w.apply();
  assert.equal(result.amount, "4.00");
  const { facts, heldCents, reason } = toHeldPaymentDto((await w.service.listHeld(w.actor, {})).items[0]!);
  assert.equal(heldCents, 700);
  assert.equal(reason, "overpayment");
  assert.deepEqual(facts.map(row => [row.heldCents, row.reason]).sort(), [[200, "overpayment"], [500, "duplicate_payment"]]);
  assert.deepEqual(await w.cash(), cash);
  await assert.rejects(w.service.applyHeld(w.operator, w.process.id, w.intent.id, {
    client_action_id: "operator-confirmation", note: "Outro pedido",
  }), { statusCode: 409, reason: "client_action_id_reused" });
});

test("retido com dois ingressos usa a data da última alocação necessária", async () => {
  const w = await setup(600, paidAt, registeredAt);
  const process = await w.impound.findProcessById(w.tenantId, w.process.id);
  assert.ok(process);
  w.impound.seedProcessForTests({ ...process, status: "LOTTED" });
  const later = new Date("2027-02-02T12:00:00Z");
  const observed = await applyOnlinePayment(w.runner, { ...w.input, captures: [
    { providerFactKey: "first", grossCents: 440, occurredAt: paidAt },
    { providerFactKey: "second", grossCents: 660, occurredAt: later },
  ] });
  assert.equal(observed.outcome, "applied");
  w.impound.seedProcessForTests({ ...process, status: "ACTIVE_CUSTODY" });
  const receipt = await w.apply();
  assert.equal(receipt.allocations?.length, 2);
  assert.equal(receipt.paidAt, later.toISOString());
  assert.deepEqual(await w.apply(), receipt);
});
