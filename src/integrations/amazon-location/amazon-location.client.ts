import { env } from "../../config/env.js";

export type LocationPoint = readonly [longitude: number, latitude: number];

export type CalculateRouteInput = {
  readonly origin: LocationPoint;
  readonly destination: LocationPoint;
  readonly waypoints?: readonly LocationPoint[];
  readonly includeTolls: boolean;
};

export type CalculateRouteResult = {
  readonly distanceMeters: number;
  readonly durationSeconds: number;
  readonly geometry: readonly LocationPoint[];
  readonly toll?: { readonly amount: number; readonly currency: string };
};

export type AmazonLocationReason = "timeout" | "throttled" | "upstream_error" | "disabled";

export class AmazonLocationError extends Error {
  constructor(readonly reason: AmazonLocationReason) {
    super(`Amazon Location unavailable: ${reason}.`);
    this.name = "AmazonLocationError";
  }
}

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

type AmazonLocationClientOptions = {
  readonly region: string;
  readonly serverKey: string;
  readonly enabled?: boolean;
  readonly fetchImpl?: FetchLike;
  readonly timeoutMs?: number;
};

export const locationKeyValues = [env.AWS_LOCATION_SERVER_KEY].filter((value) => value.length > 0);

export class AmazonLocationClient {
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;
  private readonly enabled: boolean;

  constructor(private readonly options: AmazonLocationClientOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 3_000;
    this.enabled = options.enabled ?? true;
  }

  async calculateRoute(input: CalculateRouteInput): Promise<CalculateRouteResult> {
    const payload = {
      Origin: input.origin,
      Destination: input.destination,
      ...(input.waypoints?.length ? { Waypoints: input.waypoints } : {}),
      TravelMode: "Car",
      DepartNow: true,
      LegGeometryFormat: "Simple",
      LegAdditionalFeatures: input.includeTolls ? ["Summary", "Tolls"] : ["Summary"],
    };
    const response = await this.request("routes", "/v2/routes", payload);
    return parseRouteResponse(response, input.includeTolls);
  }

  async geocode(payload: unknown): Promise<unknown> {
    return this.request("places", "/v2/geocode", payload);
  }

  async getPlace(placeId: string): Promise<unknown> {
    return this.request("places", `/v2/place/${encodeURIComponent(placeId)}`, undefined, "GET");
  }

  async reverseGeocode(payload: unknown): Promise<unknown> {
    return this.request("places", "/v2/reverse-geocode", payload);
  }

  async autocomplete(payload: unknown): Promise<unknown> {
    return this.request("places", "/v2/autocomplete", payload);
  }

  private async request(
    service: "routes" | "places",
    path: string,
    body?: unknown,
    method = "POST",
  ): Promise<unknown> {
    if (!this.enabled || !this.options.serverKey) throw new AmazonLocationError("disabled");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const url = new URL(`https://${service}.geo.${this.options.region}.amazonaws.com${path}`);
      url.searchParams.set("key", this.options.serverKey);
      const response = await this.fetchImpl(url, {
        method,
        signal: controller.signal,
        headers: body === undefined ? undefined : { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (response.status === 429) throw new AmazonLocationError("throttled");
      if (!response.ok) throw new AmazonLocationError("upstream_error");
      return await response.json();
    } catch (error) {
      if (error instanceof AmazonLocationError) throw error;
      if (controller.signal.aborted || (error instanceof Error && error.name === "AbortError")) {
        throw new AmazonLocationError("timeout");
      }
      throw new AmazonLocationError("upstream_error");
    } finally {
      clearTimeout(timer);
    }
  }
}

function parseRouteResponse(value: unknown, includeTolls: boolean): CalculateRouteResult {
  const record = asRecord(value);
  const route = firstRecord(record.Routes ?? record.routes);
  const rawLegs = route.Legs ?? route.legs;
  const legs = Array.isArray(rawLegs) ? rawLegs.map(asRecord) : [asRecord(rawLegs)];
  const routeSummary = asRecord(route.Summary ?? route.summary);
  const geometry = readRouteGeometry(route, legs);
  const distanceMeters =
    readFinite(routeSummary.Distance ?? routeSummary.distance ?? route.Distance ?? route.distance) ??
    sumLegMetric(legs, "Distance", "distance");
  const durationSeconds =
    readFinite(routeSummary.Duration ?? routeSummary.duration ?? route.Duration ?? route.duration) ??
    sumLegMetric(legs, "Duration", "duration");
  if (geometry.length < 2 || distanceMeters === undefined || durationSeconds === undefined) {
    throw new AmazonLocationError("upstream_error");
  }
  const toll = includeTolls ? readTollTotal(route.Summary) : undefined;
  return { distanceMeters, durationSeconds, geometry, ...(toll ? { toll } : {}) };
}

function readRouteGeometry(
  route: Record<string, unknown>,
  legs: readonly Record<string, unknown>[],
): readonly LocationPoint[] {
  if (legs.length <= 1) {
    const geometry = asRecord(legs[0]?.Geometry ?? legs[0]?.geometry ?? route.Geometry ?? route.geometry);
    return readGeometry(geometry.LineString ?? geometry.lineString);
  }

  const points: LocationPoint[] = [];
  for (const leg of legs) {
    const geometry = asRecord(leg.Geometry ?? leg.geometry);
    const legPoints = readGeometry(geometry.LineString ?? geometry.lineString);
    if (legPoints.length < 2) return [];

    const previous = points.at(-1);
    const first = legPoints[0]!;
    const sharedEndpoint = previous?.[0] === first[0] && previous[1] === first[1];
    points.push(...legPoints.slice(sharedEndpoint ? 1 : 0));
  }
  return points;
}

function sumLegMetric(
  legs: readonly Record<string, unknown>[],
  field: "Distance" | "Duration",
  lowerField: "distance" | "duration",
): number | undefined {
  if (legs.length === 0) return undefined;
  let total = 0;
  for (const leg of legs) {
    const summary = asRecord(leg.Summary ?? leg.summary ?? asRecord(asRecord(leg.VehicleLegDetails).Summary).Overview);
    const metric = readFinite(summary[field] ?? summary[lowerField]);
    if (metric === undefined) return undefined;
    total += metric;
  }
  return readFinite(total);
}

/**
 * Total do pedágio da rota — AWS Routes v2: Routes[0].Summary.Tolls.Total (forma medida em 07/12/2026).
 * As praças em Legs[].VehicleLegDetails.Tolls[] NÃO são somadas: cada praça traz várias tarifas (Rates[]).
 * Sem total exato e moeda ISO, não há pedágio (ausente), nunca número inventado.
 */
function readTollTotal(summaryValue: unknown): { amount: number; currency: string } | undefined {
  const total = asRecord(asRecord(asRecord(summaryValue).Tolls).Total);
  if (total.Range === true) return undefined;
  const amount = typeof total.Value === "number" ? readFinite(total.Value) : undefined;
  const currency = typeof total.Currency === "string" ? total.Currency : "";
  if (amount === undefined || !/^[A-Z]{3}$/.test(currency)) return undefined;
  return { amount, currency };
}

function readGeometry(value: unknown): readonly LocationPoint[] {
  if (!Array.isArray(value)) return [];
  const geometry: LocationPoint[] = [];
  for (const point of value) {
    if (!Array.isArray(point) || point.length < 2) return [];
    const [longitude, latitude] = point;
    if (
      typeof longitude !== "number" || !Number.isFinite(longitude) || Math.abs(longitude) > 180 ||
      typeof latitude !== "number" || !Number.isFinite(latitude) || Math.abs(latitude) > 90
    ) return [];
    geometry.push([longitude, latitude]);
  }
  return geometry;
}

function readFinite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function firstRecord(value: unknown): Record<string, unknown> {
  return asRecord(Array.isArray(value) ? value[0] : value);
}
