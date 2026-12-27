import { Router } from "express";
import { attachAuthenticatedActor } from "../auth/middleware/authenticated-actor.middleware.js";
import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission, requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute, readRouteParam } from "../core-saas/routes/http.js";
import { CashInService } from "./cash-in.service.js";
import { FinancialCashSessionError } from "./financial-cash-session.service.js";

export function createCashInRouter(): Router {
  const router = Router();
  const gate = [
    attachAuthenticatedActor(),
    tenantContextMiddleware,
    createPersistentRbacContextMiddleware(),
    requirePermission("charging:settle"),
    requirePermission("screen:impound_settlement"),
    requirePermission("charging:cash_out"),
  ];
  router.post("/yard-cash-sessions/:cashSessionId/cash-ins", ...gate, handleAsyncRoute(async (request, response) => {
    const cashSessionId = routeId(readRouteParam(request.params.cashSessionId), "invalid_cash_session_id", "Caixa inválido.");
    const actor = requireTenantContext(request);
    const result = await (await defaultService()).register(actor, cashSessionId, requestBody(request.body));
    if (result.created) {
      await recordRequestAuditBestEffort(request, {
        action: "cash_in.registered", resourceType: "cash_in", resourceId: result.id,
        outcome: "success", severity: "info", metadata: { cash_session_id: cashSessionId },
      });
    }
    response.status(201).json({ data: { id: result.id, status: "paid", entry: { id: result.entryId } } });
  }));
  router.post("/yard-cash-sessions/cash-ins/:cashInId/reverse", ...gate, handleAsyncRoute(async (request, response) => {
    const id = routeId(readRouteParam(request.params.cashInId), "invalid_cash_in_id", "Entrada avulsa inválida.");
    const actor = requireTenantContext(request);
    const { reason, ...result } = await (await defaultService()).reverse(actor, id, requestBody(request.body));
    await recordRequestAuditBestEffort(request, {
      action: "cash_in.reversed", resourceType: "cash_in", resourceId: result.id,
      outcome: "success", severity: "info", metadata: { reason, counter_entry_id: result.counterEntryId },
    });
    response.json({ data: result });
  }));
  return router;
}

function requestBody(value: unknown): Record<string, unknown> {
  if (value === undefined) return {};
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new FinancialCashSessionError(400, "invalid_body_field", "Corpo da requisição inválido.");
  }
  return value as Record<string, unknown>;
}

function routeId(value: string, reason: string, message: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new FinancialCashSessionError(400, reason, message);
  }
  return value.toLowerCase();
}

let servicePromise: Promise<CashInService> | undefined;
function defaultService(): Promise<CashInService> {
  servicePromise ??= Promise.all([
    import("../../database/prisma.js"),
    import("./financial-cash-session-prisma.repository.js"),
  ]).then(([database, repository]) => new CashInService(new repository.PrismaCashOutPaymentUow(database.prisma)));
  return servicePromise;
}
