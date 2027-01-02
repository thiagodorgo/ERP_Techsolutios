import type { Request } from "express";

import { env } from "../../config/env.js";
import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { toAuctionPickupProjectionDto, toAuthorizePickupDto, toRecordPickupDto, toReplacePickupDto } from "./auction.dto.js";
import { toAuctionViewDto, toRecordAttemptDto, toRecordSaleDto, toRegisterEdictDto, toSetAppraisalDto, toRecordResultsDto, toImportResultsDto, toWithdrawLotDto, toResultImportHistoryDto } from "./auction.dto.js";
import { toAuctionEventChangeDto, toAuctionEventDto, toAuctionLotDto, toAuctionLotMassItemDto, toAuctionLotWithProcessDto } from "./auction.dto.js";
import { createDefaultAuctionEventService, type AuctionEventService } from "./auction.service.js";
import type { AuctionService } from "./auction.service.js";
import { AuctionError, AuctionLotsNotEligibleError, type AddLotsResult, type EligibleListQuery } from "./auction.types.js";
import { RESULT_DIFFERS_LINE_CODE } from "./auction-result-compare.js";

export type AuctionServiceResolver = () => Promise<AuctionService>;

function auctionReadinessResponse(error: unknown) {
  if (!(error instanceof AuctionLotsNotEligibleError)) throw error;
  return {
    status: error.statusCode,
    body: { error: { code: error.code, reason: error.reason, message: error.message, items: error.items } },
  };
}

export class AuctionEventController {
  constructor(
    private readonly resolveService: () => Promise<AuctionEventService> = createDefaultAuctionEventService,
    private readonly resolveAuctionService?: AuctionServiceResolver,
  ) {}

  async create(request: Request) {
    const result = await (await this.resolveService()).create(requireTenantContext(request), request.body ?? {});
    if (result.created) await recordRequestAuditBestEffort(request, { action: "auction.event.created", resourceType: "auction_event",
      resourceId: result.event.id, outcome: "success", severity: "info", metadata: { version: 1 } });
    return { status: result.created ? 201 : 200, body: toAuctionEventDto(result.event) };
  }
  async list(request: Request) {
    const result = await (await this.resolveService()).list(requireTenantContext(request), request.query);
    return { body: { items: result.items.map(({ event, lotCount }) => ({ ...toAuctionEventDto(event), lot_count: lotCount })), total: result.total } };
  }
  async get(request: Request) {
    const result = await (await this.resolveService()).get(requireTenantContext(request), readRouteParam(request.params.eventId));
    return { body: { ...toAuctionEventDto(result.event), changes: result.changes.map(toAuctionEventChangeDto) } };
  }
  async update(request: Request) {
    let event;
    try { event = await (await this.resolveService()).update(requireTenantContext(request), readRouteParam(request.params.eventId), request.body ?? {}); }
    catch (error) { return auctionReadinessResponse(error); }
    await recordRequestAuditBestEffort(request, { action: "auction.event.updated", resourceType: "auction_event",
      resourceId: event.id, outcome: "success", severity: "info", metadata: { version: event.version } });
    return { body: toAuctionEventDto(event) };
  }
  async cancel(request: Request) {
    const event = await (await this.resolveService()).cancel(requireTenantContext(request), readRouteParam(request.params.eventId), request.body ?? {});
    await recordRequestAuditBestEffort(request, { action: "auction.event.cancelled", resourceType: "auction_event",
      resourceId: event.id, outcome: "success", severity: "warning", metadata: { version: event.version } });
    return { body: toAuctionEventDto(event) };
  }
  async addLot(request: Request) {
    let result: Awaited<ReturnType<AuctionEventService["addLot"]>>;
    try {
      result = await (await this.resolveService()).addLot(requireTenantContext(request), readRouteParam(request.params.eventId), request.body ?? {});
    } catch (error) {
      return auctionReadinessResponse(error);
    }
    if (result.created) await recordRequestAuditBestEffort(request, { action: "auction.event.lot_added", resourceType: "auction_lot",
      resourceId: result.lot.id, outcome: "success", severity: "info", metadata: { eventId: result.lot.eventId } });
    return { status: result.created ? 201 : 200, body: toAuctionLotDto(result.lot) };
  }
  async listLots(request: Request) {
    const result = await (await this.resolveService()).listLots(requireTenantContext(request), readRouteParam(request.params.eventId), request.query);
    return { body: { items: result.items.map(({ lot, process, process_restricted }) => toAuctionLotWithProcessDto(lot, process, process_restricted, env.AUCTION_INTERNAL_CONDUCT_ENABLED)), total: result.total } };
  }
  // B-LEG-M06-02 — GET /auction-events/:eventId/eligible
  async listEligible(request: Request) {
    const actor = requireTenantContext(request);
    const q = request.query as Record<string, unknown>;
    const offset = typeof q.offset === "string" ? Math.max(0, parseInt(q.offset, 10) || 0) : 0;
    const limit = typeof q.limit === "string" ? Math.min(200, Math.max(1, parseInt(q.limit, 10) || 50)) : 50;
    const query: EligibleListQuery = {
      situation: q.situation === "pending" ? q.situation : undefined,
      plate: typeof q.plate === "string" ? q.plate : undefined,
      vehicle_type_id: typeof q.vehicle_type_id === "string" ? q.vehicle_type_id : undefined,
      process_id: typeof q.process_id === "string" ? q.process_id : undefined,
      offset,
      limit,
    };
    const result = await (await this.resolveService()).listEligible(actor, readRouteParam(request.params.eventId), query);
    return { body: result };
  }
  async previewLots(request: Request) {
    const actor = requireTenantContext(request);
    try {
      const result = await (await this.resolveService()).previewLots(actor, readRouteParam(request.params.eventId), request.body ?? {});
      const canReadProjectedBalance = actor.permissions.includes("charging:read")
        && actor.permissions.includes("charging:project");
      return { body: { count: result.count, balance: canReadProjectedBalance ? result.balance ?? null : null } };
    } catch (error) {
      return auctionReadinessResponse(error);
    }
  }

  // B-LEG-M06-02 — POST /auction-events/:eventId/lots (batch)
  async addLots(request: Request) {
    const actor = requireTenantContext(request);
    const body = request.body ?? {};
    let result: AddLotsResult;
    try {
      result = await (await this.resolveService()).addLots(actor, readRouteParam(request.params.eventId), body);
    } catch (error) {
      return auctionReadinessResponse(error);
    }
    for (const item of result.items) {
      if (item.created) {
        await recordRequestAuditBestEffort(request, {
          action: "auction.event.lot_added",
          resourceType: "auction_lot",
          resourceId: item.lot.id,
          outcome: "success",
          severity: "info",
          metadata: { eventId: item.lot.eventId, batch: true },
        });
      }
    }
    const canProject = actor.permissions.includes("charging:project");
    return {
      status: result.created_count > 0 ? 201 : 200,
      body: {
        items: result.items.map((item) => toAuctionLotMassItemDto(item.lot, item.created, canProject)),
        created_count: result.created_count,
        skipped_count: result.skipped_count,
      },
    };
  }
  async summary(request: Request) {
    const body = await (await this.resolveService()).summary(requireTenantContext(request), request.query);
    return { body };
  }
  async publish(request: Request) {
    const event = await (await this.resolveService()).publish(requireTenantContext(request), readRouteParam(request.params.eventId), request.body ?? {});
    await recordRequestAuditBestEffort(request, { action: "auction.event.published", resourceType: "auction_event",
      resourceId: event.id, outcome: "success", severity: "info", metadata: { version: event.version } });
    return { body: toAuctionEventDto(event) };
  }

  // B-LEG-M06-04 — resultado em lote (tela + record_result + transition). §2.8: só eventId/count/rounds no audit.
  async recordResults(request: Request) {
    const actor = requireTenantContext(request);
    if (!this.resolveAuctionService) throw new Error("AuctionService resolver not configured");
    const result = await (await this.resolveAuctionService()).recordResults(actor, readRouteParam(request.params.eventId), request.body ?? {});
    await recordRequestAuditBestEffort(request, { action: "auction.result.recorded", resourceType: "auction_event",
      resourceId: readRouteParam(request.params.eventId), outcome: "success", severity: "info",
      metadata: { eventId: readRouteParam(request.params.eventId), count: result.appliedCount + result.failedCount, appliedCount: result.appliedCount, differs_count: countDiffers(result.rows) } });
    return { status: 207, body: toRecordResultsDto(result, (actor.permissions ?? []).includes("auction:appraise"), env.AUCTION_INTERNAL_CONDUCT_ENABLED) };
  }

  async listResultImports(request: Request) {
    const actor = requireTenantContext(request);
    if (!this.resolveAuctionService) throw new Error("AuctionService resolver not configured");
    const result = await (await this.resolveAuctionService()).listResultImportHistory(actor, readRouteParam(request.params.eventId), request.query);
    return { body: toResultImportHistoryDto(result) };
  }

  // B-LEG-M06-04 — importação de arquivo (tela + record_result + transition). §2.8: só import_id/contagens.
  async importResults(request: Request) {
    const actor = requireTenantContext(request);
    if (!this.resolveAuctionService) throw new Error("AuctionService resolver not configured");
    const result = await (await this.resolveAuctionService()).importResults(actor, readRouteParam(request.params.eventId), request.body ?? {});
    await recordRequestAuditBestEffort(request, { action: "auction.result.imported", resourceType: "auction_event",
      resourceId: readRouteParam(request.params.eventId),
      outcome: result.status === "INTERRUPTED" ? "failure" : "success",
      severity: result.status === "INTERRUPTED" ? "warning" : "info",
      metadata: { import_id: result.importId ?? null, row_count: result.rowCount, applied_count: result.appliedCount, rejected_count: result.rejectedCount, differs_count: countDiffers(result.rows) } });
    // R2-1886: 201 primeira execução totalmente aplicada; 200 replay; 207 PARTIAL (mistura); 500 INTERRUPTED.
    const status = !result.created ? 200 : result.status === "COMPLETE" ? 201 : result.status === "PARTIAL" ? 207 : 500;
    return { status, body: toImportResultsDto(result) };
  }

  // B-LEILAO-ENVIO-E-RETORNO (V2) — lista as diferenças pendentes do evento (só as dos pátios da pessoa).
  async listResultDifferences(request: Request) {
    const actor = requireTenantContext(request);
    if (!this.resolveAuctionService) throw new Error("AuctionService resolver not configured");
    const result = await (await this.resolveAuctionService()).listResultDifferences(actor, readRouteParam(request.params.eventId));
    return { body: result };
  }

  // B-LEILAO-ENVIO-E-RETORNO (V2) — pede a correção pela tela. §2.8: só identificadores no audit, sem valor.
  async proposeResultDifference(request: Request) {
    const actor = requireTenantContext(request);
    if (!this.resolveAuctionService) throw new Error("AuctionService resolver not configured");
    const result = await (await this.resolveAuctionService()).proposeResultDifference(actor, readRouteParam(request.params.eventId), request.body ?? {});
    if (result.created) await recordRequestAuditBestEffort(request, {
      action: "auction.result_difference.proposed", resourceType: "auction_result_difference", resourceId: result.id,
      outcome: "success", severity: "warning", metadata: { eventId: result.eventId, processId: result.processId },
    });
    return { status: result.created ? 201 : 200, body: { id: result.id, repeated: !result.created } };
  }

  // B-LEILAO-ENVIO-E-RETORNO (V2) — confirma ou recusa o conjunto, com motivo. §2.8: só contagens e motivo no audit.
  async decideResultDifferences(request: Request) {
    const actor = requireTenantContext(request);
    if (!this.resolveAuctionService) throw new Error("AuctionService resolver not configured");
    const result = await (await this.resolveAuctionService()).decideResultDifferences(actor, readRouteParam(request.params.eventId), request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "auction.result_difference.decided",
      resourceType: "auction_event",
      resourceId: readRouteParam(request.params.eventId),
      outcome: "success",
      severity: "warning",
      metadata: { eventId: readRouteParam(request.params.eventId), decided: result.decided, decision: result.status, reason: readAuditReason(request.body) },
    });
    return { body: result };
  }

  // B-LEG-M06-04 — retirada de lote (tela + manage + transition). §2.8: só lotId no audit.
  async withdrawLot(request: Request) {
    const actor = requireTenantContext(request);
    if (!this.resolveAuctionService) throw new Error("AuctionService resolver not configured");
    const result = await (await this.resolveAuctionService()).withdrawLot(actor, readRouteParam(request.params.eventId), readRouteParam(request.params.lotId), request.body ?? {});
    await recordRequestAuditBestEffort(request, { action: "auction.lot.withdrawn", resourceType: "auction_lot",
      resourceId: readRouteParam(request.params.lotId), outcome: "success", severity: "warning",
      metadata: { lotId: readRouteParam(request.params.lotId) } });
    return { body: toWithdrawLotDto(result) };
  }
}

export class AuctionController {
  constructor(private readonly resolveService: AuctionServiceResolver) {}

  async recordWinner(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.recordWinner(actor, readRouteParam(request.params.processId), request.body ?? {});
    const { tenantId: _tenantId, ...data } = result.winner;
    return { status: result.created ? 201 : 200, body: { data } };
  }

  async get(request: Request) {
    const [service, actor, canAppraise] = await this.resolveServiceWithActor(request);
    const view = await service.get(actor, readRouteParam(request.params.processId), request.actor?.authType === "jwt");
    return { body: { ...toAuctionViewDto(view, canAppraise, env.AUCTION_DIRECT_RECYCLING_ENABLED, env.AUCTION_INTERNAL_CONDUCT_ENABLED), ...toAuctionPickupProjectionDto(view.pickupState) } };
  }

  // B-LEG-M06-05a — autorização de retirada. §2.8: a trilha leva só IDs opacos (nunca pessoa, documento ou placa).
  async authorizePickup(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const processId = readRouteParam(request.params.processId);
    const result = await service.authorizePickup(actor, processId, request.body ?? {}, request.actor?.authType === "jwt");
    await recordRequestAuditBestEffort(request, {
      action: "auction.pickup_authorized",
      resourceType: "impound_process",
      resourceId: processId,
      outcome: "success",
      severity: "info",
      metadata: { authorizationId: result.authorization.id, created: result.created },
    });
    return { status: result.created ? 201 : 200, body: toAuthorizePickupDto(result) };
  }

  // B-LEG-M06-05a — saída física pelo arrematante (AUCTION_CLOSED→TRANSFERRED_OUT). Corpo ignorado.
  async recordPickup(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const processId = readRouteParam(request.params.processId);
    const result = await service.recordPickup(actor, processId, request.body ?? {}, request.actor?.authType === "jwt");
    await recordRequestAuditBestEffort(request, {
      action: "auction.pickup",
      resourceType: "impound_process",
      resourceId: processId,
      outcome: "success",
      severity: "info",
      metadata: { pickupId: result.pickup.id, exitId: result.pickup.processExitId, created: result.created },
    });
    return { status: result.created ? 201 : 200, body: toRecordPickupDto(result) };
  }

  // B-LEG-M06-05a — correção da autorização antes da saída (outro aprovador, concessão individual, motivo).
  async replacePickupAuthorization(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const processId = readRouteParam(request.params.processId);
    const result = await service.replacePickupAuthorization(actor, processId, readRouteParam(request.params.authorizationId), request.body ?? {}, request.actor?.authType === "jwt");
    await recordRequestAuditBestEffort(request, {
      action: "auction.pickup_authorization_replaced",
      resourceType: "impound_process",
      resourceId: processId,
      outcome: "success",
      severity: "warning",
      metadata: { authorizationId: result.authorization.id, revokedAuthorizationId: result.revocation.revokedAuthorizationId, created: result.created },
    });
    return { status: result.created ? 201 : 200, body: toReplacePickupDto(result) };
  }

  async markEligible(request: Request) {
    const [service, actor, canAppraise] = await this.resolveServiceWithActor(request);
    let view: Awaited<ReturnType<AuctionService["markEligible"]>>;
    try {
      view = await service.markEligible(actor, readRouteParam(request.params.processId));
    } catch (error) {
      return auctionReadinessResponse(error);
    }
    // §2.8: só status/strikeCount no audit (não há PII; NUNCA notes).
    await recordRequestAuditBestEffort(request, {
      action: "auction.marked_eligible",
      resourceType: "impound_process",
      resourceId: readRouteParam(request.params.processId),
      outcome: "success",
      severity: "info",
      metadata: { status: view.status, strikeCount: view.strikeCount },
    });
    return { body: toAuctionViewDto(view, canAppraise, false, env.AUCTION_INTERNAL_CONDUCT_ENABLED) };
  }

  async recordAttempt(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.recordAttempt(actor, readRouteParam(request.params.processId), request.body ?? {});
    // §2.8: só round/outcome/strikeCount (NUNCA notes). PR-12 SÓ registra o strike (a reciclagem a sucata = PR-13).
    await recordRequestAuditBestEffort(request, {
      action: "auction.attempt_recorded",
      resourceType: "auction_attempt",
      resourceId: result.attempt.id,
      outcome: "success",
      severity: "info",
      metadata: {
        round: result.attempt.roundNumber,
        outcome: result.attempt.outcome,
        strikeCount: result.strikeCount,
        status: result.status,
      },
    });
    return { status: result.created ? 201 : 200, body: toRecordAttemptDto(result) };
  }

  // Ω5P PR-13a — REGISTRO do edital da rodada (impound:transition). §2.8: só round/classification/created no audit
  // (NUNCA edict_reference bruto/auctioneer_ref/notes).
  async registerEdict(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.registerEdict(actor, readRouteParam(request.params.processId), request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "auction.edict_registered",
      resourceType: "auction_edict",
      resourceId: result.edict.id,
      outcome: "success",
      severity: "info",
      metadata: { round: result.edict.roundNumber, classification: result.edict.classification ?? null, created: result.created },
    });
    return { status: result.created ? 201 : 200, body: toRegisterEdictDto(result) };
  }

  // Ω5P PR-13a — RECICLAGEM por 2 strikes edict-backed (impound:transition; sucata IRREVERSÍVEL). §2.8: só status/
  // strikeCount no audit.
  async reclassifyScrap(request: Request) {
    const [service, actor, canAppraise] = await this.resolveServiceWithActor(request);
    const view = await service.reclassifyScrap(actor, readRouteParam(request.params.processId));
    await recordRequestAuditBestEffort(request, {
      action: "auction.reclassified_scrap",
      resourceType: "impound_process",
      resourceId: readRouteParam(request.params.processId),
      outcome: "success",
      severity: "warning",
      metadata: { status: view.status, strikeCount: view.strikeCount },
    });
    return { body: toAuctionViewDto(view, canAppraise, false, env.AUCTION_INTERNAL_CONDUCT_ENABLED) };
  }

  // Ω5P PR-13a — RECICLAGEM por INSERVIBILIDADE (impound:transition, §§16-18). O reason (fundamento do ato) é
  // registrado no audit interno (trilha legal do ato — precedente financial-period reopen), NUNCA no payload da
  // cadeia (§2.8 — a cadeia carrega só o reason CODIFICADO unrecoverable_direct).
  async reclassifyUnrecoverable(request: Request) {
    const [service, actor, canAppraise] = await this.resolveServiceWithActor(request);
    const view = await service.reclassifyUnrecoverable(actor, readRouteParam(request.params.processId), request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "auction.reclassified_unrecoverable",
      resourceType: "impound_process",
      resourceId: readRouteParam(request.params.processId),
      outcome: "success",
      severity: "warning",
      metadata: { status: view.status, reason: readAuditReason(request.body) },
    });
    return { body: toAuctionViewDto(view, canAppraise, false, env.AUCTION_INTERNAL_CONDUCT_ENABLED) };
  }

  // Ω5P PR-13b — AVALIAÇÃO SIGILOSA (auction:appraise, art. 28). §2.8: os VALORES (appraisal/min_bid) NÃO entram no
  // audit — só round/updated (a avaliação é sigilosa e vive só na tabela RLS'd + no DTO do detentor da permissão).
  async setAppraisal(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const edict = await service.setAppraisal(actor, readRouteParam(request.params.processId), request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "auction.appraisal_registered",
      resourceType: "auction_edict",
      resourceId: edict.id,
      outcome: "success",
      severity: "info",
      metadata: { round: edict.roundNumber },
    });
    return { body: toSetAppraisalDto(edict) };
  }

  // Ω5P PR-13b — PREPARO do certame (impound:transition). AUCTION_ELIGIBLE→AUCTION_PREP.
  async prepareForAuction(request: Request) {
    const [service, actor, canAppraise] = await this.resolveServiceWithActor(request);
    const view = await service.prepareForAuction(actor, readRouteParam(request.params.processId), request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "auction.prepared",
      resourceType: "impound_process",
      resourceId: readRouteParam(request.params.processId),
      outcome: "success",
      severity: "info",
      metadata: { status: view.status },
    });
    return { body: toAuctionViewDto(view, canAppraise, false, env.AUCTION_INTERNAL_CONDUCT_ENABLED) };
  }

  // Ω5P PR-13b — LOTE do certame (impound:transition). AUCTION_PREP→LOTTED.
  async lotForAuction(request: Request) {
    const [service, actor, canAppraise] = await this.resolveServiceWithActor(request);
    const view = await service.lotForAuction(actor, readRouteParam(request.params.processId), request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "auction.lotted",
      resourceType: "impound_process",
      resourceId: readRouteParam(request.params.processId),
      outcome: "success",
      severity: "info",
      metadata: { status: view.status },
    });
    return { body: toAuctionViewDto(view, canAppraise, false, env.AUCTION_INTERNAL_CONDUCT_ENABLED) };
  }

  // Ω5P PR-13b — ARREMATE (impound:transition). LOTTED→AUCTIONED. §2.8: só round/soldAmount(string)/status no audit —
  // NUNCA winner CPF/nome. soldAmount é o resultado PÚBLICO (base de I7).
  async recordSale(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    let result: Awaited<ReturnType<AuctionService["recordSale"]>>;
    try {
      result = await service.recordSale(actor, readRouteParam(request.params.processId), request.body ?? {});
    } catch (error) {
      if (!(error instanceof AuctionError) || !error.changed) throw error;
      // Resultado diferente do gravado: nada mudou. A resposta e a auditoria dizem quais campos, nunca o dado pessoal.
      await recordRequestAuditBestEffort(request, {
        action: "auction.result_differs",
        resourceType: "impound_process",
        resourceId: readRouteParam(request.params.processId),
        outcome: "failure",
        severity: "warning",
        metadata: { round: readAuditRound(request.body), changed: error.changed.join(",") },
      });
      return { status: error.statusCode, body: { error: { code: error.code, reason: error.reason, message: error.message, changed: error.changed } } };
    }
    await recordRequestAuditBestEffort(request, {
      action: "auction.sold",
      resourceType: "auction_attempt",
      resourceId: result.attempt.id,
      outcome: "success",
      severity: "info",
      metadata: { round: result.attempt.roundNumber, soldAmount: result.attempt.soldAmount ?? null, status: result.status },
    });
    return { status: result.created ? 201 : 200, body: toRecordSaleDto(result) };
  }

  // Ω5P PR-13b — CONSUMAÇÃO (impound:transition). AUCTIONED→AUCTION_CLOSED.
  async closeAuction(request: Request) {
    const [service, actor, canAppraise] = await this.resolveServiceWithActor(request);
    const view = await service.closeAuction(actor, readRouteParam(request.params.processId), request.body ?? {}, request.actor?.authType === "jwt");
    await recordRequestAuditBestEffort(request, {
      action: "auction.closed",
      resourceType: "impound_process",
      resourceId: readRouteParam(request.params.processId),
      outcome: "success",
      severity: "info",
      metadata: { status: view.status },
    });
    return { body: toAuctionViewDto(view, canAppraise, false, env.AUCTION_INTERNAL_CONDUCT_ENABLED) };
  }

  // Ω5P PR-13b — INADIMPLÊNCIA (impound:transition, art. 42). AUCTIONED→ACTIVE_CUSTODY (reintegração; retoma diárias e descongela o legado).
  async defaultAuction(request: Request) {
    const [service, actor] = await this.resolveServiceWithActor(request);
    const result = await service.defaultAuction(actor, readRouteParam(request.params.processId), request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "auction.defaulted",
      resourceType: "auction_attempt",
      resourceId: result.attempt.id,
      outcome: "success",
      severity: "warning",
      metadata: { round: result.attempt.roundNumber, status: result.status },
    });
    return { status: result.created ? 201 : 200, body: toRecordSaleDto(result) };
  }

  // Ω5P PR-13b — RECLAMADO antes da venda (impound:transition, art. 26 §1º). LOTTED→ACTIVE_CUSTODY. O reason livre
  // vai ao audit interno (RLS-scoped), NUNCA à cadeia (§2.8 — a cadeia leva o reason CODIFICADO reclaimed_before_sale).
  async reclaim(request: Request) {
    const [service, actor, canAppraise] = await this.resolveServiceWithActor(request);
    const view = await service.reclaim(actor, readRouteParam(request.params.processId), request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "auction.reclaimed",
      resourceType: "impound_process",
      resourceId: readRouteParam(request.params.processId),
      outcome: "success",
      severity: "warning",
      metadata: { status: view.status, reason: readAuditReason(request.body) },
    });
    return { body: toAuctionViewDto(view, canAppraise, false, env.AUCTION_INTERNAL_CONDUCT_ENABLED) };
  }

  async recordDesertedAfterLot(request: Request) {
    const [service, actor, canAppraise] = await this.resolveServiceWithActor(request);
    const view = await service.recordDesertedAfterLot(actor, readRouteParam(request.params.processId), request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "auction.attempt_deserted_after_lot",
      resourceType: "impound_process",
      resourceId: readRouteParam(request.params.processId),
      outcome: "success",
      severity: "warning",
      metadata: { round: readAuditRound(request.body), status: view.status, strikeCount: view.strikeCount },
    });
    return { body: toAuctionViewDto(view, canAppraise, false, env.AUCTION_INTERNAL_CONDUCT_ENABLED) };
  }

  async relotForResale(request: Request) {
    const [service, actor, canAppraise] = await this.resolveServiceWithActor(request);
    const view = await service.relotForResale(actor, readRouteParam(request.params.processId), request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "auction.relotted",
      resourceType: "impound_process",
      resourceId: readRouteParam(request.params.processId),
      outcome: "success",
      severity: "warning",
      metadata: { status: view.status },
    });
    return { body: toAuctionViewDto(view, canAppraise, false, env.AUCTION_INTERNAL_CONDUCT_ENABLED) };
  }


  async withdrawSettled(request: Request) {
    const [service, actor, canAppraise] = await this.resolveServiceWithActor(request);
    const view = await service.withdrawSettled(actor, readRouteParam(request.params.processId), request.body ?? {});
    await recordRequestAuditBestEffort(request, {
      action: "auction.withdraw_settled",
      resourceType: "impound_process",
      resourceId: readRouteParam(request.params.processId),
      outcome: "success",
      severity: "warning",
      metadata: { status: view.status },
    });
    return { body: toAuctionViewDto(view, canAppraise, false, env.AUCTION_INTERNAL_CONDUCT_ENABLED) };
  }

  private async resolveServiceWithActor(request: Request) {
    const actor = requireTenantContext(request);
    const canAppraise = (actor.permissions ?? []).includes("auction:appraise");
    return [await this.resolveService(), actor, canAppraise] as const;
  }
}

// Fundamento do ato p/ a trilha de auditoria interna (best-effort). Trimado + truncado (defensivo). Só o audit
// INTERNO (RLS-scoped) — NUNCA a resposta pública nem o payload da cadeia.
function readAuditReason(body: unknown): string | null {
  const value = (body as { readonly reason?: unknown } | null | undefined)?.reason;
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) return null;
  return normalized.slice(0, 500);
}

function countDiffers(rows: readonly unknown[]): number {
  return rows.filter((row) => (row as { readonly code?: string }).code === RESULT_DIFFERS_LINE_CODE).length;
}

function readAuditRound(body: unknown): number | null {
  const record = body as { readonly round_number?: unknown; readonly roundNumber?: unknown } | null | undefined;
  const value = record?.round_number ?? record?.roundNumber;
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}
