import { Router, type Response } from "express";
import { createPersistentRbacContextMiddleware, type PersistentAuthorizationResolver } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { PurchaseOrderController, type PurchaseOrderServiceResolver } from "./purchase-order.controller.js";
import { createDefaultPurchaseOrderService } from "./purchase-order.service.js";
import { PURCHASE_ORDER_PERMISSIONS } from "./purchase-order.types.js";
const PURCHASE_ORDER_SCREEN_PERMISSION = "screen:fleet.purchase-orders" as const;
type Result = { readonly status?: number; readonly body?: unknown; readonly data?: unknown };
export type PurchaseOrderRouterOptions = { readonly resolveService?: PurchaseOrderServiceResolver; readonly resolveAuthorization?: PersistentAuthorizationResolver };
export function createPurchaseOrderRouter(options: PurchaseOrderRouterOptions = {}): Router {
  const router = Router(); const controller = new PurchaseOrderController(options.resolveService ?? createDefaultPurchaseOrderService);
  router.use(tenantContextMiddleware); router.use(createPersistentRbacContextMiddleware(options.resolveAuthorization ? { resolveAuthorization: options.resolveAuthorization } : {}));
  router.get("/purchase-orders", requirePermission(PURCHASE_ORDER_PERMISSIONS.read), requirePermission(PURCHASE_ORDER_SCREEN_PERMISSION), handleAsyncRoute(async (req, res) => send(res, await controller.list(req))));
  router.post("/purchase-orders", requirePermission(PURCHASE_ORDER_PERMISSIONS.create), requirePermission(PURCHASE_ORDER_SCREEN_PERMISSION), handleAsyncRoute(async (req, res) => send(res, await controller.create(req))));
  router.get("/purchase-orders/:purchaseOrderId", requirePermission(PURCHASE_ORDER_PERMISSIONS.read), requirePermission(PURCHASE_ORDER_SCREEN_PERMISSION), handleAsyncRoute(async (req, res) => send(res, await controller.get(req))));
  router.patch("/purchase-orders/:purchaseOrderId", requirePermission(PURCHASE_ORDER_PERMISSIONS.update), requirePermission(PURCHASE_ORDER_SCREEN_PERMISSION), handleAsyncRoute(async (req, res) => send(res, await controller.update(req))));
  router.post("/purchase-orders/:purchaseOrderId/approve", requirePermission(PURCHASE_ORDER_PERMISSIONS.approve), requirePermission(PURCHASE_ORDER_SCREEN_PERMISSION), handleAsyncRoute(async (req, res) => send(res, await controller.approve(req))));
  router.post("/purchase-orders/:purchaseOrderId/reject", requirePermission(PURCHASE_ORDER_PERMISSIONS.approve), requirePermission(PURCHASE_ORDER_SCREEN_PERMISSION), handleAsyncRoute(async (req, res) => send(res, await controller.reject(req))));
  router.post("/purchase-orders/:purchaseOrderId/receive", requirePermission(PURCHASE_ORDER_PERMISSIONS.receive), requirePermission(PURCHASE_ORDER_SCREEN_PERMISSION), handleAsyncRoute(async (req, res) => send(res, await controller.receive(req))));
  return router;
}
function send(response: Response, result: Result) { response.status(result.status ?? 200).json(result.body ?? { data: result.data }); }
