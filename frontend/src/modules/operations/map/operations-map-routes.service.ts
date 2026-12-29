import { isMockMode, readFrontendEnv } from "../../../config/env";
import { apiData } from "../../../services/api/client";
import { isInServiceWorkOrderStatus } from "./operations-map.adapter";
import { findAssignedLocation } from "./map/routeLines";
import { isValidMapCoordinate } from "./map/mapMarkers";
import { MAX_ALLOCATION_ROUTE_CANDIDATES, rankAllocationCandidates, type AllocationCandidate } from "./allocation";
import type {
  FieldLocationItem, OperationsMapApiContext, OperationsMapWorkOrderPin, OperationsRouteItem, OperationsRoutePair,
} from "./operations-map.types";

export const OPERATIONS_ROUTE_REFRESH_MS = 300_000;
const MAX_BATCH_SIZE = 50;

export function backendRoutesEnabled(): boolean {
  return !isMockMode() && readFrontendEnv("VITE_AWS_LOCATION_ROUTES_ENABLED") === "true";
}

export function activeRoutePairs(
  pins: readonly OperationsMapWorkOrderPin[],
  locations: readonly FieldLocationItem[],
): OperationsRoutePair[] {
  return pins.flatMap((pin) => {
    if (!isInServiceWorkOrderStatus(pin.status) || !isValidMapCoordinate(pin.latitude, pin.longitude)) return [];
    const technician = findAssignedLocation(pin, locations);
    if (!technician?.userId || !isValidMapCoordinate(technician.latitude, technician.longitude)) return [];
    return [{ workOrderId: pin.id, fieldLocationUserId: technician.userId }];
  });
}

export function allocationRoutePairs(workOrderId: string, candidates: readonly AllocationCandidate[]): OperationsRoutePair[] {
  return rankAllocationCandidates(candidates, "nearest", false)
    .filter((candidate) => candidate.distanceKm !== null && candidate.location.userId)
    .slice(0, MAX_ALLOCATION_ROUTE_CANDIDATES)
    .map((candidate) => ({ workOrderId, fieldLocationUserId: candidate.location.userId! }));
}

export async function postOperationsMapRoutes(
  context: OperationsMapApiContext,
  items: readonly OperationsRoutePair[],
  options: { signal?: AbortSignal; chosen?: boolean } = {},
): Promise<OperationsRouteItem[]> {
  const results: OperationsRouteItem[] = [];
  const path = options.chosen ? "/operations/map/routes" : "/operations/map/routes?includeTolls=false";
  for (let offset = 0; offset < items.length; offset += MAX_BATCH_SIZE) {
    const batch = items.slice(offset, offset + MAX_BATCH_SIZE).map(({ workOrderId, fieldLocationUserId }) => ({
      workOrderId, fieldLocationUserId,
    }));
    const response = await apiData<{ items: OperationsRouteItem[] }>(path, {
      ...context, signal: options.signal, method: "POST", body: { items: batch },
    });
    results.push(...response.items);
  }
  return results;
}
