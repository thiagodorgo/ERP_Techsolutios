import { Router, type Request, type RequestHandler, type Response } from "express";

import { createCoreSaasService } from "../core-saas/core-saas-runtime.js";
import { checkEnabledModule } from "../navigation/module-gate.middleware.js";
import { createPersistentRbacContextMiddleware, type PersistentAuthorizationResolver } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requireAnyPermission, requireGrantedScreen, requirePermission, requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import type { Permission } from "../core-saas/permissions/catalog.js";
import { handleAsyncRoute, sendRouteError } from "../core-saas/routes/http.js";
import { buildNoticeEdictPdf, loadActorNoticeEdictPreview, parseNoticeEdictConferenceMark } from "../impound/impound.notification-edict.service.js";
import { parseNotificationEdictMonth } from "../impound/impound.notification-edict.validators.js";
import { NotificationEdictController, type NotificationEdictServiceResolver } from "./notification-edict.controller.js";
import { ProcessReportController, type ProcessReportServiceResolver } from "./report.process.controller.js";
import { assertProcessSheetRead } from "./report.process-sheet.access.js";
import type { ProcessSheetReport } from "./report.process-sheet.js";
import { ReportController, type ReportServiceResolver } from "./report.controller.js";
import { ReleaseQueueReport } from "./report.release-queue.js";
import { parseJobId } from "./report.validators.js";
import { ReportError, type ReportExportFile } from "./report.types.js";
import { assertBillingReportRole } from "./billing/billing.role-guard.js";
import { BillingReportController, type BillingReportServiceResolver } from "./billing/billing.controller.js";
import { MonthlyAuthorityController } from "./monthly-authority.controller.js";
import { monthlyResponseHeaders, sendMonthlyExport } from "./monthly-authority.routes.js";
import type { MonthlyAuthorityServiceResolver } from "./monthly-authority.service.js";
import { rejectPlatformIdentities } from "../payouts/payout-platform-identity.js";
import { PaymentReceiptReportController } from "./payment-receipts.controller.js";
import type { PaymentReceiptServiceResolver } from "./payment-receipts.service.js";

export const REPORT_PERMISSIONS = { read: "reports:read", money: "reports:money:read", export: "reports:export" } as const satisfies Record<string, Permission>;

// A planilha exige sua concessão completa; movimentações conserva suas próprias concessões.
const processMovementExportAccess: RequestHandler = (request, response, next) => {
  if (request.query.profile === "process_sheet") {
    try {
      assertProcessSheetRead(requireTenantContext(request));
    } catch (error) {
      sendRouteError(response, error);
      return;
    }
    return requirePermission("impound:read")(request, response, next);
  }
  return requirePermission(REPORT_PERMISSIONS.read)(request, response, () =>
    requirePermission(REPORT_PERMISSIONS.export)(request, response, next));
};

type ReportRouterOptions = {
  readonly processSheet?: ProcessSheetReport;
  readonly resolveAuthorization?: PersistentAuthorizationResolver;
  readonly resolveCoreSaasService?: typeof createCoreSaasService;
  readonly resolvePaymentReceiptService?: PaymentReceiptServiceResolver;
};

export function createReportRouter(
  resolveService?: ReportServiceResolver,
  resolveProcessService?: ProcessReportServiceResolver,
  resolveEdictService?: NotificationEdictServiceResolver,
  resolveBillingService?: BillingReportServiceResolver,
  resolveMonthlyService?: MonthlyAuthorityServiceResolver,
  {
    resolveAuthorization,
    resolveCoreSaasService = createCoreSaasService,
    resolvePaymentReceiptService,
    processSheet,
  }: ReportRouterOptions = {},
): Router {
  const router = Router();
  const controller = new ProcessReportController(resolveProcessService, processSheet);
  const reportController = new ReportController(resolveService);
  const releaseQueue = new ReleaseQueueReport(undefined, resolveService);
  const edictController = new NotificationEdictController(resolveEdictService);
  const billingController = new BillingReportController(resolveBillingService);
  const monthlyController = new MonthlyAuthorityController(resolveMonthlyService);
  const paymentReceipts = new PaymentReceiptReportController(resolvePaymentReceiptService);
  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware({ resolveAuthorization }));
  router.get("/reports/monthly-authority-information", requirePermission(REPORT_PERMISSIONS.read), requirePermission(REPORT_PERMISSIONS.money), handleAsyncRoute(async (request, response) => {
    monthlyResponseHeaders(response);
    sendJson(response, { data: await monthlyController.list(request) });
  }));
  router.get("/reports/monthly-authority-information/export", requirePermission(REPORT_PERMISSIONS.read), requirePermission(REPORT_PERMISSIONS.money), requirePermission(REPORT_PERMISSIONS.export), handleAsyncRoute(async (request, response) => {
    monthlyResponseHeaders(response);
    sendMonthlyExport(response, await monthlyController.export(request));
  }));
  router.get("/reports/monthly-authority-information/exports/:exportJobId", requirePermission(REPORT_PERMISSIONS.read), requirePermission(REPORT_PERMISSIONS.money), requirePermission(REPORT_PERMISSIONS.export), handleAsyncRoute(async (request, response) => {
    monthlyResponseHeaders(response);
    sendMonthlyExport(response, await monthlyController.getExport(request));
  }));
  const grantedBillingScreen = requireGrantedScreen("screen:reports.billing");
  const billingScreen: RequestHandler = (request, response, next) => {
    try {
      assertBillingReportRole(requireTenantContext(request).roles);
    } catch (error) {
      sendRouteError(response, error);
      return;
    }
    return grantedBillingScreen(request, response, next);
  };
  router.get("/reports/billing", requirePermission(REPORT_PERMISSIONS.read), requirePermission(REPORT_PERMISSIONS.money), billingScreen, handleAsyncRoute(async (request, response) => {
    response.setHeader("Cache-Control", "private, no-store");
    sendJson(response, await billingController.list(request));
  }));
  router.get("/reports/billing/export", requirePermission(REPORT_PERMISSIONS.read), requirePermission(REPORT_PERMISSIONS.money), requirePermission(REPORT_PERMISSIONS.export), billingScreen, handleAsyncRoute(async (request, response) => {
    sendExport(response, await billingController.export(request));
  }));
  router.get("/reports/billing/exports/:exportJobId", requirePermission(REPORT_PERMISSIONS.read), requirePermission(REPORT_PERMISSIONS.money), requirePermission(REPORT_PERMISSIONS.export), billingScreen, handleAsyncRoute(async (request, response) => sendExport(response, await billingController.getExport(request))));
  // B-LEG-M13-05c — recebimentos e repasses por destinatário: leitura pura do livro de repasses, no alcance do ator. Como
  // nos repasses (payouts), a conta da plataforma não entra: a chave da tela nasce bloqueada para ela.
  router.get("/reports/payment-receipts", rejectPlatformIdentities, requirePermission(REPORT_PERMISSIONS.read), requirePermission(REPORT_PERMISSIONS.money), handleAsyncRoute(async (request, response) => {
    response.setHeader("Cache-Control", "private, no-store");
    sendJson(response, await paymentReceipts.list(request));
  }));
  router.get("/reports/payment-receipts/export", rejectPlatformIdentities, requirePermission(REPORT_PERMISSIONS.read), requirePermission(REPORT_PERMISSIONS.money), requirePermission(REPORT_PERMISSIONS.export), handleAsyncRoute(async (request, response) => sendExport(response, await paymentReceipts.export(request))));
  router.get("/reports/payment-receipts/exports/:exportJobId", rejectPlatformIdentities, requirePermission(REPORT_PERMISSIONS.read), requirePermission(REPORT_PERMISSIONS.money), requirePermission(REPORT_PERMISSIONS.export), handleAsyncRoute(async (request, response) => sendExport(response, await paymentReceipts.getExport(request))));
  // B-LEG-M10-05 (05f) — quem lê as remoções pela chave do sistema antigo recebe só os filtros delas (o serviço recorta).
  router.get(
    "/reports/scopes",
    requireAnyPermission([REPORT_PERMISSIONS.read, "reports:yard_removals"]),
    handleAsyncRoute(async (request, response) => {
      const actor = requireTenantContext(request);
      if (!actor.permissions.includes(REPORT_PERMISSIONS.read)
        && !await checkEnabledModule(await resolveCoreSaasService(), actor.tenantId, ["patios"], response)) return;
      sendJson(response, await reportController.listScopes(request));
    }),
  );
  router.get("/reports/financial-result", requirePermission(REPORT_PERMISSIONS.read), requirePermission(REPORT_PERMISSIONS.money), handleAsyncRoute(async (request, response) => {
    response.setHeader("Cache-Control", "private, no-store");
    sendJson(response, await reportController.financialResult(request));
  }));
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
  router.get("/reports/process-movements/export", processMovementExportAccess, handleAsyncRoute(async (request, response) => sendExport(response, await controller.exportProcessMovements(request))));
  router.get("/reports/process-movements/exports/:exportJobId", processMovementExportAccess, handleAsyncRoute(async (request, response) => sendExport(response, await controller.getProcessMovementsExport(request))));
  // B-LEG-M13-02 02b — o perfil do sistema antigo lê pelo equivalente dele (D-DONO-1812-PERMISSOES-LEGADO).
  router.get("/reports/removals", requireAnyPermission([REPORT_PERMISSIONS.read, "reports:yard_removals"]), handleAsyncRoute(async (request, response) => sendJson(response, await controller.removals(request))));
  router.get("/reports/removals/export", requirePermission(REPORT_PERMISSIONS.read), requirePermission(REPORT_PERMISSIONS.export), handleAsyncRoute(async (request, response) => sendExport(response, await controller.exportRemovals(request))));
  router.get("/reports/removals/exports/:exportJobId", requirePermission(REPORT_PERMISSIONS.read), requirePermission(REPORT_PERMISSIONS.export), handleAsyncRoute(async (request, response) => sendExport(response, await controller.getRemovalsExport(request))));
  router.get("/reports/release-queue/export", requirePermission(REPORT_PERMISSIONS.read), requirePermission(REPORT_PERMISSIONS.export), requirePermission("impound:read"), handleAsyncRoute(async (request, response) => {
    sendExport(response, await releaseQueue.request(requireTenantContext(request), request.query));
  }));
  router.get("/reports/release-queue/exports/:exportJobId", requirePermission(REPORT_PERMISSIONS.read), requirePermission(REPORT_PERMISSIONS.export), requirePermission("impound:read"), handleAsyncRoute(async (request, response) => {
    sendExport(response, await releaseQueue.get(requireTenantContext(request), parseJobId(request.params.exportJobId)));
  }));
  // B-LEG-M13-05a — edital mensal (leitura PURA, sem money): lista JSON (read) e documento de impressão
  // (read + export). As duas mostram nome de proprietário e exigem também impound:notice_edict. O /print é um documento HTML INERTE — CSP sandbox + private,no-store,nosniff.
  router.get("/reports/notification-edicts/monthly", requirePermission("impound:notice_edict"), handleAsyncRoute(async (request, response) => {
    sendJson(response, { data: await loadMonthlyEdict(request, true) });
  }));
  router.get("/reports/notification-edicts/monthly/pdf", requirePermission("impound:notice_edict"), handleAsyncRoute(async (request, response) => {
    const mark = parseNoticeEdictConferenceMark(request.query.conference_mark);
    if (!mark) throw new ReportError(400, "REPORT_INVALID_REQUEST", "conference_mark_required", "Confira a relação do mês antes de baixar o edital.");
    const result = buildNoticeEdictPdf(await loadMonthlyEdict(request, false, ["month", "conference_mark"]), mark);
    if (result.status !== 200) {
      response.status(result.status).json(result.body);
      return;
    }
    sendExport(response, result);
  }));
  router.get("/reports/notification-edicts", requirePermission(REPORT_PERMISSIONS.read), requirePermission("impound:notice_edict"), handleAsyncRoute(async (request, response) => {
    setEdictResponseHeaders(response);
    sendJson(response, await edictController.listNotificationEdicts(request));
  }));
  router.get("/reports/notification-edicts/print", requirePermission(REPORT_PERMISSIONS.read), requirePermission(REPORT_PERMISSIONS.export), requirePermission("impound:notice_edict"), handleAsyncRoute(async (request, response) => sendEdictPrint(response, await edictController.printNotificationEdicts(request))));
  return router;
}

function loadMonthlyEdict(request: Request, includePreviousMonth: boolean, accepted: readonly string[] = ["month"]) {
  if (Object.keys(request.query).some((key) => !accepted.includes(key))) throw new ReportError(400, "REPORT_INVALID_REQUEST", "unexpected_filter", "Os filtros do relatório são inválidos.");
  const { month } = parseNotificationEdictMonth(request.query.month);
  return loadActorNoticeEdictPreview(requireTenantContext(request), month, includePreviousMonth);
}

function sendJson(response: Response, result: { data: unknown }): void { response.status(200).json({ data: result.data }); }
function sendExport(response: Response, result: { status: number; file?: ReportExportFile; jobId?: string }): void {
  if (!result.file) { response.status(result.status).json({ data: { status: "queued", export_job_id: result.jobId } }); return; }
  if (result.file.contentType.startsWith("text/html")) response.setHeader("Content-Security-Policy", "sandbox");
  response.status(result.status).setHeader("Content-Type", result.file.contentType); response.setHeader("Content-Disposition", `attachment; filename="${result.file.fileName}"`); response.setHeader("Cache-Control", "private, no-store"); response.setHeader("X-Content-Type-Options", "nosniff"); response.send(result.file.body);
}

function setEdictResponseHeaders(response: Response): void {
  response.setHeader("Cache-Control", "private, no-store")
    .setHeader("X-Content-Type-Options", "nosniff");
}

// Documento de impressão do edital: corpo HTML INERTE servido como anexo, com CSP `sandbox` desligando
// script/form/link e os mesmos cabeçalhos anti-cache/anti-sniff das rotas de arquivo.
function sendEdictPrint(response: Response, result: { status: number; file: ReportExportFile }): void {
  setEdictResponseHeaders(response);
  response.status(result.status)
    .setHeader("Content-Type", result.file.contentType)
    .setHeader("Content-Disposition", `attachment; filename="${result.file.fileName}"`)
    .setHeader("Content-Security-Policy", "sandbox")
    .send(result.file.body);
}
