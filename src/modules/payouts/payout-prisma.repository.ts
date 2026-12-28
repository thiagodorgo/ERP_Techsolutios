import { withTenantRls } from "../../database/rls.js";
import { fiscalMembershipDay, listFiscalConfigurationInTransaction, type FiscalTaxProfileDraft } from "../fiscal/fiscal-prisma.repository.js";
import { createPrismaFiscalTaxProfileDraft } from "../fiscal/fiscal.service.js";
import type { FiscalActor, FiscalTaxRule } from "../fiscal/fiscal.types.js";
import { RlsPrismaPayoutRepository as PayoutStore } from "./payout-store.prisma.js";

export { PrismaPayoutRepository } from "./payout-store.prisma.js";

export class RlsPrismaPayoutRepository extends PayoutStore {
  createTaxProfileDraft(actor: FiscalActor, draft: FiscalTaxProfileDraft): Promise<FiscalTaxRule> {
    return createPrismaFiscalTaxProfileDraft(this.client, actor, draft);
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
