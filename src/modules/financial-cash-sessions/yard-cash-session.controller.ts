import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import type { FinancialCashSession } from "./financial-cash-session.types.js";
import { sessionDto, type YardCashSessionService } from "./yard-cash-session.service.js";

/**
 * B-FECHA-BALCAO-CAIXA C1a — controller do caixa do balcão.
 * Auditoria reaproveita as duas ações do B-J4 (#1081), metadata {status, yard_id}.
 */
export type YardCashSessionServiceResolver = () => Promise<YardCashSessionService>;

export class YardCashSessionController {
  constructor(private readonly resolveService: YardCashSessionServiceResolver) {}

  async board(request: Request) {
    const actor = requireTenantContext(request);
    return { data: await (await this.resolveService()).board(actor) };
  }

  async detail(request: Request) {
    const actor = requireTenantContext(request);
    return {
      data: await (await this.resolveService()).detail(
        actor,
        readRouteParam(request.params.cashSessionId),
        request.query,
      ),
    };
  }

  async movements(request: Request) {
    const actor = requireTenantContext(request);
    return { data: await (await this.resolveService()).movements(actor, request.query) };
  }

  async history(request: Request) {
    const actor = requireTenantContext(request);
    return { data: await (await this.resolveService()).history(actor, request.query) };
  }

  async review(request: Request) {
    const actor = requireTenantContext(request);
    return {
      data: await (await this.resolveService()).review(actor, readRouteParam(request.params.cashSessionId), request.body),
    };
  }

  async open(request: Request) {
    const actor = requireTenantContext(request);
    const item = await (await this.resolveService()).open(actor, (request.body ?? {}) as Record<string, unknown>);
    await this.audit(request, "financial_cash_session.opened", item);
    return { status: 201, data: sessionDto(item) };
  }

  async close(request: Request) {
    const actor = requireTenantContext(request);
    const item = await (await this.resolveService()).close(
      actor,
      readRouteParam(request.params.cashSessionId),
      (request.body ?? {}) as Record<string, unknown>,
    );
    await this.audit(request, "financial_cash_session.closed", item);
    return { data: sessionDto(item) };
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
