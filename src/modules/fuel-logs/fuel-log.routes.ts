import { Router, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { createPayableSourceRoutes } from "../financial-titles/payable-source.routes.js";
import { FuelLogController, type FuelLogServiceResolver } from "./fuel-log.controller.js";
import { createDefaultFuelLogService } from "./fuel-log.service.js";

type ControllerResult = {
  readonly status?: number;
  readonly body?: unknown;
  readonly data?: unknown;
};

export const FUEL_LOG_PERMISSIONS = {
  read: "fuel_logs:read",
  create: "fuel_logs:create",
  update: "fuel_logs:update",
} as const;
const FUEL_SCREEN_PERMISSION = "screen:fleet.fuel" as const;

export function createFuelLogRouter(resolveService: FuelLogServiceResolver = createDefaultFuelLogService): Router {
  const router = Router();
  const controller = new FuelLogController(resolveService);

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  router.get(
    "/fuel-logs",
    requirePermission(FUEL_LOG_PERMISSIONS.read),
    requirePermission(FUEL_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.list(request));
    }),
  );

  router.post(
    "/fuel-logs",
    requirePermission(FUEL_LOG_PERMISSIONS.create),
    requirePermission(FUEL_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.create(request));
    }),
  );

  router.get(
    "/fuel-logs/summary",
    requirePermission(FUEL_LOG_PERMISSIONS.read),
    requirePermission(FUEL_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.summary(request));
    }),
  );

  router.get(
    "/fuel-logs/payable-review",
    requirePermission(FUEL_LOG_PERMISSIONS.read),
    requirePermission(FUEL_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.listPayableReview(request));
    }),
  );

  router.get(
    "/fuel-logs/fleet-consumption",
    requirePermission(FUEL_LOG_PERMISSIONS.read),
    requirePermission(FUEL_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.fleetConsumption(request));
    }),
  );

  router.post(
    "/fuel-logs/payable-review",
    requirePermission(FUEL_LOG_PERMISSIONS.read),
    requirePermission(FUEL_SCREEN_PERMISSION),
    requirePermission("financial_titles:create"),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.confirmPayableReview(request));
    }),
  );

  router.get(
    "/fuel-logs/:fuelLogId",
    requirePermission(FUEL_LOG_PERMISSIONS.read),
    requirePermission(FUEL_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.get(request));
    }),
  );

  router.patch(
    "/fuel-logs/:fuelLogId",
    requirePermission(FUEL_LOG_PERMISSIONS.update),
    requirePermission(FUEL_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.update(request));
    }),
  );

  // Ω4C PR-02 — Contas a Pagar por origem: POST/DELETE/GET /fuel-logs/:id/payable. resolveOwnership usa o
  // service.get() do PRÓPRIO módulo (404 cross-tenant nativo) antes de tocar título. Herda tenant+RBAC daqui.
  router.use(
    "/fuel-logs",
    createPayableSourceRoutes({
      sourceType: "fuel_log",
      launchPayable: async (finance, actor, sourceId, amount, dueDate, requestedYard) => {
        const { civilDueDate } = await import("../financial-titles/financial-title.validators.js");
        const yardId = await finance.resolveSourceYard(actor, requestedYard);
        return (await resolveService()).launchPayable(actor, sourceId, amount, civilDueDate(dueDate), yardId);
      },
      resolveOwnership: async (actor, sourceId) => {
        await (await resolveService()).get(actor, sourceId);
      },
    }),
  );

  return router;
}

function sendResult(response: Response, result: ControllerResult): void {
  response.status(result.status ?? 200).json(result.body ?? { data: result.data });
}
