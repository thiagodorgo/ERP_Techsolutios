import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateMonthlyReceipts,
  type MonthlyCounterSettlement,
  type MonthlyOnlineReceipt,
  type MonthlyReceiptEvent,
  type MonthlyReceiptInput,
} from "../src/modules/reports/monthly-authority.receipts.js";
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
  const input = { onlineReceipts: [wonDispute(december)] };
  assert.deepEqual(totals(input), [10_000n, 0n, 0n]);
  assert.deepEqual(project(input, "2026-12").contributions.map(row => row.amountCents), [-10_000n, 10_000n]);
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
  assert.deepEqual(totals(input), [1_000n, -800n, 0n]);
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
