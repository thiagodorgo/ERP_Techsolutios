import assert from "node:assert/strict";
import test from "node:test";

import { decideOnlineSettlement, toServiceCents, type OnlineSettlementInput } from "../src/modules/impound-payments/impound-payment.online-settlement.js";
import { INTENT_TRANSITIONS } from "../src/modules/impound-payments/impound-payment.state-machine.js";
import { HELD_REASONS, INTENT_STATUSES, SETTLED_HELD_REASONS, type HeldReason, type IntentStatus } from "../src/modules/impound-payments/impound-payment.types.js";

const ledger = { amountCents: 1100, serviceDueCents: 1000 };
const occurredAt = new Date("2027-01-31T23:40:00Z");
const resolved = { kind: "open", postingDate: "2027-02-01", competencia: "2027-02" } as const;
const noOpenDay = { kind: "no_open_day" } as const;
const empty = { paidCents: 0, appliedCents: 0, heldCents: 0, refundedCents: 0, heldReason: undefined };
const base: OnlineSettlementInput = {
  ledger, occurredAt, resolved, status: "pending", grossCents: 1100, dueCents: 1000,
  yardAccountAvailable: true, settlementAllowed: true, otherBalances: empty,
};

const held = (heldCents: number, heldReason: HeldReason) => ({
  ...empty, paidCents: heldCents, heldCents, heldReason,
});
const applied = { ...empty, paidCents: 1000, appliedCents: 1000 };
const refunded = { ...empty, paidCents: 1000, refundedCents: 1000 };
const prior = { ...applied, grossCents: 1100, isDuplicate: false };
const cases: readonly {
  name: string;
  input: Partial<OnlineSettlementInput>;
  status: IntentStatus;
  reason?: HeldReason;
  act?: string;
}[] = [
  { name: "B2/1: repetição", input: { status: "settled", previousFact: prior }, status: "settled" },
  { name: "B2/1: bruto anterior", input: { status: "settled", previousFact: prior, grossCents: 1099 }, status: "settled" },
  { name: "2: cancelamento pedido", input: { status: "cancel_requested", cancelReason: "manual_settlement" }, status: "funds_held", reason: "paid_after_manual_settlement" },
  { name: "2: cancelamento por vencimento", input: { status: "cancel_requested", cancelReason: "expire" }, status: "funds_held", reason: "paid_after_expire" },
  { name: "2: cancelado", input: { status: "cancelled" }, status: "funds_held", reason: "paid_after_cancel" },
  { name: "2: expirado", input: { status: "expired" }, status: "funds_held", reason: "paid_after_expire" },
  { name: "2: nova cobrança após reversão", input: { status: "reversed", otherBalances: refunded, hasOtherCharge: true }, status: "funds_held", reason: "paid_after_reversal" },
  { name: "3: outra cobrança após a baixa", input: { status: "settled", otherBalances: applied, hasOtherCharge: true }, status: "settled", reason: "duplicate_payment" },
  { name: "4: duplicata com principal retido", input: { status: "funds_held", otherBalances: held(1000, "period_closed"), hasOtherCharge: true }, status: "funds_held", reason: "period_closed" },
  { name: "4: duplicata durante disputa", input: { status: "disputed", otherBalances: held(1000, "chargeback_disputed"), hasOtherCharge: true }, status: "disputed", reason: "chargeback_disputed" },
  { name: "5: um centavo abaixo do livro precede dívida zero", input: { grossCents: 1099, dueCents: 0 }, status: "funds_held", reason: "amount_short" },
  { name: "B3/6: balcão quitou antes do aviso", input: { dueCents: 0 }, status: "funds_held", reason: "paid_after_manual_settlement" },
  { name: "6: resta um centavo de dívida", input: { dueCents: 1 }, status: "settled", reason: "overpayment", act: "M3" },
  { name: "7: dívida um centavo acima da cobrada", input: { dueCents: 1001, yardAccountAvailable: false }, status: "funds_held", reason: "amount_short" },
  { name: "B5/8: conta indisponível precede calendário e impedimento", input: { yardAccountAvailable: false, resolved: noOpenDay, settlementAllowed: false }, status: "funds_held", reason: "yard_account_unavailable" },
  { name: "T-1/9: sem dia aberto precede impedimento", input: { resolved: noOpenDay, settlementAllowed: false }, status: "funds_held", reason: "period_closed" },
  { name: "10: processo ou autor impede a baixa", input: { settlementAllowed: false }, status: "funds_held", reason: "settlement_blocked" },
  { name: "B1 T-1/11: exato com janeiro fechado e 01/02 resolvido", input: {}, status: "settled", act: "M1" },
  { name: "11: bruto um centavo acima do livro", input: { grossCents: 1101 }, status: "settled", reason: "overpayment", act: "M3" },
  { name: "11: dívida um centavo abaixo da cobrada", input: { dueCents: 999 }, status: "settled", reason: "overpayment", act: "M3" },
];

for (const { name, input, status, reason, act } of cases) {
  test(name, () => {
    const result = decideOnlineSettlement({ ...base, ...input });
    assert.deepEqual([result.status, result.heldReason, result.act], [status, reason, act]);
    assert.equal(result.settles, act !== undefined);
    assert.equal(result.kind, name.startsWith("B2") ? "replay" : "record");
    assert.equal(result.occurredAt, occurredAt);
    assert.deepEqual(result.resolved, input.resolved ?? resolved);
    if (name.startsWith("B2")) {
      assert.equal(result.kind, "replay");
      assert.equal(result.fact, prior);
    }
    if (name.startsWith("B1")) assert.deepEqual(result.fact, prior);
    if (name.startsWith("T-1")) assert.deepEqual(result.fact, {
      ...held(1000, "period_closed"), grossCents: 1100, isDuplicate: false,
    });
  });
}

test("B4: bruto 1099 → 1100 → 1100 → 1099 → 1150 substitui só o principal, com um ato", () => {
  for (const duplicateCents of [0, 700]) {
    const otherBalances = duplicateCents ? held(duplicateCents, "duplicate_payment") : empty;
    let status: IntentStatus = "pending";
    let previousFact: OnlineSettlementInput["previousFact"];
    const results = [1099, 1100, 1100, 1099, 1150].map((grossCents) => {
      const result = decideOnlineSettlement({ ...base, grossCents, status, previousFact, otherBalances });
      status = result.status;
      previousFact = result.fact;
      assert.ok(result.fact);
      assert.equal(result.paidCents - result.fact.paidCents, duplicateCents);
      assert.equal(result.heldCents - result.fact.heldCents, duplicateCents);
      return [result.fact.grossCents, result.fact.paidCents, result.paidCents, result.appliedCents,
        result.heldCents, result.refundedCents, result.heldReason, result.act];
    });
    const duplicateReason = duplicateCents ? "duplicate_payment" : undefined;
    assert.deepEqual(results, [
      [1099, 1099, 1099 + duplicateCents, 0, 1099 + duplicateCents, 0, "amount_short", undefined],
      [1100, 1000, 1000 + duplicateCents, 1000, duplicateCents, 0, duplicateReason, "M4"],
      [1100, 1000, 1000 + duplicateCents, 1000, duplicateCents, 0, duplicateReason, undefined],
      [1100, 1000, 1000 + duplicateCents, 1000, duplicateCents, 0, duplicateReason, undefined],
      [1150, 1050, 1050 + duplicateCents, 1000, 50 + duplicateCents, 0, "overpayment", undefined],
    ]);
  }
});

test("B4: duplicado cresce sem M4 mesmo após reversão e com motivo do principal", () => {
  const previousFact = { ...held(1099, "paid_after_reversal"), grossCents: 1099, isDuplicate: true };
  const result = decideOnlineSettlement({ ...base, status: "funds_held", previousFact, otherBalances: refunded });
  assert.deepEqual(result.fact, { ...held(1000, "duplicate_payment"), grossCents: 1100, isDuplicate: true });
  assert.equal(result.act, undefined);
  assert.equal(result.status, "funds_held");
  assert.equal(result.refundedCents, 1000);
});

test("B4: estorno ou disputa e pendência passam antes de replay", () => {
  const input = { ...base, status: "funds_held", previousFact: {
    ...held(1000, "period_closed"), grossCents: 1100, isDuplicate: false,
  } } as const;
  assert.equal(decideOnlineSettlement({ ...input, providerAdjustmentPending: true }).kind, "provider_adjustment");
  const retry = decideOnlineSettlement({ ...input, retryPending: true });
  assert.equal(retry.kind, "record");
  assert.equal(retry.heldReason, "period_closed");
  assert.equal(retry.settles, false);
});

test("B4: conversão inteira e matriz de CHECKs por estado, bruto e dívida", () => {
  assert.deepEqual([1099, 1100, 1101, 1150].map((gross) => toServiceCents(ledger, gross)), [1099, 1000, 1001, 1050]);
  for (const status of INTENT_STATUSES) {
    const previousFact = status === "settled" ? prior
      : status === "funds_held" || status === "disputed" ? {
        ...held(1099, status === "funds_held" ? "amount_short" : "chargeback_disputed"), grossCents: 1099, isDuplicate: false,
      }
      : status === "reversed" ? { ...refunded, grossCents: 1100, isDuplicate: false } : undefined;
    for (const grossCents of [1, 1098, 1099, 1100, 1101, 1150]) {
      for (const dueCents of [0, 1, 999, 1000, 1001]) {
        const result = decideOnlineSettlement({ ...base, status, previousFact, grossCents, dueCents });
        for (const balances of [result, result.fact]) {
          assert.ok(balances);
          const { paidCents, appliedCents, heldCents, refundedCents, heldReason } = balances;
          assert.ok([paidCents, appliedCents, heldCents, refundedCents].every((n) => Number.isSafeInteger(n) && n >= 0));
          assert.equal(paidCents, appliedCents + heldCents + refundedCents);
          assert.equal(heldCents > 0, heldReason !== undefined);
          assert.ok(heldReason === undefined || HELD_REASONS.includes(heldReason));
        }
        if (result.status !== status) {
          assert.ok(INTENT_TRANSITIONS.some((row) => row.from === status && row.to === result.status));
        }
        if (result.act) assert.ok(INTENT_TRANSITIONS.some((row) => row.from === status && row.to === result.status && row.via === result.act));
        if (["pending", "cancel_requested", "cancelled", "expired"].includes(result.status)) {
          assert.equal(result.appliedCents + result.heldCents, 0);
        }
        if (result.status === "funds_held" || result.status === "disputed") {
          assert.equal(result.appliedCents, 0);
          assert.ok(result.heldCents > 0);
        }
        if (result.status === "reversed") {
          assert.equal(result.appliedCents + result.heldCents, 0);
          assert.ok(result.refundedCents > 0);
        }
        if (result.status === "settled") {
          assert.ok(result.appliedCents > 0);
          assert.ok(result.heldReason === undefined || SETTLED_HELD_REASONS.some((reason) => reason === result.heldReason));
        }
      }
    }
  }
});

test("M20 e E8: motivos novos constam das transições do provedor e operador", () => {
  const reasons = ["yard_account_unavailable", "period_closed", "settlement_blocked"] as const;
  const m20 = INTENT_TRANSITIONS.find((row) => row.via === "M20");
  const e8 = INTENT_TRANSITIONS.find((row) => row.via === "E8");
  assert.deepEqual([m20?.from, m20?.to, m20?.trigger], ["pending", "funds_held", "provider"]);
  for (const reason of [...reasons, "paid_after_manual_settlement"] as const) {
    assert.ok(HELD_REASONS.includes(reason));
    assert.ok(e8?.onlyForHeldReasons?.includes(reason));
  }
});
