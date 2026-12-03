import { Router, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import {
  FinancialInstitutionController,
  type FinancialInstitutionServiceResolver,
} from "./financial-institution.controller.js";
import { createDefaultFinancialInstitutionService } from "./financial-institution.service.js";

type ControllerResult = {
  readonly status?: number;
  readonly body?: unknown;
  readonly data?: unknown;
};

export const FINANCIAL_INSTITUTION_PERMISSIONS = {
  read: "financial_institutions:read",
  manage: "financial_institutions:manage",
} as const;

export function createFinancialInstitutionRouter(
  resolveService: FinancialInstitutionServiceResolver = createDefaultFinancialInstitutionService,
): Router {
  const router = Router();
  const controller = new FinancialInstitutionController(resolveService);

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  router.get(
    "/financial-institutions",
    requirePermission(FINANCIAL_INSTITUTION_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.list(request));
    }),
  );

  router.post(
    "/financial-institutions",
    requirePermission(FINANCIAL_INSTITUTION_PERMISSIONS.manage),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.create(request));
    }),
  );

  router.get(
    "/financial-institutions/:financialInstitutionId",
    requirePermission(FINANCIAL_INSTITUTION_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.get(request));
    }),
  );

  router.patch(
    "/financial-institutions/:financialInstitutionId",
    requirePermission(FINANCIAL_INSTITUTION_PERMISSIONS.manage),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.update(request));
    }),
  );

  return router;
}

function sendResult(response: Response, result: ControllerResult): void {
  response.status(result.status ?? 200).json(result.body ?? { data: result.data });
}
