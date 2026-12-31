import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateMonthlyReceipts,
  type MonthlyCounterSettlement,
  type MonthlyOnlineReceipt,
  type MonthlyReceiptEvent,
  type MonthlyReceiptInput,
} from "../src/modules/reports/monthly-authority.receipts.js";
import { randomUUID } from "node:crypto";
import { createMemorySettlementUnitRunner, getMemoryManualSettlementStoreForTests } from "../src/modules/charging/charge.repository.js";
import { createMemoryChargeService, getMemoryChargeRepositoryForTests } from "../src/modules/charging/charge.service.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundPaymentLedgerSnapshot } from "../src/modules/impound-payments/impound-payment-ledger.service.js";
import { applyOnlinePayment, type OnlinePaymentInput } from "../src/modules/impound-payments/impound-payment.online-apply.js";
import { InMemoryImpoundPaymentRepository } from "../src/modules/impound-payments/impound-payment.repository.js";
import type { TrustedImpoundPayment } from "../src/modules/impound-payments/impound-payment.types.js";
import { composePatioSettlement } from "../src/modules/subscription-billing/outbox/channel.runtime.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";
import { civilMonthRangeUtc } from "../src/modules/reports/report.validators.js";

const timeZone = "America/Sao_Paulo";
const months = ["2026-11", "2026-12", "2027-01"];
const november = new Date("2026-11-10T15:00:00Z");
const december = new Date("2026-12-05T15:00:00Z");
const january = new Date("2027-01-08T15:00:00Z");
const decemberHeld = new Date("2026-12-02T15:00:00Z");
const yardA = "A";
const yardB = "B";
type Act = MonthlyOnlineReceipt["acts"][number];

function event(kind: "capture" | "refund" | "dispute_debit", id: string, occurredAt: Date, serviceCents: bigint): MonthlyReceiptEvent {
  return { id, kind, occurredAt, serviceCents, effectiveAt: occurredAt };
}

function credit(id: string, occurredAt: Date, serviceCents: bigint, disputeDebitEventId: string): MonthlyReceiptEvent {
  return { id, kind: "dispute_credit", occurredAt, serviceCents, effectiveAt: occurredAt, disputeDebitEventId };
}

function act(moneyEventId: string, serviceCents: bigint, options: Partial<Act> = {}): Act {
  return {
    id: "act-1", actNumber: 1, clientActionId: "online:receipt:1", paidAt: november,
    createdAt: november, yardId: yardA, allocations: [{ moneyEventId, serviceCents }], ...options,
  };
}

function receipt(options: Partial<MonthlyOnlineReceipt> = {}): MonthlyOnlineReceipt {
  return {
    id: "receipt", processId: "process", appliedServiceCents: 10_000n, isDuplicate: false, pendingCode: null,
    events: [event("capture", "capture", november, 15_000n)], acts: [act("capture", 10_000n)], unlinks: [], ...options,
  };
}

function counter(id: string, paidAt: Date, amount: string): MonthlyCounterSettlement {
  return { id, processId: "process", paidAt, amount, yardId: yardA };
}

function project(input: MonthlyReceiptInput, month: string, yardId?: string) {
  return calculateMonthlyReceipts(input, civilMonthRangeUtc(month, timeZone), yardId);
}

function totals(input: MonthlyReceiptInput, yardId?: string): readonly bigint[] {
  const results = months.map(month => project(input, month, yardId));
  assert.deepEqual(results.map(result => result.coverage.receiptCount), [0, 0, 0]);
  return results.map(result => result.totalCents);
}

test("T-MO-13 R1: sobra da captura fica retida; somente o rateio aplicado entra", () => {
  assert.deepEqual(totals({ onlineReceipts: [receipt()] }), [10_000n, 0n, 0n]);
});

test("T-MO-13 R2: saída vinculada ao ingresso aplicado consome o retido do mesmo recibo", () => {
  const outflow = { ...event("refund", "refund", december, 5_000n), ingressEventId: "capture" };
  const events = [outflow, event("capture", "retained", november, 5_000n), event("capture", "capture", november, 10_000n)];
  assert.deepEqual(totals({ onlineReceipts: [receipt({ events })] }), [10_000n, 0n, 0n]);
});

test("T-MO-13 ORQ-3 R2: retido de recibo duplicado da mesma intenção não cobre a saída do principal", () => {
  const principal = receipt({
    appliedServiceCents: 8_000n,
    events: [event("capture", "capture", november, 10_000n), event("refund", "principal-refund", december, 2_000n)],
  });
  const duplicate = receipt({
    id: "duplicate", appliedServiceCents: 0n, isDuplicate: true, acts: [],
    events: [event("capture", "duplicate-capture", november, 5_000n), event("refund", "duplicate-refund", december, 5_000n)],
  });
  assert.deepEqual(totals({ onlineReceipts: [duplicate, principal] }), [10_000n, -2_000n, 0n]);
});

test("T-MO-13 R3: ato held usa a criação da baixa em dezembro", () => {
  const held = receipt({
    events: [event("capture", "capture", november, 10_000n)],
    acts: [act("capture", 10_000n, { clientActionId: "held:confirmation", createdAt: decemberHeld })],
  });
  assert.deepEqual(totals({ onlineReceipts: [held] }), [0n, 10_000n, 0n]);
});

test("T-MO-13 R4: desvinculação devolve todo o aplicado ao retido antes da saída que a dispara", () => {
  const refunded = receipt({
    appliedServiceCents: 0n,
    events: [event("refund", "refund", december, 7_000n), ...receipt().events],
    unlinks: [{ settlementId: "act-1", reason: "refund", triggerMoneyEventId: "refund", occurredAt: december }],
  });
  const result = project({ onlineReceipts: [refunded] }, "2026-12");
  assert.deepEqual(result.contributions.map(row => row.amountCents), [-10_000n]);
  assert.deepEqual(totals({ onlineReceipts: [refunded] }), [10_000n, -10_000n, 0n]);
});

test("T-MO-13 R5: sem desvinculação, sai do aplicado somente o que excede o retido", () => {
  const refund = event("refund", "refund", december, 7_000n);
  const closed = receipt({ appliedServiceCents: 8_000n, events: [refund, ...receipt().events] });
  assert.deepEqual(totals({ onlineReceipts: [closed] }), [10_000n, -2_000n, 0n]);
});

function wonDispute(creditAt: Date): MonthlyOnlineReceipt {
  const creditId = "a-credit";
  const debitId = "z-debit";
  return receipt({
    events: [
      credit(creditId, creditAt, 10_000n, debitId),
      event("dispute_debit", debitId, december, 10_000n),
      event("capture", "capture", november, 10_000n),
    ],
    acts: [
      act(creditId, 10_000n, { id: "act-2", actNumber: 2, paidAt: creditAt, createdAt: creditAt }),
      act("capture", 10_000n),
    ],
    unlinks: [{ settlementId: "act-1", reason: "dispute", occurredAt: december }],
  });
}

test("T-MO-13 R6: disputa ganha reaplica novo ato na data do crédito", () => {
  const input = { onlineReceipts: [wonDispute(january)] };
  assert.deepEqual(totals(input), [10_000n, -10_000n, 10_000n]);
  assert.deepEqual(project(input, "2026-12").contributions.map(row => row.amountCents), [-10_000n]);
});

test("T-MO-13 ORQ-2 R6: novo ato empatado com desvinculação desfaz o ato anterior primeiro", () => {
  const won = wonDispute(december);
  const reversed = { ...won, events: [...won.events].reverse(), acts: [...won.acts].reverse() };
  for (const online of [won, reversed]) {
    const input = { onlineReceipts: [online] };
    assert.deepEqual(totals(input), [10_000n, 0n, 0n]);
    assert.deepEqual(project(input, "2026-12").contributions.map(row => row.amountCents), [-10_000n, 10_000n]);
  }
});

test("T-MO-13 ORQ-2: crédito de 400 empatado restaura o débito vinculado de 800", () => {
  const input = { onlineReceipts: [receipt({
    appliedServiceCents: 200n, acts: [act("capture", 1_000n)],
    events: [
      credit("a-credit", december, 400n, "z-debit"),
      event("dispute_debit", "z-debit", december, 800n),
      event("capture", "capture", november, 1_000n),
    ],
  })] };
  const [online] = input.onlineReceipts;
  for (const events of [online.events, [...online.events].reverse()]) {
    assert.deepEqual(totals({ onlineReceipts: [{ ...online, events }] }), [1_000n, -800n, 0n]);
  }
});

for (const refundFirst of [false, true]) {
  test(`T-MO-13 J1-1 ORQ-2: baixa precede devolução empatada (${refundFirst ? "devolução primeiro na entrada" : "captura primeiro na entrada"})`, () => {
    const capture = event("capture", "z-capture", november, 1_000n);
    const refund = {
      ...event("refund", "a-refund", november, 150n),
      effectiveAt: new Date(november.getTime() + 2),
    };
    for (const createdAt of [new Date(november.getTime() + 1), null]) {
      const closed = receipt({
        appliedServiceCents: 850n,
        events: refundFirst ? [refund, capture] : [capture, refund],
        acts: [act(capture.id, 1_000n, { createdAt })],
      });
      const result = project({ onlineReceipts: [closed] }, "2026-11");
      assert.equal(result.totalCents, 850n);
      assert.deepEqual(result.contributions.map(row => row.amountCents), [1_000n, -150n]);
      assert.deepEqual(result.coverage, { partial: false, receiptCount: 0, counterSettlementCount: 0 });
    }
  });
}

test("T-MO-13 R7: balcão estorna integralmente a baixa original e inclui a nova baixa", () => {
  const first = { ...counter("first", new Date("2026-11-20T15:00:00Z"), "100.00"),
    reversal: { occurredAt: new Date("2026-12-03T15:00:00Z") } };
  const second = counter("second", new Date("2026-12-04T15:00:00Z"), "80.00");
  assert.deepEqual(totals({ counterSettlements: [first, second] }), [10_000n, -2_000n, 0n]);
});

test("T-MO-13 R8: corte exclusivo à meia-noite de São Paulo usa paid_at", () => {
  const before = { ...counter("before", new Date("2026-12-01T02:59:59.999Z"), "10.00"), postingDate: "2026-12-01" };
  const at = { ...counter("at", new Date("2026-12-01T03:00:00.000Z"), "20.00"), postingDate: "2026-11-30" };
  assert.deepEqual(totals({ counterSettlements: [before, at] }), [1_000n, 2_000n, 0n]);
});

test("T-MO-13 ORQ-3 R9: ato on-line ligado ao primeiro ingresso conserva pátio A após troca para B", () => {
  const transferAt = new Date("2026-11-20T15:00:00Z");
  const firstAt = new Date("2026-11-15T15:00:00Z");
  const first = { ...event("capture", "first", firstAt, 4_000n), yardId: yardA, entryId: "first-entry" };
  const later = { ...event("capture", "later", transferAt, 1_000n), yardId: yardA, entryId: "later-entry" };
  const firstAct = { ...act("first", 4_000n, { paidAt: firstAt, createdAt: firstAt }), entryId: first.entryId };
  const moved = {
    ...receipt({ appliedServiceCents: 4_000n, events: [later, first], acts: [firstAct] }),
    currentYardId: yardB,
  };
  const settled = { ...counter("counter", firstAt, "40.00"), currentYardId: yardB };
  for (const input of [{ onlineReceipts: [moved] }, { counterSettlements: [settled] }]) {
    assert.deepEqual(totals(input, yardA), [4_000n, 0n, 0n]);
    assert.deepEqual(totals(input, yardB), [0n, 0n, 0n]);
  }
});

test("T-MO-13 R10: saldo reconstituído de 10.000 diverge dos 9.000 gravados", () => {
  const result = project({ onlineReceipts: [receipt({ appliedServiceCents: 9_000n })] }, "2026-11");
  assert.equal(result.totalCents, 0n);
  assert.deepEqual(result.contributions, []);
  assert.deepEqual(result.coverage, { partial: true, receiptCount: 1, counterSettlementCount: 0 });
});

test("T-MO-13 ORQ-1: ajuste observado de 150 sinaliza apenas fevereiro; janeiro conserva 1.000", () => {
  const paidAt = new Date("2027-02-01T02:59:59.999Z");
  const pendingAt = new Date("2027-02-15T15:00:00Z");
  const pending = { ...event("refund", "pending", pendingAt, 150n), effectiveAt: null, serviceCents: null };
  const input = { onlineReceipts: [receipt({
    pendingCode: "settlement_title_changed", appliedServiceCents: 1_000n,
    events: [pending, event("capture", "capture", paidAt, 1_000n)],
    acts: [act("capture", 1_000n, { paidAt, createdAt: paidAt })],
  })] };
  const jan = project(input, "2027-01");
  const feb = project(input, "2027-02");
  assert.deepEqual([jan.totalCents, feb.totalCents], [1_000n, 0n]);
  assert.deepEqual([jan.coverage.receiptCount, feb.coverage.receiptCount], [0, 1]);
  assert.deepEqual([jan.coverage.partial, feb.coverage.partial], [false, true]);
});

test("T-MO-13 E2: falta de data da baixa comprovada omite o recibo e conta a lacuna", () => {
  const undated = receipt({ acts: [act("capture", 10_000n, { paidAt: null })] });
  const result = project({ onlineReceipts: [undated] }, "2026-11");
  assert.equal(result.totalCents, 0n);
  assert.equal(result.coverage.receiptCount, 1);
});


async function receiptWorld(accountKind: "cash" | "bank") {
  const tenantId = randomUUID();
  const actorId = randomUUID();
  const impound = getMemoryImpoundRepositoryForTests();
  const profileId = randomUUID();
  const process = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata",
    tenantId, actorId, serviceOrderId: randomUUID(), profileId, completedAt: january,
    originAuthority: "Autoridade", unidentifiedReason: "Aguardando vistoria",
  });
  impound.seedProcessForTests({ ...process, status: "ACTIVE_CUSTODY", enteredAt: january });
  const account = await getMemoryFinancialAccountRepositoryForTests().create({
    tenantId, name: "Conta", kind: accountKind, currency: "BRL", openingBalance: 0, status: "active",
  });
  const yards = getMemoryYardRepositoryForTests();
  const yard = await yards.createYard({
    tenantId, name: "Pátio", address: "Rua", branchId: randomUUID(), timezone: timeZone,
  });
  await yards.updateYard({ tenantId, yardId: yard.id, financialAccountId: account.id });
  const area = await yards.createArea({ tenantId, yardId: yard.id, kind: "BLOCK", name: "Quadra" });
  const spot = await yards.createSpot({ tenantId, areaId: area.id, code: "V1" });
  await impound.assignSpotAtomic({ tenantId, processId: process.id, spotId: spot.id, occurredAt: january });
  const charges = getMemoryChargeRepositoryForTests();
  await charges.createManualCharge({
    tenantId, actorId, processId: process.id, kind: "ADDITIONAL", quantity: "1.00",
    totalAmount: "10.00", unitAmount: "10.00", currency: "BRL", occurredAt: january,
  });
  charges.setProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS" });
  impound.seedVoidFinancialFactsForTests(tenantId, process.id, { hasIssuedCharge: true });
  return { tenantId, actorId, impound, process, yard, yards, charges, account };
}

async function writeOnlineReceipt(
  kind: "refund" | "dispute_debit",
  auctioned: boolean,
  laterRefund?: { extra?: { at: Date; cents: number }; captureAt: Date; refundAt: Date; receivedAt: Date; setTime: (at: Date) => void },
): Promise<MonthlyOnlineReceipt> {
  const { tenantId, actorId, impound, process, yard, yards, charges, account } = await receiptWorld("bank");
  const intents = new InMemoryImpoundPaymentRepository({
    async findYardAccount(org, yardId) { return org === tenantId && yardId === yard.id ? account : undefined; },
    async processState() { return { processStatus: "ACTIVE_CUSTODY" }; },
    async settleableDue() { return { dueCents: 1_000, overAccruedUnreconciled: false, currency: "BRL" }; },
  });
  const connection = { scope: "organization", connectionId: randomUUID() } as const;
  const intent = await intents.withProcessLock(tenantId, process.id, async scope => {
    const created = await scope.insertIntent({
      tenantId, processId: process.id, amountCents: 1_100, currency: "BRL", methods: ["pix"],
      payerName: "Pagador", payerDocument: "00000000000", provider: "stripe", account: connection,
      actorId, occurredAt: january, expiresAt: new Date(january.getTime() + 60_000),
    });
    await scope.insertRef({ intentId: created.id, tenantId, provider: "stripe", account: connection, watch: "open" });
    const ledger = {
      id: randomUUID(), tenantId, yardId: yard.id, intentId: created.id, operation: "charge:pix", provider: "stripe",
      externalReference: "pcl_" + created.id, currency: "BRL", amountCents: 1_100, serviceDueCents: 1_000,
    } as ImpoundPaymentLedgerSnapshot;
    await scope.enqueue({ tenantId, intentId: created.id, kind: "patio_charge_create", reference: "patio:" + created.id, ledgers: [ledger] });
    return created;
  });
  assert.ok(intent);
  const runner = createMemorySettlementUnitRunner(charges, impound,
    async () => ({ examined: false, accrued: 0, errors: 0 }), undefined, yards, undefined, undefined, intents);
  const chargeId = "ch_" + randomUUID();
  const input: OnlinePaymentInput = {
    intentId: intent.id, tenantId, provider: "stripe", chargeId, reference: "patio:" + intent.id,
    providerIntentId: "pi_" + randomUUID(), account: connection, grossCents: 1_100, method: "pix",
    registeredAt: january, captures: [{ providerFactKey: chargeId, grossCents: 1_100, occurredAt: january }],
  };
  const initial = await applyOnlinePayment(runner, input);
  assert.ok(initial.outcome === "applied" && initial.kind === "settled");
  if (auctioned) {
    const current = await impound.findProcessById(tenantId, process.id);
    assert.ok(current);
    impound.seedProcessForTests({ ...current, status: "AUCTIONED" });
  }
  let grossCents = input.grossCents;
  if (laterRefund) {
    laterRefund.setTime(laterRefund.captureAt);
    const extra = laterRefund.extra;
    const overCents = extra ? 1_760 - extra.cents : 750;
    grossCents += overCents + (extra?.cents ?? 0);
    const increment = await applyOnlinePayment(runner, {
      ...input, grossCents, registeredAt: laterRefund.captureAt,
      captures: [
        ...input.captures,
        { providerFactKey: "ch_over", grossCents: overCents, occurredAt: laterRefund.captureAt },
        ...(extra ? [{ providerFactKey: "ch_extra", grossCents: extra.cents, occurredAt: extra.at }] : []),
      ],
    });
    assert.equal(increment.outcome, "applied");
    laterRefund.setTime(laterRefund.receivedAt);
  }
  const receivedAt = laterRefund?.receivedAt ?? january;
  const occurredAt = (laterRefund?.refundAt ?? january).toISOString();
  const refundedCents = laterRefund?.extra ? 1_710 : laterRefund ? 700 : 150;
  const adjustment: TrustedImpoundPayment = {
    tenantId, intentId: intent.id, externalEventId: "evt_adjustment", externalResourceId: input.providerIntentId,
    provider: "stripe", paidCents: grossCents, receivedAt, providerPaidAt: january,
    stripeCharge: { intentId: input.providerIntentId, chargeId, method: "pix", adjustmentPending: true },
    ...(kind === "refund"
      ? { refundedCents, refunds: [{ refundId: "re_refund", movementId: "txn_refund", amountCents: refundedCents, refundedAt: occurredAt }] }
      : { disputed: true, disputeId: "dp_main", disputedCents: 150, disputedAt: occurredAt,
          disputeMovements: [{ kind: "debit", movementId: "txn_debit", amountCents: 150, occurredAt }] }),
  };
  const port = composePatioSettlement({
    runner, resolveReference: async () => ({ tenantId, intentId: intent.id }),
    findIntent: (tenant, id) => intents.findById(tenant, id), now: () => receivedAt,
    async projectConfirmedStripe05bFee() {}, payoutAllocation: "outside_provider",
  });
  assert.equal(await port.reconcileTrustedImpoundPaymentAdjustment!(adjustment), "applied");
  const data = await runner.run(tenantId, unit => unit.onlinePayments.read(input, false));
  const stored = await getMemoryManualSettlementStoreForTests().findById(tenantId, initial.receipt.settlementId);
  assert.ok(data && stored?.allocations && stored.actNumber != null);
  const [written] = data.receipts;
  assert.ok(written);
  if (laterRefund) assert.equal(written.heldCents, 50);
  return {
    id: written.id, processId: process.id, pendingCode: written.pendingCode, isDuplicate: written.isDuplicate,
    appliedServiceCents: BigInt(written.appliedCents),
    events: data.events.map(row => {
      assert.ok(row.state !== "observed");
      const common = {
        id: row.id, occurredAt: row.occurredAt,
        effectiveAt: row.effectiveAt,
        serviceCents: BigInt(row.serviceCents),
      };
      if (row.kind === "dispute_credit") {
        assert.ok(row.disputeDebitEventId);
        return { ...common, kind: row.kind, disputeDebitEventId: row.disputeDebitEventId };
      }
      return { ...common, kind: row.kind };
    }),
    acts: [{
      id: stored.id, actNumber: stored.actNumber, clientActionId: stored.clientActionId,
      paidAt: stored.paidAt, createdAt: stored.createdAt, yardId: yard.id,
      allocations: stored.allocations.map(row => ({ moneyEventId: row.moneyEventId, serviceCents: BigInt(row.serviceCents) })),
    }],
    unlinks: stored.onlineUnlink ? [stored.onlineUnlink] : [],
  };
}

for (const scenario of [
  { name: "J1-1 baixa e devolução em AUCTIONED", kind: "refund", auctioned: true, movements: [1_000n, -150n] },
  { name: "J1-2 baixa e disputa sem desvinculação em AUCTIONED", kind: "dispute_debit", auctioned: true, movements: [1_000n, -150n] },
  { name: "baixa e disputa com desvinculação", kind: "dispute_debit", auctioned: false, movements: [1_000n, -1_000n] },
  { name: "baixa e devolução com desvinculação", kind: "refund", auctioned: false, movements: [1_000n, -1_000n] },
] as const) {
  test(`T-MO-13 ORQ-2: ${scenario.name} nas duas ordens`, async context => {
    context.mock.timers.enable({ apis: ["Date"], now: january });
    const written = await writeOnlineReceipt(scenario.kind, scenario.auctioned);
    assert.equal(written.pendingCode, null);
    assert.equal(written.unlinks.length, scenario.auctioned ? 0 : 1);
    assert.equal(written.appliedServiceCents, scenario.auctioned ? 850n : 0n);
    for (const events of [written.events, [...written.events].reverse()]) {
      const result = project({ onlineReceipts: [{ ...written, events }] }, "2027-01");
      assert.equal(result.totalCents, written.appliedServiceCents);
      assert.deepEqual(result.contributions.map(row => row.amountCents), scenario.movements);
      assert.equal(result.coverage.partial, false);
    }
  });
}

for (const cents of [10, 1_750]) {
  for (const offset of [-1, 0, 1]) {
    test(`T-MO-07 J1-01: captura de ${cents}, devolução com diferença de ${offset} ms`, async context => {
      context.mock.timers.enable({ apis: ["Date"], now: january });
      const at = new Date("2027-02-15T15:00:00Z");
      const captureAt = new Date("2027-02-18T12:00:00Z");
      const refundAt = new Date(at.getTime() + offset);
      const receivedAt = new Date("2027-02-19T12:00:00Z");
      const written = await writeOnlineReceipt("refund", false, {
        extra: { at, cents }, captureAt, refundAt, receivedAt, setTime: time => context.mock.timers.setTime(time.getTime()),
      });
      assert.equal(written.pendingCode, null);
      const [act] = written.acts;
      const initial = written.events.find(row => row.occurredAt?.getTime() === january.getTime());
      const extra = written.events.find(row => row.kind === "capture" && row.occurredAt?.getTime() === at.getTime());
      const refund = written.events.find(row => row.kind === "refund");
      assert.ok(act?.yardId && initial && extra && refund);
      assert.deepEqual(act.allocations, [{ moneyEventId: initial.id, serviceCents: 1_000n }]);
      assert.equal(written.appliedServiceCents, 1_000n);
      assert.deepEqual(written.unlinks, []);
      assert.equal(extra.serviceCents, BigInt(cents));
      assert.deepEqual(extra.effectiveAt, captureAt);
      assert.deepEqual(refund.occurredAt, refundAt);
      assert.deepEqual(refund.effectiveAt, receivedAt);
      assert.equal(refund.serviceCents, 1_710n);
      const coverage = { partial: false, receiptCount: 0, counterSettlementCount: 0 };
      // Percorre as 24 permutações dos quatro eventos do gravador.
      assert.equal(written.events.length, 4);
      for (const first of written.events) {
        for (const second of written.events) {
          if (first === second) continue;
          const rest = written.events.filter(row => row !== first && row !== second);
          for (const tail of [rest, [...rest].reverse()]) {
            const input = { onlineReceipts: [{ ...written, events: [first, second, ...tail] }] };
            assert.deepEqual(project(input, "2027-01"), {
              totalCents: written.appliedServiceCents, coverage,
              contributions: [{
                processId: written.processId, yardId: act.yardId, at: january, amountCents: written.appliedServiceCents,
              }],
            });
            assert.deepEqual(project(input, "2027-02"), { totalCents: 0n, contributions: [], coverage });
          }
        }
      }
    });
  }
}

test("T-MO-07 J1-3: devolução tardia do excedente retido preserva a baixa de janeiro nas duas ordens", async context => {
  context.mock.timers.enable({ apis: ["Date"], now: january });
  const captureAt = new Date("2027-02-18T12:00:00Z");
  const refundAt = new Date("2027-02-15T15:00:00Z");
  const receivedAt = new Date("2027-02-19T12:00:00Z");
  const written = await writeOnlineReceipt("refund", false, {
    captureAt, refundAt, receivedAt, setTime: at => context.mock.timers.setTime(at.getTime()),
  });

  assert.equal(written.pendingCode, null);
  assert.deepEqual(written.unlinks, []);
  assert.equal(written.appliedServiceCents, 1_000n);
  const [settlement] = written.acts;
  const capture = written.events.find(row => row.kind === "capture" && row.occurredAt?.getTime() === january.getTime());
  const excess = written.events.find(row => row.kind === "capture" && row.occurredAt?.getTime() === captureAt.getTime());
  const refund = written.events.find(row => row.kind === "refund");
  assert.ok(settlement?.yardId && capture && excess && refund);
  assert.deepEqual(settlement.allocations, [{ moneyEventId: capture.id, serviceCents: written.appliedServiceCents }]);
  assert.deepEqual(excess.effectiveAt, captureAt);
  assert.equal(excess.serviceCents, 750n);
  assert.deepEqual(refund.occurredAt, refundAt);
  assert.deepEqual(refund.effectiveAt, receivedAt);
  assert.equal(refund.serviceCents, 700n);

  const results = [written.events, [...written.events].reverse()].map(events => {
    const input = { onlineReceipts: [{ ...written, events }] };
    return [project(input, "2027-01"), project(input, "2027-02")];
  });
  const coverage = { partial: false, receiptCount: 0, counterSettlementCount: 0 };
  const expected = [
    {
      totalCents: written.appliedServiceCents,
      contributions: [{
        processId: written.processId, yardId: settlement.yardId, at: january, amountCents: written.appliedServiceCents,
      }],
      coverage,
    },
    { totalCents: 0n, contributions: [], coverage },
  ];
  assert.deepEqual(results, [expected, expected]);

  // Se a efetivação empata com a da devolução, a ordem necessária deixa de estar comprovada.
  const tiedEvents = written.events.map(row => row.id === excess.id ? { ...row, effectiveAt: refund.effectiveAt } : row);
  const tied = { onlineReceipts: [{ ...written, events: tiedEvents }] };
  for (const month of ["2027-01", "2027-02"]) {
    assert.deepEqual(project(tied, month), {
      totalCents: 0n, contributions: [],
      coverage: { partial: true, receiptCount: 1, counterSettlementCount: 0 },
    });
  }
});

test("T-MO-13 ORQ-2: empate sem prova que altera a competência é cobertura parcial", () => {
  const initialDebit = event("dispute_debit", "earlier-debit", new Date(november.getTime() + 1), 100n);
  const tiedCredit = credit("credit", december, 100n, initialDebit.id);
  const tiedDebit = event("dispute_debit", "later-debit", december, 100n);
  const fixed = [
    event("capture", "capture", november, 1_000n), initialDebit,
    event("refund", "final-refund", january, 900n),
  ];
  for (const tied of [[tiedCredit, tiedDebit], [tiedDebit, tiedCredit]]) {
    const input = { onlineReceipts: [receipt({
      appliedServiceCents: 0n, acts: [act("capture", 1_000n)], events: [...fixed, ...tied],
    })] };
    const result = project(input, "2026-12");
    assert.equal(result.totalCents, 0n);
    assert.equal(result.coverage.partial, true);
    assert.deepEqual(result.coverage.receiptIssues, [{ receiptId: "receipt", reason: "ordem_dos_fatos_indeterminada" }]);
  }
});

test("T-MO-13 R7: baixa, estorno e nova baixa de balcão no mesmo instante", async context => {
  context.mock.timers.enable({ apis: ["Date"], now: january });
  const { tenantId, actorId, process, impound, account, yard } = await receiptWorld("cash");
  const service = createMemoryChargeService();
  const actor = { tenantId, userId: actorId, roles: ["manager" as const], permissions: [] };
  async function pay() {
    const result = await service.settle(actor, process.id, {
      account_id: account.id, payment_method: "cash", amount: "10.00", client_action_id: randomUUID(),
    }, january);
    assert.ok(result.kind === "settlement");
    return result.receipt;
  }

  const first = await pay();
  const reversed = await service.reverseSettlement(actor, process.id, first.settlementId, {
    client_action_id: randomUUID(), reason: "Quitação lançada no veículo errado",
  });
  assert.equal(reversed.reversal.settlementId, first.settlementId);
  assert.equal(reversed.reversal.occurredAt.getTime(), january.getTime());

  await assert.rejects(impound.voidProcessAtomic({
    tenantId, actorId, processId: process.id, yardId: yard.id, clientActionId: randomUUID(),
    requestHash: "anulacao", reason: "Anulação do processo", occurredAt: january,
  }), { statusCode: 409, reason: "void_effect_exists" });

  const second = await pay();
  function settlement(row: typeof first): MonthlyCounterSettlement {
    return { id: row.settlementId, processId: process.id, yardId: yard.id, paidAt: new Date(row.paidAt), amount: row.amount };
  }
  const rows = [{ ...settlement(first), reversal: { occurredAt: reversed.reversal.occurredAt } }, settlement(second)];
  for (const counterSettlements of [rows, [...rows].reverse()]) {
    const result = project({ counterSettlements }, "2027-01");
    assert.equal(result.totalCents, 1_000n);
    assert.equal(result.coverage.partial, false);
  }
});
