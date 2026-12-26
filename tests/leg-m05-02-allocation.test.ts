import assert from "node:assert/strict";
import test from "node:test";

import { calculatePayoutPlan } from "../src/modules/payouts/payout-allocation.engine.js";
import type { PayoutCalculationInput, PayoutPlan, PayoutProfileShare } from "../src/modules/payouts/payout-allocation.types.js";

const active = { status: "ACTIVE" as const, accountConfirmed: true, paymentAccountRef: "account-synthetic" };
const pending = { status: "PENDING_ACCOUNT" as const, accountConfirmed: false, paymentAccountRef: "account-synthetic-pending" };
const base: PayoutCalculationInput = {
  serviceDueCents: 10000n,
  gatewayFeeCents: 100n,
  invoiceRate: "5",
  municipalRate: "2",
  platformMarginRate: "0",
  yardActive: true,
  dueRecipientId: "yard",
  rule: { kind: "DIRECT", id: "rule", version: 1, recipientId: "yard", percentage: "80", recipient: active },
  profileShares: [],
};

function share(recipientId: string, percentage: string, entrySeq: bigint, recipient = active): PayoutProfileShare {
  return { recipientId, percentage, enteredProfileAt: new Date("2026-01-01T00:00:00Z"), entrySeq, recipient };
}
function profile(shares: PayoutProfileShare[]): PayoutCalculationInput {
  return { ...base, rule: { kind: "PROFILE", id: "profile-rule", version: 3, profileId: "profile", profileVersion: 4 }, profileShares: shares };
}
function kind(plan: PayoutPlan, name: "RULE" | "RESIDUAL" | "PLATFORM_MARGIN") {
  return plan.allocations.filter((a) => a.kind === name);
}
function balanced(plan: PayoutPlan) {
  assert.equal(plan.status, "CALCULATED");
  for (const allocation of plan.allocations) assert.equal(allocation.status, "CALCULATED");
  assert.equal(plan.allocations.reduce((s, a) => s + a.amountCents, 0n) + plan.holds.reduce((s, h) => s + h.remainingCents, 0n) + plan.gatewayFeeCents, plan.grossCents);
  for (const a of plan.allocations) assert.ok(a.amountCents >= 0n);
  for (const h of plan.holds) assert.ok(h.amountCents >= 0n && h.remainingCents === h.amountCents);
}

test("T-01 · 1000 planos preservam soma, não-negatividade e half-up", () => {
  for (let i = 0n; i < 1000n; i++) {
    const due = 100n + i;
    const plan = calculatePayoutPlan({ ...base, serviceDueCents: due, gatewayFeeCents: i % 10n, invoiceRate: "5", municipalRate: "2", platformMarginRate: "2.5" });
    assert.equal(plan.invoiceTaxCents, (due * 5n + 50n) / 100n);
    assert.equal(plan.municipalTaxCents, (due * 2n + 50n) / 100n);
    assert.equal(plan.platformMarginCents, (due * 25n + 500n) / 1000n);
    assert.equal(kind(plan, "RULE")[0].amountCents, (plan.distributableBaseCents * 80n + 50n) / 100n);
    balanced(plan);
  }
});

test("T-01-F · base negativa e entradas fora da faixa falham fechadas", () => {
  assert.throws(() => calculatePayoutPlan({ ...base, serviceDueCents: 100n, gatewayFeeCents: 94n }), /negative_base/);
  assert.throws(() => calculatePayoutPlan({ ...base, serviceDueCents: -1n }));
  assert.throws(() => calculatePayoutPlan({ ...base, gatewayFeeCents: -1n }));
  assert.throws(() => calculatePayoutPlan({ ...base, invoiceRate: "101" }));
  assert.throws(() => calculatePayoutPlan({ ...base, platformMarginRate: "1.0000001" }));
});

test("T-02 · exemplos ACTIVE, zero, ausente e conta pendente não se confundem", () => {
  const zero = calculatePayoutPlan({ ...base, rule: { kind: "DIRECT", id: "rule", version: 1, recipientId: "yard", percentage: "0", recipient: active } });
  assert.equal(kind(zero, "RULE").length, 1);
  assert.equal(kind(zero, "RULE")[0].amountCents, 0n);
  assert.equal(kind(zero, "RESIDUAL")[0].amountCents, 9900n);
  assert.equal(zero.holds.length, 0);
  const absent = calculatePayoutPlan({ ...base, rule: null });
  const ineligible = calculatePayoutPlan({ ...base, rule: { kind: "DIRECT", id: "rule", version: 1, recipientId: "yard", percentage: "80", recipient: pending } });
  for (const plan of [absent, ineligible]) {
    assert.equal(kind(plan, "RULE").length, 0);
    assert.equal(plan.holds[0].amountCents, 9200n);
    assert.equal(kind(plan, "RESIDUAL")[0].amountCents, 700n);
    balanced(plan);
  }
  assert.equal(ineligible.holds[0].reason, "PENDING_ACCOUNT");
  const missingAccount = calculatePayoutPlan({ ...base, rule: { kind: "DIRECT", id: "rule", version: 1, recipientId: "yard", percentage: "80", recipient: { status: "ACTIVE", accountConfirmed: true } } });
  assert.equal(missingAccount.holds[0].amountCents, 9200n);
  assert.equal(missingAccount.holds[0].reason, "PENDING_ACCOUNT");
  balanced(missingAccount);
});

test("T-03 · tarifa e impostos aparecem uma vez e impostos permanecem no residual", () => {
  const plan = calculatePayoutPlan(base);
  assert.equal(plan.invoiceTaxCents, 500n);
  assert.equal(plan.municipalTaxCents, 200n);
  assert.equal(plan.distributableBaseCents, 9200n);
  assert.equal(kind(plan, "RULE")[0].amountCents, 7360n);
  assert.equal(kind(plan, "RESIDUAL")[0].amountCents, 2540n);
  balanced(plan);
});

test("T-31 · margem não muda dinheiro de terceiros nem base tributária", () => {
  for (const rule of [base.rule, null]) {
    const without = calculatePayoutPlan({ ...base, rule });
    const withMargin = calculatePayoutPlan({ ...base, rule, platformMarginRate: "2.5" });
    assert.equal(without.grossCents, 10000n);
    assert.equal(withMargin.grossCents, 10250n);
    assert.equal(withMargin.platformMarginCents, 250n);
    assert.equal(kind(without, "PLATFORM_MARGIN").length, 0);
    assert.equal(kind(withMargin, "PLATFORM_MARGIN")[0].amountCents, 250n);
    for (const plan of [without, withMargin]) {
      assert.equal(plan.invoiceTaxCents, 500n);
      assert.equal(plan.municipalTaxCents, 200n);
      assert.equal(plan.distributableBaseCents, 9200n);
      assert.equal(kind(plan, "RESIDUAL")[0].amountCents, rule ? 2540n : 700n);
      if (rule) assert.equal(kind(plan, "RULE")[0].amountCents, 7360n);
      else assert.equal(plan.holds[0].amountCents, 9200n);
      balanced(plan);
    }
  }
});

test("T-32 · perfil 60/40 e desempate por maior parte, entrada e sequência", () => {
  const plan = calculatePayoutPlan(profile([share("a", "60", 1n), share("b", "40", 2n)]));
  assert.deepEqual(kind(plan, "RULE").map((a) => [a.recipientId, a.amountCents, a.rate, a.ruleId, a.ruleVersion, a.profileId, a.profileVersion]), [
    ["a", 5520n, "60", "profile-rule", 3, "profile", 4], ["b", 3680n, "40", "profile-rule", 3, "profile", 4],
  ]);
  assert.equal(kind(plan, "RESIDUAL")[0].amountCents, 700n);
  assert.equal(plan.holds.length, 0);
  balanced(plan);
  const rounding = calculatePayoutPlan({ ...profile([share("a", "33.333333", 1n), share("b", "33.333333", 2n), share("c", "33.333334", 3n)]), serviceDueCents: 100n, gatewayFeeCents: 0n, invoiceRate: "0", municipalRate: "0" });
  assert.deepEqual(kind(rounding, "RULE").map((a) => [a.recipientId, a.amountCents]), [["a", 33n], ["b", 33n], ["c", 34n]]);
  balanced(rounding);
  const tie = calculatePayoutPlan({ ...profile([share("a", "50", 2n), share("b", "50", 1n)]), serviceDueCents: 1n, gatewayFeeCents: 0n, invoiceRate: "0", municipalRate: "0" });
  assert.deepEqual(kind(tie, "RULE").map((a) => [a.recipientId, a.amountCents]), [["b", 1n]]);
});

test("T-33 · só a parte da conta inapta é retida", () => {
  const plan = calculatePayoutPlan(profile([share("a", "60", 1n), { ...share("b", "40", 2n), recipient: pending }]));
  assert.deepEqual(kind(plan, "RULE").map((a) => [a.recipientId, a.amountCents]), [["a", 5520n]]);
  assert.deepEqual(plan.holds.map((h) => [h.dueRecipientId, h.amountCents, h.remainingCents, h.reason, h.status]), [["b", 3680n, 3680n, "PENDING_ACCOUNT", "DUE"]]);
  assert.equal(kind(plan, "RESIDUAL")[0].amountCents, 700n);
  balanced(plan);
  const missingAccount = calculatePayoutPlan(profile([share("a", "60", 1n), { ...share("b", "40", 2n), recipient: { status: "ACTIVE", accountConfirmed: true } }]));
  assert.deepEqual(missingAccount.holds.map((h) => [h.dueRecipientId, h.amountCents, h.reason]), [["b", 3680n, "PENDING_ACCOUNT"]]);
  balanced(missingAccount);
});

test("T-34 · cobrança on-line de pátio de maquininha calcula regra ou hold normalmente", () => {
  const manualYard = { ...base, receiptMode: "CARD_MACHINE_MANUAL" };
  const direct = calculatePayoutPlan(manualYard);
  assert.equal(kind(direct, "RULE")[0].amountCents, 7360n);
  assert.equal(kind(direct, "RESIDUAL")[0].amountCents, 2540n);
  const absent = calculatePayoutPlan({ ...manualYard, rule: null });
  assert.equal(absent.holds[0].amountCents, 9200n);
  assert.equal(kind(absent, "RESIDUAL")[0].amountCents, 700n);
  balanced(direct); balanced(absent);
});

test("pátio inativo retém base integral também por sócio", () => {
  const direct = calculatePayoutPlan({ ...base, yardActive: false });
  assert.equal(kind(direct, "RULE").length, 0);
  assert.equal(direct.holds[0].reason, "YARD_INACTIVE");
  assert.equal(direct.holds[0].amountCents, 9200n);
  balanced(direct);
  const multiple = calculatePayoutPlan({ ...profile([share("a", "60", 1n), share("b", "40", 2n)]), yardActive: false });
  assert.equal(kind(multiple, "RULE").length, 0);
  assert.deepEqual(multiple.holds.map((h) => [h.dueRecipientId, h.amountCents, h.reason]), [["a", 5520n, "YARD_INACTIVE"], ["b", 3680n, "YARD_INACTIVE"]]);
  balanced(multiple);
});

test("conta direta confirmada sem referência deve gerar hold", () => {
  const plan = calculatePayoutPlan({ ...base, rule: { kind: "DIRECT", id: "rule", version: 1, recipientId: "yard", percentage: "80", recipient: { status: "ACTIVE", accountConfirmed: true } } });
  assert.equal(plan.holds[0].amountCents, 9200n);
  assert.equal(plan.holds[0].reason, "PENDING_ACCOUNT");
});

test("conta de sócio confirmada sem referência retém só sua parte", () => {
  const plan = calculatePayoutPlan(profile([share("a", "60", 1n), { ...share("b", "40", 2n), recipient: { status: "ACTIVE", accountConfirmed: true } }]));
  assert.deepEqual(plan.holds.map((h) => [h.dueRecipientId, h.amountCents, h.reason]), [["b", 3680n, "PENDING_ACCOUNT"]]);
  assert.equal(kind(plan, "RULE")[0].amountCents, 5520n);
});


test("regra direta zero com conta inapta retém a base integral", () => {
  const plan = calculatePayoutPlan({ ...base, rule: { kind: "DIRECT", id: "rule", version: 1, recipientId: "yard", percentage: "0", recipient: pending } });
  assert.deepEqual(kind(plan, "RULE"), []);
  assert.deepEqual(plan.holds.map((h) => [h.dueRecipientId, h.amountCents, h.remainingCents, h.reason, h.status]), [["yard", 9200n, 9200n, "PENDING_ACCOUNT", "DUE"]]);
  assert.equal(kind(plan, "RESIDUAL")[0].amountCents, 700n);
  balanced(plan);
});
