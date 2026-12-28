import { Router, type Request, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { sendRouteError } from "../core-saas/routes/http.js";
import type { ReportExportFile } from "../reports/report.types.js";
import { FinancialYardStampController, type FinancialYardStampServiceResolver } from "./financial-yard-stamp.controller.js";
import { exportFinancialYardStampBatch } from "./financial-yard-stamp.export.js";
import { createDefaultFinancialYardStampService } from "./financial-yard-stamp.service.js";
import { FinancialYardStampError } from "./financial-yard-stamp.types.js";

// Rotas do carimbo. `financial_titles:update` E `financial_entries:update` — os dois (o bloco grava nos dois
// agregados); o alcance de organização inteira é cobrado no serviço (403 organization_scope_required).
const TITLES_UPDATE = "financial_titles:update" as const;
const ENTRIES_UPDATE = "financial_entries:update" as const;

type ControllerHandler = (request: Request) => Promise<{ readonly status?: number; readonly data?: unknown; readonly file?: ReportExportFile }>;

export function createFinancialYardStampRouter(
  resolveService: FinancialYardStampServiceResolver = createDefaultFinancialYardStampService,
): Router {
  const router = Router();
  const controller = new FinancialYardStampController(resolveService);
  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  const route = (handler: ControllerHandler) => handle(handler);

  router.get("/financial-yard-stamps/pending", requirePermission(TITLES_UPDATE), requirePermission(ENTRIES_UPDATE), route((request) => controller.pending(request)));
  router.get("/financial-yard-stamps/batches", requirePermission(TITLES_UPDATE), requirePermission(ENTRIES_UPDATE), route((request) => controller.list(request)));
  router.post("/financial-yard-stamps/batches", requirePermission(TITLES_UPDATE), requirePermission(ENTRIES_UPDATE), route((request) => controller.create(request)));
  router.get("/financial-yard-stamps/batches/:batchId", requirePermission(TITLES_UPDATE), requirePermission(ENTRIES_UPDATE), route(async (request) => {
    const result = await controller.get(request);
    if (request.query.format !== "xlsx") return result;
    return { status: result.status, file: exportFinancialYardStampBatch(result.data) };
  }));
  router.post("/financial-yard-stamps/batches/:batchId/exclude", requirePermission(TITLES_UPDATE), requirePermission(ENTRIES_UPDATE), route((request) => controller.exclude(request)));
  router.post("/financial-yard-stamps/batches/:batchId/apply", requirePermission(TITLES_UPDATE), requirePermission(ENTRIES_UPDATE), route((request) => controller.apply(request)));
  router.post("/financial-yard-stamps/batches/:batchId/undo", requirePermission(TITLES_UPDATE), requirePermission(ENTRIES_UPDATE), route((request) => controller.undo(request)));

  return router;
}

function handle(handler: ControllerHandler): (request: Request, response: Response) => Promise<void> {
  return async (request, response) => {
    try {
      const result = await handler(request);
      response.status(result.status ?? 200);
      if (result.file) {
        response.attachment(result.file.fileName).type(result.file.contentType).send(result.file.body);
        return;
      }
      response.json({ data: result.data });
    } catch (error) {
      if (error instanceof FinancialYardStampError) {
        response.status(error.statusCode).json({
          error: { code: error.code, reason: error.reason, message: error.message },
          ...(error.details !== undefined ? { data: error.details } : {}),
        });
        return;
      }
      sendRouteError(response, error);
    }
  };
}