import { createLogger } from "../../../infra/logging/logger.js";
import { canAccessScopedResource, resolveActorAccessScope, type UserAccessScopeReader } from "../../core-saas/access-scope/user-access-scope.js";
import type { ExternalLookupActor } from "./external-lookup.types.js";
import { ExternalLookupError, ExternalLookupReservationSettledError } from "./external-lookup.types.js";
import type { ExtendedExternalLookupRepository } from "./external-vehicle-lookup.types.js";
import type { VehicleRegistryProvider, VehicleRegistryLookupResult } from "./external-lookup.types.js";
import type { VehicleRegistryVehicleResult, VehicleLookupOutput, VehicleLookupCallPage } from "./external-vehicle-lookup.types.js";

const logger = createLogger();

export class ExternalVehicleLookupService {
  constructor(
    private readonly repository: ExtendedExternalLookupRepository,
    private readonly provider: VehicleRegistryProvider,
    private readonly accessScopes: UserAccessScopeReader,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async lookupVehicle(actor: ExternalLookupActor, processIdValue: string, clientActionIdValue: string): Promise<VehicleLookupOutput> {
    const processId = parseUuid(processIdValue, "processId");
    const clientActionId = parseUuid(clientActionIdValue, "client_action_id");

    const context = await this.repository.getVehicleContext(actor.tenantId, processId);
    if (!context) throw new ExternalLookupError(404, "IMPOUND_PROCESS_NOT_FOUND", "not_found", "Process was not found.");

    const scope = await resolveActorAccessScope(this.accessScopes, actor);
    if (!canAccessScopedResource(scope, { yardId: context.yardId, authorityId: context.authorityId })) {
      throw new ExternalLookupError(403, "EXTERNAL_LOOKUP_SCOPE_FORBIDDEN", "scope_forbidden", "The process is outside the actor access scope.");
    }

    if (context.status === "IN_REMOVAL") {
      throw new ExternalLookupError(409, "IMPOUND_PROCESS_NOT_CONFIRMED", "process_not_confirmed", "The process is not confirmed.");
    }
    if (!context.plate) {
      throw new ExternalLookupError(422, "EXTERNAL_LOOKUP_PLATE_REQUIRED", "plate_required", "The process has no valid plate for external lookup.");
    }

    // Check provider ready
    if (!this.provider.ready) {
      throw new ExternalLookupError(503, "EXTERNAL_LOOKUP_UNAVAILABLE", "provider_unavailable", "External lookup is temporarily unavailable.");
    }

    const reservation = await this.repository.reserve(actor.tenantId, actor.userId, this.now(), context.processId, clientActionId);

    const common = {
      tenantId: actor.tenantId,
      userId: actor.userId,
      processId: context.processId,
      source: this.provider.source,
      unitCost: this.provider.vehicleUnitCost,
      currency: this.provider.currency,
      reservation,
      clientActionId,
    };

    let result: VehicleRegistryVehicleResult;
    try {
      result = await this.provider.lookupVehicleByPlate(context.plate);
    } catch (error) {
      await this.repository.recordFailure(
        { ...common, lookupKind: "VEHICLE" },
        safeFailureReason(error),
      );
      throw new ExternalLookupError(503, "EXTERNAL_LOOKUP_UNAVAILABLE", "provider_unavailable", "External lookup is temporarily unavailable.");
    }

    let vehicleApplication: "FILLED" | "NO_EMPTY_FIELD" | "NOT_APPLIED" | null = null;
    let filledFields: readonly string[] | null = null;
    let vehicle = null;
    let restrictions = null;
    let observedAt = null;

    try {
      const recorded = await this.repository.recordVehicleResult({ ...common, result });
      vehicleApplication = recorded.vehicleApplication;
      filledFields = recorded.filledFields;
      vehicle = recorded.vehicle;
      restrictions = recorded.restrictions;
      observedAt = recorded.observedAt;
      return {
        id: recorded.id,
        lookupKind: "VEHICLE",
        status: recorded.status,
        source: recorded.source,
        occurredAt: recorded.occurredAt,
        vehicleApplication,
        filledFields,
        vehicle,
        restrictions,
        observedAt,
        remainingToday: reservation.remaining,
      };
    } catch (error) {
      if (error instanceof ExternalLookupReservationSettledError) throw error;
      try {
        const fallback = await this.repository.recordUnappliedVehicleResult({ ...common, result });
        vehicleApplication = fallback.vehicleApplication;
        vehicle = fallback.vehicle;
        restrictions = fallback.restrictions;
        observedAt = fallback.observedAt;
      } catch (fallbackError) {
        logger.warn({ reservationId: reservation.id, fallback: fallbackError instanceof ExternalLookupError ? fallbackError.reason : "persistence_error" }, "external vehicle lookup result not recorded");
      }
      throw error;
    }
  }

  async listVehicleCalls(actor: ExternalLookupActor, processIdValue: string, limitValue: unknown, cursorValue: unknown): Promise<VehicleLookupCallPage> {
    const processId = parseUuid(processIdValue, "processId");
    const page = parsePage(limitValue, cursorValue, 20, 100);

    const context = await this.repository.getVehicleContext(actor.tenantId, processId);
    if (!context) throw new ExternalLookupError(404, "IMPOUND_PROCESS_NOT_FOUND", "not_found", "Process was not found.");

    const scope = await resolveActorAccessScope(this.accessScopes, actor);
    if (!canAccessScopedResource(scope, { yardId: context.yardId, authorityId: context.authorityId })) {
      throw new ExternalLookupError(403, "EXTERNAL_LOOKUP_SCOPE_FORBIDDEN", "scope_forbidden", "The process is outside the actor access scope.");
    }

    return this.repository.listVehicleCallsByProcess(actor.tenantId, context.processId, page);
  }
}

function parseUuid(value: string, field: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new ExternalLookupError(422, "VALIDATION_ERROR", "invalid_" + field, field + " must be a UUID.");
  }
  return value;
}

function parsePage(limitValue: unknown, cursorValue: unknown, fallback: number, maximum: number) {
  const limit = limitValue === undefined ? fallback : Number(limitValue);
  if (!Number.isInteger(limit) || limit < 1 || limit > maximum) throw new ExternalLookupError(422, "VALIDATION_ERROR", "invalid_limit", "limit must be an integer from 1 to " + maximum + ".");
  if (cursorValue !== undefined && (typeof cursorValue !== "string" || !cursorValue)) throw new ExternalLookupError(422, "VALIDATION_ERROR", "invalid_cursor", "cursor must be a non-empty string.");
  return { limit, ...(typeof cursorValue === "string" ? { cursor: cursorValue } : {}) };
}

function safeFailureReason(error: unknown): string {
  if (error instanceof Error && /timeout/i.test(error.name)) return "timeout";
  return "provider_unavailable";
}
