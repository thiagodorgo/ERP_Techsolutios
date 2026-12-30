import type { UserNameResolver } from "../core-saas/users/user-name-resolver.js";
import type { Readable } from "node:stream";

import { Router, type NextFunction, type Request, type Response } from "express";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requireAnyPermission, requirePermission, requireRole } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { sendVerifiedFile, sendVerifiedLogoFile } from "../evidence/serve-verified-file.js";
import { LOGO_MAX_BYTES } from "../branches/branch.service.js";
import { CHARGING_PERMISSIONS } from "../charging/charge.routes.js";
import {
  ImpoundController,
  type ImpoundServiceResolver,
} from "./impound.controller.js";
import { createDefaultImpoundService } from "./impound.service.js";
import {
  NotificationController,
  type NotificationServiceResolver,
} from "./impound.notifications.controller.js";
import { createDefaultNotificationService } from "./impound.notifications.service.js";
import {
  ImpoundChecklistLinkController,
  type ImpoundChecklistLinkServiceResolver,
} from "./impound.checklist-link.controller.js";
import { createDefaultImpoundChecklistLinkService } from "./impound.checklist-link.service.js";
import {
  ImpoundCustodyHistoryController,
  type ImpoundCustodyHistoryServiceResolver,
} from "./impound.custody-history.controller.js";
import { createDefaultImpoundCustodyHistoryService } from "./impound.custody-history.service.js";
import {
  ImpoundDocumentController,
  type ImpoundDocumentServiceResolver,
} from "./impound.document.controller.js";
import { createDefaultImpoundDocumentService } from "./impound.document.service.js";
import {
  ReceivedDocumentController,
  type ReceivedDocumentServiceResolver,
} from "./impound.received-document.controller.js";
import { createDefaultReceivedDocumentService } from "./impound.received-document.service.js";
import {
  PresentationController,
  type PresentationServiceResolver,
} from "./impound.presentation.controller.js";
import { createDefaultPresentationService } from "./impound.presentation.service.js";
import { LegacySaleRegularizationController } from "./legacy-sale-regularization.controller.js";

type ControllerResult = {
  readonly status?: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: unknown;
  readonly data?: unknown;
  readonly file?: {
    readonly body: Buffer | Readable;
    readonly fileName: string;
    readonly mimeType: string;
    readonly sizeBytes?: number;
  };
};

// D-Ω5P-IMP-05 — impound:transition é permissão PRÓPRIA (≠ update): dirigir a FSM é ato de peso jurídico/
// probatório (muda o estado de custódia, gera evento imutável), distinto de corrigir metadado do veículo. Os PRs
// futuros SOMAM portões por-transição (aprovação da autoridade na liberação PR-10, leilão PR-12). assignSpot/
// recepção/vistoria/transferência = superfície HTTP de PR-06.
// PR-06 (D-Ω5P-REC-06) — 2 permissões NOVAS: impound:inspect (vistoria de recepção — operador de recepção) e
// impound:allocate (allocate/vacate/move de vaga — operador de pátio). impound:transition/:read REUSADAS.
// PR-09 (D-Ω5P-NOTIF-03) — impound:notify é EIXO PRÓPRIO: registrar a EMISSÃO efetiva (DUE→ISSUED) e a DISPENSA
// (WAIVED) de notificações legais é ato jurídico/probatório (≠ editar metadado). A DUE-marking é do SISTEMA (job),
// sem ponta HTTP. Distribuição espelha impound:transition/inspect (gestão+admins).
export const IMPOUND_PERMISSIONS = {
  read: "impound:read",
  create: "impound:create",
  update: "impound:update",
  transition: "impound:transition",
  receive: "impound:receive",
  inspect: "impound:inspect",
  uploadDocumentPhotos: "impound:photos_upload_documents",
  uploadRepairPhotos: "impound:photos_upload_repairs",
  allocate: "impound:allocate",
  notify: "impound:notify",
  correctEntryDate: "impound:correct_entry_date",
  grantLateEntry: "late_entry:grant",
  photosScreen: "screen:patios:processo:fotos",
  invalidatePhoto: "screen:patios:processo:fotos:invalidar",
  recordEntryInspection: "impound:record_entry_inspection",
} as const;

// B-LEG-M01-01b (EM-3c) — a fila O (judicial) exige impound:read_judicial_removals e a fila R (outros destinos)
// exige impound:read_other_destinations. A chave de TELA (screen:patios.*) só habilita menu/rota; o backend é a
// autoridade: sem a chave de operação, 403 mesmo com a tela (T-25). As demais filas seguem só com impound:read.
function requireExitQueuePermission(request: Request, response: Response, next: NextFunction): void {
  const queue = request.query.queue;
  if (queue === "judicial") {
    requirePermission("impound:read_judicial_removals")(request, response, next);
    return;
  }
  if (queue === "other_destinations") {
    requirePermission("impound:read_other_destinations")(request, response, next);
    return;
  }
  next();
}

// B-LEG-M05-08a — Veículos a apresentar: três permissões PRÓPRIAS (lei PLANO/M05.md:330-352). As chaves nascem
// BLOQUEADAS para super_admin/platform_admin/tenant_admin (catalog.ts: PRESENTATION_ADMIN_BORN_BLOCKED). Este mapa
// também é o literal das chaves em src fora do catálogo, que o guard de órfãs (san3-04a) exige.
export const PRESENTATION_PERMISSIONS = {
  read: "presentation:read",
  manage: "presentation:manage",
  void: "presentation:void",
} as const;

export function createImpoundRouter(
  resolveService: ImpoundServiceResolver = createDefaultImpoundService,
  resolveNotificationService: NotificationServiceResolver = createDefaultNotificationService,
  resolveChecklistLinkService: ImpoundChecklistLinkServiceResolver = createDefaultImpoundChecklistLinkService,
  resolveCustodyHistoryService: ImpoundCustodyHistoryServiceResolver = createDefaultImpoundCustodyHistoryService,
  resolveDocumentService: ImpoundDocumentServiceResolver = createDefaultImpoundDocumentService,
  resolveReceivedDocumentService: ReceivedDocumentServiceResolver = createDefaultReceivedDocumentService,
  resolvePresentationService: PresentationServiceResolver = createDefaultPresentationService,
  resolveUserName?: UserNameResolver,
): Router {
  const router = Router();
  const controller = new ImpoundController(resolveService, resolveUserName);
  const notificationController = new NotificationController(
    resolveNotificationService,
  );
  const checklistLinkController = new ImpoundChecklistLinkController(
    resolveChecklistLinkService,
    resolveUserName,
  );
  const custodyHistoryController = new ImpoundCustodyHistoryController(
    resolveCustodyHistoryService,
  );
  const documentController = new ImpoundDocumentController(
    resolveDocumentService,
  );
  const receivedDocumentController = new ReceivedDocumentController(
    resolveReceivedDocumentService,
  );
  const presentationController = new PresentationController(
    resolvePresentationService,
  );
  const legacySaleRegularizationController = new LegacySaleRegularizationController(
    async () => (await import("../../database/prisma.js")).prisma,
  );

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  // Processos de custódia
  router.get(
    "/impound-processes",
    requirePermission(IMPOUND_PERMISSIONS.read),
    requireExitQueuePermission,
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.list(request));
    }),
  );

  router.get(
    "/impound-processes/exit-aggregates",
    requirePermission(IMPOUND_PERMISSIONS.read),
    requireExitQueuePermission,
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.exitAggregates(request));
    }),
  );

  // B-LEG-M02-09 — fila de conferência de vistorias e fotos (modo F do velho). Caminho próprio, fora de
  // /impound-processes/:processId. Leitura: impound:read; a tela tem a sua permissão de tela (screen-access).
  router.get(
    "/impound-inspection-review",
    requirePermission(IMPOUND_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.listInspectionReview(request));
    }),
  );

  // B-LEG-M01-09 — liberação para reparo é definitiva; estes atos encerram apenas a obrigação de reapresentar.
  // M11-03 ainda não integra a main: a leitura permanece temporariamente no portão amplo impound:read.
  router.get(
    "/impound-presentations",
    requirePermission(PRESENTATION_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await presentationController.list(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/presentations",
    requirePermission(IMPOUND_PERMISSIONS.transition),
    requirePermission("release:process"),
    requirePermission(PRESENTATION_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await presentationController.create(request));
    }),
  );
  router.get(
    "/impound-processes/:processId/presentations/:presentationId",
    requirePermission(PRESENTATION_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await presentationController.detail(request));
    }),
  );
  router.get(
    "/impound-processes/:processId/presentations/:presentationId/history",
    requirePermission(PRESENTATION_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await presentationController.history(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/presentations/:presentationId/corrections",
    requirePermission(PRESENTATION_PERMISSIONS.manage),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await presentationController.correct(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/presentations/:presentationId/complete",
    requirePermission(PRESENTATION_PERMISSIONS.manage),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await presentationController.complete(request));
    }),
  );
  router.patch(
    "/impound-processes/:processId/presentations/:presentationId",
    requirePermission(PRESENTATION_PERMISSIONS.manage),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await presentationController.correct(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/presentations/:presentationId/notify",
    requirePermission(PRESENTATION_PERMISSIONS.manage),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await presentationController.notify(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/presentations/:presentationId/void",
    requirePermission(PRESENTATION_PERMISSIONS.void),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await presentationController.void(request));
    }),
  );
  // B-LEG-M12-12b — setores e UOPs do recorte, para o modal de entrada manual e o filtro da lista. Só id, nome
  // e tipo, sob a mesma leitura dos processos (impound:read); antes de "/impound-processes/:processId".
  router.get(
    "/impound-processes/branch-options",
    requirePermission(IMPOUND_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.listBranchOptions(request));
    }),
  );
  router.get(
    "/impound-processes/auction-funnel",
    requirePermission(IMPOUND_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.auctionFunnel(request));
    }),
  );
  // B-LEG-M12-12C — prévia dos itens de cobrança da entrada (leitura). Montada ANTES de
  // "/impound-processes/:processId" (senão o parâmetro a captura); exige também charging:read.
  router.get(
    "/impound-processes/entry-charge-preview",
    requirePermission(IMPOUND_PERMISSIONS.read),
    requirePermission(CHARGING_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.previewEntryCharges(request));
    }),
  );
  // B-FECHA-RECEPCAO-TELA F0 — leituras da abertura sob impound:create (quem só consulta não as recebe): opções só com id e
  // nome, e o item de cobrança sugerido sem valor. Antes de "/impound-processes/:processId".
  router.get(
    "/impound-processes/entry-options",
    requirePermission(IMPOUND_PERMISSIONS.create),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.listEntryOptions(request));
    }),
  );
  router.get(
    "/impound-processes/spot-options",
    requirePermission(IMPOUND_PERMISSIONS.allocate),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.listSpotOptions(request));
    }),
  );
  router.get(
    "/impound-processes/entry-charge-suggestion",
    requirePermission(IMPOUND_PERMISSIONS.create),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.suggestEntryCharge(request));
    }),
  );
  router.post(
    "/impound-processes",
    requirePermission(IMPOUND_PERMISSIONS.create),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.create(request));
    }),
  );
  router.post(
    "/impound-late-entry-grants",
    requirePermission(IMPOUND_PERMISSIONS.grantLateEntry),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.grantLateEntry(request));
    }),
  );
  router.get(
    "/impound-processes/:processId/inspection/photos/:photoId/download",
    requirePermission(IMPOUND_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.downloadInspectionPhoto(request));
    }),
  );
  // Histórico de fotos (vfd-013): stored + invalidated, com motivo/autor/data — leitura ampla.
  router.get(
    "/impound-processes/:processId/inspection/photos/history",
    requirePermission(IMPOUND_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(
        response,
        await controller.listInspectionPhotosHistory(request),
      );
    }),
  );
  // Invalidação de foto (vfd-013): ato probatório de nível total — NUNCA apaga, só invalida (D-MIG-FOTO-INVALIDA-NAO-APAGA).
  router.post(
    "/impound-processes/:processId/inspection/photos/:photoId/invalidate",
    requirePermission(IMPOUND_PERMISSIONS.invalidatePhoto),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.invalidateInspectionPhoto(request));
    }),
  );
  // Trocas de pátio em trajeto. Antes de `/:processId`, que casaria com o nome fixo.
  router.get(
    "/impound-processes/yard-transfers",
    requirePermission(IMPOUND_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.listYardTransfers(request));
    }),
  );
  router.get(
    "/impound-processes/:processId/issuing-letterhead",
    requirePermission(IMPOUND_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.getIssuingLetterhead(request));
    }),
  );
  router.get(
    "/impound-processes/:processId",
    requirePermission(IMPOUND_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.get(request));
    }),
  );
  router.get(
    "/impound-processes/:processId/reception-documents",
    requirePermission(IMPOUND_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.readReceptionDocuments(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/reception-documents/confirm",
    requirePermission(IMPOUND_PERMISSIONS.receive),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.confirmReceptionDocuments(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/reception-pending",
    requirePermission(IMPOUND_PERMISSIONS.receive),
    handleAsyncRoute(async (request, response) => {
      await controller.recordReceptionPending(request);
      response.status(204).end();
    }),
  );
  router.patch(
    "/impound-processes/:processId",
    requirePermission(IMPOUND_PERMISSIONS.update),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.update(request));
    }),
  );
  // B-LEG-M10-03 (03a-B) — OS elegíveis para vincular: mesma guarda do PUT abaixo, projeção curta, search e limit 1..50.
  router.get(
    "/impound-processes/:processId/service-order-link/options",
    requirePermission(IMPOUND_PERMISSIONS.update),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.listServiceOrderLinkOptions(request));
    }),
  );
  router.put(
    "/impound-processes/:processId/service-order-link",
    requirePermission(IMPOUND_PERMISSIONS.update),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.linkServiceOrder(request));
    }),
  );
  // Timeline de eventos (read-only, append-only na origem). Paths de 3 segmentos — sem colisão com :processId.
  router.get(
    "/impound-processes/:processId/events",
    requirePermission(IMPOUND_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.listEvents(request));
    }),
  );
  // Verificação da cadeia de hash (I2) — detecta adulteração.
  router.get(
    "/impound-processes/:processId/verify",
    requirePermission(IMPOUND_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.verify(request));
    }),
  );
  // Transição de estado (FSM §4.2) — permissão dedicada.
  router.post(
    "/impound-processes/:processId/transitions",
    requirePermission(IMPOUND_PERMISSIONS.transition),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.transition(request));
    }),
  );
  // B-LEG-M01-01a - saida para outro destino (ato imutavel ProcessExit). Permissao propria de dirigir a FSM.
  router.post(
    "/impound-processes/:processId/exits",
    requirePermission(IMPOUND_PERMISSIONS.transition),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.exitToOtherDestination(request));
    }),
  );
  router.get(
    "/impound-processes/:processId/yard-transfer-options",
    requirePermission(IMPOUND_PERMISSIONS.transition),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.listYardTransferOptions(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/yard-transfers/:transferId/receive",
    requirePermission(IMPOUND_PERMISSIONS.transition),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.receiveYardTransfer(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/yard-transfers/:transferId/cancel",
    requirePermission("release:approve"),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.cancelYardTransfer(request));
    }),
  );

  router.post(
    "/impound-processes/:processId/hold",
    requirePermission("impound:hold"),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.holdProcess(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/hold/release",
    requirePermission("impound:hold"),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.releaseHold(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/void",
    requirePermission("impound:void"),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.voidProcess(request));
    }),
  );

  router.post(
    "/impound-processes/:processId/reentry",
    requirePermission(IMPOUND_PERMISSIONS.create),
    requirePermission(IMPOUND_PERMISSIONS.transition),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.reenterProcess(request));
    }),
  );

  // B-LEG-M01-01b — saída judicial dedicada. release:process (autoridade da ordem) + impound:transition (dirigir a
  // FSM). Não é o consume padrão de release: rota irmã, com guardas de débito apurado e origem só ACTIVE_CUSTODY.
  router.post(
    "/impound-processes/:processId/judicial-exit",
    requirePermission(IMPOUND_PERMISSIONS.transition),
    requirePermission("release:process"),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.exitByCourtOrder(request));
    }),
  );

  // ── Vistoria de recepção (I3) — impound:inspect ─────────────────────────────────────────────────────────
  // ── B-LEG-M01-04a: restrições legais (leitura ampla; escrita/encerramento sob impound:update) e perfil
  // operacional do processo. Caminhos de 3-4 segmentos — sem colisão com "/impound-processes/:processId".
  router.get(
    "/impound-processes/:processId/legal-restrictions",
    requirePermission(IMPOUND_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.listLegalRestrictions(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/legal-restrictions",
    requirePermission(IMPOUND_PERMISSIONS.update),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.createLegalRestriction(request));
    }),
  );
  router.patch(
    "/impound-processes/:processId/legal-restrictions/:restrictionId",
    requirePermission(IMPOUND_PERMISSIONS.update),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.updateLegalRestriction(request));
    }),
  );
  router.patch(
    "/impound-processes/:processId/operational-profile",
    requirePermission(IMPOUND_PERMISSIONS.update),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.updateOperationalProfile(request));
    }),
  );

  router.get(
    "/impound-processes/:processId/inspection",
    requirePermission(IMPOUND_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.getInspection(request));
    }),
  );
  router.get(
    "/impound-processes/:processId/inspection/suggestion",
    requirePermission(IMPOUND_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await checklistLinkController.entryInspectionSuggestion(request));
    }),
  );
  router.put(
    "/impound-processes/:processId/inspection",
    requireAnyPermission([IMPOUND_PERMISSIONS.inspect, IMPOUND_PERMISSIONS.recordEntryInspection]),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.saveInspection(request));
    }),
  );
  router.get(
    "/impound-processes/:processId/legacy-inspection-confirmation",
    requirePermission(IMPOUND_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.getLegacyInspection(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/legacy-inspection-confirmation",
    requirePermission(IMPOUND_PERMISSIONS.recordEntryInspection),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.confirmLegacyInspection(request));
    }),
  );
  // B-LEG-M06-08 08g — regularizar venda importada (desfazer/encerrar) em DOIS atos: PEDIR grava a identidade de
  // quem pediu no evento da custódia (ator autenticado, nunca o corpo); APROVAR confere por OUTRO tenant_admin.
  // A rota confere o papel antes de resolver o banco e reutiliza a permissão impound:read.
  router.post(
    "/impound-processes/:processId/legacy-sale-regularization/request",
    requireRole("tenant_admin"),
    requirePermission(IMPOUND_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, { data: await legacySaleRegularizationController.request(request) });
    }),
  );
  router.post(
    "/impound-processes/:processId/legacy-sale-regularization/approve",
    requireRole("tenant_admin"),
    requirePermission(IMPOUND_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, { data: await legacySaleRegularizationController.approve(request) });
    }),
  );
  // B-LEG-M02-10b — histórico (leitura) e correção por versão nova da vistoria CONCLUÍDA (gestão: impound:inspect).
  router.get(
    "/impound-processes/:processId/inspection/versions",
    requirePermission(IMPOUND_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.listInspectionVersions(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/inspection/versions",
    requirePermission(IMPOUND_PERMISSIONS.inspect),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.correctInspection(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/inspection/photos",
    requireAnyPermission([IMPOUND_PERMISSIONS.photosScreen, IMPOUND_PERMISSIONS.recordEntryInspection]),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.addInspectionPhoto(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/inspection/complete",
    requirePermission(IMPOUND_PERMISSIONS.inspect),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.completeInspection(request));
    }),
  );

  // ── Ocupação atômica da vaga (I1) — impound:allocate ────────────────────────────────────────────────────
  router.post(
    "/impound-processes/:processId/spot",
    requirePermission(IMPOUND_PERMISSIONS.allocate),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.assignSpot(request));
    }),
  );
  router.delete(
    "/impound-processes/:processId/spot",
    requirePermission(IMPOUND_PERMISSIONS.allocate),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.vacateSpot(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/spot/move",
    requirePermission(IMPOUND_PERMISSIONS.allocate),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.moveSpot(request));
    }),
  );

  // ── PR-09: trilha de notificações legais (I6) ───────────────────────────────────────────────────────────────
  // Leitura da trilha sob impound:read (distribuição ampla, = charging:read cobrindo o ledger). A EMISSÃO/DISPENSA
  // sob impound:notify (ato probatório). SEM POST de criação manual (o marco DEVIDO é do SISTEMA — job). Paths de
  // 3/5 segmentos — sem colisão com :processId, .../events, .../verify, .../inspection, .../spot, .../charges.
  router.get(
    "/impound-processes/:processId/notifications",
    requirePermission(IMPOUND_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await notificationController.list(request));
    }),
  );
  // B-LEG-M05-06 F1 — registra uma OWNER_INITIAL EFETIVAMENTE REALIZADA antes do marco (ato probatório, impound:notify).
  // Montada ANTES da rota parametrizada por :notificationId; o corpo não fornece organização nem kind.
  const performedRoutePermission = requirePermission(IMPOUND_PERMISSIONS.notify);
  router.post(
    "/impound-processes/:processId/notifications/register-performed",
    performedRoutePermission,
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await notificationController.registerPerformed(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/notifications/:notificationId/issue",
    requirePermission(IMPOUND_PERMISSIONS.notify),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await notificationController.issue(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/notifications/:notificationId/waive",
    requirePermission(IMPOUND_PERMISSIONS.notify),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await notificationController.waive(request));
    }),
  );
  router.get(
    "/impound-processes/:processId/notifications/:notificationId/dispatches",
    requirePermission(IMPOUND_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(
        response,
        await notificationController.listDispatches(request),
      );
    }),
  );
  router.post(
    "/impound-processes/:processId/notifications/:notificationId/dispatches",
    requirePermission(IMPOUND_PERMISSIONS.notify),
    handleAsyncRoute(async (request, response) => {
      sendResult(
        response,
        await notificationController.createDispatch(request),
      );
    }),
  );
  router.post(
    "/impound-processes/:processId/notifications/:notificationId/dispatches/:dispatchId/return",
    requirePermission(IMPOUND_PERMISSIONS.notify),
    handleAsyncRoute(async (request, response) => {
      sendResult(
        response,
        await notificationController.returnDispatch(request),
      );
    }),
  );
  router.post(
    "/impound-processes/:processId/notifications/:notificationId/dispatches/:dispatchId/void",
    requirePermission(IMPOUND_PERMISSIONS.notify),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await notificationController.voidDispatch(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/notifications/:notificationId/letter",
    requirePermission(IMPOUND_PERMISSIONS.notify),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await notificationController.letter(request));
    }),
  );

  // ── B-LEG-M01-08: filas de notificação da organização (só leitura, impound:read) ─────────────────────────────
  // "Veículos a Notificar" (marcos ainda não emitidos nem dispensados, com o prazo) e "Notificações" (a trilha inteira
  // paginada no servidor, com contagem por situação). A emissão/dispensa continua nas rotas por processo (impound:notify).
  // A chave de tela própria (impound:read_notifications) é do M11 (B-LEG-M11-03, ainda bloqueado por pergunta aberta):
  // até lá vale impound:read, a mesma do dossiê.
  router.get(
    "/impound-notifications/to-notify",
    requirePermission(IMPOUND_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await notificationController.listToNotify(request));
    }),
  );
  router.get(
    "/impound-notifications",
    requirePermission(IMPOUND_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await notificationController.listTrail(request));
    }),
  );

  // ── B-LEG-M01-08: ofícios recebidos pelo processo ──────────────────────────────────────────────────────────
  // Ler sob impound:read (mesma do dossiê); registrar e anular sob impound:notify. Anular nunca apaga (motivo + trilha).
  router.get(
    "/impound-processes/:processId/received-documents",
    requirePermission(IMPOUND_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await receivedDocumentController.list(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/received-documents",
    requirePermission(IMPOUND_PERMISSIONS.notify),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await receivedDocumentController.create(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/received-documents/:documentId/void",
    requirePermission(IMPOUND_PERMISSIONS.notify),
    handleAsyncRoute(async (request, response) => {
      sendResult(
        response,
        await receivedDocumentController.voidDocument(request),
      );
    }),
  );

  // ── Ω-VID PR-04 (§Parte D): vínculo dossiê↔checklist do guincho ─────────────────────────────────────────────
  // link-checklist-run: impound:update REUSADA (decisão da junta de arquitetura — ação reversível/aditiva,
  // diferente do merge de identidade). checklist-runs: guarda DUPLA impound:read + checklist_runs:read (achado
  // da junta: field_technician tem a 1ª sem a 2ª — reusar só impound:read vazaria dado hoje escondido dele).
  // requirePermission encadeados = AND (o Express só chama o próximo se o anterior chamar next()).
  router.post(
    "/impound-processes/:processId/link-checklist-run",
    requirePermission(IMPOUND_PERMISSIONS.update),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await checklistLinkController.link(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/checklist-runs",
    requirePermission("impound:yard_checklist_create"),
    handleAsyncRoute(async (request, response) => {
      sendResult(
        response,
        await checklistLinkController.createYardChecklistRun(request),
      );
    }),
  );
  router.post(
    "/impound-processes/:processId/yard-exit-checklist",
    requirePermission("impound:yard_exit_checklist_execute"),
    requirePermission(IMPOUND_PERMISSIONS.read),
    requirePermission("checklist_runs:read"),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await checklistLinkController.startYardExitChecklist(request));
    }),
  );
  router.get(
    "/impound-processes/:processId/checklist-runs",
    requirePermission(IMPOUND_PERMISSIONS.read),
    requirePermission("checklist_runs:read"),
    handleAsyncRoute(async (request, response) => {
      sendResult(
        response,
        await checklistLinkController.listChecklistRuns(request),
      );
    }),
  );
  router.get(
    "/impound-processes/:processId/yard-checklist-comparison",
    requirePermission(IMPOUND_PERMISSIONS.read),
    requirePermission("checklist_runs:read"),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await checklistLinkController.yardChecklistComparison(request));
    }),
  );

  // ── Ω-VID PR-09: Histórico de Custódias ─────────────────────────────────────────────────────────────────────
  // Os outros processos de custódia do MESMO veículo (identidade). Gate impound:read (mesma do dossiê — resumo
  // estreito da mesma classe de dado que o ator já lê; identity_id resolvido server-side, nunca sai no DTO).
  router.get(
    "/impound-processes/:processId/custody-history",
    requirePermission(IMPOUND_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(
        response,
        await custodyHistoryController.listCustodyHistory(request),
      );
    }),
  );

  // ── B-LEG-M01-07: atos versionados (termo/recibo) + etiqueta QR assinada ────────────────────────────────
  // Documentos: leitura sob impound:read (mesma do dossiê); criar/versionar é ato de liberação (release:process).
  // QR: emitir (imprimir etiqueta) e resolver (abrir dossiê) sob impound:read; o código é opaco e assinado.
  router.get(
    "/impound-processes/:processId/documents",
    requirePermission(IMPOUND_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await documentController.listDocuments(request));
    }),
  );
  router.post(
    "/impound-processes/:processId/documents",
    requirePermission("release:process"),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await documentController.createDocument(request));
    }),
  );
  router.get(
    "/impound-processes/:processId/documents/:documentId",
    requirePermission(IMPOUND_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await documentController.getDocument(request));
    }),
  );
  router.get(
    "/impound-processes/:processId/documents/:documentId/versions",
    requirePermission(IMPOUND_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(
        response,
        await documentController.listDocumentVersions(request),
      );
    }),
  );
  // B-LEG-M06-06 (06b) — a versão exata presa ao ato, para reimprimir o retrato e não a última correção.
  router.get(
    "/impound-processes/:processId/documents/:documentId/versions/:version",
    requirePermission(IMPOUND_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      const result = await documentController.getDocumentVersion(request);
      if (request.query.imagem_entrada === "timbre" && result.file) {
        response.set(result.headers);
        void sendVerifiedLogoFile(response, result.file, LOGO_MAX_BYTES);
        return;
      }
      sendResult(response, result);
    }),
  );
  router.post(
    "/impound-processes/:processId/documents/:documentId/versions",
    requirePermission("release:process"),
    handleAsyncRoute(async (request, response) => {
      sendResult(
        response,
        await documentController.createDocumentVersion(request),
      );
    }),
  );
  router.get(
    "/impound-processes/:processId/qr-label",
    requirePermission(IMPOUND_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await documentController.issueQrCode(request));
    }),
  );
  router.get(
    "/impound-qr/:code",
    requirePermission(IMPOUND_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await documentController.resolveQrCode(request));
    }),
  );

  // TS-1: os termos de saída exigem release:process. O termo de vistoria de entrada mantém sua autorização própria.
  router.post(
    "/impound-processes/:processId/documents/:documentType/issue-and-print",
    (request, response, next) => {
      const documentType = request.params.documentType;
      if (documentType !== "ENTRY_INSPECTION_TERM" && documentType !== "EXIT_INSPECTION_TERM") {
        void requirePermission("release:process")(request, response, next);
        return;
      }
      void requirePermission("screen:patios:termos:imprimir")(request, response, () => {
        if (documentType === "ENTRY_INSPECTION_TERM") {
          void requirePermission("impound:inspect")(request, response, next);
          return;
        }
        void requirePermission("release:process")(request, response, next);
      });
    },
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await documentController.issueAndPrintDocument(request));
    }),
  );

  return router;
}

function sendResult(response: Response, result: ControllerResult): void {
  if (result.headers) response.set(result.headers);
  if (result.file) {
    response.status(result.status ?? 200);
    void sendVerifiedFile(response, result.file);
    return;
  }
  response
    .status(result.status ?? 200)
    .json(result.body ?? { data: result.data });
}
