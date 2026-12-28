import { Router, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { FINANCIAL_ENTRY_PERMISSIONS } from "./financial-entry.routes.js";
import { FinancialSettlementBatchController, type FinancialSettlementBatchServiceResolver } from "./financial-settlement-batch.controller.js";
import { createDefaultFinancialSettlementBatchService } from "./financial-settlement-batch.service.js";

export function createFinancialSettlementBatchRouter(
  resolveService: FinancialSettlementBatchServiceResolver = createDefaultFinancialSettlementBatchService,
): Router {
  const router = Router();
  const controller = new FinancialSettlementBatchController(resolveService);
  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());
  router.post(
    "/financial-title-settlement-batches",
    requirePermission(FINANCIAL_ENTRY_PERMISSIONS.create),
    handleAsyncRoute(async (request, response) => sendResult(response, await controller.create(request))),
  );
  router.post(
    "/financial-title-settlement-batches/preview",
    requirePermission(FINANCIAL_ENTRY_PERMISSIONS.create),
    handleAsyncRoute(async (request, response) => sendResult(response, await controller.preview(request))),
  );
  router.get(
    "/financial-title-settlement-batches",
    requirePermission(FINANCIAL_ENTRY_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => sendResult(response, await controller.list(request))),
  );
  router.get(
    "/financial-title-settlement-batches/:settlementBatchId",
    requirePermission(FINANCIAL_ENTRY_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => sendResult(response, await controller.get(request))),
  );
  return router;
}

function sendResult(response: Response, result: { readonly status?: number; readonly data?: unknown }): void {
  response.status(result.status ?? 200).json({ data: result.data });
}

