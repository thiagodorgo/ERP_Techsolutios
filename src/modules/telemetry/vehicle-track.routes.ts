import { Router } from "express";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission, requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { organizationShowsVehicles, vehicleTrackingReleased } from "../field-location/vehicle-position-access.js";
import { parseRequiredUuid } from "../vehicles/vehicle.validators.js";
import { resolveTelemetryWindow } from "./telemetry.service.js";
import { trackingNotContracted, VehicleTrackRepository } from "./vehicle-track.repository.js";

const TRACKING_SCREEN_PERMISSION = "screen:telemetry.rastreamento";
export function createVehicleTrackRouter(): Router {
  const router = Router();
  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());
  router.get("/telemetry/vehicle-options", requirePermission("telemetry:read"), requirePermission(TRACKING_SCREEN_PERMISSION), handleAsyncRoute(async (request, response) => {
    const actor = requireTenantContext(request);
    response.setHeader("Cache-Control", "private, no-store");
    if (!vehicleTrackingReleased()) throw trackingNotContracted();
    const enabled = await organizationShowsVehicles(actor.tenantId);
    if (!enabled) throw trackingNotContracted();
    const { prisma } = await import("../../database/prisma.js");
    response.json({ data: await new VehicleTrackRepository(prisma).options(actor) });
  }));
  router.get("/telemetry/vehicle-track", requirePermission("telemetry:read"),
    requirePermission(TRACKING_SCREEN_PERMISSION), // VEHICLE_TRACK
    handleAsyncRoute(async (request, response) => {
      const actor = requireTenantContext(request);
      response.setHeader("Cache-Control", "private, no-store");
      if (!vehicleTrackingReleased()) throw trackingNotContracted();
      if (!(await organizationShowsVehicles(actor.tenantId))) throw trackingNotContracted();
      const vehicleId = parseRequiredUuid(request.query.vehicleId, "vehicleId");
      const { from, to } = resolveTelemetryWindow(request.query as Record<string, unknown>);
      const { prisma } = await import("../../database/prisma.js");
      const items = await new VehicleTrackRepository(prisma).list(actor, vehicleId, from, to);
      await recordRequestAuditBestEffort(request, { action: "vehicle_track.viewed", resourceType: "vehicle", resourceId: vehicleId,
        outcome: "success", severity: "info", metadata: { from: from.toISOString(), to: to.toISOString() } });
      response.json({ data: items });
    }));
  return router;
}
