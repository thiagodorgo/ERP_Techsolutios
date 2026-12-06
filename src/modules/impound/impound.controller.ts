import type { Request } from "express";

import {
  isMultipartAttachmentRequest,
  parseMultipartAttachmentRequest,
} from "../attachments/attachment.storage.js";
import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import {
  toCustodyEventListDto,
  toEntryBranchOptionsDto,
  toEntryChargePreviewDto,
  toImpoundProcessDto,
  toImpoundProcessListDto,
  toVerifyDto,
} from "./impound.dto.js";
import {
  toInspectionPhotoDto,
  toInspectionPhotoHistoryDto,
  toInspectionViewDto,
  toIntakeInspectionDto,
} from "./impound.intake.dto.js";
import { toInspectionReviewDto } from "./impound.inspection-review.dto.js";
import type { ImpoundService } from "./impound.service.js";
import { ImpoundError } from "./impound.types.js";

export type ImpoundServiceResolver = () => Promise<ImpoundService>;

export class ImpoundController {
  constructor(private readonly resolveService: ImpoundServiceResolver) {}

  async list(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.list(actor, request.query as Record<string, unknown>);
    return { body: toImpoundProcessListDto(result) };
  }

  // B-LEG-M02-09 — fila de conferência de vistorias e fotos (leitura; impound:read + recorte do ator).
  async listInspectionReview(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.listInspectionReview(actor, request.query as Record<string, unknown>);
    return { body: toInspectionReviewDto(result) };
  }

  async create(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const process = await service.create(actor, request.body ?? {});
    // Auditoria best-effort SEM PII/valores (nada de placa/origem/BO em metadata — §2.8): só id/status.
    await recordRequestAuditBestEffort(request, {
      action: "impound.created",
      resourceType: "impound_process",
      resourceId: process.id,
      outcome: "success",
      severity: "info",
      metadata: { status: process.status },
    });
    // B-LEG-M12-12 — a entrada manual AVISA no momento quando não há tarifa vigente para a filial e a
    // categoria do veículo (paridade com cobranca-pagamento-005); o motor de diárias segue falhando fechado.
    const { createDefaultChargeService } = await import("../charging/charge.service.js");
    const entryTariffWarning = await (await createDefaultChargeService()).getEntryTariffWarning(actor.tenantId, process.id);
    return { status: 201, data: { ...toImpoundProcessDto(process), warnings: entryTariffWarning ? [entryTariffWarning] : [] } };
  }

  // B-LEG-M12-12C — prévia dos itens de cobrança da entrada (impound:read + charging:read; leitura, nada lançado).
  async previewEntryCharges(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const preview = await service.previewEntryCharges(actor, request.query as Record<string, unknown>);
    return { data: toEntryChargePreviewDto(preview) };
  }

  // B-LEG-M12-12b — setores e UOPs do recorte (modal de entrada e filtro da lista).
  async listBranchOptions(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const options = await service.listBranchOptions(actor, request.query as Record<string, unknown>);
    return { data: toEntryBranchOptionsDto(options) };
  }

  async get(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const process = await service.get(actor, readRouteParam(request.params.processId));
    return { data: toImpoundProcessDto(process) };
  }

  async update(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const process = await service.update(actor, readRouteParam(request.params.processId), request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "impound.updated",
      resourceType: "impound_process",
      resourceId: process.id,
      outcome: "success",
      severity: "info",
      metadata: { status: process.status },
    });
    return { data: toImpoundProcessDto(process) };
  }

  async grantLateEntry(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const grant = await service.grantLateEntry(actor, request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "impound.late_entry_granted",
      resourceType: "impound_late_entry_grant",
      resourceId: grant.id,
      outcome: "success",
      severity: "warning",
      metadata: { scope: grant.scope, validOn: grant.validOn },
    });
    return { status: 201, data: { id: grant.id, requesterUserId: grant.requesterUserId, scope: grant.scope, validOn: grant.validOn } };
  }

  async listEvents(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const events = await service.listEvents(actor, readRouteParam(request.params.processId));
    return { body: toCustodyEventListDto(events) };
  }

  async verify(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.verify(actor, readRouteParam(request.params.processId));
    return { body: toVerifyDto(result) };
  }

  async transition(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const body = (request.body ?? {}) as Record<string, unknown>;
    let entryTariffWarning: { readonly code: "NO_CURRENT_TARIFF"; readonly message: string } | undefined;
    if (typeof body.to === "string" && body.to.trim().toUpperCase() === "ACTIVE_CUSTODY") {
      const { createDefaultChargeService } = await import("../charging/charge.service.js");
      entryTariffWarning = await (await createDefaultChargeService()).getEntryTariffWarning(
        actor.tenantId,
        readRouteParam(request.params.processId),
      );
    }
    const process = await service.transition(actor, readRouteParam(request.params.processId), body);
    // Metadata: só o estado de destino (from é derivável; sem reason/PII no log de auditoria).
    await recordRequestAuditBestEffort(request, {
      action: "impound.transitioned",
      resourceType: "impound_process",
      resourceId: process.id,
      outcome: "success",
      severity: "info",
      metadata: { status: process.status },
    });
    if (process.status === "ACTIVE_CUSTODY") {
      return { data: { ...toImpoundProcessDto(process), warnings: entryTariffWarning ? [entryTariffWarning] : [] } };
    }
    return { data: toImpoundProcessDto(process) };
  }

  // ── PR-06: vistoria de recepção (I3) ──────────────────────────────────────────────────────────────────────
  async getInspection(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const view = await service.getInspection(actor, readRouteParam(request.params.processId));
    return { body: toInspectionViewDto(view) };
  }

  async saveInspection(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const inspection = await service.saveInspection(actor, readRouteParam(request.params.processId), request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "impound.inspection.saved",
      resourceType: "impound_intake_inspection",
      resourceId: inspection.id,
      outcome: "success",
      severity: "info",
      metadata: { signatureStatus: inspection.signatureStatus },
    });
    return { data: toIntakeInspectionDto(inspection) };
  }

  async addInspectionPhoto(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    if (!isMultipartAttachmentRequest(request)) {
      throw new ImpoundError(400, "IMPOUND_INVALID", "multipart_required", "Inspection photo upload requires multipart/form-data.");
    }
    const processId = readRouteParam(request.params.processId);
    const photo = await service.addInspectionPhoto(actor, processId, await parseMultipartAttachmentRequest(request));
    // §2.8: só id/etapa/posição no metadata de auditoria (nunca fileUrl/storage_key/PII).
    await recordRequestAuditBestEffort(request, {
      action: "impound.inspection.photo_added",
      resourceType: "impound_intake_inspection_photo",
      resourceId: photo.id,
      outcome: "success",
      severity: "info",
      metadata: { stage: photo.stage, position: photo.position },
    });
    return { status: 201, data: toInspectionPhotoDto(photo, processId) };
  }

  async downloadInspectionPhoto(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const file = await service.getInspectionPhotoDownload(
      actor,
      readRouteParam(request.params.processId),
      readRouteParam(request.params.photoId),
    );
    return { file };
  }

  async invalidateInspectionPhoto(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const processId = readRouteParam(request.params.processId);
    const photo = await service.invalidateInspectionPhoto(
      actor,
      processId,
      readRouteParam(request.params.photoId),
      request.body ?? {},
    );
    // §2.8: só id/etapa/posição no metadata de auditoria (motivo fica SÓ na cadeia probatória).
    await recordRequestAuditBestEffort(request, {
      action: "impound.inspection.photo_invalidated",
      resourceType: "impound_intake_inspection_photo",
      resourceId: photo.id,
      outcome: "success",
      severity: "info",
      metadata: { stage: photo.stage, position: photo.position },
    });
    return { data: toInspectionPhotoHistoryDto(photo, processId) };
  }

  async listInspectionPhotosHistory(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const processId = readRouteParam(request.params.processId);
    const photos = await service.listInspectionPhotosHistory(actor, processId);
    return { body: photos.map((photo) => toInspectionPhotoHistoryDto(photo, processId)) };
  }

  async completeInspection(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const inspection = await service.completeInspection(actor, readRouteParam(request.params.processId));
    await recordRequestAuditBestEffort(request, {
      action: "impound.inspection.completed",
      resourceType: "impound_intake_inspection",
      resourceId: inspection.id,
      outcome: "success",
      severity: "info",
    });
    return { data: toIntakeInspectionDto(inspection) };
  }

  // ── PR-06: ocupação atômica (I1) ──────────────────────────────────────────────────────────────────────────
  async assignSpot(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const process = await service.assignSpot(actor, readRouteParam(request.params.processId), request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "impound.spot_assigned",
      resourceType: "impound_process",
      resourceId: process.id,
      outcome: "success",
      severity: "info",
      metadata: { status: process.status },
    });
    return { data: toImpoundProcessDto(process) };
  }

  async vacateSpot(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const body = { ...(request.body ?? {}), ...(request.query ?? {}) } as Record<string, unknown>;
    const process = await service.vacateSpot(actor, readRouteParam(request.params.processId), body);
    await recordRequestAuditBestEffort(request, {
      action: "impound.spot_vacated",
      resourceType: "impound_process",
      resourceId: process.id,
      outcome: "success",
      severity: "info",
      metadata: { status: process.status },
    });
    return { data: toImpoundProcessDto(process) };
  }

  async moveSpot(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const process = await service.moveSpot(actor, readRouteParam(request.params.processId), request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "impound.spot_moved",
      resourceType: "impound_process",
      resourceId: process.id,
      outcome: "success",
      severity: "info",
      metadata: { status: process.status },
    });
    return { data: toImpoundProcessDto(process) };
  }

  private async resolveServiceWithActor(request: Request) {
    return [await this.resolveService(), requireTenantContext(request)] as const;
  }
}
