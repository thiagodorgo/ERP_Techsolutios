import { Router } from "express";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requireAnyPermission, requirePermission, requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { handleAsyncRoute, readRouteParam } from "../core-saas/routes/http.js";
import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import type { ICoreSaasService } from "../core-saas/services/core-saas-service.interface.js";
import { createDefaultVehicleAssignmentService } from "./index.js";

export function createVehicleAssignmentRouter(core: ICoreSaasService): Router {
  const router = Router();
  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());
  router.get("/operations/vehicle-assignments", requireAnyPermission(["work_orders:create", "work_orders:assign", "field_dispatch:create"]), handleAsyncRoute(async (request, response) => {
    response.setHeader("Cache-Control", "private, no-store");
    response.json(await (await createDefaultVehicleAssignmentService(core)).list(requireTenantContext(request)));
  }));
  router.put("/operations/vehicle-assignments/:vehicleId", requirePermission("field_dispatch:create"), // ASSIGN_PUT
    handleAsyncRoute(async (request, response) => {
      const actor = requireTenantContext(request);
      const result = await (await createDefaultVehicleAssignmentService(core)).fix(actor, readRouteParam(request.params.vehicleId), request.body ?? {});
      if (result.changed) await recordRequestAuditBestEffort(request, { action: "vehicle_assignment.fixed", resourceType: "vehicle", resourceId: result.vehicleId,
        outcome: "success", severity: "info", metadata: { operatorUserId: result.operatorUserId, assignmentId: result.id } });
      response.json({ data: { id: result.id, vehicleId: result.vehicleId, operatorUserId: result.operatorUserId, startedAt: result.startedAt.toISOString() } });
    }));
  router.delete("/operations/vehicle-assignments/:vehicleId", requirePermission("field_dispatch:create"), // ASSIGN_DELETE
    handleAsyncRoute(async (request, response) => {
      const vehicleId = readRouteParam(request.params.vehicleId);
      const changed = await (await createDefaultVehicleAssignmentService(core)).release(requireTenantContext(request), vehicleId);
      if (changed) await recordRequestAuditBestEffort(request, { action: "vehicle_assignment.released", resourceType: "vehicle", resourceId: vehicleId, outcome: "success", severity: "info" });
      response.json({ data: { released: true } });
    }));
  router.get("/operations/vehicle-assignments/:vehicleId/history", requirePermission("field_dispatch:create"), // ASSIGN_HISTORY
    handleAsyncRoute(async (request, response) => {
      response.setHeader("Cache-Control", "private, no-store");
      response.json(await (await createDefaultVehicleAssignmentService(core)).history(requireTenantContext(request), readRouteParam(request.params.vehicleId)));
    }));
  return router;
}
