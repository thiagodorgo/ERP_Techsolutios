import { Router, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import type { Permission } from "../core-saas/permissions/catalog.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import {
  LegacyReconciliationController, type LegacyM10ParityServiceResolver, type LegacyReconciliationServiceResolver,
} from "./reconciliation.controller.js";

export const LEGACY_RECONCILIATION_PERMISSIONS = {
  read: "legacy_import:read",
  screen: "legacy_import:read_reconciliation",
  write: "legacy_import:write",
} as const satisfies Record<string, Permission>;

export function createLegacyReconciliationRouter(
  resolveService?: LegacyReconciliationServiceResolver,
  resolveM10Service?: LegacyM10ParityServiceResolver,
): Router {
  const router = Router();
  const controller = new LegacyReconciliationController(resolveService, resolveM10Service);
  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());
  router.get(
    "/legacy-import/batches/:batchId/reconciliation",
    requirePermission(LEGACY_RECONCILIATION_PERMISSIONS.read),
    requirePermission(LEGACY_RECONCILIATION_PERMISSIONS.screen),
    handleAsyncRoute(async (request, response) => sendResult(response, await controller.get(request))),
  );
  router.post(
    "/legacy-import/batches/:batchId/reconciliation/m10",
    requirePermission(LEGACY_RECONCILIATION_PERMISSIONS.write),
    requirePermission(LEGACY_RECONCILIATION_PERMISSIONS.screen),
    handleAsyncRoute(async (request, response) => sendResult(response, await controller.generateM10(request), 201)),
  );
  return router;
}

function sendResult(response: Response, result: { readonly data: unknown }, status = 200): void {
  response.status(status).json({ data: result.data });
}
