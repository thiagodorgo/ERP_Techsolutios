import { Router, type Response, type Request, type NextFunction } from "express";

import { createPersistentRbacContextMiddleware, readDeniedPermissions } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { canReadFleetVehicleOptions } from "../core-saas/permissions/fleet-profile-policy.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { VehicleController, type VehicleServiceResolver } from "./vehicle.controller.js";
import { createDefaultVehicleService } from "./vehicle.service.js";

type ControllerResult = {
  readonly status?: number;
  readonly body?: unknown;
  readonly data?: unknown;
};

export const VEHICLE_PERMISSIONS = {
  read: "vehicles:read",
  create: "vehicles:create",
  update: "vehicles:update",
} as const;
const VEHICLE_SCREEN_PERMISSION = "screen:registry.vehicles" as const;

export function createVehicleRouter(resolveService: VehicleServiceResolver = createDefaultVehicleService): Router {
  const router = Router();
  const controller = new VehicleController(resolveService);

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  // Projeção resumida já usada na lista; o cadastro completo continua com suas duas permissões próprias.
  router.get(
    "/vehicles/options",
    requireFleetVehicleOptions,
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.list(request));
    }),
  );

  router.get(
    "/vehicles",
    requirePermission(VEHICLE_PERMISSIONS.read),
    requirePermission(VEHICLE_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.list(request));
    }),
  );

  router.post(
    "/vehicles",
    requirePermission(VEHICLE_PERMISSIONS.create),
    requirePermission(VEHICLE_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.create(request));
    }),
  );

  router.get(
    "/vehicles/:vehicleId",
    requirePermission(VEHICLE_PERMISSIONS.read),
    requirePermission(VEHICLE_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.get(request));
    }),
  );

  router.patch(
    "/vehicles/:vehicleId",
    requirePermission(VEHICLE_PERMISSIONS.update),
    requirePermission(VEHICLE_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.update(request));
    }),
  );

  return router;
}

async function requireFleetVehicleOptions(request: Request, response: Response, next: NextFunction): Promise<void> {
  const actor = request.tenantContext;
  if (actor?.tenantId && actor.roles.length > 0
      && canReadFleetVehicleOptions(actor.permissions, readDeniedPermissions(actor))) {
    next();
    return;
  }
  const reason = !actor?.tenantId ? "tenant_required" : actor.roles.length === 0 ? "role_required" : "permission_required";
  await recordRequestAuditBestEffort(request, {
    action: "permission.denied", resourceType: "http_route", resourceId: `${request.method} ${request.path}`,
    outcome: "denied", severity: "warning", metadata: { reason, requiredPermissions: ["vehicles:read", "screen:registry.vehicles"] },
  });
  response.status(403).json({ error: { code: "FORBIDDEN", reason, message: "A tela e a leitura da Frota são necessárias para selecionar veículos." } });
}

function sendResult(response: Response, result: ControllerResult): void {
  response.status(result.status ?? 200).json(result.body ?? { data: result.data });
}
