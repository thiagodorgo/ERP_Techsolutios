import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import type { FinancialCashSessionService } from "./financial-cash-session.service.js";
import type { FinancialCashSession } from "./financial-cash-session.types.js";

export type FinancialCashSessionServiceResolver = () => Promise<FinancialCashSessionService>;

export class FinancialCashSessionController {
  constructor(private readonly resolveService: FinancialCashSessionServiceResolver) {}

  async current(request: Request) {
    const actor = requireTenantContext(request);
    const item = await (await this.resolveService()).current(actor, String(request.query.yard_id ?? ""), String(request.query.account_id ?? ""));
    return { data: item ? dto(item) : null };
  }

  async open(request: Request) {
    const actor = requireTenantContext(request);
    const item = await (await this.resolveService()).open(actor, (request.body ?? {}) as Record<string, unknown>);
    await this.audit(request, "financial_cash_session.opened", item);
    return { status: 201, data: dto(item) };
  }

  async close(request: Request) {
    const actor = requireTenantContext(request);
    const item = await (await this.resolveService()).close(
      actor,
      readRouteParam(request.params.cashSessionId),
      (request.body ?? {}) as Record<string, unknown>,
    );
    await this.audit(request, "financial_cash_session.closed", item);
    return { data: dto(item) };
  }

  private audit(request: Request, action: string, item: FinancialCashSession): Promise<void> {
    return recordRequestAuditBestEffort(request, {
      action,
      resourceType: "financial_cash_session",
      resourceId: item.id,
      outcome: "success",
      severity: "info",
      metadata: { status: item.status, yard_id: item.yardId },
    });
  }
}

function dto(item: FinancialCashSession) {
  return {
    id: item.id,
    yard_id: item.yardId,
    account_id: item.accountId,
    status: item.status,
    opening_amount: Number(item.openingAmountCents) / 100,
    expected_amount: item.expectedAmountCents === undefined ? null : Number(item.expectedAmountCents) / 100,
    counted_amount: item.countedAmountCents === undefined ? null : Number(item.countedAmountCents) / 100,
    difference_amount: item.differenceAmountCents === undefined ? null : Number(item.differenceAmountCents) / 100,
    difference_justification: item.differenceJustification ?? null,
    opened_at: item.openedAt.toISOString(),
    closed_at: item.closedAt?.toISOString() ?? null,
  };
}

