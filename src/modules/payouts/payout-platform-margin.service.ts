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
  options: { includeArchived?: boolean } = {},
): PlatformMarginSnapshot {
  if (!(businessDate instanceof Date) || Number.isNaN(businessDate.getTime())) {
    throw new PayoutError(422, "invalid_business_date", "invalid_business_date");
  }
  const eligible = rules.filter((rule) =>
    (rule.status === "ACTIVE" ||
      (options.includeArchived && rule.status === "ARCHIVED" && rule.validTo !== null)) &&
    // 0% explícito vale sem aprovação contratual (a taxa ativa pode ser zero de propósito);
    // taxa maior que zero exige contrato aprovado. Sem taxa vigente, o id volta nulo e a cobrança é recusada.
    (rule.contractApprovedAt != null || Number(rule.percentage) === 0) &&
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

export type PayoutPlatformMarginRuleView = Omit<PayoutPlatformMarginRule, "validFrom" | "validTo"> & {
  readonly effectiveFrom: Date;
  readonly effectiveTo: Date | null;
  readonly reason: string;
};

export type ReadPublishedPlatformMarginRules = (
  organizationId: string,
) => Promise<readonly PayoutPlatformMarginRuleView[] | null>;

export function createPayoutPlatformMarginReader(
  readPublishedRules: ReadPublishedPlatformMarginRules,
  now: () => Date = () => new Date(),
) {
  return async (organizationId: string): Promise<readonly PayoutPlatformMarginRuleView[]> => {
    const asOf = now();
    const rules = await readPublishedRules(organizationId);
    if (rules === null) {
      throw new PayoutError(404, "organization_not_found", "Organization not found.");
    }

    const snapshot = resolvePlatformMarginSnapshot(rules.map((rule) => ({
      ...rule,
      validFrom: rule.effectiveFrom,
      validTo: rule.effectiveTo,
    })), asOf);
    const current = rules.find((rule) => rule.id === snapshot.platformMarginRuleId);
    return current ? [{ ...current, percentage: snapshot.platformMarginRate }] : [];
  };
}
