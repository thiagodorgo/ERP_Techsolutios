import { Router, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { FINANCIAL_ENTRY_PERMISSIONS } from "../financial-entries/financial-entry.routes.js";
import { FinancialCashSessionController, type FinancialCashSessionServiceResolver } from "./financial-cash-session.controller.js";
import { createDefaultFinancialCashSessionService } from "./financial-cash-session.service.js";

export function createFinancialCashSessionRouter(
  resolveService: FinancialCashSessionServiceResolver = createDefaultFinancialCashSessionService,
): Router {
  const router = Router();
  const controller = new FinancialCashSessionController(resolveService);
  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());
  router.get(
    "/financial-cash-sessions/current",
    requirePermission(FINANCIAL_ENTRY_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => sendResult(response, await controller.current(request))),
  );
  router.post(
    "/financial-cash-sessions/open",
    requirePermission(FINANCIAL_ENTRY_PERMISSIONS.create),
    handleAsyncRoute(async (request, response) => sendResult(response, await controller.open(request))),
  );
  router.post(
    "/financial-cash-sessions/:cashSessionId/close",
    requirePermission(FINANCIAL_ENTRY_PERMISSIONS.update),
    handleAsyncRoute(async (request, response) => sendResult(response, await controller.close(request))),
  );
  return router;
}

function sendResult(response: Response, result: { readonly status?: number; readonly data?: unknown }): void {
  response.status(result.status ?? 200).json({ data: result.data });
}

