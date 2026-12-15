import { Router, type Request, type Response } from "express";

import {
  AuthorityPortalController,
  AuthorityPortalQueueController,
  AuthorityReportController,
  type AuthorityEdictPrintResult,
  type AuthorityPortalQueueServiceResolver,
  type AuthorityPortalServiceResolver,
  type AuthorityReportServiceResolver,
  type AuthorityRemovalServiceResolver,
} from "./authority-portal.controller.js";
import { createDefaultAuthorityPortalQueueService } from "./authority-portal-queue.service.js";
import { createDefaultAuthorityReportService } from "./authority-report.runtime.js";
import { createDefaultAuthorityPortalService } from "./authority-portal.runtime.js";
import { createDefaultAuthorityRemovalService } from "./authority-removal.runtime.js";
import {
  AuthorityReleaseApprovalController,
  type AuthorityReleaseApprovalServiceResolver,
} from "./authority-release-approval.controller.js";
import { createDefaultAuthorityReleaseApprovalService } from "./authority-release-approval.runtime.js";
import {
  AuthorityCustodyDocumentController,
  type AuthorityCustodyDocumentControllerResult,
  type AuthorityCustodyDocumentServiceResolver,
} from "./authority-custody-document.controller.js";
import { createDefaultAuthorityCustodyDocumentService } from "./authority-custody-document.runtime.js";
import { sendVerifiedFile } from "../evidence/serve-verified-file.js";
import {
  AuthorityRepairPhotoController,
  type AuthorityRepairPhotoServiceResolver,
} from "./authority-repair-photo.controller.js";
import { createDefaultAuthorityRepairPhotoService } from "./authority-repair-photo.runtime.js";

// Ω5P PR-18a/b/19 — router do authority-portal, montado em /portal/v1/authority pelo portal-app (aditivo; o
// ownerRouter segue intacto). NUNCA sob /api/v1, NUNCA com attachAuthenticatedActor. Rotas: PoW + login (18a) +
// solicitar remoção (18b) + listar/decidir aprovações (19). Erro inesperado → 500 GENÉRICO (nunca vaza stack/PII).
// Wrapper de erro LOCAL (isolamento).
export function createAuthorityPortalRouter(
  resolveService: AuthorityPortalServiceResolver = createDefaultAuthorityPortalService,
  resolveRemovalService: AuthorityRemovalServiceResolver = createDefaultAuthorityRemovalService,
  resolveApprovalService: AuthorityReleaseApprovalServiceResolver = createDefaultAuthorityReleaseApprovalService,
  resolveCustodyDocumentService: AuthorityCustodyDocumentServiceResolver = createDefaultAuthorityCustodyDocumentService,
  resolveRepairPhotoService: AuthorityRepairPhotoServiceResolver = createDefaultAuthorityRepairPhotoService,
  // B-LEG-M09-02 — 6º resolvedor no FIM da assinatura (as chamadas posicionais existentes seguem válidas).
  resolveQueueService: AuthorityPortalQueueServiceResolver = createDefaultAuthorityPortalQueueService,
  // B-LEG-M13-05a — 7º resolvedor, também no FIM (chamadas posicionais existentes seguem válidas).
  resolveReportService: AuthorityReportServiceResolver = createDefaultAuthorityReportService,
): Router {
  const router = Router();
  const controller = new AuthorityPortalController(resolveService, resolveRemovalService);
  const approvalController = new AuthorityReleaseApprovalController(resolveApprovalService);
  const custodyDocumentController = new AuthorityCustodyDocumentController(resolveCustodyDocumentService);
  const repairPhotoController = new AuthorityRepairPhotoController(resolveRepairPhotoService);
  const queueController = new AuthorityPortalQueueController(resolveQueueService);
  const reportController = new AuthorityReportController(resolveReportService);

  // B-LEG-M14-03 — recusa uniforme ANTES de qualquer consulta ao arquivo. O portal nunca compartilha
  // o leitor tenant do ERP; este caminho existe apenas para tornar a negativa contratual explícita.
  router.use("/legacy-archive", (_request, response) => {
    response.status(403).json({ error: { code: "FORBIDDEN", reason: "legacy_archive_forbidden", message: "Acesso não permitido." } });
  });

  router.post(
    "/challenge",
    handle((request) => controller.challenge(request)),
  );
  router.get(
    "/custodies/:processId/documents",
    handleAuthorityDocument((request) => custodyDocumentController.list(request)),
  );
  router.post(
    "/custodies/:processId/documents",
    handleAuthorityDocument((request) => custodyDocumentController.upload(request)),
  );
  router.get(
    "/custodies/:processId/documents/:attachmentId/download",
    handleAuthorityDocument((request) => custodyDocumentController.download(request)),
  );
  router.get(
    "/presentations/:processId/:presentationId/repair-photos",
    handle((request) => repairPhotoController.list(request)),
  );
  router.post(
    "/presentations/:processId/:presentationId/repair-photos",
    handle((request) => repairPhotoController.upload(request)),
  );
  router.get(
    "/presentations/:processId/:presentationId/repair-photos/:opaqueRef",
    handle((request) => repairPhotoController.download(request)),
  );
  router.post(
    "/login",
    handle((request) => controller.login(request)),
  );
  // Ω5P PR-18b — solicitar remoção → origina WorkOrder(open) → (na conclusão) custódia. Bearer JWE obrigatório.
  router.post(
    "/removals",
    handle((request) => controller.requestRemoval(request)),
  );
  // Ω5P PR-19 — fila de aprovações pendentes vinculadas à credencial da sessão (D-08). Bearer JWE obrigatório.
  router.get(
    "/approvals",
    handle((request) => approvalController.list(request)),
  );
  // Ω5P PR-19 — decidir (APPROVE|REJECT) a liberação de um processo que a PRÓPRIA credencial originou (D-08).
  router.post(
    "/approvals/:processId/decide",
    handle((request) => approvalController.decide(request)),
  );

  // B-LEG-M09-02 — filas SÓ-LEITURA da autoridade (A-6..A-9 + A-6a/E1). Bearer JWE authority obrigatório;
  // credencial ACTIVE por-requisição; escopo = unidade + descendentes (sem unidade ⇒ vazio, fail-closed).
  router.get(
    "/queues",
    handle((request) => queueController.queues(request)),
  );
  router.get(
    "/impound-queue",
    handle((request) => queueController.listQueue(request, "impound-queue")),
  );
  router.get(
    "/released",
    handle((request) => queueController.listQueue(request, "released")),
  );
  router.get(
    "/other-destinations",
    handle((request) => queueController.listQueue(request, "other-destinations")),
  );
  router.get(
    "/official-justice",
    handle((request) => queueController.listQueue(request, "official-justice")),
  );
  router.get(
    "/presentations",
    handle((request) => queueController.presentations(request)),
  );
  router.get(
    "/dashboard",
    handle((request) => queueController.dashboard(request)),
  );

  // B-LEG-M13-05a — edital mensal da autoridade (reports:org:read CONTRATUAL): lista JSON + documento de
  // impressão HTML inerte. Mesmo gate das filas (JWE+ACTIVE+unidade, sem claim ERP); o /print usa handler
  // DEDICADO (CSP `sandbox`), NUNCA o sendVerifiedFile (que emitiria `default-src 'none'; sandbox allow-downloads`).
  router.get(
    "/reports/notification-edicts",
    handle((request) => reportController.listEdicts(request)),
  );
  router.get(
    "/reports/notification-edicts/print",
    handleEdictPrint((request) => reportController.printEdicts(request)),
  );

  return router;
}

function handleAuthorityDocument(
  fn: (request: Request) => Promise<AuthorityCustodyDocumentControllerResult>,
): (request: Request, response: Response) => void {
  return (request, response) => {
    fn(request)
      .then((result) => {
        if (result.file) {
          response.status(result.status);
          void sendVerifiedFile(response, result.file);
          return;
        }
        response.status(result.status).json(result.body);
      })
      .catch(() => {
        response.status(500).json({ error: { code: "PORTAL_ERROR", message: "Não foi possível processar a solicitação." } });
      });
  };
}

function handle(
  fn: (request: Request) => Promise<{ status: number; body?: unknown; file?: { readonly body: Buffer | NodeJS.ReadableStream; readonly fileName: string; readonly sizeBytes?: number } }>,
): (request: Request, response: Response) => void {
  return (request, response) => {
    fn(request)
      .then((result) => {
        if (result.file) {
          response.status(result.status);
          void sendVerifiedFile(response, result.file);
          return;
        }
        response.status(result.status).json(result.body);
      })
      .catch(() => {
        response.status(500).json({ error: { code: "PORTAL_ERROR", message: "Não foi possível processar a solicitação." } });
      });
  };
}

// Documento de impressão do edital (portal): corpo HTML INERTE servido como anexo. NÃO passa pelo
// sendVerifiedFile — o egresso do download de anexos usa `default-src 'none'; sandbox allow-downloads`, que
// habilitaria o download de um documento que deve ser SÓ impressão. Aqui o CSP é `sandbox` PELADO (sem script,
// sem form, sem link) + private,no-store + nosniff, o exato contrato do edital.
function handleEdictPrint(
  fn: (request: Request) => Promise<AuthorityEdictPrintResult>,
): (request: Request, response: Response) => void {
  return (request, response) => {
    fn(request)
      .then((result) => {
        if (result.file) {
          response.status(result.status)
            .setHeader("Content-Type", result.file.contentType)
            .setHeader("Content-Disposition", `attachment; filename="${result.file.fileName}"`)
            .setHeader("Cache-Control", "private, no-store")
            .setHeader("X-Content-Type-Options", "nosniff")
            .setHeader("Content-Security-Policy", "sandbox")
            .send(result.file.body);
          return;
        }
        response.status(result.status).json(result.body);
      })
      .catch(() => {
        response.status(500).json({ error: { code: "PORTAL_ERROR", message: "Não foi possível processar a solicitação." } });
      });
  };
}
