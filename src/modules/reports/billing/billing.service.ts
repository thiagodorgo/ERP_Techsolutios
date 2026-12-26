import { canAccessRequiredYard, resolveActorAccessScope, type EffectiveUserAccessScope, type UserAccessScopeReader } from "../../core-saas/access-scope/user-access-scope.js";
import type { BillingMoneyRow } from "./billing.money.js";
import { buildBillingReport } from "./billing.report.js";

type BillingScopedRow = BillingMoneyRow & { yardId: string | null };
export interface BillingSource {
  list(tenantId: string, scope: EffectiveUserAccessScope): Promise<readonly BillingScopedRow[]>;
}
export class BillingReportService {
  constructor(private readonly source: BillingSource, private readonly scopes: UserAccessScopeReader) {}
  async list(actor: { tenantId: string; userId: string }) {
    const scope = await resolveActorAccessScope(this.scopes, actor);
    const rows = await this.source.list(actor.tenantId, scope);
    return buildBillingReport(rows.filter((row) => canAccessRequiredYard(scope, row.yardId)));
  }
}
