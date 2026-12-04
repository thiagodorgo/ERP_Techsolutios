import type { Request } from "express";
import { requireTenantContext } from "../../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../../core-saas/routes/http.js";
import type { ExternalLookupService } from "./external-lookup.service.js";

export type ExternalLookupServiceResolver = () => Promise<ExternalLookupService>;
export class ExternalLookupController {
  constructor(private readonly resolve: ExternalLookupServiceResolver) {}
  async lookupOwner(request: Request) {
    const result = await (await this.resolve()).lookupOwner(requireTenantContext(request), readRouteParam(request.params.processId));
    return { status: 201, data: { id: result.id, status: result.status, source: result.source, occurredAt: result.occurredAt.toISOString(), partyId: result.partyId ?? null, partyCreated: result.partyCreated, contactsAdded: result.contactsAdded, ownerSuggestion: result.ownerSuggestion ? { partyId: result.ownerSuggestion.partyId, reason: result.ownerSuggestion.reason, externalDocumentType: result.ownerSuggestion.externalDocumentType, externalDocumentMasked: result.ownerSuggestion.externalDocumentMasked, externalDisplayNameMasked: result.ownerSuggestion.externalDisplayNameMasked } : null, remainingToday: result.remainingToday } };
  }
  async configureLimit(request: Request) {
    const result = await (await this.resolve()).configureDailyLimit(requireTenantContext(request), readRouteParam(request.params.userId), (request.body as Record<string, unknown> | undefined)?.daily_limit);
    return { data: { userId: result.userId, dailyLimit: result.dailyLimit } };
  }
}
