import { Router, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { WORK_ORDER_PERMISSIONS } from "../work-orders/work-order.routes.js";
import { GeoRoutingController, type GeoRoutingServiceResolver } from "./geo-routing.controller.js";
import { createDefaultGeoRoutingService } from "./geo-routing.service.js";

export function createGeoRoutingRouter(
  resolveService: GeoRoutingServiceResolver = createDefaultGeoRoutingService,
): Router {
  const router = Router();
  const controller = new GeoRoutingController(resolveService);

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  router.post(
    "/operations/map/routes",
    requirePermission("field_location:read"),
    requirePermission("work_orders:read"),
    handleAsyncRoute(async (request, response) => sendResult(response, await controller.batch(request))),
  );

  router.get(
    "/work-orders/:workOrderId/route",
    requirePermission(WORK_ORDER_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => sendResult(response, await controller.getForWorkOrder(request))),
  );

  return router;
}

function sendResult(response: Response, result: { readonly status?: number; readonly data?: unknown; readonly body?: unknown }): void {
  response.status(result.status ?? 200).json(result.body ?? { data: result.data });
}
