import { Router, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import type { Permission } from "../core-saas/permissions/catalog.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { LegacyReconciliationController, type LegacyReconciliationServiceResolver } from "./reconciliation.controller.js";

export const LEGACY_RECONCILIATION_PERMISSIONS = {
  read: "legacy_import:read",
  screen: "legacy_import:read_reconciliation",
} as const satisfies Record<string, Permission>;

export function createLegacyReconciliationRouter(resolveService?: LegacyReconciliationServiceResolver): Router {
  const router = Router();
  const controller = new LegacyReconciliationController(resolveService);
  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());
  router.get(
    "/legacy-import/batches/:batchId/reconciliation",
    requirePermission(LEGACY_RECONCILIATION_PERMISSIONS.read),
    requirePermission(LEGACY_RECONCILIATION_PERMISSIONS.screen),
    handleAsyncRoute(async (request, response) => sendResult(response, await controller.get(request))),
  );
  return router;
}

function sendResult(response: Response, result: { readonly data: unknown }): void {
  response.status(200).json({ data: result.data });
}
