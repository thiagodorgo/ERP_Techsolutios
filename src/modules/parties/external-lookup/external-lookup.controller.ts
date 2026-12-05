import type { Request } from "express";
import { requireTenantContext } from "../../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../../core-saas/routes/http.js";
import type { ExternalLookupService } from "./external-lookup.service.js";

export type ExternalLookupServiceResolver = () => Promise<ExternalLookupService>;
export class ExternalLookupController {
  constructor(private readonly resolve: ExternalLookupServiceResolver) {}
  async lookupOwner(request: Request) {
    const result = await (await this.resolve()).lookupOwner(requireTenantContext(request), readRouteParam(request.params.processId));
    return { status: 201, data: { id: result.id, status: result.status, source: result.source, occurredAt: result.occurredAt.toISOString(), partyId: result.partyId ?? null, partyCreated: result.partyCreated, contactsAdded: result.contactsAdded, application: result.application, ownerSuggestion: result.ownerSuggestion ? { partyId: result.ownerSuggestion.partyId, reason: result.ownerSuggestion.reason, externalDocumentType: result.ownerSuggestion.externalDocumentType, externalDocumentMasked: result.ownerSuggestion.externalDocumentMasked, externalDisplayNameMasked: result.ownerSuggestion.externalDisplayNameMasked } : null, remainingToday: result.remainingToday } };
  }
  async myState(request: Request) {
    const result = await (await this.resolve()).getMyState(requireTenantContext(request));
    return { data: { availability: result.availability, dailyLimit: result.dailyLimit, usedToday: result.usedToday, unsettledToday: result.unsettledToday, remainingToday: result.remainingToday, businessDate: result.businessDate, resetsAt: result.resetsAt.toISOString() } };
  }
  async limits(request: Request) {
    const result = await (await this.resolve()).listLimits(requireTenantContext(request), request.query.limit, request.query.cursor);
    return { data: { businessDate: result.businessDate, resetsAt: result.resetsAt.toISOString(), items: result.items.map(({ userId, name, dailyLimit, usedToday, unsettledToday, remainingToday, updatedAt }) => ({ userId, name, dailyLimit, usedToday, unsettledToday, remainingToday, updatedAt: updatedAt.toISOString() })), nextCursor: result.nextCursor } };
  }
  /**
   * L2 (§3.6) — F3a: o controller existe, mas a ROTA NÃO é registrada até a resposta P2 do dono (Emenda 1 §E1.3).
   * Lista exata de chaves: nada de resultado privado, custo, moeda, tenant, documento, nome de proprietário ou contato.
   */
  async processCalls(request: Request) {
    const result = await (await this.resolve()).listProcessCalls(requireTenantContext(request), readRouteParam(request.params.processId), request.query.limit, request.query.cursor);
    return { data: { items: result.items.map((item) => ({ id: item.id, occurredAt: item.occurredAt.toISOString(), status: item.status, source: item.source, failureReason: item.failureReason, application: item.application, contactsAdded: item.contactsAdded, partyId: item.partyId, performedBy: { userId: item.performedBy.userId, name: item.performedBy.name } })), nextCursor: result.nextCursor } };
  }
  async configureLimit(request: Request) {
    const result = await (await this.resolve()).configureDailyLimit(requireTenantContext(request), readRouteParam(request.params.userId), (request.body as Record<string, unknown> | undefined)?.daily_limit);
    return { data: { userId: result.userId, dailyLimit: result.dailyLimit } };
  }
}
