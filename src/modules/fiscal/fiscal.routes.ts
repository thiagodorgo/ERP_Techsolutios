import { Router, type Response } from "express";
import type { AttachmentServiceResolver } from "../attachments/attachment.controller.js";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requireAnyPermission, requireGrantedScreen, requirePermission, requireScreen, requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { sendVerifiedFile } from "../evidence/serve-verified-file.js";
import type { PersistentAuthorizationResolver } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { CTE_TRANSPORT_PERMISSIONS } from "./cte-transport-route.js";
import { FiscalController, type FiscalServiceResolver } from "./fiscal.controller.js";
import { FiscalDocumentController, type FiscalDocumentServiceResolver } from "./fiscal-document.controller.js";
import { createDefaultFiscalService } from "./fiscal.service.js";
import { createDefaultFiscalDocumentService } from "./fiscal-document.service.js";
import { FiscalManualDocumentController, type FiscalManualDocumentServiceResolver } from "./fiscal-manual-document.controller.js";
import { createDefaultFiscalManualDocumentService } from "./fiscal-manual-document.service.js";

export const FISCAL_PERMISSIONS = { read: "fiscal_documents:read", manage: "fiscal_config:manage" } as const;

export const FISCAL_DOCUMENT_ISSUE_PERMISSION = "fiscal_documents:issue" as const;
export const FISCAL_DOCUMENT_SCREEN_PERMISSION = "screen:patios:processo:nfse" as const;
export const FISCAL_DOCUMENTS_LIST_SCREEN_PERMISSION = "screen:finance.fiscalDocuments" as const;
export const FISCAL_DOCUMENT_REFRESH_PERMISSION = "fiscal_documents:refresh" as const;
export const FISCAL_DOCUMENT_CANCEL_PERMISSION = "fiscal_documents:cancel" as const;
export const FISCAL_DOCUMENT_ARCHIVE_PERMISSION = "fiscal_documents:archive_rejected" as const;

const PROCESS_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isProcessPanelRequest = (processId: unknown): boolean => typeof processId === "string" && PROCESS_ID.test(processId);

export function createFiscalRouter(
  resolveService: FiscalServiceResolver = createDefaultFiscalService,
  resolveDocumentService: FiscalDocumentServiceResolver = createDefaultFiscalDocumentService,
  resolveAuthorization?: PersistentAuthorizationResolver,
  resolveManualDocumentService: FiscalManualDocumentServiceResolver = createDefaultFiscalManualDocumentService,
  resolveAttachments?: AttachmentServiceResolver,
): Router {
  const router = Router();
  const controller = new FiscalController(resolveService);
  const documentController = new FiscalDocumentController(resolveDocumentService);
  const manualController = new FiscalManualDocumentController(resolveManualDocumentService, resolveAttachments);
  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware({ resolveAuthorization }));
  router.get("/fiscal/configuration", requireAnyPermission([FISCAL_PERMISSIONS.read, FISCAL_PERMISSIONS.manage]), handleAsyncRoute(async (request, response) => send(response, await controller.list(request))));
  router.post("/fiscal/service-classifications", requirePermission(FISCAL_PERMISSIONS.manage), handleAsyncRoute(async (request, response) => send(response, await controller.createService(request))));
  router.get("/fiscal/yards/:yardId/charge-service-links", requirePermission(FISCAL_PERMISSIONS.manage), handleAsyncRoute(async (request, response) => send(response, await controller.listChargeServiceLinks(request))));
  router.put("/fiscal/yards/:yardId/charge-service-links", requirePermission(FISCAL_PERMISSIONS.manage), handleAsyncRoute(async (request, response) => send(response, await controller.saveChargeServiceLink(request))));
  router.put("/fiscal/service-classifications/:classificationId/municipal-evidence", requirePermission(FISCAL_PERMISSIONS.manage), handleAsyncRoute(async (request, response) => send(response, await controller.recordMunicipalEvidence(request))));
  router.post("/fiscal/service-classifications/:classificationId/activate", requirePermission(FISCAL_PERMISSIONS.manage), handleAsyncRoute(async (request, response) => send(response, await controller.activateServiceClassification(request))));
  router.post("/fiscal/tax-rules", requirePermission(FISCAL_PERMISSIONS.manage), handleAsyncRoute(async (request, response) => send(response, await controller.createTaxRule(request))));
  router.post("/fiscal/issuer-settings", requirePermission(FISCAL_PERMISSIONS.manage), handleAsyncRoute(async (request, response) => send(response, await controller.createIssuerSetting(request))));
  router.post(
    "/fiscal/cte-sequences",
    requirePermission(FISCAL_PERMISSIONS.manage),
    handleAsyncRoute(async (request, response) => send(response, await controller.initializeCteSequence(request))),
  );
  // B-LEG-M07-02a — NFS-e por encargo do pátio. Path de 5 segmentos: sem colisão com charging
  // (/charges, /charges/statement, /charges/settle) nem release (/release/*); este router monta DEPOIS
  // deles em src/app.ts e antes do catch-all de /api/v1 (ordem conferida no censo san3-18).
  router.post(
    "/impound-processes/:processId/charges/:chargeId/nfse",
    requirePermission(FISCAL_DOCUMENT_ISSUE_PERMISSION),
    requirePermission(FISCAL_DOCUMENT_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => send(response, await documentController.issue(request))),
  );
  router.get(
    "/impound-processes/:processId/charges/:chargeId/nfse/eligibility",
    requirePermission(FISCAL_DOCUMENT_ISSUE_PERMISSION),
    requirePermission(FISCAL_DOCUMENT_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => {
      const result = await documentController.eligibility(request);
      response.status(result.status).json(result.body);
    }),
  );
  router.get(
    "/impound-processes/:processId/charges/:chargeId/nfse",
    requirePermission(FISCAL_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => send(response, await documentController.status(request))),
  );
  router.get(
    "/fiscal/documents",
    requirePermission(FISCAL_PERMISSIONS.read),
    // Com `processId`, a lista é o painel da nota nas telas do processo: quem responde são elas (SCREEN_EMBEDDED_OPERATIONS).
    requireScreen(FISCAL_DOCUMENTS_LIST_SCREEN_PERMISSION, (request) => !isProcessPanelRequest(request.query.processId)),
    handleAsyncRoute(async (request, response) => send(response, await documentController.list(request))),
  );
  router.get(
    "/fiscal/documents/daily-summary",
    requirePermission(FISCAL_PERMISSIONS.read),
    requireScreen(FISCAL_DOCUMENTS_LIST_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => {
      response.setHeader("Cache-Control", "private, no-store");
      send(response, await documentController.daily(request));
    }),
  );
  router.get(
    "/fiscal/documents/report",
    requirePermission(FISCAL_PERMISSIONS.read),
    requireScreen(FISCAL_DOCUMENTS_LIST_SCREEN_PERMISSION),
    requirePermission("reports:read"),
    requirePermission("reports:money:read"),
    requirePermission("reports:export"),
    handleAsyncRoute(async (request, response) => {
      response.setHeader("Cache-Control", "private, no-store");
      response.setHeader("X-Content-Type-Options", "nosniff");
      response.vary("Accept");
      const format = request.accepts(["application/json", "application/pdf"]) === "application/pdf" ? "pdf" : "data";
      const report = await documentController.report(request, format);
      if (report.file) {
        await sendVerifiedFile(response, report.file);
        return;
      }
      send(response, report);
    }),
  );
  router.get(
    "/fiscal/documents/:id/print",
    requirePermission(FISCAL_PERMISSIONS.read),
    requireScreen(FISCAL_DOCUMENTS_LIST_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => {
      response.setHeader("Cache-Control", "private, no-store");
      await sendVerifiedFile(response, (await documentController.printById(request)).file);
    }),
  );
  router.get(
    "/fiscal/documents/:documentId",
    requirePermission(FISCAL_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      const { permissions } = requireTenantContext(request);
      const includeOrigin = permissions.includes(FISCAL_DOCUMENTS_LIST_SCREEN_PERMISSION);
      send(response, await documentController.read(request, includeOrigin));
    }),
  );
  router.post(
    "/fiscal/documents/:documentId/refresh",
    requirePermission(FISCAL_DOCUMENT_REFRESH_PERMISSION),
    handleAsyncRoute(async (request, response) => send(response, await documentController.refresh(request))),
  );
  router.post(
    "/fiscal/documents/:documentId/cancel",
    requirePermission(FISCAL_DOCUMENT_CANCEL_PERMISSION),
    handleAsyncRoute(async (request, response) => send(response, await documentController.cancel(request))),
  );
  router.post(
    "/fiscal/documents/:documentId/archive",
    requirePermission(FISCAL_DOCUMENT_ARCHIVE_PERMISSION),
    handleAsyncRoute(async (request, response) => send(response, await documentController.archive(request))),
  );
  router.get(
    "/impound-processes/:processId/charges/:chargeId/nfse/pdf",
    requirePermission(FISCAL_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      const result = await documentController.fetchPdf(request);
      await sendVerifiedFile(response, result.file);
    }),
  );
  router.get(
    "/impound-processes/:processId/nfse",
    requirePermission(FISCAL_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => send(response, await documentController.readNfseForProcess(request))),
  );
  router.get(
    "/impound-nfse/summary",
    requirePermission(FISCAL_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => send(response, await documentController.readNfseSummary(request))),
  );
  router.get(
    "/impound-processes/:processId/cte",
    requirePermission(FISCAL_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      response.setHeader("Cache-Control", "private, no-store");
      send(response, await documentController.listCteForProcess(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/cte",
    requirePermission(CTE_TRANSPORT_PERMISSIONS[0]),
    requireGrantedScreen(CTE_TRANSPORT_PERMISSIONS[1]),
    handleAsyncRoute(async (request, response) => send(response, await documentController.issueCte(request))),
  );
  router.get(
    "/impound-processes/:processId/cte/transport-confirmation",
    requirePermission(CTE_TRANSPORT_PERMISSIONS[0]),
    requireGrantedScreen(CTE_TRANSPORT_PERMISSIONS[1]),
    handleAsyncRoute(async (request, response) => {
      response.setHeader("Cache-Control", "private, no-store");
      send(response, await documentController.readCteTransport(request));
    }),
  );
  router.put(
    "/impound-processes/:processId/cte/transport-confirmation",
    requirePermission(CTE_TRANSPORT_PERMISSIONS[0]),
    requireGrantedScreen(CTE_TRANSPORT_PERMISSIONS[1]),
    handleAsyncRoute(async (request, response) => send(response, await documentController.confirmCteTransport(request))),
  );
  router.get(
    "/impound-processes/:processId/fiscal-documents",
    requirePermission(FISCAL_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => send(response, await documentController.listForProcess(request))),
  );
  router.get(
    "/fiscal/process-summaries",
    requirePermission(FISCAL_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => send(response, await documentController.summarizeForProcesses(request))),
  );
  router.post(
    "/impound-processes/:processId/manual-fiscal-documents",
    requirePermission(FISCAL_DOCUMENT_ISSUE_PERMISSION),
    requirePermission(FISCAL_DOCUMENT_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => send(response, await manualController.register(request))),
  );
  router.get(
    "/impound-processes/:processId/manual-fiscal-documents",
    requirePermission(FISCAL_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => send(response, await manualController.list(request))),
  );
  router.post(
    "/impound-processes/:processId/manual-fiscal-documents/:documentId/void",
    requirePermission(FISCAL_DOCUMENT_ISSUE_PERMISSION),
    requirePermission(FISCAL_DOCUMENT_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => send(response, await manualController.void(request))),
  );
  router.post(
    "/impound-processes/:processId/manual-fiscal-documents/:documentId/files",
    requirePermission(FISCAL_DOCUMENT_ISSUE_PERMISSION),
    requirePermission(FISCAL_DOCUMENT_SCREEN_PERMISSION),
    handleAsyncRoute(async (request, response) => send(response, await manualController.uploadFile(request))),
  );
  router.get(
    "/impound-processes/:processId/manual-fiscal-documents/:documentId/files",
    requirePermission(FISCAL_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => send(response, await manualController.listFiles(request))),
  );
  router.get(
    "/impound-processes/:processId/manual-fiscal-documents/:documentId/files/:attachmentId",
    requirePermission(FISCAL_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      await sendVerifiedFile(response, await manualController.downloadFile(request));
    }),
  );
  return router;
}

function send(response: Response, result: { status?: number; data: unknown }): void { response.status(result.status ?? 200).json({ data: result.data }); }
