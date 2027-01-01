import { Router, type Response } from "express";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission, requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { organizationShowsVehicles, vehicleTrackingReleased } from "./vehicle-position-access.js";

function sendDisabled(response: Response): void { response.json({ enabled: false, items: [] }); }

export function createVehiclePositionRouter(): Router {
  const router = Router();
  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());
  router.get("/operations/vehicle-positions", requirePermission("field_location:read"), handleAsyncRoute(async (request, response) => {
    const actor = requireTenantContext(request);
    response.setHeader("Cache-Control", "private, no-store");
    if (!vehicleTrackingReleased()) return sendDisabled(response);
    if (!(await organizationShowsVehicles(actor.tenantId))) return sendDisabled(response);
    const [{ prisma }, { VehiclePositionRepository }] = await Promise.all([
      import("../../database/prisma.js"), import("./vehicle-position.repository.js"),
    ]);
    response.json(await new VehiclePositionRepository(prisma).list(actor));
  }));
  return router;
}
