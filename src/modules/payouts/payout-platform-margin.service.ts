import { normalizePercentage } from "./payout-shares.js";
import { PayoutError } from "./payout.types.js";

export type PayoutPlatformMarginRule = {
  readonly id: string;
  readonly version: number;
  readonly status: "DRAFT" | "ACTIVE" | "ARCHIVED";
  readonly percentage: string;
  readonly validFrom: Date;
  readonly validTo: Date | null;
  readonly contractApprovedAt: Date | null;
};

export type PlatformMarginSnapshot = {
  readonly platformMarginRate: string;
  readonly platformMarginRuleId: string | null;
  readonly platformMarginRuleVersion: number | null;
};

/** Versões já filtradas por organização pelo servidor. Vigência [validFrom, validTo). */
export function resolvePlatformMarginSnapshot(
  rules: readonly PayoutPlatformMarginRule[],
  businessDate: Date,
): PlatformMarginSnapshot {
  if (!(businessDate instanceof Date) || Number.isNaN(businessDate.getTime())) {
    throw new PayoutError(422, "invalid_business_date", "invalid_business_date");
  }
  const eligible = rules.filter((rule) =>
    rule.status === "ACTIVE" &&
    rule.contractApprovedAt != null &&
    rule.validFrom <= businessDate &&
    (rule.validTo === null || businessDate < rule.validTo),
  );
  if (eligible.length > 1) {
    throw new PayoutError(409, "platform_margin_ambiguous", "platform_margin_ambiguous");
  }
  const rule = eligible[0];
  return {
    platformMarginRate: rule ? normalizePercentage(rule.percentage) : "0.000000",
    platformMarginRuleId: rule?.id ?? null,
    platformMarginRuleVersion: rule?.version ?? null,
  };
}
