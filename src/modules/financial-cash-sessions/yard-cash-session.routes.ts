import { Router, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import {
  YardCashSessionController,
  type YardCashSessionServiceResolver,
} from "./yard-cash-session.controller.js";
import { createDefaultYardCashSessionService } from "./yard-cash-session.service.js";

/**
 * B-FECHA-BALCAO-CAIXA C1a — rotas do caixa do balcão (/yard-cash-sessions/*).
 * Portão único: o MESMO da liquidação de diária (charging:settle + screen:impound_settlement);
 * nenhuma permissão nova (contrato congelado da fatia C1a).
 */
export function createYardCashSessionRouter(
  resolveService: YardCashSessionServiceResolver = createDefaultYardCashSessionService,
): Router {
  const router = Router();
  const controller = new YardCashSessionController(resolveService);
  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());
  const COUNTER_GATE = [requirePermission("charging:settle"), requirePermission("screen:impound_settlement")]; // SAME_GATE_AS_SETTLE
  router.get(
    "/yard-cash-sessions",
    ...COUNTER_GATE,
    handleAsyncRoute(async (request, response) => sendResult(response, await controller.board(request))),
  );
  router.get(
    "/yard-cash-sessions/movements",
    ...COUNTER_GATE,
    requirePermission("screen:patios.cash"), // CASH_PAGE_ROUTE_KEY
    handleAsyncRoute(async (request, response) => sendResult(response, await controller.movements(request))),
  );
  router.get(
    "/yard-cash-sessions/history",
    ...COUNTER_GATE,
    requirePermission("screen:patios.cash"), // CASH_PAGE_ROUTE_KEY
    handleAsyncRoute(async (request, response) => sendResult(response, await controller.history(request))),
  );
  router.get(
    "/yard-cash-sessions/:cashSessionId",
    ...COUNTER_GATE,
    handleAsyncRoute(async (request, response) => sendResult(response, await controller.detail(request))),
  );
  router.post(
    "/yard-cash-sessions/open",
    ...COUNTER_GATE,
    handleAsyncRoute(async (request, response) => sendResult(response, await controller.open(request))),
  );
  router.post(
    "/yard-cash-sessions/:cashSessionId/close",
    ...COUNTER_GATE,
    handleAsyncRoute(async (request, response) => sendResult(response, await controller.close(request))),
  );
  router.post(
    "/yard-cash-sessions/:cashSessionId/review",
    ...COUNTER_GATE,
    requirePermission("screen:patios.cash"), // CASH_PAGE_ROUTE_KEY
    requirePermission("charging:reverse_settlement"),
    handleAsyncRoute(async (request, response) => sendResult(response, await controller.review(request))),
  );
  return router;
}

function sendResult(response: Response, result: { readonly status?: number; readonly data?: unknown }): void {
  response.status(result.status ?? 200).json({ data: result.data });
}
