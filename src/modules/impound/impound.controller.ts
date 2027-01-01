import { canReadNonDebtMoney } from "../core-saas/permissions/money-visibility.js";
import type { EntryTariffWarning } from "../charging/charge.types.js";
import type { Request } from "express";
import { resolveUserNames, type UserNameResolver } from "../core-saas/users/user-name-resolver.js";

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
  toImpoundProcessDetailDto,
  toImpoundProcessDto,
  toImpoundProcessListDto,
  toIssuingLetterheadDto,
  toImpoundExitAggregatesDto,
  toLegalRestrictionDto,
  toLegalRestrictionListDto,
  toOperationalProfileDto,
  toProcessExitDto,
  toYardTransferDto,
  toYardTransferOptionDto,
  toYardTransferViewDto,
  toVerifyDto,
} from "./impound.dto.js";
import {
  toInspectionPhotoDto,
  toInspectionPhotoHistoryDto,
  toInspectionViewDto,
  toIntakeInspectionDto,
} from "./impound.intake.dto.js";
import { entryDraftRevision } from "./impound.intake.js";
import { toEntryChargeSuggestionDto, toEntryOptionsDto } from "./impound.entry-options.js";
import type { IntakeInspectionVersion } from "./impound.intake.types.js";
import { toInspectionReviewDto } from "./impound.inspection-review.dto.js";
import type { YardTransfer } from "./impound-yard-transfer.js";
import type { ImpoundService } from "./impound.service.js";
import { createDefaultLegacyInspectionService, type LegacyInspectionConfirmation } from "./impound.legacy-inspection.service.js";
import { ImpoundError } from "./impound.types.js";
import type { ReceptionDocumentsView } from "./reception-documents.rules.js";

export type ImpoundServiceResolver = () => Promise<ImpoundService>;

export class ImpoundController {
  constructor(
    private readonly resolveService: ImpoundServiceResolver,
    private readonly resolveUserName?: UserNameResolver,
  ) {}

  async confirmLegacyInspection(request: Request) {
    const actor = requireTenantContext(request);
    const service = await createDefaultLegacyInspectionService();
    const confirmation = await service.confirm(actor, readRouteParam(request.params.processId), request.body?.opened_photo_ids);
    return this.legacyInspectionReceipt(actor.tenantId, confirmation);
  }

  async getLegacyInspection(request: Request) {
    const actor = requireTenantContext(request);
    const service = await createDefaultLegacyInspectionService();
    const confirmation = await service.current(actor, readRouteParam(request.params.processId));
    return confirmation ? this.legacyInspectionReceipt(actor.tenantId, confirmation) : { data: null };
  }

  private async legacyInspectionReceipt(tenantId: string, confirmation: LegacyInspectionConfirmation) {
    const names = await resolveUserNames(this.resolveUserName, tenantId, [confirmation.userId]);
    return { data: {
      id: confirmation.id,
      yard_id: confirmation.yardId,
      confirmed_by: confirmation.userId,
      confirmed_by_name: names.get(confirmation.userId) ?? null,
      confirmed_at: confirmation.confirmedAt.toISOString(),
      available_photo_count: confirmation.availablePhotoCount,
      opened_photo_count: confirmation.openedPhotoCount,
    } };
  }

  async list(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.list(actor, request.query as Record<string, unknown>);
    const userIds = result.items.flatMap((item) => [item.delivery?.deliveredBy, item.receptionPending?.actorId]);
    // B-LEG-M01-01b (A-10/A-11) — o número da ordem na fila O/R só desce para quem tem a chave de operação
    // judicial; a chave de tela NÃO basta (o middleware da rota já barrou o GET sem ela; aqui é o DTO).
    return {
      body: toImpoundProcessListDto(result, {
        canReadJudicial: actor.permissions.includes("impound:read_judicial_removals"),
        chargingRead: actor.permissions.includes("charging:read"),
        personalDataRead: actor.permissions.includes("parties:read_personal"),
        userNames: await resolveUserNames(this.resolveUserName, actor.tenantId, userIds),
      }),
    };
  }

  async exitAggregates(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.exitAggregates(actor, request.query as Record<string, unknown>);
    return { body: toImpoundExitAggregatesDto(result) };
  }

  async auctionFunnel(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.auctionFunnel(actor);
    return { body: result };
  }

  // B-LEG-M02-09 — fila de conferência de vistorias e fotos (leitura; impound:read + recorte do ator).
  async listInspectionReview(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.listInspectionReview(actor, request.query as Record<string, unknown>);
    return { body: toInspectionReviewDto(result) };
  }

  async create(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    let opened: Awaited<ReturnType<ImpoundService["openOrReplay"]>>;
    try {
      opened = await service.openOrReplay(actor, request.body ?? {});
    } catch (error) {
      // B-GRV-PROCESSO-ENTRADA-REENVIO — os dois 409 da abertura levam o próximo passo (id e situação) no corpo.
      if (error instanceof ImpoundError && error.details !== undefined) {
        return {
          status: error.statusCode,
          body: { error: { code: error.code, reason: error.reason, message: error.message, details: error.details } },
        };
      }
      throw error;
    }
    const { process, replayed } = opened;
    if (request.body?.entry_mode === "simple_preentry") {
      await recordRequestAuditBestEffort(request, {
        action: "impound.preentry.created",
        tenantId: actor.tenantId,
        actorId: actor.userId,
        resourceType: "impound_process",
        resourceId: process.id,
        outcome: "success",
        severity: "info",
        metadata: { processId: process.id, yardId: process.yardId, source: "RECEPTION_WEB" },
      });
      const { custodyHashHead: _hash, custodySeqHead: _seq, financialInstitutionId: _institution,
        financialInstitutionName: _institutionName, supplierId: _supplier, towDriverId: _towDriver,
        authorityCredentialId: _credential, entryRecordOnly: _billingFlag, billingEnteredAt: _billingDate, ...data } = toImpoundProcessDto(process);
      return { status: 201, body: { data: { ...data, preentrySource: "RECEPTION_WEB" }, replayed: false, warnings: [] } };
    }
    // Repetição do mesmo envio: nada foi gravado, então não há ato novo para auditar.
    if (!replayed) {
      // Auditoria best-effort SEM PII/valores (nada de placa/origem/BO em metadata — §2.8): só id/status.
      await recordRequestAuditBestEffort(request, {
        action: "impound.created",
        resourceType: "impound_process",
        resourceId: process.id,
        outcome: "success",
        severity: "info",
        metadata: { status: process.status },
      });
    }
    // B-LEG-M12-12 — a entrada manual AVISA no momento quando não há tarifa vigente para a filial e a
    // categoria do veículo (paridade com cobranca-pagamento-005); o motor de diárias segue falhando fechado.
    const { createDefaultChargeService } = await import("../charging/charge.service.js");
    const entryTariffWarning = await (await createDefaultChargeService()).getEntryTariffWarning(actor.tenantId, process.id);
    const data = { ...toImpoundProcessDto(process), warnings: entryTariffWarning ? [entryTariffWarning] : [] };
    return replayed ? { status: 200, body: { data, replayed: true } } : { status: 201, data };
  }

  // B-LEG-M12-12C — prévia dos itens de cobrança da entrada (impound:read + charging:read; leitura, nada lançado).
  async previewEntryCharges(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const preview = await service.previewEntryCharges(actor, request.query as Record<string, unknown>);
    return { data: toEntryChargePreviewDto(preview) };
  }

  // B-FECHA-RECEPCAO-TELA F0 — opções da abertura e item sugerido sem quantia (impound:create; leitura).
  async listEntryOptions(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    return { data: toEntryOptionsDto(await service.listEntryOptions(actor)) };
  }

  async listSpotOptions(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    return { data: await service.listSpotOptions(actor, request.query as Record<string, unknown>) };
  }

  async suggestEntryCharge(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    return { data: toEntryChargeSuggestionDto(await service.suggestEntryCharge(actor, request.query as Record<string, unknown>)) };
  }

  // B-LEG-M12-12b — setores e UOPs do recorte (modal de entrada e filtro da lista).
  async listBranchOptions(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const options = await service.listBranchOptions(actor, request.query as Record<string, unknown>);
    return { data: toEntryBranchOptionsDto(options) };
  }

  // B-LEG-M01-04a (A5) — dossiê: processo + restrições legais + perfil operacional. ADITIVO sobre a resposta
  // anterior; caseNumber só aparece aqui, para ator com impound:read (A9/E6).
  async readReceptionDocuments(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const view = await service.readReceptionDocuments(actor, readRouteParam(request.params.processId));
    return { data: await this.receptionDocumentsDto(actor.tenantId, view) };
  }

  async confirmReceptionDocuments(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const view = await service.confirmReceptionDocuments(
      actor, readRouteParam(request.params.processId), (request.body ?? {}) as Record<string, unknown>,
    );
    return { data: await this.receptionDocumentsDto(actor.tenantId, view) };
  }

  async recordReceptionPending(request: Request): Promise<void> {
    const [service, actor] = await this.resolveServiceWithActor(request);
    await service.recordReceptionPending(actor, readRouteParam(request.params.processId), request.body ?? {});
  }

  private async receptionDocumentsDto(tenantId: string, { checkedById, ...view }: ReceptionDocumentsView) {
    const names = await resolveUserNames(this.resolveUserName, tenantId, [checkedById]);
    return { ...view, checkedBy: checkedById ? names.get(checkedById) ?? null : null };
  }

  async get(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const detail = await service.getDetail(actor, readRouteParam(request.params.processId));
    const senders = [...(detail.exitDocuments ?? []), ...(detail.exitAct?.document ? [detail.exitAct.document] : [])].map((document) => document.uploadedBy);
    return {
      data: toImpoundProcessDetailDto(detail, {
        chargingRead: actor.permissions.includes("charging:read"),
        personalDataRead: actor.permissions.includes("parties:read_personal"),
        userNames: await resolveUserNames(this.resolveUserName, actor.tenantId, senders),
        canReadDeclaredVehicleValue: canReadNonDebtMoney(actor.permissions),
      }),
    };
  }

  async linkServiceOrder(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.linkServiceOrder(actor, readRouteParam(request.params.processId), request.body);
    return { data: { ...result, linkedAt: result.linkedAt.toISOString() } };
  }

  // B-LEG-M10-03 (03a-B) — opções de OS elegível para o vínculo: DTO com a projeção curta do plano (EM-B.3.3),
  // exatamente as 4 chaves {id, code, vehicleLabel, completedAt}; sem tenant, dinheiro ou PII.
  async listServiceOrderLinkOptions(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const { items, total, limit, offset } = await service.listServiceOrderLinkOptions(actor, readRouteParam(request.params.processId), request.query as Record<string, unknown>);
    return {
      body: {
        data: items.map((option) => ({
          id: option.id,
          code: option.code,
          vehicleLabel: option.vehicleLabel,
          completedAt: option.completedAt?.toISOString() ?? null,
        })),
        pagination: { limit, offset, total },
      },
    };
  }

  async getIssuingLetterhead(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const letterhead = await service.getIssuingLetterhead(actor, readRouteParam(request.params.processId));
    return { data: toIssuingLetterheadDto(letterhead) };
  }

  // ── B-LEG-M01-04a: restrições legais e perfil operacional ───────────────────────────────────────────────
  // Auditoria best-effort SEM dado sensível (§2.8/A9/T-11): só ID opaco, ação, tipo e origem. Motivo livre e
  // número de processo judicial NUNCA entram em metadata, log ou resposta de erro.
  async listLegalRestrictions(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const restrictions = await service.listLegalRestrictions(actor, readRouteParam(request.params.processId));
    return { body: toLegalRestrictionListDto(restrictions) };
  }

  async createLegalRestriction(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const restriction = await service.createLegalRestriction(
      actor,
      readRouteParam(request.params.processId),
      request.body ?? {},
    );
    await recordRequestAuditBestEffort(request, {
      action: "impound.legal_restriction.created",
      resourceType: "process_legal_restriction",
      resourceId: restriction.id,
      outcome: "success",
      severity: "info",
      metadata: { type: restriction.type, origin: restriction.origin },
    });
    return { status: 201, data: toLegalRestrictionDto(restriction) };
  }

  async updateLegalRestriction(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const restriction = await service.updateLegalRestriction(
      actor,
      readRouteParam(request.params.processId),
      readRouteParam(request.params.restrictionId),
      request.body ?? {},
    );
    await recordRequestAuditBestEffort(request, {
      action: restriction.validTo ? "impound.legal_restriction.closed" : "impound.legal_restriction.updated",
      resourceType: "process_legal_restriction",
      resourceId: restriction.id,
      outcome: "success",
      severity: "info",
      metadata: { type: restriction.type, origin: restriction.origin, closed: restriction.validTo !== undefined },
    });
    return { data: toLegalRestrictionDto(restriction) };
  }

  async updateOperationalProfile(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const profile = await service.updateOperationalProfile(
      actor,
      readRouteParam(request.params.processId),
      request.body ?? {},
    );
    await recordRequestAuditBestEffort(request, {
      action: "impound.operational_profile.updated",
      resourceType: "process_operational_profile",
      resourceId: profile.id,
      outcome: "success",
      severity: "info",
      metadata: {},
    });
    return {
      data: toOperationalProfileDto(profile, {
        canReadDeclaredVehicleValue: canReadNonDebtMoney(actor.permissions),
      }),
    };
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
const showReasons = actor.permissions.includes("release:approve") || actor.permissions.includes("release:revert");
    return { body: toCustodyEventListDto(events, actor.permissions.includes("charging:read"), canReadNonDebtMoney(actor.permissions), showReasons) };
  }

  async verify(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.verify(actor, readRouteParam(request.params.processId));
    return { body: toVerifyDto(result) };
  }

  async transition(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const body = (request.body ?? {}) as Record<string, unknown>;
    let entryTariffWarning: EntryTariffWarning | undefined;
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

  async exitToOtherDestination(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.exitToOtherDestination(actor, readRouteParam(request.params.processId), request.body ?? {});
    if ("yardTransfer" in result) {
      await this.auditYardTransfer(request, "started", result.yardTransfer);
      return { status: 201, data: toYardTransferDto(result.yardTransfer, actor.permissions.includes("charging:read")) };
    }
    // ?4/allowlist: o metadata NAO carrega reason/destinationRef/placa ? so o minimo do ato.
    await recordRequestAuditBestEffort(request, {
      action: "impound.exit_to_other_destination",
      resourceType: "process_exit",
      resourceId: result.exit.id,
      outcome: "success",
      severity: "warning",
      metadata: {
        processId: result.exit.processId,
        exitId: result.exit.id,
        kind: result.exit.kind,
        destinationType: result.exit.destinationType,
        authorized: true,
        documentKind: result.exit.authorization?.kind ?? null,
        actorId: actor.userId,
        occurredAt: result.exit.exitAt.toISOString(),
      },
    });
    return { status: 201, data: toProcessExitDto(result.exit, actor.permissions.includes("charging:read")) };
  }

  async listYardTransfers(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    return { data: (await service.listYardTransfersInTransit(actor, request.query)).map(toYardTransferViewDto) };
  }

  async listYardTransferOptions(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const yards = await service.listYardTransferOptions(actor, readRouteParam(request.params.processId));
    return { data: { yards: yards.map(toYardTransferOptionDto) } };
  }

  async receiveYardTransfer(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    try {
      const { transfer, removalCallIds, replayed } = await service.receiveYardTransfer(
        actor, readRouteParam(request.params.processId), readRouteParam(request.params.transferId), request.body ?? {});
      if (!replayed) await this.auditYardTransfer(request, "received", transfer, { removalCallIds });
      return { data: toYardTransferDto(transfer, actor.permissions.includes("charging:read")) };
    } catch (error) {
      if (!(error instanceof ImpoundError) || error.reason !== "yard_transfer_arrival_changed") throw error;
      return { status: 409, body: { error: {
        code: error.code, reason: error.reason, message: error.message, details: error.details,
      } } };
    }
  }

  async cancelYardTransfer(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const transfer = await service.cancelYardTransfer(
      actor, readRouteParam(request.params.processId), readRouteParam(request.params.transferId), request.body ?? {});
    await this.auditYardTransfer(request, "cancelled", transfer);
    return { data: toYardTransferDto(transfer, actor.permissions.includes("charging:read")) };
  }

  // Só ids: motivo, divergência, documento e placa ficam no registro da troca.
  private auditYardTransfer(request: Request, phase: "started" | "received" | "cancelled", transfer: YardTransfer, extra: { readonly removalCallIds?: readonly string[] } = {}) {
    return recordRequestAuditBestEffort(request, {
      action: `impound.yard_transfer.${phase}`,
      resourceType: "yard_transfer",
      resourceId: transfer.id,
      outcome: "success",
      severity: "warning",
      metadata: {
        processId: transfer.processId, transferId: transfer.id, fromYardId: transfer.fromYardId, toYardId: transfer.toYardId, ...extra,
      },
    });
  }

  async holdProcess(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.holdProcess(actor, readRouteParam(request.params.processId), request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "impound.hold.created", resourceType: "impound_hold", resourceId: result.hold.id,
      outcome: "success", severity: "warning", metadata: { processId: result.process.id, holdId: result.hold.id },
    });
    return { status: 201, data: { id: result.hold.id, status: result.process.status,
      originStatus: result.hold.originStatus, activatedAt: result.hold.activatedAt.toISOString() } };
  }

  async releaseHold(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.releaseHold(actor, readRouteParam(request.params.processId), request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "impound.hold.released", resourceType: "impound_hold", resourceId: result.hold.id,
      outcome: "success", severity: "warning", metadata: { processId: result.process.id, holdId: result.hold.id },
    });
    return { data: { id: result.hold.id, status: result.process.status,
      originStatus: result.hold.originStatus, releasedAt: result.hold.releasedAt?.toISOString() } };
  }

  async voidProcess(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.voidProcess(actor, readRouteParam(request.params.processId), request.body ?? {});
    const duplicateOf = result.voidAction.duplicateOfProcessId ? { duplicateOfProcessId: result.voidAction.duplicateOfProcessId } : {};
    await recordRequestAuditBestEffort(request, {
      action: "impound.void.created", resourceType: "impound_void_action", resourceId: result.voidAction.id,
      outcome: "success", severity: "warning",
      metadata: { processId: result.process.id, voidActionId: result.voidAction.id, ...duplicateOf },
    });
    return { status: 201, data: { id: result.voidAction.id, status: result.process.status,
      occurredAt: result.voidAction.occurredAt.toISOString(), ...duplicateOf } };
  }

  async reenterProcess(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.reenterProcess(actor, readRouteParam(request.params.processId), request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "impound.reentry.created",
      resourceType: "impound_reentry",
      resourceId: result.reentry.id,
      outcome: "success",
      severity: "info",
      metadata: {},
    });
    return {
      status: 201,
      data: {
        process: toImpoundProcessDto(result.process),
        reentry: {
          id: result.reentry.id,
          originProcessId: result.reentry.originProcessId,
          newProcessId: result.reentry.newProcessId,
          reason: result.reentry.reason,
          originExitAt: result.reentry.originExitAt.toISOString(),
          declaredEnteredAt: result.reentry.declaredEnteredAt.toISOString(),
          occurredAt: result.reentry.occurredAt.toISOString(),
        },
      },
    };
  }

  // B-LEG-M01-01b — saída judicial. Auditoria allowlist {processId,exitId,kind,destinationType,actorId,occurredAt}:
  // NUNCA número da ordem, vara, oficial, motivo ou saldo no AuditLog/log/erro (M11). O detalhe autorizado
  // (resposta) preserva a referência; o termo emitido vai como termDocumentId (mecanismo versionado M01-07).
  async exitByCourtOrder(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.exitByCourtOrder(actor, readRouteParam(request.params.processId), request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "impound.exit_by_court_order",
      resourceType: "process_exit",
      resourceId: result.exit.id,
      outcome: "success",
      severity: "warning",
      metadata: {
        processId: result.exit.processId,
        exitId: result.exit.id,
        kind: result.exit.kind,
        destinationType: result.exit.destinationType,
        actorId: actor.userId,
        occurredAt: result.exit.exitAt.toISOString(),
      },
    });
    return { status: 201, data: { ...toProcessExitDto(result.exit, actor.permissions.includes("charging:read")), termDocumentId: result.termDocumentId ?? null } };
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
    // A revisão muda a cada gravação: sem devolvê-la aqui, o segundo campo da MESMA pessoa sairia com a revisão
    // velha e ela receberia um conflito contra si mesma (B-FECHA-RECEPCAO-TELA, E-1).
    return { data: { ...toIntakeInspectionDto(inspection), draftRevision: entryDraftRevision(inspection) } };
  }

  // B-LEG-M02-10b — correção da vistoria concluída por versão nova (201). Auditoria só com versão e id: o
  // texto do motivo, assinatura, storage key e organização externa NUNCA entram no metadado (§2.8/§3).
  async correctInspection(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.correctInspection(actor, readRouteParam(request.params.processId), request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "impound.inspection.corrected",
      resourceType: "impound_intake_inspection_version",
      resourceId: result.version.id,
      outcome: "success",
      severity: "info",
      metadata: { version: result.version.version, versionId: result.version.id },
    });
    return {
      status: 201,
      data: {
        version: toInspectionVersionDto(result.version),
        previous: toInspectionVersionDto(result.previous),
        inspection: toIntakeInspectionDto(result.inspection),
      },
    };
  }

  async listInspectionVersions(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.listInspectionVersions(actor, readRouteParam(request.params.processId));
    return { data: { currentVersion: result.currentVersion, items: result.items.map(toInspectionVersionDto) } };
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
    const requestedAt = Date.now();
    const inspection = await service.completeInspection(actor, readRouteParam(request.params.processId));
    // Repetir a conclusão devolve o registro existente e não é um novo ato: só entra na auditoria a conclusão feita
    // por ESTE pedido (B-FECHA-RECEPCAO-TELA, E-7), nunca a repetição atribuída a quem clicou depois.
    const completedNow = inspection.completedAt !== undefined && inspection.completedAt.getTime() >= requestedAt && inspection.completedBy === actor.userId;
    if (completedNow) {
      await recordRequestAuditBestEffort(request, {
        action: "impound.inspection.completed",
        resourceType: "impound_intake_inspection",
        resourceId: inspection.id,
        outcome: "success",
        severity: "info",
      });
    }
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

// B-LEG-M02-10b — versão da vistoria para o console autenticado. Allowlist: sem organização, sem storage key,
// caminho, bucket ou bytes; fotos só por ID de anexo + etapa/posição. O motivo sai só aqui (histórico
// autenticado), nunca em log nem em auditoria.
const INSPECTION_VERSION_STATE_LABELS: Record<IntakeInspectionVersion["state"], string> = {
  ORIGINAL: "Original",
  CORRECTION: "Correção",
};

function toInspectionVersionDto(version: IntakeInspectionVersion) {
  const snapshot = version.snapshot;
  return {
    id: version.id,
    processId: version.processId,
    inspectionId: version.inspectionId,
    version: version.version,
    state: version.state,
    stateLabel: INSPECTION_VERSION_STATE_LABELS[version.state],
    reason: version.reason ?? null,
    authorId: version.authorId ?? null,
    previousVersionId: version.previousVersionId ?? null,
    createdAt: version.createdAt.toISOString(),
    inspection: {
      inspectedAt: snapshot.inspectedAt,
      agentName: snapshot.agentName,
      bodyworkState: snapshot.bodyworkState,
      paintState: snapshot.paintState,
      tiresState: snapshot.tiresState,
      internalObjects: snapshot.internalObjects,
      missingEquipment: snapshot.missingEquipment,
      odometerKm: snapshot.odometerKm,
      // B-LEG-M02-13a — Ficha de Avaliação congelada na versão (allowlist campo a campo; fuelQuantity é STRING).
      doorCount: snapshot.doorCount,
      manufactureYear: snapshot.manufactureYear,
      plateCondition: snapshot.plateCondition,
      fuelType: snapshot.fuelType,
      fuelQuantity: snapshot.fuelQuantity,
      hasKey: snapshot.hasKey,
      observations: snapshot.observations,
      signerName: snapshot.signerName,
      signatureStatus: snapshot.signatureStatus,
      signedAt: snapshot.signedAt,
      completedAt: snapshot.completedAt,
      completedBy: snapshot.completedBy,
      photos: snapshot.photos.map((photo) => ({ attachmentId: photo.attachmentId, stage: photo.stage, position: photo.position })),
    },
  };
}
