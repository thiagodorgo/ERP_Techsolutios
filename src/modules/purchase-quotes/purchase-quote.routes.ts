import { Router, type Response } from "express";

import {
  createPersistentRbacContextMiddleware,
  type PersistentAuthorizationResolver,
} from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { PurchaseQuoteController, type PurchaseQuoteServiceResolver } from "./purchase-quote.controller.js";
import { createDefaultPurchaseQuoteService } from "./purchase-quote.service.js";
import { PURCHASE_QUOTE_PERMISSIONS } from "./purchase-quote.types.js";

type ControllerResult = {
  readonly status?: number;
  readonly body?: unknown;
  readonly data?: unknown;
};

export type PurchaseQuoteRouterOptions = {
  readonly resolveService?: PurchaseQuoteServiceResolver;
  readonly resolveAuthorization?: PersistentAuthorizationResolver;
};

// B-FROTA-COMPRAS fatia (b): as três chaves nascem BLOQUEADAS (fora de todo papel); sem a chave, 403 antes do serviço.
export function createPurchaseQuoteRouter(options: PurchaseQuoteRouterOptions = {}): Router {
  const router = Router();
  const controller = new PurchaseQuoteController(options.resolveService ?? createDefaultPurchaseQuoteService);

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware(options.resolveAuthorization ? { resolveAuthorization: options.resolveAuthorization } : {}));

  router.get(
    "/purchase-quotes",
    requirePermission(PURCHASE_QUOTE_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.list(request));
    }),
  );

  router.post(
    "/purchase-quotes",
    requirePermission(PURCHASE_QUOTE_PERMISSIONS.create),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.create(request));
    }),
  );

  router.get(
    "/purchase-quotes/:quoteId",
    requirePermission(PURCHASE_QUOTE_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.get(request));
    }),
  );

  router.patch(
    "/purchase-quotes/:quoteId",
    requirePermission(PURCHASE_QUOTE_PERMISSIONS.create),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.update(request));
    }),
  );

  router.post(
    "/purchase-quotes/:quoteId/approve",
    requirePermission(PURCHASE_QUOTE_PERMISSIONS.approve),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.approve(request));
    }),
  );

  router.post(
    "/purchase-quotes/:quoteId/reject",
    requirePermission(PURCHASE_QUOTE_PERMISSIONS.approve),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.reject(request));
    }),
  );

  return router;
}

function sendResult(response: Response, result: ControllerResult): void {
  response.status(result.status ?? 200).json(result.body ?? { data: result.data });
}
