import { formatCents } from "../reports/billing/billing.money.js";
import { calculateStripeGrossUp, type StripeGrossUpInput } from "../subscription-billing/providers/provider-tariff.service.js";
import { allocatePayoutCents, percentageToScaled } from "./payout.service.js";
import { PayoutError } from "./payout.types.js";
import type { PayoutAllocation, PayoutCalculationInput, PayoutHold, PayoutPlan } from "./payout-allocation.types.js";

const HUNDRED_PERCENT = 100_000_000n;

function payoutInvalid(reason: string): PayoutError {
  return new PayoutError(422, reason, reason);
}
function roundHalfUp(cents: bigint, rate: bigint): bigint {
  return (cents * rate + HUNDRED_PERCENT / 2n) / HUNDRED_PERCENT;
}
type AmountInputs = Pick<PayoutCalculationInput, "serviceDueCents" | "gatewayFeeCents" | "invoiceRate" | "municipalRate" | "platformMarginRate">;

function amounts(input: AmountInputs) {
  const { serviceDueCents, gatewayFeeCents } = input;
  if (typeof serviceDueCents !== "bigint" || typeof gatewayFeeCents !== "bigint" || serviceDueCents < 0n || gatewayFeeCents < 0n) {
    throw payoutInvalid("invalid_amount");
  }
  const invoiceRate = percentageToScaled(input.invoiceRate);
  const municipalRate = percentageToScaled(input.municipalRate);
  const platformRate = percentageToScaled(input.platformMarginRate);
  const platformMarginCents = roundHalfUp(serviceDueCents, platformRate);
  const grossCents = serviceDueCents + platformMarginCents;
  const invoiceTaxCents = roundHalfUp(serviceDueCents, invoiceRate);
  const municipalTaxCents = roundHalfUp(serviceDueCents, municipalRate);
  const distributableBaseCents = serviceDueCents - gatewayFeeCents - invoiceTaxCents - municipalTaxCents;
  if (distributableBaseCents < 0) throw payoutInvalid("negative_base");
  return { serviceDueCents, gatewayFeeCents, invoiceTaxCents, municipalTaxCents, platformMarginCents, grossCents, distributableBaseCents };
}
/** Illustrative Pix calculation over the effective rule and configured tariff, without a payment. */
export function calculateYardPayoutExample(
  rates: Pick<AmountInputs, "invoiceRate" | "municipalRate" | "platformMarginRate">,
  tariff: Pick<StripeGrossUpInput, "fixedFeeCents" | "percentageRateMicros">,
  yardPercentage: string,
) {
  const serviceDueCents = 10_000n;
  const platformMarginCents = roundHalfUp(serviceDueCents, percentageToScaled(rates.platformMarginRate));
  const { providerFeeCents } = calculateStripeGrossUp({
    ...tariff,
    serviceDueCents: Number(serviceDueCents),
    platformMarginCents: Number(platformMarginCents),
  });
  const plan = amounts({ ...rates, serviceDueCents, gatewayFeeCents: BigInt(providerFeeCents) });
  return {
    paymentMethod: "pix" as const,
    serviceDue: formatCents(serviceDueCents),
    gatewayFee: formatCents(plan.gatewayFeeCents),
    invoiceTax: formatCents(plan.invoiceTaxCents),
    municipalTax: formatCents(plan.municipalTaxCents),
    distributableBase: formatCents(plan.distributableBaseCents),
    platformMargin: formatCents(plan.platformMarginCents),
    gross: formatCents(plan.grossCents),
    yardPercentage,
    yardAmount: formatCents(roundHalfUp(plan.distributableBaseCents, percentageToScaled(yardPercentage))),
  };
}

function hold(dueRecipientId: string | null, cents: bigint, reason: PayoutHold["reason"]): PayoutHold {
  return { dueRecipientId, amountCents: cents, remainingCents: cents, reason, status: "DUE" };
}
function finish(a: ReturnType<typeof amounts>, residual: bigint, rules: Omit<PayoutAllocation, "status">[], holds: PayoutHold[]): PayoutPlan {
  const allocations: PayoutAllocation[] = [...rules.map((rule) => ({ ...rule, status: "CALCULATED" as const })), { kind: "RESIDUAL", amountCents: residual, status: "CALCULATED" }];
  if (a.platformMarginCents > 0n) allocations.push({ kind: "PLATFORM_MARGIN", amountCents: a.platformMarginCents, status: "CALCULATED" });
  return { ...a, status: "CALCULATED", allocations, holds };
}
function buildPayoutHold(input: PayoutCalculationInput): PayoutPlan {
  const a = amounts(input);
  const reason = input.yardActive ? "NO_RULE" : "YARD_INACTIVE";
  return finish(a, a.invoiceTaxCents + a.municipalTaxCents, [], [hold(null, a.distributableBaseCents, reason)]);
}

/** Pure calculation over server-resolved, frozen snapshots. It never resolves authority or makes I/O. */
export function calculatePayoutPlan(input: PayoutCalculationInput): PayoutPlan {
  if (!input.rule) return buildPayoutHold(input);
  const a = amounts(input);
  const { serviceDueCents, gatewayFeeCents, distributableBaseCents } = a;
  const rule = input.rule;
  if (rule.kind === "DIRECT") {
    if (!rule.recipientId) throw payoutInvalid("missing_due_recipient");
    const yardRateScaled = percentageToScaled(rule.percentage);
    const recipientEligible = input.yardActive && rule.recipient.status === "ACTIVE" && rule.recipient.accountConfirmed;
    if (!recipientEligible || !rule.recipient.paymentAccountRef) {
      const reason = input.yardActive ? "PENDING_ACCOUNT" : "YARD_INACTIVE";
      return finish(a, a.invoiceTaxCents + a.municipalTaxCents, [], [hold(rule.recipientId, distributableBaseCents, reason)]);
    }
    const yardCents = roundHalfUp(distributableBaseCents, yardRateScaled);
    const managerResidualCents = serviceDueCents - gatewayFeeCents - yardCents;
    return finish(a, managerResidualCents, [{ kind: "RULE", amountCents: yardCents, recipientId: rule.recipientId, paymentAccountRef: rule.recipient.paymentAccountRef, rate: rule.percentage, ruleId: rule.id, ruleVersion: rule.version }], []);
  }
  const yardRateScaled = percentageToScaled(rule.yardPercentage ?? "100");
  const yardCents = roundHalfUp(distributableBaseCents, yardRateScaled);
  const shareCents = allocatePayoutCents(yardCents, input.profileShares);
  const rules: Omit<PayoutAllocation, "status">[] = [];
  const holds: PayoutHold[] = [];
  for (const share of input.profileShares) {
    if (!share.recipientId) throw payoutInvalid("missing_due_recipient");
    const cents = shareCents.find((part) => part.recipientId === share.recipientId)?.cents;
    if (cents === undefined) throw payoutInvalid("missing_profile_allocation");
    if (cents === 0n) continue;
    const shareEligible = share.recipient.status === "ACTIVE" && share.recipient.accountConfirmed;
    if (!input.yardActive || !shareEligible || !share.recipient.paymentAccountRef) {
      holds.push(hold(share.recipientId, cents, input.yardActive ? "PENDING_ACCOUNT" : "YARD_INACTIVE"));
    } else {
      rules.push({ kind: "RULE", amountCents: cents, recipientId: share.recipientId, paymentAccountRef: share.recipient.paymentAccountRef, rate: share.percentage, ruleId: rule.id, ruleVersion: rule.version, profileId: rule.profileId, profileVersion: rule.profileVersion });
    }
  }
  const managerResidualCents = serviceDueCents - gatewayFeeCents - yardCents;
  return finish(a, managerResidualCents, rules, holds);
}
