import type { BillingVehiclesQuery } from "./billing.validators.js";
import { canAccessRequiredYard, resolveActorAccessScope, type EffectiveUserAccessScope, type UserAccessScopeReader } from "../../core-saas/access-scope/user-access-scope.js";
import type { BillingMoneyRow } from "./billing.money.js";
import { ReportError } from "../report.types.js";
import { buildBillingReport } from "./billing.report.js";

type BillingScopedRow = BillingMoneyRow & { yardId: string | null };
export interface BillingSource {
  list(tenantId: string, scope: EffectiveUserAccessScope, query: BillingVehiclesQuery): Promise<readonly BillingScopedRow[]>;
}
export class BillingReportService {
  constructor(private readonly source: BillingSource, private readonly scopes: UserAccessScopeReader) {}
  async list(actor: { tenantId: string; userId: string }, query: BillingVehiclesQuery, pagination?: { limit: number; offset: number }) {
    const scope = await resolveActorAccessScope(this.scopes, actor);
    if (!scope.organizationWide && ((query.yardId && !scope.yardIds.has(query.yardId)) || (query.branchId && !scope.branchIds.has(query.branchId)))) {
      throw new ReportError(404, "REPORT_NOT_FOUND", "scope_not_found", "Relatório não encontrado.");
    }
    const rows = await this.source.list(actor.tenantId, scope, query);
    return { ...buildBillingReport(rows.filter((row) => canAccessRequiredYard(scope, row.yardId)), pagination), view: query.view, appliedFilters: { ...query } };
  }
}
