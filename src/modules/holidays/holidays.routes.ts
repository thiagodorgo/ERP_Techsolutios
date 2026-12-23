import { Router, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { HolidayController, type HolidayServiceResolver } from "./holidays.controller.js";
import { createDefaultHolidayService } from "./holidays.service.js";

type ControllerResult = {
  readonly status?: number;
  readonly body?: unknown;
  readonly data?: unknown;
};

// B-LEG-M12-02 — permissão própria do cadastro: read amplo (calendário é catálogo global); manage
// (create/update) = gestão + financeiro (altera o cálculo de diária).
export const HOLIDAY_PERMISSIONS = {
  read: "holidays:read",
  manage: "holidays:manage",
} as const;

export function createHolidayRouter(
  resolveService: HolidayServiceResolver = createDefaultHolidayService,
): Router {
  const router = Router();
  const controller = new HolidayController(resolveService);

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  router.get(
    "/holidays",
    requirePermission(HOLIDAY_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.list(request));
    }),
  );

  router.post(
    "/holidays",
    requirePermission(HOLIDAY_PERMISSIONS.manage),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.create(request));
    }),
  );

  router.get(
    "/holidays/:holidayId",
    requirePermission(HOLIDAY_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.get(request));
    }),
  );

  router.patch(
    "/holidays/:holidayId",
    requirePermission(HOLIDAY_PERMISSIONS.manage),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.update(request));
    }),
  );

  return router;
}

function sendResult(response: Response, result: ControllerResult): void {
  response.status(result.status ?? 200).json(result.body ?? { data: result.data });
}