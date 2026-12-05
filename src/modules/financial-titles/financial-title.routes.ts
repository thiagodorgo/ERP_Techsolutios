import { Router, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requireAnyPermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { titleRoutePermissions } from "./financial-title.access.js";
import { FinancialTitleController, type FinancialTitleServiceResolver } from "./financial-title.controller.js";
import { createDefaultFinancialTitleService } from "./financial-title.service.js";

type ControllerResult = {
  readonly status?: number;
  readonly body?: unknown;
  readonly data?: unknown;
};

export const FINANCIAL_TITLE_PERMISSIONS = {
  read: "financial_titles:read",
  create: "financial_titles:create",
  update: "financial_titles:update",
  delete: "financial_titles:delete",
} as const;

export function createFinancialTitleRouter(
  resolveService: FinancialTitleServiceResolver = createDefaultFinancialTitleService,
): Router {
  const router = Router();
  const controller = new FinancialTitleController(resolveService);

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  router.get(
    "/financial-titles",
    requireAnyPermission(titleRoutePermissions("read")),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.list(request));
    }),
  );

  router.post(
    "/financial-titles",
    requireAnyPermission(titleRoutePermissions("create")),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.create(request));
    }),
  );

  router.get(
    "/financial-titles/:financialTitleId",
    requireAnyPermission(titleRoutePermissions("read")),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.get(request));
    }),
  );

  // Transição de status (máquina de estado). Usa a permissão de update (é uma mutação de estado).
  router.patch(
    "/financial-titles/:financialTitleId/status",
    requireAnyPermission(titleRoutePermissions("update")),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.changeStatus(request));
    }),
  );

  router.patch(
    "/financial-titles/:financialTitleId",
    requireAnyPermission(titleRoutePermissions("update")),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.update(request));
    }),
  );

  // B-LEG-M04-02a — DELETE lógico (deleted_at) exige a chave PRÓPRIA de excluir: geral ou do lado.
  router.delete(
    "/financial-titles/:financialTitleId",
    requireAnyPermission(titleRoutePermissions("delete")),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.delete(request));
    }),
  );

  return router;
}

function sendResult(response: Response, result: ControllerResult): void {
  response.status(result.status ?? 200).json(result.body ?? { data: result.data });
}
