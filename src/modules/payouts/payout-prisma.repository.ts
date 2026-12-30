import { withTenantRls } from "../../database/rls.js";
import { fiscalMembershipDay, listFiscalConfigurationInTransaction, type FiscalTaxProfileDraft } from "../fiscal/fiscal-prisma.repository.js";
import { createPrismaFiscalTaxProfileDraft } from "../fiscal/fiscal.service.js";
import type { FiscalActor, FiscalTaxRule } from "../fiscal/fiscal.types.js";
import { createPrismaImpoundLedgerInputs } from "../impound-payments/impound-payment-ledger-inputs.prisma.js";
import { calculateLedgerChargeAmounts, ImpoundPaymentLedgerError } from "../impound-payments/impound-payment-ledger.service.js";
import { formatCents } from "../reports/billing/billing.money.js";
import { ProviderTariffError } from "../subscription-billing/providers/provider-tariff.service.js";
import type { PayoutRule } from "./payout.types.js";
import { RlsPrismaPayoutRepository as PayoutStore, PrismaPayoutRepository } from "./payout-store.prisma.js";

export { PrismaPayoutRepository } from "./payout-store.prisma.js";

export class RlsPrismaPayoutRepository extends PayoutStore {
  createTaxProfileDraft(actor: FiscalActor, draft: FiscalTaxProfileDraft): Promise<FiscalTaxRule> {
    return createPrismaFiscalTaxProfileDraft(this.client, actor, draft);
  }

  /** Read-only example for an already authorized rule. All inputs share the same snapshot. */
  async readRuleExample(rule: PayoutRule, at: Date) {
    const { tenantId, yardId } = rule;
    const serviceDueCents = 10_000;
    return withTenantRls(this.client, tenantId, async (tx) => {
      const resolution = await createPrismaImpoundLedgerInputs(tx).resolve({
        tenantId, yardId, processId: "payout-rule-example", serviceDueCents, method: "pix", at,
      });
      if (!resolution.ok) return null;

      const { payout, value } = resolution;
      if (!payout?.yardActive || payout.rule?.id !== rule.id) return null;
      const yardPercentage = rule.profileId ? rule.yardPercentage ?? "100" : rule.percentage;
      if (yardPercentage === undefined) return null;

      try {
        const { gross, platformMarginCents } = calculateLedgerChargeAmounts(value);
        const { plan } = payout;
        return {
          paymentMethod: "pix" as const,
          serviceDue: formatCents(BigInt(value.serviceDueCents)),
          gatewayFee: formatCents(BigInt(gross.providerFeeCents)),
          invoiceTax: formatCents(plan.invoiceTaxCents),
          municipalTax: formatCents(plan.municipalTaxCents),
          distributableBase: formatCents(plan.distributableBaseCents),
          platformMargin: formatCents(BigInt(platformMarginCents)),
          gross: formatCents(BigInt(gross.amountCents)),
          yardPercentage,
          yardAmount: formatCents(BigInt(value.yardAmountCents)),
        };
      } catch (error) {
        if (error instanceof ImpoundPaymentLedgerError || error instanceof ProviderTariffError) return null;
        throw error;
      }
    }, { isolationLevel: "RepeatableRead" });
  }

  /** Leitura administrativa interna. O chamador já deve ter autorizado o pátio para o ator. */
  listYardTaxProfile(
    tenantId: string,
    authorizedYardId: string,
    now: Date = new Date(),
  ): Promise<readonly FiscalTaxRule[] | undefined> {
    const businessDay = fiscalMembershipDay(now);
    return withTenantRls(this.client, tenantId, async (tx) => {
      const yard = await tx.yard.findFirst({
        where: { tenant_id: tenantId, id: authorizedYardId },
        select: { id: true },
      });
      if (!yard) return undefined;

      const { taxRules } = await listFiscalConfigurationInTransaction(tx, tenantId, businessDay, false);
      const configuredRules = taxRules.filter((rule) => rule.status !== "RETIRED");
      const yardRules = configuredRules.filter((rule) =>
        rule.scopeType === "YARD" && rule.yardId === yard.id && rule.taxLevel === "MUNICIPAL",
      );
      const groupRules = configuredRules.filter((rule) => rule.scopeType === "GROUP");
      const yardTaxCodes = new Set(yardRules.map((rule) => rule.taxCode));
      return [...yardRules, ...groupRules.filter((rule) => rule.taxLevel !== "MUNICIPAL" || !yardTaxCodes.has(rule.taxCode))];
    }, { isolationLevel: "RepeatableRead" });
  }
}

export async function createPrismaPayoutRepository(): Promise<RlsPrismaPayoutRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaPayoutRepository(prisma);
}
