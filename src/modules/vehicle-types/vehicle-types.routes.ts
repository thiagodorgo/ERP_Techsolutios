import { Router, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { VehicleTypeController, type VehicleTypeServiceResolver } from "./vehicle-types.controller.js";
import { createDefaultVehicleTypeService } from "./vehicle-types.service.js";

type ControllerResult = {
  readonly status?: number;
  readonly body?: unknown;
  readonly data?: unknown;
};

// B-LEG-M12-06 — permissão própria do cadastro: read amplo; manage (create/update) = gestão + admins.
export const VEHICLE_TYPE_PERMISSIONS = {
  read: "vehicle_types:read",
  manage: "vehicle_types:manage",
} as const;

export function createVehicleTypeRouter(
  resolveService: VehicleTypeServiceResolver = createDefaultVehicleTypeService,
): Router {
  const router = Router();
  const controller = new VehicleTypeController(resolveService);

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  router.get(
    "/vehicle-types",
    requirePermission(VEHICLE_TYPE_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.list(request));
    }),
  );

  router.post(
    "/vehicle-types",
    requirePermission(VEHICLE_TYPE_PERMISSIONS.manage),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.create(request));
    }),
  );

  router.get(
    "/vehicle-types/:vehicleTypeId",
    requirePermission(VEHICLE_TYPE_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.get(request));
    }),
  );

  router.patch(
    "/vehicle-types/:vehicleTypeId",
    requirePermission(VEHICLE_TYPE_PERMISSIONS.manage),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.update(request));
    }),
  );

  return router;
}

function sendResult(response: Response, result: ControllerResult): void {
  response.status(result.status ?? 200).json(result.body ?? { data: result.data });
}