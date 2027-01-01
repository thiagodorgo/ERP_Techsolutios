import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createMemorySettlementUnitRunner, getMemoryManualSettlementStoreForTests } from "../src/modules/charging/charge.repository.js";
import { getMemoryChargeRepositoryForTests } from "../src/modules/charging/charge.service.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { getMemoryFinancialEntryRepositoryForTests } from "../src/modules/financial-entries/financial-entry.service.js";
import { getMemoryFinancialTitleRepositoryForTests, getMemoryFinancialPeriodCloseRepositoryForTests } from "../src/modules/financial-titles/financial-title.service.js";
import { getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundPaymentLedgerSnapshot } from "../src/modules/impound-payments/impound-payment-ledger.service.js";
import { applyOnlinePayment, type OnlinePaymentInput } from "../src/modules/impound-payments/impound-payment.online-apply.js";
import { InMemoryImpoundPaymentRepository } from "../src/modules/impound-payments/impound-payment.repository.js";
import type { TrustedImpoundPayment } from "../src/modules/impound-payments/impound-payment.types.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";
import { StripePaymentAdapter } from "../src/modules/subscription-billing/providers/payment/stripe/stripe.adapter.js";
import type { BillingHttpClient, BillingHttpRequest } from "../src/modules/subscription-billing/providers/http/billing-http.client.js";
import { composePatioSettlement } from "../src/modules/subscription-billing/outbox/channel.runtime.js";

const paidAt = new Date("2027-02-01T01:40:00.000Z");
const registeredAt = new Date("2027-02-02T12:00:00.000Z");

async function world(tenantId: string = randomUUID(), dueCents = 1000) {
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
      tenantId, processId: process.id, amountCents: 1100, currency: "BRL", methods: ["pix"], payerName: "Pagador",
      payerDocument: "00000000000", provider: "stripe", account: connection, actorId: actor.userId, occurredAt: paidAt,
      expiresAt: registeredAt,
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
    method: "pix", registeredAt, captures: [{ providerFactKey: chargeId, grossCents: 1100, occurredAt: paidAt }],
  };
  const entries = (month: string) => getMemoryFinancialEntryRepositoryForTests().findByCompetencia(tenantId, month);
  const read = () => runner.run(tenantId, unit => unit.onlinePayments.read(input, false));
  const acts = () => runner.listSettlementsByProcess(tenantId, process.id);
  return { tenantId, actor, process, impound, yardId, other, account, intent, intents, charges, addCharge, line, runner, input, entries, read, acts };
}

const jan = "2027-01";
const feb = "2027-02";
const mar = "2027-03";
const reJan = { refundId: "re_jan", movementId: "txn_jan", amountCents: 100, refundedAt: "2027-01-31T23:00:00Z" };
const reFeb = { refundId: "re_fev", movementId: "txn_fev", amountCents: 150, refundedAt: "2027-02-15T15:00:00Z" };

async function setup() {
  const w = await world();
  const { tenantId, input, intent, runner, process } = w;
  const port = composePatioSettlement({
    runner, resolveReference: async () => ({ tenantId, intentId: intent.id }),
    findIntent: (tenant, id) => w.intents.findById(tenant, id), now: () => registeredAt,
    async projectConfirmedStripe05bFee() {}, payoutAllocation: "outside_provider",
  });
  const notify = (adjustment: Partial<TrustedImpoundPayment>, externalEventId = "evt_adjustment") =>
    port.reconcileTrustedImpoundPaymentAdjustment!({
      tenantId, intentId: intent.id, externalEventId, externalResourceId: input.providerIntentId,
      provider: "stripe", paidCents: input.grossCents, receivedAt: registeredAt, providerPaidAt: paidAt,
      stripeCharge: { intentId: input.providerIntentId, chargeId: input.chargeId, method: "pix", adjustmentPending: true },
      ...adjustment,
    });
  const refund = (...refunds: typeof reJan[]) => notify({
    refunds, refundedCents: refunds.reduce((sum, row) => sum + row.amountCents, 0),
  });
  const settle = async () => {
    const result = await applyOnlinePayment(runner, input);
    assert.ok(result.outcome === "applied" && result.kind === "settled");
    return result.receipt;
  };
  const swap = () => getMemoryYardRepositoryForTests().updateYard({ tenantId, yardId: w.yardId, financialAccountId: w.other.id });
  const debt = async () => (await w.charges.listCharges({ tenantId, processId: process.id })).find(row => row.id === w.line.id);
  const act = (id: string) => getMemoryManualSettlementStoreForTests().findById(tenantId, id);
  const title = (id: string) => getMemoryFinancialTitleRepositoryForTests().findById(tenantId, id);
  const cash = async () => {
    const entries = (await Promise.all([jan, feb, mar].map(w.entries))).flat();
    return entries.map(row => [row.competencia, row.accountId, (row.direction === "in" ? 1 : -1) * Math.round(row.amount * 100)]);
  };
  return { ...w, notify, refund, settle, swap, debt, act, title, cash };
}

test("T-4 CA-4 BO33a BO33b: devolução parcial reabre o débito e tira 100 da conta A após troca para B", async () => {
  const w = await setup();
  const receipt = await w.settle();
  const original = await w.entries(jan);
  await w.swap();
  const refund = { ...reFeb, amountCents: 100 };
  const outcome = await w.refund(refund);
  assert.equal(outcome, "applied", JSON.stringify((await w.read())?.receipts));
  assert.equal(await w.notify({ refunds: [refund], refundedCents: 100, providerPaidAt: undefined }), "applied");
  assert.deepEqual(await w.cash(), [[jan, w.account.id, 1000], [feb, w.account.id, -100]]);
  assert.deepEqual(await w.entries(jan), original);
  const [out] = await w.entries(feb);
  assert.equal(out.reversalOf, undefined);
  const read = (await w.read())!;
  const event = read.events.find(row => row.kind === "refund")!;
  assert.equal(event.state, "posted");
  assert.equal(event.providerFactKey, refund.refundId);
  assert.deepEqual(await w.runner.run(w.tenantId, unit => unit.onlineMoney.readLinks(w.tenantId, event.id)),
    [{ moneyEventId: read.events.find(row => row.kind === "capture")!.id, serviceCents: 100 }]);
  assert.equal((await w.debt())?.settledAt, undefined);
  assert.equal((await w.title(receipt.titleId))?.status, "cancelled");
  assert.equal((await w.title(receipt.titleId))?.paidAmount, 0);
  assert.equal((await w.act(receipt.settlementId))?.onlineUnlinked, true);
  assert.equal((await w.acts()).length, 1);
  assert.equal(read.intent.status, "funds_held");
  assert.equal(read.intent.appliedCents, 0);
  assert.equal(read.intent.heldCents, 900);
  assert.equal(read.intent.refundedCents, 100);
  assert.equal(read.intent.heldReason, "reversal_remainder");
});

test("T-5 CA-5 BO13 BO23: primeiro aviso em ordem invertida conserva os dois re_ e não cria ato", async () => {
  const w = await setup();
  assert.equal(await w.refund(reFeb, reJan), "applied");
  const first = await w.read();
  await w.swap();
  assert.equal(await w.refund(reJan, reFeb), "applied");
  assert.deepEqual(await w.read(), first);
  assert.deepEqual(await w.cash(), [[jan, w.account.id, 1000], [jan, w.account.id, -100], [feb, w.account.id, -150]]);
  assert.equal((await w.acts()).length, 0);
  assert.equal(first?.intent.heldCents, 750);
  assert.equal(first?.intent.status, "funds_held");
  assert.equal(first?.receipts[0].refundedObservedCents, 250);
  assert.equal(first?.receipts[0].refundedGrossCents, 250);
  assert.equal((await w.debt())?.settledAt, undefined);
});

test("T-5 CA-5 BO45: fevereiro fechado conserva a data real e lança re_fev em 01/03", async () => {
  const w = await setup();
  assert.equal(await w.refund(reJan), "applied");
  await w.swap();
  getMemoryFinancialPeriodCloseRepositoryForTests().setPeriodStatus(w.tenantId, feb, "closed");
  assert.equal(await w.refund(reJan, reFeb), "applied");
  const read = (await w.read())!;
  assert.equal(await w.refund(reFeb, reJan), "applied");
  assert.deepEqual(await w.read(), read);
  assert.deepEqual(await w.cash(), [[jan, w.account.id, 1000], [jan, w.account.id, -100], [mar, w.account.id, -150]]);
  assert.deepEqual(await w.entries(feb), []);
  const event = read.events.find(row => row.providerFactKey === "re_fev")!;
  assert.equal(event.occurredAt.toISOString(), new Date(reFeb.refundedAt).toISOString());
  assert.equal(event.state, "posted");
  assert.equal(event.postingDate, "2027-03-01");
  assert.equal(read.receipts[0].refundedObservedCents, 250);
  assert.equal(read.receipts[0].refundedGrossCents, 250);
  assert.equal(read.intent.heldCents, 750);
});

test("T-5 CA-5 BO46: o vínculo em março reabre a cobrança preservando o título pago e o ingresso de janeiro", async () => {
  const w = await setup();
  const receipt = await w.settle();
  const original = structuredClone(await w.title(receipt.titleId));
  const entries = structuredClone(await w.entries(jan));
  const periods = getMemoryFinancialPeriodCloseRepositoryForTests();
  periods.setPeriodStatus(w.tenantId, jan, "closed");
  periods.setPeriodStatus(w.tenantId, feb, "closed");
  assert.equal(await w.refund(reFeb), "applied");
  assert.deepEqual(await w.title(receipt.titleId), original);
  assert.deepEqual(await w.entries(jan), entries);
  assert.equal((await w.debt())?.settledAt, undefined);
  const act = await w.act(receipt.settlementId);
  assert.deepEqual(act?.receipt, receipt);
  assert.equal(act?.onlineUnlink?.postingDate, "2027-03-01");
  assert.equal(act?.onlineUnlink?.occurredAt.toISOString(), new Date(reFeb.refundedAt).toISOString());
  assert.equal((await w.acts())[0].reversedAt?.getTime(), Date.parse(reFeb.refundedAt));
  assert.deepEqual((await w.read())?.intent.settledChargeIds, []);
  assert.equal(await w.refund(reFeb), "applied");
  assert.deepEqual(await w.act(receipt.settlementId), act);
});

test("T-5 CA-5 BO24: nota viva mantém 250 observados e 100 efetivados, retomada só de re_fev", async t => {
  const w = await setup();
  assert.equal(await w.refund(reJan), "applied");
  const { getMemoryFiscalDocumentRepositoryForTests } = await import("../src/modules/fiscal/fiscal-document.service.js");
  const fiscal = getMemoryFiscalDocumentRepositoryForTests();
  const live = t.mock.method(fiscal, "listByProcessIds", async () => [{ status: "CONFIRMED" }] as never);
  assert.equal(await w.refund(reJan, reFeb), "pending_reconciliation");
  const blocked = (await w.read())!;
  assert.equal(blocked.receipts[0].pendingCode, "fiscal_rito_required");
  assert.equal((await applyOnlinePayment(w.runner, w.input)).outcome, "pending_reconciliation");
  assert.deepEqual(await w.read(), blocked);
  assert.equal(blocked.receipts[0].refundedObservedCents, 250);
  assert.equal(blocked.receipts[0].refundedGrossCents, 100);
  assert.equal(blocked.intent.heldCents, 900);
  assert.equal(blocked.events.find(row => row.providerFactKey === "re_fev")?.state, "observed");
  assert.deepEqual(await w.cash(), [[jan, w.account.id, 1000], [jan, w.account.id, -100]]);
  live.mock.restore();
  assert.equal(await w.refund(reJan, reFeb), "applied");
  const resumed = (await w.read())!;
  assert.equal(resumed.receipts[0].pendingCode, null);
  assert.equal(resumed.receipts[0].refundedGrossCents, 250);
  assert.equal(resumed.intent.heldCents, 750);
  assert.deepEqual(await w.cash(), [[jan, w.account.id, 1000], [jan, w.account.id, -100], [feb, w.account.id, -150]]);
  assert.equal(resumed.events.find(row => row.providerFactKey === "re_fev")?.id,
    blocked.events.find(row => row.providerFactKey === "re_fev")?.id);
});

test("T-5 CA-5: título conciliado impede a desconstituição e a saída", async () => {
  const w = await setup();
  const receipt = await w.settle();
  const entry = (await w.entries(jan))[0];
  const repo = getMemoryFinancialEntryRepositoryForTests();
  const reconciledAt = new Date(reJan.refundedAt);
  const fields = { tenantId: w.tenantId, financialEntryId: entry.id, divergenceType: null, reconciliationRef: null };
  assert.ok(await repo.reconcile({ ...fields, expectedReconciled: false, expectedReconciledAt: null,
    reconciled: true, reconciledAt, reconciledBy: w.actor.userId }));
  assert.equal(await w.refund(reFeb), "pending_reconciliation");
  assert.equal((await w.read())?.receipts[0].pendingCode, "settlement_title_changed");
  assert.equal((await w.act(receipt.settlementId))?.onlineUnlinked, undefined);
  assert.ok((await w.debt())?.settledAt);
  assert.deepEqual(await w.cash(), [[jan, w.account.id, 1000]]);
  assert.ok(await repo.reconcile({ ...fields, expectedReconciled: true, expectedReconciledAt: reconciledAt,
    reconciled: false, reconciledAt: null, reconciledBy: null }));
  assert.equal(await w.refund(reFeb), "applied");
  assert.equal((await w.debt())?.settledAt, undefined);
});
test("T-5 CA-5: a barreira depois da primeira saída desfaz todo o primeiro aviso", async () => {
  const w = await setup();
  const last = { ...reFeb, refundedAt: "9999-12-21T12:00:00Z" };
  const periods = getMemoryFinancialPeriodCloseRepositoryForTests();
  periods.setPeriodStatus(w.tenantId, "9999-12", "closed");
  assert.equal(await w.refund(reJan, last), "pending_reconciliation");
  const blocked = (await w.read())!;
  assert.equal(blocked.receipts[0].pendingCode, "no_open_day");
  assert.equal(blocked.receipts[0].refundedObservedCents, 250);
  assert.equal(blocked.receipts[0].refundedGrossCents, 0);
  assert.deepEqual(blocked.events.map(event => event.state), ["observed", "observed", "observed"]);
  assert.deepEqual(await w.cash(), []);
  assert.equal((await w.acts()).length, 0);
  periods.setPeriodStatus(w.tenantId, "9999-12", "reopened");
  assert.equal(await w.refund(reJan, last), "applied");
  assert.equal((await w.read())?.intent.heldCents, 750);
  assert.equal((await w.entries("9999-12")).length, 1);
});

const dispute = {
  disputed: true, disputeId: "dp_main", disputedCents: 1000, disputedAt: reFeb.refundedAt,
} as const;
const debit = { kind: "debit", movementId: "txn_debit", amountCents: 1000, occurredAt: reFeb.refundedAt } as const;
const credit = { kind: "credit", movementId: "txn_credit", amountCents: 1000, occurredAt: "2027-03-09T14:30:00Z" } as const;

test("T-6 CA-6 BO5 BO25 BO36a: M10 reaplica ao mesmo ingresso e o replay preserva :1 e :2", async () => {
  const w = await setup();
  const first = await w.settle();
  assert.equal(await w.notify(dispute), "applied");
  assert.equal((await w.read())?.intent.status, "disputed");
  assert.equal((await w.read())?.intent.heldCents, 1000);
  assert.equal((await w.debt())?.settledAt, undefined);
  assert.equal((await w.act(first.settlementId))?.onlineUnlink?.reason, "dispute");
  assert.deepEqual(await w.cash(), [[jan, w.account.id, 1000]]);
  await w.swap();
  const won = { ...dispute, disputeResult: "won" as const, disputed: false };
  assert.equal(await w.notify(won, "evt_won"), "applied");
  const after = (await w.read())!;
  assert.equal(await w.notify(won, "evt_replay"), "applied");
  assert.equal(await w.notify(dispute, "evt_late"), "applied");
  assert.deepEqual(await w.read(), after);
  assert.equal(after.intent.status, "settled");
  assert.equal(after.intent.appliedCents, 1000);
  assert.equal(after.receipts[0].disputeResult, "won");
  assert.equal(after.receipts[0].nextActNumber, 3);
  const acts = await Promise.all((await w.acts()).map(row => w.act(row.id)));
  assert.equal(acts.length, 2);
  const [one, two] = acts.sort((a, b) => a!.actNumber! - b!.actNumber!);
  assert.equal(one?.clientActionId, "online:" + after.receipts[0].id + ":1");
  assert.equal(two?.clientActionId, "online:" + after.receipts[0].id + ":2");
  assert.equal(one?.onlineUnlinked, true);
  assert.equal(two?.onlineUnlinked, undefined);
  assert.equal(one?.entryId, two?.entryId);
  assert.deepEqual(two?.allocations, one?.allocations);
  assert.deepEqual(await w.cash(), [[jan, w.account.id, 1000]]);
  assert.ok((await w.debt())?.settledAt);
});

test("T-6 CA-6: débito e crédito comprovados usam a conta A e o novo ato respeita o piso do crédito", async () => {
  const w = await setup();
  await w.settle();
  await w.swap();
  const open = { ...dispute, disputeMovements: [debit] };
  assert.equal(await w.notify(open), "applied");
  assert.equal(await w.notify(open), "applied");
  assert.deepEqual(await w.cash(), [[jan, w.account.id, 1000], [feb, w.account.id, -1000]]);
  const won = { ...open, disputeResult: "won" as const, disputed: false, disputeMovements: [debit, credit] };
  assert.equal(await w.notify(won), "applied");
  assert.equal(await w.notify(won), "applied");
  assert.deepEqual(await w.cash(), [[jan, w.account.id, 1000], [feb, w.account.id, -1000], [mar, w.account.id, 1000]]);
  const read = (await w.read())!;
  const debitEvent = read.events.find(row => row.kind === "dispute_debit")!;
  const creditEvent = read.events.find(row => row.kind === "dispute_credit")!;
  assert.equal(creditEvent.disputeDebitEventId, debitEvent.id);
  assert.equal(read.intent.status, "settled");
  assert.equal(read.intent.refundedCents, 0);
  const current = await w.act((await w.acts()).find(row => !row.reversedAt)!.id);
  assert.equal(current?.postingDate, "2027-03-09");
  assert.equal(current?.allocations?.[0].moneyEventId, creditEvent.id);
});

test("T-6 CA-6 BO36b: perda e devolução com o mesmo movimento e avisos diferentes debitam uma vez", async () => {
  const w = await setup();
  await w.settle();
  const lost = { ...dispute, disputeResult: "lost" as const, disputeMovements: [debit] };
  assert.equal(await w.notify(lost, "evt_dispute"), "applied");
  const refund = { ...reFeb, amountCents: debit.amountCents, movementId: debit.movementId };
  const both = { ...lost, refunds: [refund], refundedCents: refund.amountCents };
  assert.equal(await w.notify(both, "evt_refund"), "applied");
  assert.equal(await w.notify(both, "evt_again"), "applied");
  assert.deepEqual(await w.cash(), [[jan, w.account.id, 1000], [feb, w.account.id, -1000]]);
  const read = (await w.read())!;
  assert.equal(read.events.length, 2);
  assert.equal(read.intent.status, "reversed");
  assert.equal(read.intent.refundedCents, 1000);
  assert.equal(read.receipts[0].refundedGrossCents, 1000);
  assert.equal((await w.acts()).length, 1);
});

test("T-6 CA-6 BO26: depois do arremate só muda o financeiro", async () => {
  const w = await setup();
  const first = await w.settle();
  const title = structuredClone(await w.title(first.titleId));
  const line = structuredClone(await w.debt());
  const process = (await w.impound.findProcessById(w.tenantId, w.process.id))!;
  w.impound.seedProcessForTests({ ...process, status: "AUCTIONED" });
  const auctioned = structuredClone(await w.impound.findProcessById(w.tenantId, w.process.id));
  assert.equal(await w.refund(reFeb), "applied");
  assert.deepEqual(await w.cash(), [[jan, w.account.id, 1000], [feb, w.account.id, -150]]);
  assert.deepEqual(await w.title(first.titleId), title);
  assert.deepEqual(await w.debt(), line);
  assert.deepEqual(await w.impound.findProcessById(w.tenantId, w.process.id), auctioned);
  assert.equal((await w.act(first.settlementId))?.onlineUnlinked, undefined);
  assert.equal((await w.read())?.intent.appliedCents, 850);
});

test("T-6: disputa de duplicado reserva só o duplicado e uma devolução integral preserva o principal", async () => {
  const w = await setup();
  const first = await w.settle();
  await w.swap();
  const chargeId = "ch_dup";
  const duplicate = { ...w.input, chargeId, captures: [{ ...w.input.captures[0], providerFactKey: chargeId }] };
  assert.equal((await applyOnlinePayment(w.runner, duplicate)).outcome, "applied");
  const stripeCharge = { chargeId, intentId: duplicate.providerIntentId, method: "pix", adjustmentPending: true };
  assert.equal(await w.notify({ ...dispute, stripeCharge }), "applied");
  assert.equal((await w.read())?.intent.status, "settled");
  assert.equal((await w.read())?.intent.appliedCents, 1000);
  const full = { ...reFeb, amountCents: 1100 };
  assert.equal(await w.notify({ stripeCharge, refunds: [full], refundedCents: 1100, ...dispute, disputeResult: "lost" }), "applied");
  assert.deepEqual(await w.cash(), [[jan, w.account.id, 1000], [jan, w.other.id, 1000], [feb, w.other.id, -1000]]);
  assert.equal((await w.act(first.settlementId))?.onlineUnlinked, undefined);
  assert.equal((await w.read())?.intent.heldCents, 0);
  assert.equal((await w.read())?.intent.appliedCents, 1000);
});

test("T-6: vitória com dívida maior conserva o saldo e não cria segundo ato", async () => {
  const w = await setup();
  await w.settle();
  assert.equal(await w.notify(dispute), "applied");
  await w.addCharge(200);
  assert.equal(await w.notify({ ...dispute, disputed: false, disputeResult: "won" }), "applied");
  assert.equal((await w.read())?.intent.status, "funds_held");
  assert.equal((await w.read())?.intent.heldCents, 1000);
  assert.equal((await w.acts()).length, 1);
  assert.equal((await w.debt())?.settledAt, undefined);
});

test("T-6: devolução menor que o retido preserva o aplicado", async () => {
  const w = await setup();
  const captures = [
    { providerFactKey: "ch_first", occurredAt: new Date("2027-01-29T12:30:00Z"), grossCents: 600 },
    { providerFactKey: "ch_last", occurredAt: paidAt, grossCents: 500 },
  ];
  const first = await applyOnlinePayment(w.runner, { ...w.input, captures });
  assert.ok(first.outcome === "applied" && first.kind === "settled");
  const extra = { providerFactKey: "ch_over", occurredAt: new Date("2027-02-05T12:00:00Z"), grossCents: 750 };
  assert.equal((await applyOnlinePayment(w.runner, { ...w.input, captures: [...captures, extra], grossCents: 1850 })).outcome, "applied");
  const refund = { ...reFeb, amountCents: 700 };
  const outcome = await w.notify({ paidCents: 1850, refunds: [refund], refundedCents: 700 });
  assert.equal(outcome, "applied", JSON.stringify(await w.read()));
  assert.equal((await w.read())?.intent.heldCents, 50);
  assert.equal((await w.act(first.receipt.settlementId))?.onlineUnlinked, undefined);
  assert.equal((await w.read())?.intent.appliedCents, 1000);
});

test("T-6: primeira contestação sem débito reserva o saldo sem inventar caixa nem ato", async () => {
  const w = await setup();
  assert.equal(await w.notify(dispute), "applied");
  assert.equal((await w.read())?.intent.status, "disputed");
  assert.equal((await w.acts()).length, 0);
  assert.deepEqual(await w.cash(), [[jan, w.account.id, 1000]]);
  assert.equal((await w.debt())?.settledAt, undefined);
});
test("T-6: saída única reparte centavos entre dois ingressos", async () => {
  const w = await setup();
  const captures = [
    { providerFactKey: "ch_first", occurredAt: new Date("2027-01-29T12:30:00Z"), grossCents: 600 },
    { providerFactKey: "ch_last", occurredAt: paidAt, grossCents: 500 },
  ];
  assert.equal((await applyOnlinePayment(w.runner, { ...w.input, captures })).outcome, "applied");
  assert.equal(await w.refund({ ...reFeb, amountCents: 700 }), "applied");
  const read = (await w.read())!;
  const event = read.events.find(row => row.kind === "refund")!;
  const links = await w.runner.run(w.tenantId, unit => unit.onlineMoney.readLinks(w.tenantId, event.id));
  assert.deepEqual(links, [
    { moneyEventId: read.events.find(row => row.providerFactKey === "ch_first")!.id, serviceCents: 600 },
    { moneyEventId: read.events.find(row => row.providerFactKey === "ch_last")!.id, serviceCents: 100 },
  ]);
  assert.deepEqual(await w.cash(), [[jan, w.account.id, 600], [jan, w.account.id, 400], [feb, w.account.id, -700]]);
});

const reApril = {
  refundId: "re_april", movementId: "txn_april", amountCents: 100, refundedAt: "2027-04-06T17:00:00Z",
};
const opened = { ...dispute, disputeMovements: [debit] };
const won = { ...dispute, disputeResult: "won", disputed: false, disputeMovements: [debit, credit] } as const;
const refundedAfterWin = { ...won, refunds: [reApril], refundedCents: 100 };

test("G1 CA-6: vitória anterior ao aviso de abertura lança débito e crédito uma vez", async () => {
  const w = await setup();
  const original = await w.settle();
  const outcome = await w.notify(won, "evt_won_first");
  const after = (await w.read())!;
  assert.deepEqual({
    outcome, entries: await w.cash(), pendingCode: after.receipts[0].pendingCode,
    disputeId: after.receipts[0].disputeId, result: after.receipts[0].disputeResult,
  }, {
    outcome: "applied", entries: [[jan, w.account.id, 1000], [feb, w.account.id, -1000], [mar, w.account.id, 1000]],
    pendingCode: null, disputeId: dispute.disputeId, result: "won",
  });
  assert.equal((await w.act(original.settlementId))?.onlineUnlink?.disputeId, dispute.disputeId);
  assert.equal(after.intent.appliedCents, 1000);
  assert.equal(await w.notify(opened, "evt_open_late"), "applied");
  assert.deepEqual(await w.read(), after);
  assert.equal((await w.acts()).length, 2);
});

test("G2 CA-5/CA-6: crédito de março recompõe o saldo antes da devolução de abril", async () => {
  const w = await setup();
  const outcome = await w.notify(refundedAfterWin, "evt_aggregate");
  const after = (await w.read())!;
  assert.deepEqual({
    outcome, status: after.intent.status, held: after.intent.heldCents, applied: after.intent.appliedCents,
    refundService: after.events.find(row => row.providerFactKey === reApril.refundId)?.serviceCents,
    earlier: await w.cash(),
    april: (await w.entries("2027-04")).map(row => [row.accountId, row.direction, Math.round(row.amount * 100)]),
  }, {
    outcome: "applied", status: "funds_held", held: 900, applied: 0, refundService: 100,
    earlier: [[jan, w.account.id, 1000], [feb, w.account.id, -1000], [mar, w.account.id, 1000]],
    april: [[w.account.id, "out", 100]],
  });
  assert.equal((await w.debt())?.settledAt, undefined);
  assert.equal((await w.acts()).length, 0);
});

test("G3 CA-6: as seis ordens dos avisos convergem ao mesmo razão", async () => {
  const notices = [opened, won, refundedAfterWin];
  const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  for (const order of orders) {
    const w = await setup();
    await w.settle();
    for (const index of order) {
      assert.equal(await w.notify(notices[index], "evt_" + index), "applied", order.join(","));
    }
    const read = (await w.read())!;
    const ids = new Map(read.events.map(event => [event.id, event.kind]));
    const ledger = await Promise.all(read.events.map(async event => ({
      kind: event.kind, state: event.state, postingDate: event.postingDate, service: event.serviceCents,
      debit: event.disputeDebitEventId && ids.get(event.disputeDebitEventId),
      sources: (await w.runner.run(w.tenantId, unit => unit.onlineMoney.readLinks(w.tenantId, event.id)))
        .map(link => [ids.get(link.moneyEventId), link.serviceCents]),
    })));
    assert.deepEqual(ledger.sort((a, b) => a.postingDate!.localeCompare(b.postingDate!)), [
      { kind: "capture", state: "posted", postingDate: "2027-01-31", service: 1000, debit: undefined, sources: [] },
      { kind: "dispute_debit", state: "posted", postingDate: "2027-02-15", service: 1000, debit: undefined, sources: [["capture", 1000]] },
      { kind: "dispute_credit", state: "posted", postingDate: "2027-03-09", service: 1000, debit: "dispute_debit", sources: [] },
      { kind: "refund", state: "posted", postingDate: "2027-04-06", service: 100, debit: undefined, sources: [["dispute_credit", 100]] },
    ], order.join(","));
    assert.equal(read.intent.status, "funds_held");
    assert.equal(read.intent.heldCents, 900);
    assert.equal(read.intent.appliedCents, 0);
    assert.equal((await w.debt())?.settledAt, undefined);
  }
});

test("G4 CA-5/CA-6: perda agregada faz dois débitos e uma devolução distinta sem duplicar o débito compartilhado", async () => {
  const w = await setup();
  await w.settle();
  const first = { ...debit, amountCents: 400 };
  const second = { ...debit, movementId: "txn_second_debit", amountCents: 300, occurredAt: credit.occurredAt };
  const sameDebit = { ...reFeb, amountCents: first.amountCents, movementId: first.movementId };
  const lost = {
    ...dispute, disputeResult: "lost", disputed: false, disputedCents: 700, disputeMovements: [second, first],
    refunds: [reApril, sameDebit], refundedCents: 500,
  } as const;
  assert.equal(await w.notify(lost), "applied");
  const read = (await w.read())!;
  assert.equal(await w.notify(lost, "evt_replay"), "applied");
  assert.deepEqual(await w.read(), read);
  assert.deepEqual(await w.cash(), [[jan, w.account.id, 1000], [feb, w.account.id, -400], [mar, w.account.id, -300]]);
  assert.equal((await w.entries("2027-04"))[0]?.amount, 1);
  assert.equal(read.events.length, 4);
  assert.equal(read.intent.heldCents, 200);
  assert.equal((await w.debt())?.settledAt, undefined);
});

test("G5 CA-6: crédito parcial no mesmo instante consome somente o saldo do débito que o precede", async () => {
  const w = await setup();
  await w.settle();
  const tiedCredit = { ...credit, movementId: "txn_a_partial_credit", amountCents: 400, occurredAt: debit.occurredAt };
  const laterDebit = { ...debit, movementId: "txn_later_debit", amountCents: 200, occurredAt: credit.occurredAt };
  const firstDebit = { ...debit, amountCents: 800 };
  const remainder = { ...credit, amountCents: 400, movementId: "txn_remainder", occurredAt: reApril.refundedAt };
  const lastCredit = { ...credit, movementId: "txn_last_credit", amountCents: 200, occurredAt: reApril.refundedAt };
  assert.equal(await w.notify({ ...won, disputedCents: 1000, disputeMovements: [lastCredit, remainder, laterDebit, tiedCredit, firstDebit] }), "applied");
  const read = (await w.read())!;
  const byMovement = (id: string) => read.events.find(row => row.providerMovementId === id)!;
  assert.equal(byMovement(tiedCredit.movementId).disputeDebitEventId, byMovement(debit.movementId).id);
  assert.equal(byMovement(tiedCredit.movementId).serviceCents, 400);
  assert.equal(byMovement(remainder.movementId).disputeDebitEventId, byMovement(debit.movementId).id);
  assert.equal(byMovement(remainder.movementId).serviceCents, 400);
  assert.equal(byMovement(lastCredit.movementId).disputeDebitEventId, byMovement(laterDebit.movementId).id);
  assert.equal(byMovement(lastCredit.movementId).serviceCents, 200);
  assert.equal(read.intent.appliedCents, 1000);
  assert.equal(read.intent.refundedCents, 0);
});

test("G6 CA-6: a reconsulta aceita crédito parcial comprovado e reconhece a parcela seguinte", async () => {
  const w = await setup();
  const epoch = (value: string) => Date.parse(value) / 1000;
  const pi = "pi_patio";
  const ch = "ch_patio";
  const binding = { currency: "brl", payment_intent: pi };
  const capture = { id: "txn_capture", source: ch, amount: 1100, currency: "brl", created: paidAt.getTime() / 1000 };
  const charge = { ...binding, id: ch, paid: true, captured: true, amount_captured: 1100, amount_refunded: 100,
    disputed: true, balance_transaction: capture, payment_method_details: { type: "pix" } };
  const intent = { id: pi, currency: "brl", status: "succeeded", amount: 1100, amount_received: 1100,
    metadata: { external_reference: w.input.reference }, latest_charge: charge };
  const providerDispute = { ...binding, id: dispute.disputeId, charge: ch, status: "won", amount: 1000,
    created: epoch(dispute.disputedAt), balance_transactions: [
      { id: "txn_z_debit", source: dispute.disputeId, currency: "brl", amount: -1000, created: epoch(debit.occurredAt) },
      { id: "txn_a_credit", source: dispute.disputeId, currency: "brl", amount: 400, created: epoch(debit.occurredAt) },
    ] };
  const providerRefund = { ...binding, id: reApril.refundId, charge: ch, status: "succeeded", amount: 100,
    balance_transaction: { id: reApril.movementId, source: reApril.refundId, currency: "brl", amount: -100,
      created: epoch(reApril.refundedAt) } };
  const eventId = "evt_won";
  const resources = new Map<string, object>([
    ["/payment_intents/" + pi, intent], ["/charges/" + ch, charge], ["/disputes/" + dispute.disputeId, providerDispute],
    ["/events/" + eventId, { id: eventId, type: "charge.dispute.closed", data: { object: providerDispute } }],
    ["/checkout/sessions", { data: [], has_more: false }], ["/refunds", { data: [providerRefund], has_more: false }],
  ]);
  const http = {
    async request(request: BillingHttpRequest) {
      const payload = resources.get(new URL(request.path, "https://example.invalid").pathname);
      return { status: payload ? 200 : 404, headers: {}, async json<T>() { return payload as T; }, async text() { return ""; } };
    },
  } satisfies Pick<BillingHttpClient, "request">;
  const stripe = new StripePaymentAdapter(http as BillingHttpClient, async () => "test-secret");
  const notify = async () => {
    const { disputeId, disputedAt, disputedCents, disputed, disputeResult, disputeMovements, refunds, refundedCents } =
      await stripe.getCharge(pi, { externalReference: w.input.reference, externalEventId: eventId });
    return w.notify({ disputeId, disputedAt, disputedCents, disputed, disputeResult, disputeMovements, refunds, refundedCents });
  };

  assert.equal(await notify(), "applied");
  assert.equal((await w.read())?.intent.heldCents, 300);
  assert.deepEqual((await w.entries("2027-02")).map(row => [row.direction, row.amount]).sort(), [["in", 4], ["out", 10]]);
  providerDispute.balance_transactions.push({
    id: "txn_remaining_credit", source: dispute.disputeId, currency: "brl", amount: 600, created: epoch(reApril.refundedAt) + 1,
  });
  assert.equal(await notify(), "applied");
  const after = (await w.read())!;
  assert.equal(after.intent.heldCents, 900);
  assert.equal(after.intent.refundedCents, 100);
  assert.equal(after.intent.appliedCents, 0);
  assert.equal((await w.debt())?.settledAt, undefined);
  assert.equal(await notify(), "applied");
  assert.deepEqual(await w.read(), after);
});
