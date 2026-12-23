import { Router, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { TowDriverController, type TowDriverServiceResolver } from "./tow-driver.controller.js";
import { createDefaultTowDriverService } from "./tow-driver.service.js";

type ControllerResult = {
  readonly status?: number;
  readonly body?: unknown;
  readonly data?: unknown;
};

export const TOW_DRIVER_PERMISSIONS = {
  read: "tow_drivers:read",
  create: "tow_drivers:create",
  update: "tow_drivers:update",
} as const;

export function createTowDriverRouter(
  resolveService: TowDriverServiceResolver = createDefaultTowDriverService,
): Router {
  const router = Router();
  const controller = new TowDriverController(resolveService);

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  router.get(
    "/tow-drivers",
    requirePermission(TOW_DRIVER_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.list(request));
    }),
  );

  router.post(
    "/tow-drivers",
    requirePermission(TOW_DRIVER_PERMISSIONS.create),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.create(request));
    }),
  );

  router.post(
    "/tow-drivers/from-user",
    requirePermission(TOW_DRIVER_PERMISSIONS.create),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.fromUser(request));
    }),
  );

  router.get(
    "/tow-drivers/:driverId",
    requirePermission(TOW_DRIVER_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.get(request));
    }),
  );

  router.patch(
    "/tow-drivers/:driverId",
    requirePermission(TOW_DRIVER_PERMISSIONS.update),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.update(request));
    }),
  );

  return router;
}

function sendResult(response: Response, result: ControllerResult): void {
  response.status(result.status ?? 200).json(result.body ?? { data: result.data });
}
