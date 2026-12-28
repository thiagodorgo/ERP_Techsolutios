import assert from "node:assert/strict";
import test from "node:test";

import { calculatePayoutPlan } from "../src/modules/payouts/payout-allocation.engine.js";
import { resolveEffectivePayoutRule } from "../src/modules/payouts/payout-allocation.service.js";
import { PayoutError, type PayoutRule } from "../src/modules/payouts/payout.types.js";

const start = new Date("2026-06-01T00:00:00Z");
const end = new Date("2026-07-01T00:00:00Z");
const yardRule: PayoutRule = {
  id: "yard-rule",
  tenantId: "tenant",
  yardId: "yard",
  scope: "YARD",
  status: "ACTIVE",
  version: 1,
  reason: "fixture",
  recipientId: "recipient",
  percentage: "80",
  effectiveFrom: new Date("2026-01-01T00:00:00Z"),
  createdBy: "actor",
  updatedBy: "actor",
  createdAt: start,
  updatedAt: start,
};
const itemRule: PayoutRule = {
  ...yardRule,
  id: "item-rule",
  version: 2,
  scope: "YARD_ITEM",
  yardPriceSheetId: "sheet",
  priceSheetItemId: "item",
  percentage: "0",
  effectiveFrom: start,
  effectiveTo: end,
};
const calculation = {
  serviceDueCents: 10000n,
  gatewayFeeCents: 100n,
  invoiceRate: "5",
  municipalRate: "2",
  platformMarginRate: "0",
  yardActive: true,
  dueRecipientId: "recipient",
  profileShares: [],
};

test("T-29 · regra vigente do item verificado vence a do pátio e preserva 0% no motor", () => {
  const winner = resolveEffectivePayoutRule([yardRule, itemRule], "yard", "item", start);
  assert.equal(winner?.id, itemRule.id);
  assert.equal(winner.version, 2);
  assert.equal(winner.percentage, "0");
  assert.equal(winner.recipientId, "recipient");

  const plan = calculatePayoutPlan({
    ...calculation,
    rule: {
      kind: "DIRECT",
      id: winner.id,
      version: winner.version,
      percentage: winner.percentage,
      recipientId: winner.recipientId,
      recipient: { status: "ACTIVE", accountConfirmed: true, paymentAccountRef: "account-synthetic" },
    },
  });
  const rule = plan.allocations.find((allocation) => allocation.kind === "RULE");
  assert.equal(rule?.amountCents, 0n);
  assert.equal(rule.ruleId, itemRule.id);
  assert.deepEqual(plan.holds, []);
});

test("T-29 · item diferente ou sem referência verificada usa a regra do pátio", () => {
  const candidates = [itemRule, yardRule];
  assert.equal(resolveEffectivePayoutRule(candidates, "yard", "other-item", start)?.id, yardRule.id);
  assert.equal(resolveEffectivePayoutRule(candidates, "yard", null, start)?.id, yardRule.id);
});

test("T-29 · vigência começa inclusiva e termina exclusiva", () => {
  const candidates = [itemRule, yardRule];
  assert.equal(resolveEffectivePayoutRule(candidates, "yard", "item", new Date(start.getTime() - 1))?.id, yardRule.id);
  assert.equal(resolveEffectivePayoutRule(candidates, "yard", "item", start)?.id, itemRule.id);
  assert.equal(resolveEffectivePayoutRule(candidates, "yard", "item", new Date(end.getTime() - 1))?.id, itemRule.id);
  assert.equal(resolveEffectivePayoutRule(candidates, "yard", "item", end)?.id, yardRule.id);
});

test("T-29 · recusa empate no nível vencedor", () => {
  const secondItem = { ...itemRule, id: "item-rule-2" };
  const secondYard = { ...yardRule, id: "yard-rule-2" };
  const conflict = { name: PayoutError.name, statusCode: 409, reason: "payout_rule_ambiguous" };

  assert.throws(() => resolveEffectivePayoutRule([itemRule, secondItem, yardRule], "yard", "item", start), conflict);
  assert.throws(() => resolveEffectivePayoutRule([secondYard, yardRule], "yard", null, start), conflict);
  assert.equal(resolveEffectivePayoutRule([secondYard, itemRule, yardRule], "yard", "item", start)?.id, itemRule.id);
});

test("T-29 · sem regra eficaz o motor registra a base como devida ao pátio", () => {
  const candidates: PayoutRule[] = [
    { ...yardRule, status: "DRAFT" },
    { ...itemRule, status: "ARCHIVED" },
    { ...itemRule, effectiveFrom: undefined },
    { ...itemRule, effectiveFrom: end, effectiveTo: undefined },
  ];
  const rule = resolveEffectivePayoutRule(candidates, "yard", "item", start);
  assert.equal(rule, null);
  const plan = calculatePayoutPlan({ ...calculation, rule });
  assert.equal(plan.allocations.some((allocation) => allocation.kind === "RULE"), false);
  assert.deepEqual(plan.holds, [{
    dueRecipientId: "recipient",
    amountCents: 9200n,
    remainingCents: 9200n,
    reason: "NO_RULE",
    status: "DUE",
  }]);
});
