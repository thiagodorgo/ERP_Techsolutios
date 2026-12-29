import type { Permission, Role } from "../core-saas/permissions/catalog.js";

export type RouteMode = "road" | "straight-line";
export type RouteReason = "timeout" | "throttled" | "upstream_error" | "disabled" | "daily_cap";
export type RouteKind = "route" | "toll";
export type RoutePoint = readonly [longitude: number, latitude: number];

export type GeoRoutingActor = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

export type RouteRequestItem = {
  readonly workOrderId: string;
  readonly fieldLocationUserId?: string;
};

export type RouteResult = {
  readonly workOrderId: string;
  readonly mode: RouteMode;
  readonly distanceMeters: number;
  readonly durationSeconds?: number;
  readonly geometry: readonly RoutePoint[];
  readonly computedAt: string;
  readonly reason?: RouteReason;
  readonly toll?: { readonly amount: number; readonly currency: string };
};

export type RouteItemError = {
  readonly workOrderId: string;
  readonly error: "not_found" | "start_point_unavailable" | "destination_unavailable";
};

export type RouteBatchResponse = readonly (RouteResult | RouteItemError)[];

export type RouteEndpoints = {
  readonly start?: RoutePoint;
  readonly finalDestination?: RoutePoint;
  readonly destination?: RoutePoint;
  readonly assignedFieldLocationUserId?: string;
};
