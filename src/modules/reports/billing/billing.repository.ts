import { BUSINESS_TIMEZONE } from "../../../config/business-time.js";
import { resolveLegacyWallClock } from "../../legacy-import/legacy-wall-clock.js";
import type { EffectiveUserAccessScope } from "../../core-saas/access-scope/user-access-scope.js";
import type { BillingVehiclesQuery } from "./billing.validators.js";

// A consulta de pagamento usa o dia civil de São Paulo; outras datas ainda não foram implementadas.
export function billingChargeWhere(tenantId: string, scope: EffectiveUserAccessScope, query: BillingVehiclesQuery) {
  if (query.orderBy && query.orderBy !== "payment") throw new Error("BILLING_ORDER_NOT_IMPLEMENTED");
  const midnight = (civil: Date) => new Date(resolveLegacyWallClock(civil.getUTCFullYear(), civil.getUTCMonth() + 1, civil.getUTCDate(), 0, 0, 0, BUSINESS_TIMEZONE).instantMs);
  const from = midnight(new Date(`${query.from}T00:00:00.000Z`));
  const nextDay = new Date(`${query.to}T00:00:00.000Z`);
  nextDay.setUTCDate(nextDay.getUTCDate() + 1);
  const to = midnight(nextDay);
  return { tenant_id: tenantId, ...(scope.organizationWide ? {} : { process: { yard_id: { in: [...scope.yardIds] } } }), settled_at: { gte: from, lt: to } };
}

export class PrismaBillingSource {
  constructor(private readonly client: import("@prisma/client").PrismaClient) {}

  async list(tenantId: string, scope: EffectiveUserAccessScope, query: BillingVehiclesQuery) {
    if (query.groupBy || query.situation || query.withAdjustment !== undefined) throw new Error("BILLING_FILTER_NOT_IMPLEMENTED");
    const { withTenantRls } = await import("../../../database/rls.js");
    return withTenantRls(this.client, tenantId, async (tx) => {
      const rows = await tx.processCharge.findMany({
        where: billingChargeWhere(tenantId, scope, query),
        select: { process_id: true, total_amount: true, currency: true, process: { select: { yard_id: true } } },
        orderBy: [{ settled_at: "asc" }, { id: "asc" }],
      });
      return rows.map((row) => ({ processId: row.process_id, amount: row.total_amount.toFixed(2), currency: row.currency, yardId: row.process.yard_id }));
    });
  }
}
