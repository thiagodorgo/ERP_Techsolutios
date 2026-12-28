import { Router } from "express";
import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requireAnyPermission, requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { createDefaultVehicleService } from "./vehicle.service.js";
import type { VehicleServiceResolver } from "./vehicle.controller.js";

export function createVehicleOptionsRouter(resolveService: VehicleServiceResolver = createDefaultVehicleService): Router {
  const router = Router();
  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());
  router.get("/work-orders/vehicle-options", requireAnyPermission(["work_orders:create", "work_orders:assign", "field_dispatch:create"]), handleAsyncRoute(async (request, response) => {
    const service = await resolveService();
    const result = await service.list(requireTenantContext(request), {
      search: request.query.search,
      limit: request.query.limit || "100",
      offset: request.query.offset,
      is_active: "true",
    }, { orderBy: "plate" });
    response.json({
      items: result.items.map(({ id, plate, model, type }) => ({ id, plate, model, type: type ?? null })),
      pagination: { limit: result.limit, offset: result.offset, total: result.total },
    });
  }));
  return router;
}
