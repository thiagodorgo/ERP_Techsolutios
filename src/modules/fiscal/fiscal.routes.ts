import { Router, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { FiscalController, type FiscalServiceResolver } from "./fiscal.controller.js";
import { createDefaultFiscalService } from "./fiscal.service.js";

export const FISCAL_PERMISSIONS = { read: "fiscal_documents:read", manage: "fiscal_config:manage" } as const;

export function createFiscalRouter(resolveService: FiscalServiceResolver = createDefaultFiscalService): Router {
  const router = Router();
  const controller = new FiscalController(resolveService);
  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());
  router.get("/fiscal/configuration", requirePermission(FISCAL_PERMISSIONS.read), handleAsyncRoute(async (request, response) => send(response, await controller.list(request))));
  router.post("/fiscal/service-classifications", requirePermission(FISCAL_PERMISSIONS.manage), handleAsyncRoute(async (request, response) => send(response, await controller.createService(request))));
  router.post("/fiscal/tax-rules", requirePermission(FISCAL_PERMISSIONS.manage), handleAsyncRoute(async (request, response) => send(response, await controller.createTaxRule(request))));
  router.post("/fiscal/issuer-settings", requirePermission(FISCAL_PERMISSIONS.manage), handleAsyncRoute(async (request, response) => send(response, await controller.createIssuerSetting(request))));
  return router;
}

function send(response: Response, result: { status?: number; data: unknown }): void { response.status(result.status ?? 200).json({ data: result.data }); }
