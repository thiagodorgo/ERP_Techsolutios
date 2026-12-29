import { PayoutError, type PayoutRule } from "./payout.types.js";

export type PayoutRuleSnapshot = Pick<PayoutRule, "id" | "version" | "recipientId" | "percentage" | "profileId" | "yardPercentage">;

/** Selects from server-loaded candidates using a server-verified price sheet item ID. */
export function resolveEffectivePayoutRule(
  rules: readonly PayoutRule[],
  yardId: string,
  verifiedPriceItemId: string | null | undefined,
  businessDate: Date,
): PayoutRuleSnapshot | null {
  if (!(businessDate instanceof Date) || Number.isNaN(businessDate.getTime())) {
    throw new PayoutError(422, "invalid_business_date", "Invalid payout business date.");
  }

  // Effective intervals include their start and exclude their end.
  const effective = rules.filter((rule) =>
    rule.yardId === yardId &&
    rule.status === "ACTIVE" &&
    rule.effectiveFrom !== undefined && rule.effectiveFrom <= businessDate &&
    (rule.effectiveTo === undefined || businessDate < rule.effectiveTo),
  );
  const itemRules = verifiedPriceItemId
    ? effective.filter((rule) => rule.scope === "YARD_ITEM" && rule.priceSheetItemId === verifiedPriceItemId)
    : [];
  const yardRules = effective.filter((rule) => rule.scope === "YARD");

  const itemRule = itemRules[0];
  const yardRule = yardRules[0];
  const rule = itemRule ?? yardRule;
  if (!rule) return null;

  const winningRules = rule.scope === "YARD_ITEM" ? itemRules : yardRules;
  if (winningRules.length > 1) {
    throw new PayoutError(409, "payout_rule_ambiguous", "Multiple effective payout rules in the winning scope.");
  }

  const { id, version, recipientId, percentage, profileId, yardPercentage } = rule;
  return { id, version, recipientId, percentage, profileId, yardPercentage };
}
