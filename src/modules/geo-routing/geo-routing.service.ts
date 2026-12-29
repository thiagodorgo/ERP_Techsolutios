import { capForActiveYards } from "./active-yard-cap.js";
import type { YardRepository } from "../yard/yard.repository.js";
import { env } from "../../config/env.js";
import { deriveBusinessDate, endOfBusinessDay } from "../../config/business-time.js";
import { getRedisClient, type RedisClient } from "../../infra/redis/redis.client.js";
import {
  AmazonLocationClient,
  AmazonLocationError,
  type CalculateRouteResult,
} from "../../integrations/amazon-location/index.js";
import { haversineMeters } from "../telemetry/haversine.js";
import { createDefaultFieldLocationService } from "../field-location/field-location.service.js";
import { createDefaultWorkOrderService } from "../work-orders/work-order.service.js";
import type {
  GeoRoutingActor,
  RouteBatchResponse,
  RouteEndpoints,
  RouteItemError,
  RouteKind,
  RoutePoint,
  RouteReason,
  RouteRequestItem,
  RouteResult,
} from "./geo-routing.types.js";

export const MAX_ROUTE_VERTICES = 300;
export const TOLL_ONLY_ON_CHOSEN_ROUTE = true;

export type RedisCommands = Pick<RedisClient, "command">;
export type RouteEndpointLoader = (
  actor: GeoRoutingActor,
  workOrderId: string,
  fieldLocationUserId?: string,
) => Promise<RouteEndpoints | null>;

export type GeoRoutingServiceOptions = {
  readonly yards: Pick<YardRepository, "listYards">;
  readonly client: Pick<AmazonLocationClient, "calculateRoute">;
  readonly redis: RedisCommands;
  readonly loadEndpoints: RouteEndpointLoader;
  readonly enabled: boolean;
  readonly routeTenantCap: number;
  readonly routeGlobalCap: number;
  readonly tollTenantCap: number;
  readonly tollGlobalCap: number;
  readonly now?: () => Date;
};

export class GeoRoutingService {
  private readonly now: () => Date;

  constructor(private readonly options: GeoRoutingServiceOptions) {
    this.now = options.now ?? (() => new Date());
  }

  async batch(actor: GeoRoutingActor, items: readonly RouteRequestItem[], allowTolls = true): Promise<RouteBatchResponse> {
    const results = [];
    for (const item of items) {
      try {
        results.push(await this.calculate(actor, item, false, allowTolls));
      } catch (error) {
        results.push(routeItemError(item.workOrderId, error));
      }
    }
    return results;
  }

  async getForWorkOrder(actor: GeoRoutingActor, workOrderId: string): Promise<RouteResult> {
    const result = await this.calculate(actor, { workOrderId }, true);
    if ("error" in result) throw new GeoRoutingError(422, result.error, result.error, "GEO_ROUTING_ERROR", workOrderId);
    return result;
  }

  private async calculate(
    actor: GeoRoutingActor,
    item: RouteRequestItem,
    chosenSurface: boolean,
    allowTolls = true,
  ): Promise<RouteResult | RouteItemError> {
    const endpoints = await this.options.loadEndpoints(actor, item.workOrderId, item.fieldLocationUserId);
    if (!endpoints) return { workOrderId: item.workOrderId, error: "not_found" };
    if (!endpoints.start) return { workOrderId: item.workOrderId, error: "start_point_unavailable" };
    if (!endpoints.destination) return { workOrderId: item.workOrderId, error: "destination_unavailable" };

    const via = chosenSurface && endpoints.finalDestination ? endpoints.destination : undefined;
    const destination = via ? endpoints.finalDestination! : endpoints.destination;
    const isAssignedPair = Boolean(
      item.fieldLocationUserId &&
        endpoints.assignedFieldLocationUserId &&
        item.fieldLocationUserId === endpoints.assignedFieldLocationUserId,
    );
    const includeTolls = allowTolls && TOLL_ONLY_ON_CHOSEN_ROUTE && (chosenSurface || isAssignedPair);
    const kind: RouteKind = includeTolls ? "toll" : "route";
    if (!this.options.enabled) {
      return straightLineFallback(item.workOrderId, endpoints.start, destination, "disabled", this.now(), via);
    }

    const now = this.now();
    const key = routeCacheKey(actor.tenantId, kind, endpoints.start, destination, now, via);
    try {
      const cached = await readCachedRoute(this.options.redis, key);
      if (cached) return { ...cached, workOrderId: item.workOrderId };

      const perYardCap = kind === "toll" ? this.options.tollTenantCap : this.options.routeTenantCap;
      const tenantCap = await capForActiveYards(this.options.yards, actor.tenantId, perYardCap);
      const globalCap = kind === "toll" ? this.options.tollGlobalCap : this.options.routeGlobalCap;
      if (!(await consumeDailyCap(this.options.redis, actor.tenantId, kind, tenantCap, now))) {
        return straightLineFallback(item.workOrderId, endpoints.start, destination, "daily_cap", now, via);
      }
      if (!(await consumeDailyCap(this.options.redis, "global", kind, globalCap, now))) {
        return straightLineFallback(item.workOrderId, endpoints.start, destination, "daily_cap", now, via);
      }
    } catch {
      return straightLineFallback(item.workOrderId, endpoints.start, destination, "daily_cap", now, via);
    }

    try {
      const calculated = await this.options.client.calculateRoute({
        origin: endpoints.start,
        destination,
        ...(via ? { waypoints: [via] } : {}),
        includeTolls,
      });
      const result = roadResult(item.workOrderId, calculated, now, includeTolls);
      try {
        await this.options.redis.command("SET", key, JSON.stringify(result), "EX", "300");
      } catch {
        // A resposta atual já foi calculada; falha de cache não transforma sucesso em erro.
      }
      return result;
    } catch (error) {
      const reason = error instanceof AmazonLocationError ? error.reason : "upstream_error";
      return straightLineFallback(item.workOrderId, endpoints.start, destination, reason, now, via);
    }
  }
}

export class GeoRoutingError extends Error {
  constructor(
    readonly statusCode: number,
    readonly reason: string,
    message: string,
    readonly code = "GEO_ROUTING_ERROR",
    readonly resourceId?: string,
  ) {
    super(message);
    this.name = "GeoRoutingError";
  }
}

export function routeCacheKey(
  tenantId: string,
  kind: RouteKind,
  start: RoutePoint,
  destination: RoutePoint,
  now: Date,
  via?: RoutePoint,
): string {
  const cell = (point: RoutePoint) => `${Math.round(point[0] * 1_000)}:${Math.round(point[1] * 1_000)}`;
  const windowStart = Math.floor(now.getTime() / 300_000);
  return `geo-route:${tenantId}:${kind}:${cell(start)}:${cell(destination)}:${via ? cell(via) + ":" : ""}${windowStart}`;
}

export async function readCachedRoute(redis: RedisCommands, key: string): Promise<RouteResult | null> {
  const value = await redis.command("GET", key);
  if (typeof value !== "string") return null;
  try {
    const parsed = JSON.parse(value) as RouteResult;
    return parsed && (parsed.mode === "road" || parsed.mode === "straight-line") ? parsed : null;
  } catch {
    return null;
  }
}

export async function consumeDailyCap(
  redis: RedisCommands,
  scopeKey: string,
  kind: RouteKind | "geocode" | "autocomplete" | "reverse_geocode",
  cap: number,
  now: Date,
): Promise<boolean> {
  if (!Number.isInteger(cap) || cap <= 0) return false;
  const key = `geo-route-cap:${deriveBusinessDate(now)}:${scopeKey}:${kind}`;
  const ttlSeconds = Math.max(1, Math.ceil((endOfBusinessDay(now).getTime() + 1 - now.getTime()) / 1_000));
  const raw = await redis.command(
    "EVAL",
    "local value=redis.call('INCR',KEYS[1]); if value==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]); end; return value",
    "1",
    key,
    String(ttlSeconds),
  );
  const count = Number(raw);
  if (raw === null || raw === "" || !Number.isInteger(count) || count < 1) throw new Error("invalid counter response");
  return count <= cap;
}

export function straightLineFallback(
  workOrderId: string,
  start: RoutePoint,
  destination: RoutePoint,
  reason: RouteReason,
  now: Date,
  via?: RoutePoint,
): RouteResult {
  const distance = (from: RoutePoint, to: RoutePoint) =>
    haversineMeters({ lat: from[1], lng: from[0] }, { lat: to[1], lng: to[0] });
  return {
    workOrderId,
    mode: "straight-line",
    reason,
    distanceMeters: Math.round(via ? distance(start, via) + distance(via, destination) : distance(start, destination)),
    geometry: via ? [start, via, destination] : [start, destination],
    computedAt: now.toISOString(),
  };
}

export function simplifyLineString(points: readonly RoutePoint[]): readonly RoutePoint[] {
  if (points.length <= MAX_ROUTE_VERTICES) return [...points];
  const longitudes = points.map((point) => point[0]);
  const latitudes = points.map((point) => point[1]);
  const span = Math.max(
    Number.EPSILON,
    Math.hypot(
      Math.max(...longitudes) - Math.min(...longitudes),
      Math.max(...latitudes) - Math.min(...latitudes),
    ),
  );
  let simplified = douglasPeucker(points, span / 1_000);
  if (simplified.length > MAX_ROUTE_VERTICES) {
    const step = (points.length - 1) / (MAX_ROUTE_VERTICES - 1);
    simplified = Array.from({ length: MAX_ROUTE_VERTICES }, (_, index) => points[Math.round(index * step)]!);
  }
  simplified[0] = points[0]!;
  simplified[simplified.length - 1] = points[points.length - 1]!;
  return simplified;
}

export const loadRouteEndpointsForTenant: RouteEndpointLoader = async (
  actor,
  workOrderId,
  fieldLocationUserId,
) => {
  const workOrders = await createDefaultWorkOrderService();
  const workOrder = await workOrders.getForRead(actor, workOrderId);
  const operatorUserId = fieldLocationUserId ?? workOrder.assignedUserId;
  const destination = validPoint(workOrder.serviceLongitude, workOrder.serviceLatitude);
  if (!operatorUserId) {
    return { destination, assignedFieldLocationUserId: workOrder.assignedUserId };
  }
  const fieldLocations = await createDefaultFieldLocationService();
  const position = await fieldLocations.latestLiveForOperator(actor, operatorUserId);
  return {
    start: validPoint(position?.longitude, position?.latitude),
    finalDestination: validPoint(workOrder.destinationLongitude, workOrder.destinationLatitude),
    destination,
    assignedFieldLocationUserId: workOrder.assignedUserId,
  };
};

export function createDefaultGeoRoutingService(): GeoRoutingService {
  return new GeoRoutingService({
    yards: { async listYards(input) {
      const yards = env.CORE_SAAS_PERSISTENCE === "prisma"
        ? await (await import("../yard/yard-prisma.repository.js")).createPrismaYardRepository()
        : (await import("../yard/yard.service.js")).getMemoryYardRepositoryForTests();
      return yards.listYards(input);
    } },
    client: new AmazonLocationClient({
      region: env.AWS_LOCATION_REGION,
      serverKey: env.AWS_LOCATION_SERVER_KEY,
      enabled: env.AWS_LOCATION_ROUTES_ENABLED,
    }),
    redis: getRedisClient(),
    loadEndpoints: loadRouteEndpointsForTenant,
    enabled: env.AWS_LOCATION_ROUTES_ENABLED,
    routeTenantCap: env.AWS_LOCATION_CAP_ROUTES_PER_TENANT_DAY,
    routeGlobalCap: env.AWS_LOCATION_CAP_ROUTES_GLOBAL_DAY,
    tollTenantCap: env.AWS_LOCATION_CAP_TOLL_ROUTES_PER_TENANT_DAY,
    tollGlobalCap: env.AWS_LOCATION_CAP_TOLL_ROUTES_GLOBAL_DAY,
  });
}

function routeItemError(workOrderId: string, error: unknown): RouteItemError {
  if (isStatus(error, 404)) return { workOrderId, error: "not_found" };
  throw error;
}

function isStatus(error: unknown, statusCode: number): boolean {
  return Boolean(error && typeof error === "object" && "statusCode" in error && error.statusCode === statusCode);
}

function roadResult(
  workOrderId: string,
  result: CalculateRouteResult,
  now: Date,
  includeTolls: boolean,
): RouteResult {
  return {
    workOrderId,
    mode: "road",
    distanceMeters: result.distanceMeters,
    durationSeconds: result.durationSeconds,
    geometry: simplifyLineString(result.geometry),
    computedAt: now.toISOString(),
    ...(includeTolls && result.toll ? { toll: result.toll } : {}),
  };
}

function validPoint(longitude: unknown, latitude: unknown): RoutePoint | undefined {
  const lng = Number(longitude);
  const lat = Number(latitude);
  return Number.isFinite(lng) && Number.isFinite(lat) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
    ? [lng, lat]
    : undefined;
}

function douglasPeucker(points: readonly RoutePoint[], tolerance: number): RoutePoint[] {
  if (points.length <= 2) return [...points];
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const segments: Array<readonly [number, number]> = [[0, points.length - 1]];

  while (segments.length > 0) {
    const [startIndex, endIndex] = segments.pop()!;
    let maxDistance = 0;
    let splitIndex = -1;
    const start = points[startIndex]!;
    const end = points[endIndex]!;
    for (let index = startIndex + 1; index < endIndex; index += 1) {
      const distance = perpendicularDistance(points[index]!, start, end);
      if (distance > maxDistance) {
        maxDistance = distance;
        splitIndex = index;
      }
    }
    if (splitIndex < 0 || maxDistance <= tolerance) continue;
    keep[splitIndex] = 1;
    segments.push([startIndex, splitIndex], [splitIndex, endIndex]);
  }

  return points.filter((_point, index) => keep[index] === 1);
}

function perpendicularDistance(point: RoutePoint, start: RoutePoint, end: RoutePoint): number {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  if (dx === 0 && dy === 0) return Math.hypot(point[0] - start[0], point[1] - start[1]);
  return Math.abs(dy * point[0] - dx * point[1] + end[0] * start[1] - end[1] * start[0]) / Math.hypot(dx, dy);
}
