import { Router, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission, requireGrantedScreen } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { ProviderVehicleController, type ProviderVehicleServiceResolver } from "./provider-vehicle.controller.js";
import { createDefaultProviderVehicleService } from "./provider-vehicle.service.js";

type ControllerResult = {
  readonly status?: number;
  readonly body?: unknown;
  readonly data?: unknown;
};

export const PROVIDER_VEHICLE_PERMISSIONS = {
  read: "provider_vehicles:read",
  create: "provider_vehicles:create",
  update: "provider_vehicles:update",
} as const;

export function createProviderVehicleRouter(
  resolveService: ProviderVehicleServiceResolver = createDefaultProviderVehicleService,
): Router {
  const router = Router();
  const controller = new ProviderVehicleController(resolveService);

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  router.get(
    "/provider-vehicles",
    requirePermission(PROVIDER_VEHICLE_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.list(request));
    }),
  );

  router.post(
    "/provider-vehicles",
    requirePermission(PROVIDER_VEHICLE_PERMISSIONS.create),
    requireGrantedScreen("screen:registry.providerVehicles"),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.create(request));
    }),
  );

  router.get(
    "/provider-vehicles/:vehicleId",
    requirePermission(PROVIDER_VEHICLE_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.get(request));
    }),
  );

  router.patch(
    "/provider-vehicles/:vehicleId",
    requirePermission(PROVIDER_VEHICLE_PERMISSIONS.update),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.update(request));
    }),
  );

  return router;
}

function sendResult(response: Response, result: ControllerResult): void {
  response.status(result.status ?? 200).json(result.body ?? { data: result.data });
}
