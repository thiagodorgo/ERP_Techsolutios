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
    requireAnyPermission(titleRoutePermissions("read"), { screenByTitleDirection: true }),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.list(request));
    }),
  );

  router.post(
    "/financial-titles",
    requireAnyPermission(titleRoutePermissions("create"), { screenByTitleDirection: true }),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.create(request));
    }),
  );

  // B-LEG-M04-02b (§3.4) — lançamento em N parcelas (um lançamento, uma chave contra duplicidade).
  // Permissão de CRIAR do lado declarado no corpo (a regra por lado roda no serviço).
  router.post(
    "/financial-titles/installments",
    requireAnyPermission(titleRoutePermissions("create")),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.createInstallments(request));
    }),
  );

  // B-LEG-M04-02b (§3.4) — prévia da grade: a ÚNICA fonte da divisão para a tela (não escreve nada).
  router.post(
    "/financial-titles/installments/preview",
    requireAnyPermission(titleRoutePermissions("create")),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.previewInstallments(request));
    }),
  );

  // B-LEG-M04-02b (§3.4) — sugestão do próximo documento. Registrada ANTES de
  // "/financial-titles/:financialTitleId", senão "next-document" cai no parâmetro de detalhe.
  router.get(
    "/financial-titles/next-document",
    requireAnyPermission(titleRoutePermissions("create"), { screenByTitleDirection: true }),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.nextDocument(request));
    }),
  );

  router.get(
    "/financial-titles/:financialTitleId",
    requireAnyPermission(titleRoutePermissions("read"), { screenByTitleDirection: true }),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.get(request));
    }),
  );

  // B-LEG-M04-02c (§3.8) — histórico de negócio do título: leitura do lado (regra por lado no serviço,
  // 404 de outra organização antes do 403), vale também para o título excluído.
  router.get(
    "/financial-titles/:financialTitleId/history",
    requireAnyPermission(titleRoutePermissions("read")),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.history(request));
    }),
  );

  router.post(
    "/financial-titles/:financialTitleId/classification",
    requireAnyPermission(titleRoutePermissions("update")),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.classify(request));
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
