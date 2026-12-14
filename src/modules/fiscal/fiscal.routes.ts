import { Router, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { sendVerifiedFile } from "../evidence/serve-verified-file.js";
import type { PersistentAuthorizationResolver } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { FiscalController, type FiscalServiceResolver } from "./fiscal.controller.js";
import { FiscalDocumentController, type FiscalDocumentServiceResolver } from "./fiscal-document.controller.js";
import { createDefaultFiscalService } from "./fiscal.service.js";
import { createDefaultFiscalDocumentService } from "./fiscal-document.service.js";

export const FISCAL_PERMISSIONS = { read: "fiscal_documents:read", manage: "fiscal_config:manage" } as const;

// B-LEG-M07-02a — emitir NFS-e. P2 SEM resposta do dono: nenhum papel canônico recebe issue (matriz não
// distribui); a rota é fail-closed e só o complemento legado EXISTENTE (legacy_complement_issue_fiscal_document)
// carrega a chave. A exigência de chave de tela entra com o registro da tela do modal (M11/02c): o middleware
// RBAC já aplica screensForOperation automaticamente quando a operação estiver classificada.
export const FISCAL_DOCUMENT_ISSUE_PERMISSION = "fiscal_documents:issue" as const;

export function createFiscalRouter(
  resolveService: FiscalServiceResolver = createDefaultFiscalService,
  resolveDocumentService: FiscalDocumentServiceResolver = createDefaultFiscalDocumentService,
  resolveAuthorization?: PersistentAuthorizationResolver,
): Router {
  const router = Router();
  const controller = new FiscalController(resolveService);
  const documentController = new FiscalDocumentController(resolveDocumentService);
  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware({ resolveAuthorization }));
  router.get("/fiscal/configuration", requirePermission(FISCAL_PERMISSIONS.read), handleAsyncRoute(async (request, response) => send(response, await controller.list(request))));
  router.post("/fiscal/service-classifications", requirePermission(FISCAL_PERMISSIONS.manage), handleAsyncRoute(async (request, response) => send(response, await controller.createService(request))));
  router.post("/fiscal/tax-rules", requirePermission(FISCAL_PERMISSIONS.manage), handleAsyncRoute(async (request, response) => send(response, await controller.createTaxRule(request))));
  router.post("/fiscal/issuer-settings", requirePermission(FISCAL_PERMISSIONS.manage), handleAsyncRoute(async (request, response) => send(response, await controller.createIssuerSetting(request))));
  // B-LEG-M07-02a — NFS-e por encargo do pátio. Path de 5 segmentos: sem colisão com charging
  // (/charges, /charges/statement, /charges/settle) nem release (/release/*); este router monta DEPOIS
  // deles em src/app.ts e antes do catch-all de /api/v1 (ordem conferida no censo san3-18).
  router.post(
    "/impound-processes/:processId/charges/:chargeId/nfse",
    requirePermission(FISCAL_DOCUMENT_ISSUE_PERMISSION),
    handleAsyncRoute(async (request, response) => send(response, await documentController.issue(request))),
  );
  router.get(
    "/impound-processes/:processId/charges/:chargeId/nfse",
    requirePermission(FISCAL_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => send(response, await documentController.status(request))),
  );
  router.get(
    "/fiscal/documents/:documentId",
    requirePermission(FISCAL_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => send(response, await documentController.read(request))),
  );
  router.post("/fiscal/documents/:documentId/refresh", (_request, response) => denyPendingFiscalAction(response, "refresh"));
  router.post("/fiscal/documents/:documentId/cancel", (_request, response) => denyPendingFiscalAction(response, "cancel"));
  router.post("/fiscal/documents/:documentId/archive", (_request, response) => denyPendingFiscalAction(response, "archive"));
  router.get(
    "/impound-processes/:processId/charges/:chargeId/nfse/pdf",
    requirePermission(FISCAL_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      const result = await documentController.fetchPdf(request);
      await sendVerifiedFile(response, result.file);
    }),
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
  return router;
}

function send(response: Response, result: { status?: number; data: unknown }): void { response.status(result.status ?? 200).json({ data: result.data }); }

function denyPendingFiscalAction(response: Response, action: "refresh" | "cancel" | "archive"): void {
  response.status(403).json({ error: {
    code: "FISCAL_ACTION_PENDING_APPROVAL",
    reason: "fiscal_action_pending_approval",
    message: `Fiscal ${action} action is pending approval.`,
  } });
}
