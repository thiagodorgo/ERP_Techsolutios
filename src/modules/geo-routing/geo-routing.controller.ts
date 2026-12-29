import type { Request } from "express";

import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { readRouteParam } from "../core-saas/routes/http.js";
import { GeoRoutingError, type GeoRoutingService } from "./geo-routing.service.js";
import type { RouteRequestItem } from "./geo-routing.types.js";

export type GeoRoutingServiceResolver = () => GeoRoutingService | Promise<GeoRoutingService>;

const COORDINATE_KEYS = new Set(["lat", "lng", "latitude", "longitude", "coordinates", "geometry", "position"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class GeoRoutingController {
  constructor(private readonly resolveService: GeoRoutingServiceResolver) {}

  async batch(request: Request) {
    if (containsCoordinateKey(request.body)) {
      throw new GeoRoutingError(400, "client_coordinates_not_accepted", "client_coordinates_not_accepted");
    }
    const body = asRecord(request.body);
    if (!Array.isArray(body.items)) throw new GeoRoutingError(400, "items_required", "items_required");
    if (body.items.length > 50) throw new GeoRoutingError(400, "batch_too_large", "batch_too_large");
    if (body.items.length === 0) throw new GeoRoutingError(400, "items_required", "items_required");
    const items = body.items.map(parseItem);
    const service = await this.resolveService();
    return { data: { items: await service.batch(requireTenantContext(request), items, request.query.includeTolls !== "false") } };
  }

  async getForWorkOrder(request: Request) {
    const service = await this.resolveService();
    try {
      const route = await service.getForWorkOrder(
        requireTenantContext(request),
        readRouteParam(request.params.workOrderId),
      );
      return { data: route };
    } catch (error) {
      if (error instanceof GeoRoutingError && error.statusCode === 422 && error.resourceId) {
        return {
          status: 422,
          body: { error: { code: error.code, reason: error.reason, message: error.message, workOrderId: error.resourceId } },
        };
      }
      throw error;
    }
  }
}

export function containsCoordinateKey(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(containsCoordinateKey);
  return Object.entries(value).some(([key, child]) => COORDINATE_KEYS.has(key.toLowerCase()) || containsCoordinateKey(child));
}

function parseItem(value: unknown): RouteRequestItem {
  const item = asRecord(value);
  const workOrderId = String(item.workOrderId ?? "");
  const fieldLocationUserId = item.fieldLocationUserId === undefined ? undefined : String(item.fieldLocationUserId);
  if (!UUID.test(workOrderId) || (fieldLocationUserId !== undefined && !UUID.test(fieldLocationUserId))) {
    throw new GeoRoutingError(400, "invalid_route_item", "invalid_route_item");
  }
  return { workOrderId, ...(fieldLocationUserId ? { fieldLocationUserId } : {}) };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}
