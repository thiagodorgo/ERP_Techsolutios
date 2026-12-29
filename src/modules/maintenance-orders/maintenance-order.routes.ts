import { Router, type Response } from "express";

import { createPersistentRbacContextMiddleware, type PersistentAuthorizationResolver } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { createPayableSourceRoutes } from "../financial-titles/payable-source.routes.js";
import {
  MaintenanceOrderController,
  type MaintenanceOrderServiceResolver,
} from "./maintenance-order.controller.js";
import { createDefaultMaintenanceOrderService } from "./maintenance-order.service.js";

type ControllerResult = {
  readonly status?: number;
  readonly body?: unknown;
  readonly data?: unknown;
};

export const MAINTENANCE_ORDER_PERMISSIONS = {
  read: "maintenance_orders:read",
  create: "maintenance_orders:create",
  update: "maintenance_orders:update",
  workshop: "maintenance_orders:workshop",
} as const;
const MAINTENANCE_SCREEN_PERMISSION = "screen:fleet.maintenance" as const;

export function createMaintenanceOrderRouter(
  resolveService: MaintenanceOrderServiceResolver = createDefaultMaintenanceOrderService,
  resolveAuthorization?: PersistentAuthorizationResolver,
): Router {
  const router = Router();
  const controller = new MaintenanceOrderController(resolveService);

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware({ resolveAuthorization }));

  router.get(
    "/maintenance-orders",
    requirePermission(MAINTENANCE_ORDER_PERMISSIONS.read),
    requirePermission(MAINTENANCE_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.list(request));
    }),
  );

  router.post(
    "/maintenance-orders",
    requirePermission(MAINTENANCE_ORDER_PERMISSIONS.create),
    requirePermission(MAINTENANCE_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.create(request));
    }),
  );

  // Ω4C PR-06 — sugestão de hodômetro (D-Ω4C-MANUT-ODOMETER-SUGGEST). LITERAL declarado ANTES de
  // `:maintenanceOrderId` para não colidir (odometer-suggestion cairia no param). Perm read.
  router.get(
    "/maintenance-orders/odometer-suggestion",
    requirePermission(MAINTENANCE_ORDER_PERMISSIONS.read),
    requirePermission(MAINTENANCE_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.odometerSuggestion(request));
    }),
  );

  router.get(
    "/maintenance-orders/payable-review",
    requirePermission(MAINTENANCE_ORDER_PERMISSIONS.read),
    requirePermission(MAINTENANCE_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.listPayableReview(request));
    }),
  );

  router.post(
    "/maintenance-orders/payable-review",
    requirePermission(MAINTENANCE_ORDER_PERMISSIONS.read),
    requirePermission(MAINTENANCE_SCREEN_PERMISSION),
    requirePermission("financial_titles:create"),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.confirmPayableReview(request));
    }),
  );

  router.get(
    "/maintenance-orders/:maintenanceOrderId",
    requirePermission(MAINTENANCE_ORDER_PERMISSIONS.read),
    requirePermission(MAINTENANCE_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.get(request));
    }),
  );

  router.patch(
    "/maintenance-orders/:maintenanceOrderId",
    requirePermission(MAINTENANCE_ORDER_PERMISSIONS.update),
    requirePermission(MAINTENANCE_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.update(request));
    }),
  );

  router.post(
    "/maintenance-orders/:maintenanceOrderId/workshop",
    requirePermission(MAINTENANCE_ORDER_PERMISSIONS.update),
    requirePermission(MAINTENANCE_ORDER_PERMISSIONS.workshop),
    requirePermission(MAINTENANCE_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.workshop(request));
    }),
  );

  // Ω4C PR-06 — itens da manutenção (D-Ω4C-MANUT-ITEMS). Sub-recurso nested; reusa maintenance_orders:* (RBAC).
  // A posse do pai é resolvida via service.get() (404 cross-tenant nativo) antes de tocar a linha.
  router.get(
    "/maintenance-orders/:maintenanceOrderId/items",
    requirePermission(MAINTENANCE_ORDER_PERMISSIONS.read),
    requirePermission(MAINTENANCE_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.listItems(request));
    }),
  );

  router.post(
    "/maintenance-orders/:maintenanceOrderId/items",
    requirePermission(MAINTENANCE_ORDER_PERMISSIONS.create),
    requirePermission(MAINTENANCE_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.addItem(request));
    }),
  );

  router.patch(
    "/maintenance-orders/:maintenanceOrderId/items/:itemId",
    requirePermission(MAINTENANCE_ORDER_PERMISSIONS.update),
    requirePermission(MAINTENANCE_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.updateItem(request));
    }),
  );

  router.delete(
    "/maintenance-orders/:maintenanceOrderId/items/:itemId",
    requirePermission(MAINTENANCE_ORDER_PERMISSIONS.update),
    requirePermission(MAINTENANCE_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.removeItem(request));
    }),
  );

  // Ω4C PR-02 — Contas a Pagar por origem: POST/DELETE/GET /maintenance-orders/:id/payable. resolveOwnership
  // usa o service.get() do PRÓPRIO módulo (404 cross-tenant nativo) antes de tocar título. Herda tenant+RBAC.
  router.use(
    "/maintenance-orders",
    createPayableSourceRoutes({
      sourceType: "maintenance_order",
      beforeLaunch: async (actor, sourceId) => (await resolveService()).assertManualPayableAlreadyLinked(actor, sourceId),
      resolveOwnership: async (actor, sourceId) => {
        await (await resolveService()).get(actor, sourceId);
      },
    }),
  );

  return router;
}

function sendResult(response: Response, result: ControllerResult): void {
  response.status(result.status ?? 200).json(result.body ?? { data: result.data });
}
