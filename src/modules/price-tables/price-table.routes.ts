import { Router, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { PriceTableController, type PriceTableServiceResolver } from "./price-table.controller.js";
import { createDefaultPriceTableService } from "./price-table.service.js";
import { YardPriceSheetController, type YardPriceSheetServiceResolver } from "./yard-price-sheet.controller.js";
import { createDefaultYardPriceSheetService } from "./yard-price-sheet.service.js";

type ControllerResult = {
  readonly status?: number;
  readonly body?: unknown;
  readonly data?: unknown;
};

export const PRICE_TABLE_PERMISSIONS = {
  read: "price_tables:read",
  create: "price_tables:create",
  update: "price_tables:update",
} as const;

export function createPriceTableRouter(
  resolveService: PriceTableServiceResolver = createDefaultPriceTableService,
  resolveSheetService: YardPriceSheetServiceResolver = createDefaultYardPriceSheetService,
): Router {
  const router = Router();
  const controller = new PriceTableController(resolveService);
  const sheetController = new YardPriceSheetController(resolveSheetService);

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  router.get(
    "/price-tables",
    requirePermission(PRICE_TABLE_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.list(request));
    }),
  );

  router.post(
    "/price-tables",
    requirePermission(PRICE_TABLE_PERMISSIONS.create),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.create(request));
    }),
  );

  router.get(
    "/price-tables/:priceTableId",
    requirePermission(PRICE_TABLE_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.get(request));
    }),
  );

  router.patch(
    "/price-tables/:priceTableId",
    requirePermission(PRICE_TABLE_PERMISSIONS.update),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.update(request));
    }),
  );

  // B-LEG-M01-10 — Planilha de custos do pátio (associação pátio × tipo de veículo, itens Valor/Percentual).
  router.get(
    "/price-tables/yard-sheets",
    requirePermission(PRICE_TABLE_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await sheetController.listSheets(request));
    }),
  );
  router.post(
    "/price-tables/yard-sheets",
    requirePermission(PRICE_TABLE_PERMISSIONS.create),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await sheetController.createSheet(request));
    }),
  );
  router.get(
    "/price-tables/yard-sheets/:sheetId",
    requirePermission(PRICE_TABLE_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await sheetController.getSheet(request));
    }),
  );
  router.get(
    "/price-tables/yard-sheets/:sheetId/items",
    requirePermission(PRICE_TABLE_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await sheetController.listItems(request));
    }),
  );
  router.post(
    "/price-tables/yard-sheets/:sheetId/items",
    requirePermission(PRICE_TABLE_PERMISSIONS.create),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await sheetController.createItem(request));
    }),
  );
  router.patch(
    "/price-tables/yard-sheet-items/:itemId",
    requirePermission(PRICE_TABLE_PERMISSIONS.update),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await sheetController.updateItem(request));
    }),
  );

  return router;
}

function sendResult(response: Response, result: ControllerResult): void {
  response.status(result.status ?? 200).json(result.body ?? { data: result.data });
}
