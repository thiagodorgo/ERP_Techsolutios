import { Router, type Request, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requireAnyPermission, requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import type { Permission } from "../core-saas/permissions/catalog.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { loadActorNoticeEdictPreview } from "../impound/impound.notification-edict.service.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { parseNotificationEdictMonth } from "../impound/impound.notification-edict.validators.js";
import { NotificationEdictController, type NotificationEdictServiceResolver } from "./notification-edict.controller.js";
import { ProcessReportController, type ProcessReportServiceResolver } from "./report.process.controller.js";
import { ReportController, type ReportServiceResolver } from "./report.controller.js";
import { ReportError, type ReportExportFile } from "./report.types.js";
import { BillingReportController, type BillingReportServiceResolver } from "./billing/billing.controller.js";
import { canReadBillingVehiclesView } from "./billing/billing.service.js";
import { parseBillingReportQuery } from "./billing/billing.validators.js";

export const REPORT_PERMISSIONS = { read: "reports:read", money: "reports:money:read", export: "reports:export" } as const satisfies Record<string, Permission>;

export function createReportRouter(resolveService?: ReportServiceResolver, resolveProcessService?: ProcessReportServiceResolver, resolveEdictService?: NotificationEdictServiceResolver, resolveBillingService?: BillingReportServiceResolver): Router {
  const router = Router();
  const controller = new ProcessReportController(resolveProcessService);
  const reportController = new ReportController(resolveService);
  const edictController = new NotificationEdictController(resolveEdictService);
  const billingController = new BillingReportController(resolveBillingService);
  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());
  // B-LEG-M13-04 (D-DONO-2712-FATURAMENTO-QUEM-VE) — Faturamento (visão vehicles) é dos quatro perfis que o
  // dono nomeou; o portão de papel é adicional às permissões abaixo, que permanecem onde já se aplicavam.
  router.get("/reports/billing", requirePermission(REPORT_PERMISSIONS.read), requirePermission(REPORT_PERMISSIONS.money), handleAsyncRoute(async (request, response) => {
    assertBillingVehiclesViewAccess(request);
    response.setHeader("Cache-Control", "private, no-store");
    sendJson(response, await billingController.list(request));
  }));
  router.get("/reports/billing/export", requirePermission(REPORT_PERMISSIONS.read), requirePermission(REPORT_PERMISSIONS.money), requirePermission(REPORT_PERMISSIONS.export), handleAsyncRoute(async (request, response) => {
    assertBillingVehiclesViewAccess(request);
    sendExport(response, await billingController.export(request));
  }));
  // B-LEG-M13-04 — no download a elegibilidade de papéis da visão Faturamento é aplicada pelo serviço pela
  // visão PERSISTIDA no job (jamais por parâmetro deste pedido); job sem visão devolve o 404 uniforme.
  router.get("/reports/billing/exports/:exportJobId", requirePermission(REPORT_PERMISSIONS.read), requirePermission(REPORT_PERMISSIONS.money), requirePermission(REPORT_PERMISSIONS.export), handleAsyncRoute(async (request, response) => sendExport(response, await billingController.getExport(request))));
  router.get("/reports/scopes", requirePermission(REPORT_PERMISSIONS.read), handleAsyncRoute(async (request, response) => sendJson(response, await reportController.listScopes(request))));
  router.get("/reports/cash-flow-projection", requirePermission(REPORT_PERMISSIONS.read), requirePermission(REPORT_PERMISSIONS.money), handleAsyncRoute(async (request, response) => sendJson(response, await reportController.cashFlowProjection(request))));
  // B-LEG-M04-06 (06a, corte dos itens) — detalhe paginado que explica a série: as DUAS chaves da série.
  router.get("/reports/cash-flow-projection/items", requirePermission(REPORT_PERMISSIONS.read), requirePermission(REPORT_PERMISSIONS.money), handleAsyncRoute(async (request, response) => sendJson(response, await reportController.cashFlowProjectionItems(request))));
  router.get("/reports/financial-titles", requirePermission(REPORT_PERMISSIONS.read), requirePermission(REPORT_PERMISSIONS.money), handleAsyncRoute(async (request, response) => sendJson(response, await reportController.listFinancialTitles(request))));
  // B-LEG-M13-03 F1 — estoque em custódia com dias e saldo devedor (dinheiro: read + money).
  router.get("/reports/stock", requirePermission(REPORT_PERMISSIONS.read), requirePermission(REPORT_PERMISSIONS.money), handleAsyncRoute(async (request, response) => sendJson(response, await reportController.listStock(request))));
  router.get("/reports/financial-titles/export", requirePermission(REPORT_PERMISSIONS.read), requirePermission(REPORT_PERMISSIONS.money), requirePermission(REPORT_PERMISSIONS.export), handleAsyncRoute(async (request, response) => sendExport(response, await reportController.export(request))));
  router.get("/reports/exports/:exportJobId", requirePermission(REPORT_PERMISSIONS.read), requirePermission(REPORT_PERMISSIONS.money), requirePermission(REPORT_PERMISSIONS.export), handleAsyncRoute(async (request, response) => sendExport(response, await reportController.getExport(request))));
  // B-LEG-M13-02 — entrada e saída de veículos e remoções/guarda (read; export nas rotas de arquivo; NUNCA money).
  // B-LEG-M13-02 02b — o perfil do sistema antigo lê pelo equivalente dele (D-DONO-1812-PERMISSOES-LEGADO).
  router.get("/reports/process-movements", requireAnyPermission([REPORT_PERMISSIONS.read, "reports:yard_in_out"]), handleAsyncRoute(async (request, response) => sendJson(response, await controller.processMovements(request))));
  router.get("/reports/process-movements/export", requirePermission(REPORT_PERMISSIONS.read), requirePermission(REPORT_PERMISSIONS.export), handleAsyncRoute(async (request, response) => sendExport(response, await controller.exportProcessMovements(request))));
  router.get("/reports/process-movements/exports/:exportJobId", requirePermission(REPORT_PERMISSIONS.read), requirePermission(REPORT_PERMISSIONS.export), handleAsyncRoute(async (request, response) => sendExport(response, await controller.getProcessMovementsExport(request))));
  // B-LEG-M13-02 02b — o perfil do sistema antigo lê pelo equivalente dele (D-DONO-1812-PERMISSOES-LEGADO).
  router.get("/reports/removals", requireAnyPermission([REPORT_PERMISSIONS.read, "reports:yard_removals"]), handleAsyncRoute(async (request, response) => sendJson(response, await controller.removals(request))));
  router.get("/reports/removals/export", requirePermission(REPORT_PERMISSIONS.read), requirePermission(REPORT_PERMISSIONS.export), handleAsyncRoute(async (request, response) => sendExport(response, await controller.exportRemovals(request))));
  router.get("/reports/removals/exports/:exportJobId", requirePermission(REPORT_PERMISSIONS.read), requirePermission(REPORT_PERMISSIONS.export), handleAsyncRoute(async (request, response) => sendExport(response, await controller.getRemovalsExport(request))));
  // B-LEG-M13-05a — edital mensal (leitura PURA, sem money): lista JSON (read) e documento de impressão
  // (read + export). O /print é um documento HTML INERTE — CSP sandbox + private,no-store,nosniff.
  router.get("/reports/notification-edicts/monthly", requirePermission("impound:notice_edict"), handleAsyncRoute(async (request, response) => {
    if (Object.keys(request.query).some((key) => key !== "month")) throw new ReportError(400, "REPORT_INVALID_REQUEST", "unexpected_filter", "Os filtros do relatório são inválidos.");
    const { month } = parseNotificationEdictMonth(request.query.month);
    sendJson(response, { data: await loadActorNoticeEdictPreview(requireTenantContext(request), month) });
  }));
  router.get("/reports/notification-edicts", requirePermission(REPORT_PERMISSIONS.read), handleAsyncRoute(async (request, response) => sendJson(response, await edictController.listNotificationEdicts(request))));
  router.get("/reports/notification-edicts/print", requirePermission(REPORT_PERMISSIONS.read), requirePermission(REPORT_PERMISSIONS.export), handleAsyncRoute(async (request, response) => sendEdictPrint(response, await edictController.printNotificationEdicts(request))));
  return router;
}

// B-LEG-M13-04 — elegibilidade de papéis da visão Faturamento (vehicles) na lista e no pedido de exportação:
// os mesmos quatro perfis do Estoque em custódia (tests/b-leg-m13-03-f2-screen-access.test.ts). A visão é a que
// o parser existente valida; consulta inválida segue para o 400 do controlador. As outras visões conservam a
// política existente. O mesmo predicado volta no download pela visão persistida no job (billing.service.ts).
function assertBillingVehiclesViewAccess(request: Request): void {
  let view: string;
  try {
    view = parseBillingReportQuery(request.query as Record<string, unknown>).view;
  } catch (error) {
    if (error instanceof Error && error.message === "INVALID_BILLING_QUERY") return;
    throw error;
  }
  if (view === "vehicles" && !canReadBillingVehiclesView(requireTenantContext(request).roles)) {
    throw new ReportError(403, "FORBIDDEN", "role_required", "Perfil sem acesso ao relatório de Faturamento.");
  }
}

function sendJson(response: Response, result: { data: unknown }): void { response.status(200).json({ data: result.data }); }
function sendExport(response: Response, result: { status: number; file?: ReportExportFile; jobId?: string }): void {
  if (!result.file) { response.status(result.status).json({ data: { status: "queued", export_job_id: result.jobId } }); return; }
  response.status(result.status).setHeader("Content-Type", result.file.contentType); response.setHeader("Content-Disposition", `attachment; filename="${result.file.fileName}"`); response.setHeader("Cache-Control", "private, no-store"); response.setHeader("X-Content-Type-Options", "nosniff"); response.send(result.file.body);
}

// Documento de impressão do edital: corpo HTML INERTE servido como anexo, com CSP `sandbox` desligando
// script/form/link e os mesmos cabeçalhos anti-cache/anti-sniff das rotas de arquivo.
function sendEdictPrint(response: Response, result: { status: number; file: ReportExportFile }): void {
  response.status(result.status)
    .setHeader("Content-Type", result.file.contentType)
    .setHeader("Content-Disposition", `attachment; filename="${result.file.fileName}"`)
    .setHeader("Cache-Control", "private, no-store")
    .setHeader("X-Content-Type-Options", "nosniff")
    .setHeader("Content-Security-Policy", "sandbox")
    .send(result.file.body);
}
