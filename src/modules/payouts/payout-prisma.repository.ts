import { withTenantRls } from "../../database/rls.js";
import { fiscalMembershipDay, listFiscalConfigurationInTransaction, type FiscalTaxProfileDraft } from "../fiscal/fiscal-prisma.repository.js";
import { createPrismaFiscalTaxProfileDraft } from "../fiscal/fiscal.service.js";
import type { FiscalActor, FiscalTaxRule } from "../fiscal/fiscal.types.js";
import { PrismaProviderTariffRepository } from "../subscription-billing/providers/provider-tariff.prisma.js";
import { ProviderTariffError } from "../subscription-billing/providers/provider-tariff.service.js";
import { calculateYardPayoutExample } from "./payout-allocation.engine.js";
import { resolveEffectivePayoutRule } from "./payout-allocation.service.js";
import { resolvePlatformMarginSnapshot } from "./payout-platform-margin.service.js";
import { resolvePayoutTaxSnapshot } from "./payout-tax-setting.service.js";
import { PayoutError, type PayoutRule } from "./payout.types.js";
import { RlsPrismaPayoutRepository as PayoutStore, PrismaPayoutRepository } from "./payout-store.prisma.js";

export { PrismaPayoutRepository } from "./payout-store.prisma.js";

export class RlsPrismaPayoutRepository extends PayoutStore {
  createTaxProfileDraft(actor: FiscalActor, draft: FiscalTaxProfileDraft): Promise<FiscalTaxRule> {
    return createPrismaFiscalTaxProfileDraft(this.client, actor, draft);
  }

  /** Read-only example for an already authorized rule. All inputs share the same snapshot. */
  async readRuleExample(rule: PayoutRule, at: Date) {
    const { tenantId, yardId } = rule;
    return withTenantRls(this.client, tenantId, async (tx) => {
      const yardWhere = { tenant_id: tenantId, yard_id: yardId };
      const yard = await tx.yard.findFirst({
        where: { tenant_id: tenantId, id: yardId, active: true },
        select: { id: true },
      });
      if (!yard) return null;
      try {
        const active = await new PrismaPayoutRepository(tx).getActiveRule(rule);
        // O exemplo usa o MESMO seletor do checkout Pix (item sempre nulo): o pagamento real nunca
        // escolhe regra de item. Para regra de item, `selected` passa a ser o nulo e o exemplo não nasce.
        const selected = active ? resolveEffectivePayoutRule([active], yardId, null, at) : null;
        if (selected?.id !== rule.id) return null;

        const taxPeriod = { valid_from: { lte: at }, OR: [{ valid_to: null }, { valid_to: { gt: at } }] };
        const [tariff, tenantTaxes, yardTaxes, margins] = await Promise.all([
          new PrismaProviderTariffRepository(tx).findEffective({
            provider: "stripe", currency: "BRL", paymentMethod: "pix", cardRegion: "not_applicable", installmentCount: 0,
          }, at),
          tx.tenantPayoutSetting.findMany({ where: { tenant_id: tenantId, ...taxPeriod } }),
          tx.yardPayoutTaxSetting.findMany({ where: { ...yardWhere, ...taxPeriod } }),
          tx.platformPayoutShareRate.findMany({ where: {
            tenant_id: tenantId, status: "ACTIVE", effective_from: { lte: at },
            OR: [{ effective_to: null }, { effective_to: { gt: at } }],
          } }),
        ]);
        if (!tariff) return null;

        const municipal = (row: (typeof yardTaxes)[number] | (typeof tenantTaxes)[number]) => ({
          id: row.id, municipalTaxRate: row.municipal_tax_rate.toString(), validFrom: row.valid_from, validTo: row.valid_to,
        });
        const taxes = resolvePayoutTaxSnapshot(
          tenantTaxes.map((row) => ({ ...municipal(row), invoiceTaxRate: row.invoice_tax_rate.toString() })),
          yardTaxes.map(municipal),
          at,
        );
        const { platformMarginRate, platformMarginRuleId } = resolvePlatformMarginSnapshot(margins.flatMap((row) =>
          row.effective_from ? [{
            id: row.id, version: row.version, status: "ACTIVE" as const, percentage: row.rate_percent.toFixed(6),
            validFrom: row.effective_from, validTo: row.effective_to, contractApprovedAt: row.contract_approved_at,
          }] : [],
        ), at);
        if (platformMarginRuleId === null) return null;
        const yardPercentage = selected.profileId ? selected.yardPercentage ?? "100" : selected.percentage;
        // O exemplo vem do MESMO cálculo do pagamento real: a cobrança examina o split e a margem
        // da plataforma entra na conta (CA-4 / D-DONO-2912), por isso `hasPlatformSplit` é verdadeiro.
        return yardPercentage === undefined ? null : calculateYardPayoutExample({ ...taxes, platformMarginRate }, tariff, yardPercentage, "pix", true);
      } catch (error) {
        if (error instanceof PayoutError || error instanceof ProviderTariffError) return null;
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
