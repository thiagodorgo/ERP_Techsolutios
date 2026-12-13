import { Router, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import type { ReportExportFile } from "../reports/report.types.js";
import { PatiosDashboardController, type PatiosDashboardServiceResolver } from "./patios-dashboard.controller.js";
import { createDefaultPatiosDashboardService } from "./patios-dashboard.service.js";

type ControllerResult = {
  readonly status?: number;
  readonly body?: unknown;
  readonly data?: unknown;
  readonly file?: ReportExportFile;
};

// impound:read REUSADA (D-Ω5P-DASH-01, plano PR-20 §d) + a chave própria da tela do painel (B-LEG-M01-11 11a,
// Q25 = A: espelha impound:read). As DUAS são exigidas: `dashboard:read` isolado NÃO abre o painel (A-06).
export const PATIOS_DASHBOARD_PERMISSIONS = {
  read: "impound:read",
  readDashboard: "impound:read_dashboard",
} as const;

export function createPatiosDashboardRouter(
  resolveService: PatiosDashboardServiceResolver = createDefaultPatiosDashboardService,
): Router {
  const router = Router();
  const controller = new PatiosDashboardController(resolveService);

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  router.get(
    "/patios/dashboard/summary",
    requirePermission(PATIOS_DASHBOARD_PERMISSIONS.read),
    requirePermission(PATIOS_DASHBOARD_PERMISSIONS.readDashboard),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.summary(request));
    }),
  );

  return router;
}

// B-LEG-M13-06 (06a) — a MESMA rota devolve o JSON do painel ou o arquivo de estatísticas, conforme o query param
// `format` (o plano §3 autoriza conferir `reports:export` no handler em vez de criar rota separada; a conferência é
// do serviço). Criar rota nova obrigaria a reclassificar os três censos de rota da suíte, fora do escopo deste bloco.
function sendResult(response: Response, result: ControllerResult): void {
  if (result.file) {
    response
      .status(result.status ?? 200)
      .setHeader("Content-Type", result.file.contentType)
      .setHeader("Content-Disposition", `attachment; filename="${result.file.fileName}"`)
      .setHeader("Cache-Control", "private, no-store")
      .setHeader("X-Content-Type-Options", "nosniff")
      .send(result.file.body);
    return;
  }
  response.status(result.status ?? 200).json(result.body ?? { data: result.data });
}
