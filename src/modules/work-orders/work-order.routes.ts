import type { Readable } from "node:stream";

import { Router, type Response } from "express";
import { env } from "../../config/env.js";
import { AUTHORITY_PHOTO_UUID } from "../authority/authority-mobile-removal-photo.js";
import { sendAuthorityRemovalPhotos } from "../authority/authority-removal-photo-read.js";

import { createPersistentRbacContextMiddleware } from "../core-saas/middleware/persistent-rbac-context.middleware.js";
import { requireAnyPermission, requirePermission } from "../core-saas/middleware/rbac.middleware.js";
import { tenantContextMiddleware } from "../core-saas/middleware/tenant-context.middleware.js";
import { handleAsyncRoute } from "../core-saas/routes/http.js";
import { CoreSaasError } from "../core-saas/types/core-saas.types.js";
import { sendVerifiedFile } from "../evidence/serve-verified-file.js";
import { ApprovalController, type ApprovalServiceResolver } from "./approval.controller.js";
import { WorkOrderController, type WorkOrderServiceResolver } from "./work-order.controller.js";
import { canReadAssignedFieldOrder, createFieldVehicleQrHandler } from "./work-order-field-qr.js";
import { createDefaultWorkOrderService } from "./work-order.service.js";
import type { UserNameResolver } from "../core-saas/users/user-name-resolver.js";
import { WorkOrderAttachmentController } from "./work-order-attachment.controller.js";
import { createDefaultWorkOrderAttachmentService } from "./work-order-attachment.service.js";
import { WorkOrderEvidenceController } from "./work-order-evidence.controller.js";
import { createDefaultWorkOrderEvidenceService } from "./work-order-evidence.service.js";
import { WorkOrderError } from "./work-order.types.js";

type ControllerResult = {
  readonly status?: number;
  readonly body?: unknown;
  readonly data?: unknown;
  readonly file?: {
    readonly body: Buffer | Readable;
    readonly fileName: string;
    readonly mimeType: string;
    readonly sizeBytes?: number;
  };
};

export const WORK_ORDER_PERMISSIONS = {
  read: "work_orders:read",
  create: "work_orders:create",
  update: "work_orders:update",
  assign: "work_orders:assign",
  status: "work_orders:status",
  cancel: "work_orders:cancel",
  delete: "work_orders:delete",
  comment: "work_orders:comment",
  mileageCorrect: "work_orders:mileage_correct",
  // B-O6R-07a (Ω6R-SEC-002, P0) — DECIDIR aprovação operacional tem chave PRÓPRIA. Antes deste bloco
  // approve/reject exigiam `work_orders:update`, a MESMA guarda do PATCH /work-orders/:id — e technician e
  // field_technician têm `:update` (catalog.ts). Resultado medido pela auditoria Ω6R: o técnico de campo
  // decidia aprovação tenant-wide. Mesmo idioma do `mileageCorrect` logo acima: quando `:update` é largo
  // demais para o ato, a casa cria a chave dedicada. LEITURA NÃO DECIDE — GET /approvals/pending e
  // GET /approvals/:id seguem em `work_orders:read`, de propósito (ver a fila não é decidir nela).
  approve: "work_orders:approve",
  // CHECKLIST P1 PR-04c-A (§10.3) — o ajuste do conjunto de vistorias reusa a permissão de ENVIAR ao técnico,
  // sem inventar chave nova: o conjunto de atores que despacham (manager, field_dispatcher, tenant_admin por
  // herança e os dois admins) é exatamente quem a decisão do dono descreve para "o operador define no envio".
  // NÃO é `work_orders:update`, que o técnico de campo tem — quem está em campo não redefine a própria prova.
  // TENSÃO REGISTRADA (§A2), submetida à junta: `RBAC_MATRIX.md` dá escrita de MODELO de checklist só ao
  // tenant_admin. A leitura aqui é que aquela linha governa o CADASTRO do modelo, não a composição operacional
  // de uma ordem — inferência de desenho, não fato, e por isso está escrita e não escondida.
  checklistAdjust: "field_dispatch:create",
} as const;

export function createWorkOrderRouter(
  resolveService: WorkOrderServiceResolver = createDefaultWorkOrderService,
  // Ω3F-5b — resolver de NOME (composto no app.ts): a aba Arquivos mostra "Enviado por" com o nome do
  // usuário, nunca o UUID (§11.2). Ausente → uploadedByName null (rótulo neutro no front).
  resolveUserName?: UserNameResolver,
  resolveApprovalService?: ApprovalServiceResolver,
  readConsumption?: ConstructorParameters<typeof WorkOrderController>[1],
): Router {
  const router = Router();
  const controller = new WorkOrderController(resolveService, readConsumption);
  const approvalController = new ApprovalController(resolveApprovalService, resolveUserName);
  const attachmentController = new WorkOrderAttachmentController(createDefaultWorkOrderAttachmentService, resolveUserName);
  // B-EVIDENCIA-INDICE (§5.1) — a evidência do app de campo, lida por OS. Mesmo resolver de NOMES do anexo.
  const evidenceController = new WorkOrderEvidenceController(createDefaultWorkOrderEvidenceService, resolveUserName);

  router.use(tenantContextMiddleware);
  router.use(createPersistentRbacContextMiddleware());

  router.get(
    "/approvals/pending",
    requirePermission(WORK_ORDER_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await approvalController.listPending(request));
    }),
  );

  router.get(
    "/approvals/:approvalId",
    requirePermission(WORK_ORDER_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await approvalController.get(request));
    }),
  );

  // B-O6R-07a (Ω6R-SEC-002) — decidir exige `work_orders:approve`, NÃO `work_orders:update`.
  router.post(
    "/approvals/:approvalId/approve",
    requirePermission(WORK_ORDER_PERMISSIONS.approve),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await approvalController.approve(request));
    }),
  );

  router.post(
    "/approvals/:approvalId/reject",
    requirePermission(WORK_ORDER_PERMISSIONS.approve),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await approvalController.reject(request));
    }),
  );

  router.get(
    "/work-orders",
    requirePermission(WORK_ORDER_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.list(request));
    }),
  );

  router.post(
    "/work-orders",
    requirePermission(WORK_ORDER_PERMISSIONS.create),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.create(request));
    }),
  );

  router.post(
    "/work-orders/field-vehicle/resolve-qr",
    createFieldVehicleQrHandler(resolveService, WORK_ORDER_PERMISSIONS.read),
  );

  const readFieldPhotos = handleAsyncRoute(async (request, response) => {
    response.setHeader("Cache-Control", "private, no-store");
    if (!request.actor) {
      throw new CoreSaasError(401, "UNAUTHORIZED", "authentication_required", "Authentication required.");
    }

    const actor = request.tenantContext;
    const { workOrderId, photoRef } = request.params;
    if (!canReadAssignedFieldOrder(actor, WORK_ORDER_PERMISSIONS.read)
      || typeof workOrderId !== "string" || !AUTHORITY_PHOTO_UUID.test(workOrderId)
      || (photoRef !== undefined && (typeof photoRef !== "string" || !AUTHORITY_PHOTO_UUID.test(photoRef)))) {
      await sendAuthorityRemovalPhotos(response, request.actor.tenantId, undefined);
      return;
    }

    if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
      response.status(503).json({ error: { code: "SERVICE_UNAVAILABLE" } });
      return;
    }

    const normalizedPhotoRef = photoRef?.toLowerCase();
    try {
      const service = await resolveService();
      const photos = await service.readAssignedAuthorityRemovalPhotos(actor, workOrderId.toLowerCase(), normalizedPhotoRef);
      await sendAuthorityRemovalPhotos(response, actor.tenantId, photos, normalizedPhotoRef);
    } catch (error) {
      if (error instanceof WorkOrderError && error.code === "WORK_ORDER_NOT_FOUND") {
        await sendAuthorityRemovalPhotos(response, actor.tenantId, undefined);
        return;
      }
      throw error;
    }
  });
  router.get("/work-orders/:workOrderId/authority-removal-photos", readFieldPhotos);
  router.get("/work-orders/:workOrderId/authority-removal-photos/:photoRef", readFieldPhotos);

  // B-REQUISITOS-DE-CRIACAO — quem cria a OS e quem aprova o orçamento (que também a cria) escolhem o pátio.
  router.get(
    "/work-orders/options/yards",
    requireAnyPermission([WORK_ORDER_PERMISSIONS.create, "service_quotes:approve", "service_quotes:create", "service_quotes:update"]),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.listYardOptions(request));
    }),
  );

  router.get(
    "/work-orders/:workOrderId",
    requirePermission(WORK_ORDER_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.get(request));
    }),
  );

  router.get(
    "/work-orders/:workOrderId/fleet-cost",
    requirePermission(WORK_ORDER_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      response.set("Cache-Control", "no-store");
      sendResult(response, await controller.fleetCost(request));
    }),
  );

  router.patch(
    "/work-orders/:workOrderId",
    requirePermission(WORK_ORDER_PERMISSIONS.update),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.update(request));
    }),
  );

  // B-REQUISITOS-DE-CRIACAO (F3) — completar ou trocar o pátio responsável; o alcance é conferido no serviço, sob trava.
  router.patch(
    "/work-orders/:workOrderId/yard",
    requirePermission(WORK_ORDER_PERMISSIONS.update),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.changeYard(request));
    }),
  );

  router.patch(
    "/work-orders/:workOrderId/status",
    requirePermission(WORK_ORDER_PERMISSIONS.status),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.changeStatus(request));
    }),
  );

  // Ω3F-7a (correção J-Ω3F-7A) — a BASE corrige a quilometragem (km) da OS. O app preenche pela fila
  // offline (POST /mobile/sync/work-order-actions, ação work_order.mileage, perm work_orders:status). A
  // correção do escritório exige a permissão DEDICADA `work_orders:mileage_correct` — NÃO `work_orders:update`
  // (que field_technician/technician/operator TÊM: gatear por :update deixaria o técnico de campo forjar
  // source='base', anulando a proveniência app×base que é a razão da feature). mileage_correct é dado só à
  // base/escritório (manager, operator=despacho web, tenant_admin, super/platform admin); campo NÃO corrige.
  router.patch(
    "/work-orders/:workOrderId/mileage",
    requirePermission(WORK_ORDER_PERMISSIONS.mileageCorrect),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.setMileage(request));
    }),
  );

  // CHECKLIST P1 PR-04c-A (§10.1) — ajusta o CONJUNTO de vistorias da ordem antes do envio ao técnico.
  // Rota PRÓPRIA, e não um campo no corpo do POST de despacho: embutir ali acoplaria o ajuste ao sucesso do
  // despacho, faria o create rodar duas transações de domínio na sequência já delicada freeze→provisão→create
  // e tornaria o ajuste não-auditável isoladamente. O fluxo é: ler a ordem → ajustar as vistorias → despachar,
  // que congela o estado daquele instante.
  router.patch(
    "/work-orders/:workOrderId/checklists",
    requirePermission(WORK_ORDER_PERMISSIONS.checklistAdjust),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.adjustChecklists(request));
    }),
  );

  // Ω3F-6a (D-Ω3F-6-CANCEL) — cancelar com decisão financeira. Primeira rota a CONSUMIR
  // work_orders:cancel: cancelar decide o destino do dinheiro e por isso NÃO é `work_orders:status`
  // (que operator/técnico têm). Papéis com :cancel hoje: super_admin, platform_admin, tenant_admin, manager.
  // ATENÇÃO (J-Ω3F-6A): este NÃO é o único caminho de cancelamento — o PATCH /status legado (usado também
  // pela fila offline do mobile) ainda cancela, agora exigindo :cancel (o service barra 403 sem ela), porém
  // SEM gravar decisão financeira → `financial_cancellation_decision` fica NULL. Dívida em
  // P-Ω3F6-STATUS-BYPASS: fechar/redirecionar o cancelamento legado antes de Ω4/comissões. Não afirme que
  // este gate é a única porta enquanto isso não for feito.
  router.post(
    "/work-orders/:workOrderId/cancel",
    requirePermission(WORK_ORDER_PERMISSIONS.cancel),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.cancel(request));
    }),
  );

  // Ω3F-6a (D-Ω3F-6-DUPLICATE) — duplicar: o resultado é uma OS NOVA, então a permissão é a de criar.
  router.post(
    "/work-orders/:workOrderId/duplicate",
    requirePermission(WORK_ORDER_PERMISSIONS.create),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.duplicate(request));
    }),
  );

  router.post(
    "/work-orders/:workOrderId/assign",
    requirePermission(WORK_ORDER_PERMISSIONS.assign),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.assign(request));
    }),
  );

  router.get(
    "/work-orders/:workOrderId/timeline",
    requirePermission(WORK_ORDER_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.timeline(request));
    }),
  );

  // Ω3F-5 (D-Ω3F-5-COMMENT) — os comentários da OS saíram deste router: viraram AGREGADO PRÓPRIO
  // (`/work-orders/:id/comments`), servido por createWorkOrderCommentRouter (montado em src/app.ts).

  // Ω3-d — Anexos de OS (reuso do storage de checklist + AV-scan). Upload = create OU update (fiel a
  // Danos, inclui field_dispatcher). Download stream server-side (sem presigned). Delete lógico.
  router.get(
    "/work-orders/:workOrderId/attachments",
    requirePermission(WORK_ORDER_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await attachmentController.listAttachments(request));
    }),
  );
  router.post(
    "/work-orders/:workOrderId/attachments",
    requireAnyPermission([WORK_ORDER_PERMISSIONS.create, WORK_ORDER_PERMISSIONS.update]),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await attachmentController.createAttachment(request));
    }),
  );
  router.get(
    "/work-orders/:workOrderId/attachments/:attachmentId/download",
    requirePermission(WORK_ORDER_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await attachmentController.downloadAttachment(request));
    }),
  );
  router.delete(
    "/work-orders/:workOrderId/attachments/:attachmentId",
    requirePermission(WORK_ORDER_PERMISSIONS.update),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await attachmentController.deleteAttachment(request));
    }),
  );

  // B-EVIDENCIA-INDICE (§5.1) — a leitura da evidência do app por OS, ao lado das de anexo.
  // PERMISSÃO: nenhuma nova. `work_orders:read` já governa a lista e o download de anexo de OS (F10 do plano);
  // o catálogo de permissões não muda e o `RBAC_MATRIX.md` ganha só a linha "reusa as existentes".
  // ESCOPO POR OBJETO: a porta é `getForRead` (a mesma das 18 leituras do B-WO-LEITURA), dentro do serviço —
  // o técnico de campo só lê a evidência da OS dele, e a OS alheia ou de outra organização responde o MESMO
  // 404 `work_order_not_found` da inexistente (D-WO-LEITURA-404-ESCRITA-403; nunca 403, nunca corpo diferente).
  router.get(
    "/work-orders/:workOrderId/evidences",
    requirePermission(WORK_ORDER_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await evidenceController.listEvidences(request));
    }),
  );
  // §5.2 — o binário sai por stream no servidor (`sendVerifiedFile`, no `sendResult` abaixo), SEM URL assinada:
  // o tipo é re-derivado dos bytes no ato do download e todo arquivo sai como `attachment`.
  router.get(
    "/work-orders/:workOrderId/evidences/:evidenceId/download",
    requirePermission(WORK_ORDER_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await evidenceController.downloadEvidence(request));
    }),
  );

  // Ω1b-2 — geocodificação sob demanda (gated OFF por env; backend é a autoridade de permissão).
  router.post(
    "/work-orders/:workOrderId/geocode",
    requirePermission(WORK_ORDER_PERMISSIONS.update),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.geocode(request));
    }),
  );

  // Ω3F-8b (J-MAPAS-5) — geocode do DESTINO (espelho da origem; mesma permissão :update, gated OFF por env).
  router.post(
    "/work-orders/:workOrderId/geocode-destination",
    requirePermission(WORK_ORDER_PERMISSIONS.update),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.geocodeDestination(request));
    }),
  );

  // Ω3F-8b (J-MAPAS-5) — read MINIMIZADO dos pontos de partida do mapa da OS (só work_orders:read; LGPD:
  // devolve só o técnico ATRIBUÍDO, nunca a frota — ao contrário do /field-locations/latest).
  router.get(
    "/work-orders/:workOrderId/map-start-points",
    requirePermission(WORK_ORDER_PERMISSIONS.read),
    handleAsyncRoute(async (request, response) => {
      sendResult(response, await controller.mapStartPoints(request));
    }),
  );

  return router;
}

function sendResult(response: Response, result: ControllerResult): void {
  // Ω3-d — stream de arquivo (download de anexo): sem presigned, servidor entrega o binário.
  // B-O6R-07b (Ω6R-SEC-004) — EGRESSO ENDURECIDO. Antes: `Content-Type` do que a LINHA dizia (isto é,
  // o que o cliente declarou no upload) + `Content-Disposition: inline`. Agora o tipo é re-derivado dos
  // BYTES no ato do download, e todo arquivo sai como `attachment` — ver serve-verified-file.ts.
  if (result.file) {
    response.status(result.status ?? 200);
    void sendVerifiedFile(response, result.file);
    return;
  }
  if (result.status === 204) {
    response.status(204).send();
    return;
  }
  response.status(result.status ?? 200).json(result.body ?? { data: result.data });
}
