import { sendPasswordWorkBusy } from "../../infra/http/password-work.js";
import { Router, type Request, type Response } from "express";

import { env } from "../../config/env.js";
import type { CutoverAdmission } from "../legacy-import/cutover-work.js";
import { PORTAL_PAUSED, runPortalWrite } from "../portal-shared/portal-cutover.js";
import { createDefaultCepService, type CepService } from "../registry/geo/cep.service.js";
import {
  AuthorityPortalController,
  AuthorityPortalQueueController,
  AuthorityRemovalCallsController,
  AuthorityReportController,
  type AuthorityAccessLinkRedeemServiceResolver,
  type AuthorityEdictPrintResult,
  type AuthorityPortalQueueServiceResolver,
  type AuthorityPortalServiceResolver,
  type AuthorityReportServiceResolver,
  type AuthorityRemovalCallsServiceResolver,
  type AuthorityRemovalServiceResolver,
  type AuthorityRemovalTrackingServiceResolver,
} from "./authority-portal.controller.js";
import { createDefaultAuthorityAccessLinkRedeemService } from "./authority-access-link-redeem.service.js";
import { createDefaultAuthorityPortalQueueService } from "./authority-portal-queue.service.js";
import { createDefaultAuthorityReportService } from "./authority-report.runtime.js";
import { monthlyResponseHeaders, sendMonthlyExport } from "../reports/monthly-authority.routes.js";
import { createDefaultAuthorityPortalService } from "./authority-portal.runtime.js";
import { createDefaultAuthorityUnitService } from "./authority-unit.service.js";
import { createDefaultAuthorityAddressService, type AuthorityAddressService } from "./authority-mobile-address.js";
import { removalPhotoUploadHandler } from "./authority-mobile-removal-photo.js";
import { portalAuthorPhotoReadHandler } from "./authority-removal-photo-read.js";
import { createDefaultAuthorityRemovalCallsService } from "./authority-removal-calls.service.js";
import { createDefaultAuthorityRemovalService } from "./authority-removal.runtime.js";
import { createDefaultAuthorityRemovalTrackingService } from "./authority-removal-tracking.service.js";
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
  resolveTrackingService: AuthorityRemovalTrackingServiceResolver = createDefaultAuthorityRemovalTrackingService,
  resolveRedeemService: AuthorityAccessLinkRedeemServiceResolver = createDefaultAuthorityAccessLinkRedeemService,
  resolveCepService: () => Promise<CepService> = createDefaultCepService,
  resolveCallsService: AuthorityRemovalCallsServiceResolver = createDefaultAuthorityRemovalCallsService,
  cutoverAdmission?: CutoverAdmission,
  resolveAddressService: () => Promise<AuthorityAddressService> = async () => createDefaultAuthorityAddressService(),
): Router {
  const router = Router();
  const write = <T extends { readonly status: number }>(fn: (request: Request) => Promise<T>) => (request: Request) =>
    runPortalWrite<T | typeof PORTAL_PAUSED>(env.PORTAL_TENANT_ID, () => fn(request), () => PORTAL_PAUSED,
      (result) => result.status < 500, cutoverAdmission);
  const controller = new AuthorityPortalController(resolveService, resolveRemovalService, resolveTrackingService, resolveRedeemService);
  const approvalController = new AuthorityReleaseApprovalController(resolveApprovalService);
  const custodyDocumentController = new AuthorityCustodyDocumentController(resolveCustodyDocumentService);
  const repairPhotoController = new AuthorityRepairPhotoController(resolveRepairPhotoService);
  const queueController = new AuthorityPortalQueueController(resolveQueueService);
  const reportController = new AuthorityReportController(resolveReportService);
  const callsController = new AuthorityRemovalCallsController(resolveCallsService);

  // B-LEG-M14-03 — recusa uniforme ANTES de qualquer consulta ao arquivo. O portal nunca compartilha
  // o leitor tenant do ERP; este caminho existe apenas para tornar a negativa contratual explícita.
  router.use("/legacy-archive", (_request, response) => {
    response.status(403).json({ error: { code: "FORBIDDEN", reason: "legacy_archive_forbidden", message: "Acesso não permitido." } });
  });

  router.post(
    "/challenge",
    handle((request) => controller.challenge(request)),
  );
  router.post(
    "/login",
    handle((request) => controller.login(request)),
  );
  // B-CRED-AUTORIDADE-LINK — pública e antes do portão do aviso: quem cria a senha ainda não tem sessão.
  router.post(
    "/access-link/redeem",
    handle(write((request) => controller.redeemAccessLink(request))),
  );

  // B-GRAVE-LOC-GATE-AUTORIDADE — o aviso de localização vem DEPOIS do login e ANTES de qualquer rota de negócio.
  // Consulta (versão+texto+aceite) e aceite versionado (204/409/400) SEMPRE via Bearer JWE — o credentialId vem da
  // SESSÃO, nunca do corpo/query.
  router.get(
    "/location-notice",
    handle((request) => controller.locationNotice(request)),
  );
  router.post(
    "/location-notice/accept",
    handle(write((request) => controller.acceptLocationNotice(request))),
  );

  // B-GRAVE-LOC-GATE-AUTORIDADE — CENSO 403: depois do login + das 2 rotas do aviso, TODAS as rotas de negócio
  // passam pelo gate. JWE válida + credencial ACTIVE + aceite NÃO vigente ⇒ 403 LOCATION_NOTICE_REQUIRED. Sessão
  // ausente/inválida ou credencial ausente/não-ACTIVE ⇒ next() (a rota responde o próprio 401 uniforme). Ordem
  // proposital: as 6 rotas pré-login (3 custody-documents + 3 repair-photos) migraram PARA DEPOIS do gate.
  router.use(locationNoticeGate(resolveService));

  router.get(
    "/custodies/:processId/documents",
    handleAuthorityDocument((request) => custodyDocumentController.list(request)),
  );
  router.post(
    "/custodies/:processId/documents",
    handleAuthorityDocument(write((request) => custodyDocumentController.upload(request))),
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
    handle(write((request) => repairPhotoController.upload(request))),
  );
  router.get(
    "/presentations/:processId/:presentationId/repair-photos/:opaqueRef",
    handle((request) => repairPhotoController.download(request)),
  );
  // Ω5P PR-18b — solicitar remoção → origina WorkOrder(open) → (na conclusão) custódia. Bearer JWE obrigatório.
  // A tela "Solicitar remoção" tem endereço, então usa a busca de CEP.
  router.get(
    "/cep/:cep",
    handle((request) => queueController.cep(request, async (cep) => (await resolveCepService()).lookupByCep(cep))),
  );
  // O endereço de onde o aparelho está. POST para a posição não entrar no endereço da requisição (nem no log).
  router.post(
    "/location/address",
    handle((request) => controller.locationAddress(request, resolveAddressService)),
  );
  router.get(
    "/yards",
    handle((request) => controller.removalYards(request)),
  );
  router.post(
    "/removals",
    handle(write((request) => controller.requestRemoval(request))),
  );
  // B-LEG-M10-02a — os chamados do órgão (unidade da credencial e subordinadas) e a chegada confirmada por ele.
  router.get(
    "/removals",
    handle((request) => callsController.list(request)),
  );
  router.post(
    "/removals/:callId/arrival-confirmation",
    handle(write((request) => callsController.confirmArrival(request))),
  );
  const photoAuthor = async (request: Request, response: Response) => {
    const [service, units] = await Promise.all([resolveService(), createDefaultAuthorityUnitService()]);
    const principal = await service.authenticatePhotoAuthor(request.get("authorization"), units);
    if (!principal) {
      response.status(401).json({
        error: { code: "SESSION_INVALID", message: "Sua sessão expirou por segurança. Entre novamente." },
      });
      return undefined;
    }
    return principal;
  };
  const readPhoto = portalAuthorPhotoReadHandler(photoAuthor);
  // O envio é o mesmo do aplicativo: limites, conferência do arquivo, permissão da credencial e reenvio.
  router.post("/removals/:photoTargetRef/photos", removalPhotoUploadHandler(photoAuthor, cutoverAdmission));
  router.get("/removals/:photoTargetRef/photos", readPhoto);
  router.get("/removals/:photoTargetRef/photos/:photoRef", readPhoto);
  router.get(
    "/removals/:id/tracking",
    handle((request) => controller.removalTracking(request)),
  );
  // Ω5P PR-19 — fila de aprovações pendentes vinculadas à credencial da sessão (D-08). Bearer JWE obrigatório.
  router.get(
    "/approvals",
    handle((request) => approvalController.list(request)),
  );
  // Ω5P PR-19 — decidir (APPROVE|REJECT) a liberação de um processo que a PRÓPRIA credencial originou (D-08).
  router.post(
    "/approvals/:processId/decide",
    handle(write((request) => approvalController.decide(request))),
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
    "/presentations/:processId/:presentationId",
    handle((request) => queueController.presentation(request)),
  );
  router.get(
    "/presentations/:processId/:presentationId/history",
    handle((request) => queueController.presentation(request, true)),
  );
  router.get(
    "/presentations/:processId/:presentationId/print",
    handle((request) => queueController.presentation(request, true)),
  );
  router.get(
    "/dashboard",
    handle((request) => queueController.dashboard(request)),
  );

  // B-LEG-M13-05a — edital mensal da autoridade (reports:org:read CONTRATUAL): lista JSON + documento de
  // impressão HTML inerte. Mesmo gate das filas (JWE+ACTIVE+unidade, sem claim ERP); o /print usa handler
  // DEDICADO (CSP `sandbox`), NUNCA o sendVerifiedFile (que emitiria `default-src 'none'; sandbox allow-downloads`).
  router.get(
    "/notification-edicts",
    handle((request) => reportController.monthlyEdicts(request)),
  );
  router.get(
    "/notification-edicts/pdf",
    handleEdictPrint((request) => reportController.monthlyEdicts(request, true)),
  );
  router.get(
    "/reports/notification-edicts",
    (_request, response, next) => {
      response.setHeader("Cache-Control", "private, no-store");
      response.setHeader("X-Content-Type-Options", "nosniff");
      next();
    },
    handle((request) => reportController.listEdicts(request)),
  );
  router.get(
    "/reports/notification-edicts/print",
    handleEdictPrint((request) => reportController.printEdicts(request)),
  );
  router.get("/reports/monthly-information", handleMonthlyInformation((request) => reportController.monthlyInformation(request, "list")));
  router.get("/reports/monthly-information/export", handleMonthlyInformation(write((request) => reportController.monthlyInformation(request, "export"))));
  router.get("/reports/monthly-information/exports/:exportJobId", handleMonthlyInformation((request) => reportController.monthlyInformation(request, "job")));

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
      .catch((error: unknown) => {
        if (sendPasswordWorkBusy(response, error)) return;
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
        // B-GRAVE-LOC-GATE-AUTORIDADE — corpo AUSENTE ⇒ status puro .end() (ex.: 204 do aceite). Sem corpo não há
        // JSON para vazar nada.
        if (result.body === undefined) {
          response.status(result.status).end();
          return;
        }
        response.status(result.status).json(result.body);
      })
      .catch((error: unknown) => {
        if (sendPasswordWorkBusy(response, error)) return;
        response.status(500).json({ error: { code: "PORTAL_ERROR", message: "Não foi possível processar a solicitação." } });
      });
  };
}

function handleMonthlyInformation(fn: (request: Request) => Promise<AuthorityEdictPrintResult>) {
  return async (request: Request, response: Response): Promise<void> => {
    monthlyResponseHeaders(response);
    try {
      const result = await fn(request);
      if (result.file) sendMonthlyExport(response, result);
      else response.status(result.status).json(result.body);
    } catch {
      response.status(500).json({ error: { code: "PORTAL_ERROR", message: "Não foi possível processar a solicitação." } });
    }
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
      .catch((error: unknown) => {
        if (sendPasswordWorkBusy(response, error)) return;
        response.status(500).json({ error: { code: "PORTAL_ERROR", message: "Não foi possível processar a solicitação." } });
      });
  };
}

// Censo 403 do aviso de localização — resolve a JWE via o SERVIÇO (o secret fica dentro dele, nunca aqui). Erro de
// leitura ⇒ 500 genérico fail-closed (NUNCA next() — um gate que falha não libera a rota por engano).
function locationNoticeGate(
  resolveService: AuthorityPortalServiceResolver,
): (request: Request, response: Response, next: () => void) => void {
  return (request, response, next) => {
    const authorization = request.headers["authorization"];
    void resolveService()
      .then((service) => service.evaluateLocationNoticeGate(typeof authorization === "string" ? authorization : undefined))
      .then(
        (verdict) => {
          if (verdict === "pass") {
            next();
            return;
          }
          response.status(403).json({ error: { code: "LOCATION_NOTICE_REQUIRED", message: "Aceite o aviso de localização para continuar." } });
        },
        () => {
          // fail-closed: nunca next() num erro de leitura.
          response.status(500).json({ error: { code: "PORTAL_ERROR", message: "Não foi possível processar a solicitação." } });
        },
      );
  };
}
