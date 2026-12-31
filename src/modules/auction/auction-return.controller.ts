import type { Request } from "express";

import { recordRequestAuditBestEffort } from "../core-saas/audit/audit-request-context.js";
import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import type { AuctionReturnService } from "./auction-return.service.js";
import { maskReturnDocument, maskReturnName, type ReturnEntry, type ReturnItem } from "./auction-return.types.js";
import { createDefaultAuctionReturnService } from "./auction.runtime.js";

export type AuctionReturnServiceResolver = () => Promise<AuctionReturnService>;

// O nome sai com o sobrenome escondido e o documento com o meio escondido, sempre. O valor some em sendResult.
function toEntryDto(entry: ReturnEntry, userId: string, alone: ReadonlySet<string>) {
  return {
    id: entry.id,
    status: entry.status,
    sale_amount: entry.saleAmount,
    winner_name: entry.winner ? maskReturnName(entry.winner.name) : null,
    winner_document_type: entry.winner?.documentType ?? null,
    winner_document: entry.winner ? maskReturnDocument(entry.winner.documentType, entry.winner.documentNumber) : null,
    created_by_name: entry.createdByName ?? null,
    created_at: entry.createdAt.toISOString(),
    is_mine: entry.createdBy === userId,
    can_confirm_alone: alone.has(entry.id),
    reviewed_by_name: entry.reviewedByName ?? null,
    reviewed_at: entry.reviewedAt?.toISOString() ?? null,
    review_reason: entry.reviewReason ?? null,
  };
}

function toItemDto(item: ReturnItem, userId: string, alone: ReadonlySet<string>) {
  return {
    item_id: item.itemId, process_id: item.processId, lot_number: item.lotNumber, plate: item.plate, vehicle: item.vehicle,
    situation: item.situation, sale_amount: item.soldAmount, entry: item.entry ? toEntryDto(item.entry, userId, alone) : null,
  };
}

export class AuctionReturnController {
  constructor(private readonly resolveService: AuctionReturnServiceResolver = createDefaultAuctionReturnService) {}

  async list(request: Request) {
    const actor = requireTenantContext(request);
    const result = await (await this.resolveService()).list(actor, readRouteParam(request.params.eventId), request.query);
    return {
      body: {
        event: { id: result.event.id, name: result.event.name, auction_on: result.event.auctionOn, status: result.event.status },
        items: result.items.map((item) => toItemDto(item, actor.userId, result.confirmsAlone)), total: result.total, page: result.page, limit: result.limit,
        counts: result.counts, held: result.held, can_launch: result.canLaunch, can_review: result.canReview,
      },
    };
  }

  async launch(request: Request) {
    const result = await (await this.resolveService()).launch(requireTenantContext(request), readRouteParam(request.params.eventId), request.body);
    return this.answer(request, "auction.return.launched", result);
  }

  async confirm(request: Request) {
    const { eventId, entryId } = request.params;
    const result = await (await this.resolveService()).confirm(requireTenantContext(request), readRouteParam(eventId), readRouteParam(entryId), request.body ?? {});
    // Conferência por quem lançou fica na trilha com nome próprio e com o motivo.
    return result.soleReason
      ? this.answer(request, "auction.return.confirmed_alone", result, 200, { reason: result.soleReason })
      : this.answer(request, "auction.return.confirmed", result, 200);
  }

  async sendBack(request: Request) {
    const { eventId, entryId } = request.params;
    const result = await (await this.resolveService()).sendBack(requireTenantContext(request), readRouteParam(eventId), readRouteParam(entryId), request.body ?? {});
    return this.answer(request, "auction.return.sent_back", result, 200);
  }

  async sentOutsideStatus(request: Request) {
    const { eventId, lotId } = request.params;
    const result = await (await this.resolveService()).sentOutsideStatus(requireTenantContext(request), readRouteParam(eventId), readRouteParam(lotId));
    return {
      body: {
        sent_on: result.outside?.sentOn ?? null, reason: result.outside?.reason ?? null, marked_by_name: result.outside?.markedByName ?? null,
        sent_by_system: result.sentBySystem, can_mark: result.canMark,
      },
    };
  }

  async markSentOutside(request: Request) {
    const { eventId, lotId } = request.params;
    const result = await (await this.resolveService()).markSentOutside(requireTenantContext(request), readRouteParam(eventId), readRouteParam(lotId), request.body);
    if (result.created) await recordRequestAuditBestEffort(request, {
      action: "auction.lot.marked_sent_outside", resourceType: "auction_lot", resourceId: result.lotId, outcome: "success", severity: "info",
      metadata: { eventId: result.eventId, sentOn: result.sentOn, reason: result.reason },
    });
    return { status: result.created ? 201 : 200, body: { id: result.lotId, repeated: !result.created } };
  }

  // Trilha só com identificadores: sem valor, nome, documento ou motivo. Repetição não gera outra linha.
  private async answer(request: Request, action: string, result: { entryId: string; eventId: string; created: boolean }, status = 201, extra: { reason?: string } = {}) {
    if (result.created) await recordRequestAuditBestEffort(request, {
      action, resourceType: "auction_return_entry", resourceId: result.entryId, outcome: "success", severity: "info", metadata: { eventId: result.eventId, ...extra },
    });
    return { status: result.created ? status : 200, body: { id: result.entryId, repeated: !result.created } };
  }
}
