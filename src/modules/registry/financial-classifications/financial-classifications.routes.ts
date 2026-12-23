import { Router, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../../core-saas/routes/http.js";
import { FinancialClassificationController, type FinancialClassificationServiceResolver } from "./financial-classifications.controller.js";
import { createDefaultFinancialClassificationService } from "./financial-classifications.service.js";

type ControllerResult = {
  readonly status?: number;
  readonly body?: unknown;
  readonly data?: unknown;
};

// B-LEG-M12-08 — permissões próprias dos cadastros de classificação financeira (FIN/GEST).
export const COST_CENTER_PERMISSIONS = {
  read: "cost_centers:read",
  create: "cost_centers:create",
  update: "cost_centers:update",
} as const;
export const FINANCIAL_CATEGORY_PERMISSIONS = {
  read: "financial_categories:read",
  create: "financial_categories:create",
  update: "financial_categories:update",
} as const;

export function createFinancialClassificationRouter(
  resolveService: FinancialClassificationServiceResolver = createDefaultFinancialClassificationService,
): Router {
  const router = Router();
  const controller = new FinancialClassificationController(resolveService);

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  router.get("/cost-centers", requirePermission(COST_CENTER_PERMISSIONS.read), handleAsyncRoute(async (request, response) => {
    sendResult(response, await controller.listCostCenters(request));
  }));
  // B-LEG-M12-08b-a (EM-03, A8.1) — leitura agregada e sugestão com a MESMA chave de leitura das listas,
  // declaradas ANTES das rotas por id (o Express casa na ordem: depois, `:costCenterId` engoliria "usage").
  router.get("/cost-centers/usage", requirePermission(COST_CENTER_PERMISSIONS.read), handleAsyncRoute(async (request, response) => {
    sendResult(response, await controller.costCenterUsage(request));
  }));
  router.post("/cost-centers", requirePermission(COST_CENTER_PERMISSIONS.create), handleAsyncRoute(async (request, response) => {
    sendResult(response, await controller.createCostCenter(request));
  }));
  router.get("/cost-centers/:costCenterId", requirePermission(COST_CENTER_PERMISSIONS.read), handleAsyncRoute(async (request, response) => {
    sendResult(response, await controller.getCostCenter(request));
  }));
  router.patch("/cost-centers/:costCenterId", requirePermission(COST_CENTER_PERMISSIONS.update), handleAsyncRoute(async (request, response) => {
    sendResult(response, await controller.updateCostCenter(request));
  }));

  router.get("/financial-categories", requirePermission(FINANCIAL_CATEGORY_PERMISSIONS.read), handleAsyncRoute(async (request, response) => {
    sendResult(response, await controller.listCategories(request));
  }));
  router.get("/financial-categories/origin-usage", requirePermission(FINANCIAL_CATEGORY_PERMISSIONS.read), handleAsyncRoute(async (request, response) => {
    sendResult(response, await controller.originUsage(request));
  }));
  router.get("/financial-categories/suggestion", requirePermission(FINANCIAL_CATEGORY_PERMISSIONS.read), handleAsyncRoute(async (request, response) => {
    sendResult(response, await controller.suggestClassification(request));
  }));
  router.post("/financial-categories", requirePermission(FINANCIAL_CATEGORY_PERMISSIONS.create), handleAsyncRoute(async (request, response) => {
    sendResult(response, await controller.createCategory(request));
  }));
  router.get("/financial-categories/:financialCategoryId", requirePermission(FINANCIAL_CATEGORY_PERMISSIONS.read), handleAsyncRoute(async (request, response) => {
    sendResult(response, await controller.getCategory(request));
  }));
  router.patch("/financial-categories/:financialCategoryId", requirePermission(FINANCIAL_CATEGORY_PERMISSIONS.update), handleAsyncRoute(async (request, response) => {
    sendResult(response, await controller.updateCategory(request));
  }));

  return router;
}

function sendResult(response: Response, result: ControllerResult): void {
  response.status(result.status ?? 200).json(result.body ?? { data: result.data });
}
