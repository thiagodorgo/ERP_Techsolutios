import type { Request } from "express";
import { requireTenantContext } from "../../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../../core-saas/routes/http.js";
import type { ExternalLookupService } from "./external-lookup.service.js";
import type { ExternalVehicleLookupService } from "./external-vehicle-lookup.service.js";
import { ExternalLookupError } from "./external-lookup.types.js";

export type ExternalLookupServiceResolver = () => Promise<ExternalLookupService>;
export type ExternalVehicleLookupServiceResolver = () => Promise<ExternalVehicleLookupService>;

export class ExternalLookupController {
  constructor(
    private readonly resolve: ExternalLookupServiceResolver,
    private readonly resolveVehicle?: ExternalVehicleLookupServiceResolver,
  ) {}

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

  async processCalls(request: Request) {
    const result = await (await this.resolve()).listProcessCalls(requireTenantContext(request), readRouteParam(request.params.processId), request.query.limit, request.query.cursor);
    return { data: { items: result.items.map((item) => ({ id: item.id, occurredAt: item.occurredAt.toISOString(), status: item.status, source: item.source, failureReason: item.failureReason, application: item.application, contactsAdded: item.contactsAdded, partyId: item.partyId, performedBy: { userId: item.performedBy.userId, name: item.performedBy.name } })), nextCursor: result.nextCursor } };
  }

  async configureLimit(request: Request) {
    const result = await (await this.resolve()).configureDailyLimit(requireTenantContext(request), readRouteParam(request.params.userId), (request.body as Record<string, unknown> | undefined)?.daily_limit);
    return { data: { userId: result.userId, dailyLimit: result.dailyLimit } };
  }

  // ---- Vehicle lookup ----

  async lookupVehicle(request: Request) {
    if (!this.resolveVehicle) throw new ExternalLookupError(503, "EXTERNAL_LOOKUP_UNAVAILABLE", "provider_unavailable", "External lookup is temporarily unavailable.");
    const svc = await this.resolveVehicle();
    const body = request.body as Record<string, unknown> | undefined;
    const clientActionId = typeof body?.client_action_id === "string" ? body.client_action_id : "";
    const actor = requireTenantContext(request);
    const result = await svc.lookupVehicle(actor, readRouteParam(request.params.processId), clientActionId);
    return {
      status: 201,
      data: { id: result.id, lookupKind: "VEHICLE",
        status: result.status,
        source: result.source,
        occurredAt: result.occurredAt.toISOString(),
        vehicleApplication: result.vehicleApplication,
        filledFields: result.filledFields,
        vehicle: result.vehicle,
        restrictions: result.restrictions,
        observedAt: result.observedAt?.toISOString() ?? null,
        remainingToday: result.remainingToday,
        ...(actor.permissions.includes("parties:external_lookup") ? { unitCost: result.unitCost, currency: result.currency } : {}),
      },
    };
  }

  async listVehicleCalls(request: Request) {
    if (!this.resolveVehicle) throw new ExternalLookupError(503, "EXTERNAL_LOOKUP_UNAVAILABLE", "provider_unavailable", "External lookup is temporarily unavailable.");
    const svc = await this.resolveVehicle();
    const actor = requireTenantContext(request);
    const canConsult = actor.permissions.includes("parties:external_lookup");
    const result = await svc.listVehicleCalls(actor, readRouteParam(request.params.processId), request.query.limit, request.query.cursor);
    return {
      data: {
        items: result.items.map((item) => {
          const summary = {
            id: item.id, source: item.source, occurredAt: item.occurredAt.toISOString(),
            observedAt: item.observedAt?.toISOString() ?? null,
          };
          if (!canConsult) return summary;
          return {
            ...summary,
            status: item.status,
            failureReason: item.failureReason,
            vehicleApplication: item.vehicleApplication,
            filledFields: item.filledFields,
            vehicle: item.vehicle,
            restrictions: item.restrictions,
            performedBy: { userId: item.performedBy.userId, name: item.performedBy.name },
            unitCost: item.unitCost,
            currency: item.currency,
          };
        }),
        nextCursor: result.nextCursor,
      },
    };
  }
}
