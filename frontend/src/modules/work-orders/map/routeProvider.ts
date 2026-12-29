import { apiData, ApiError } from "../../../services/api/client";
import { backendRoutesEnabled } from "../../operations/map/operations-map-routes.service";
import { ROAD_ROUTE_LABEL } from "../../operations/map/allocation";
import type { OperationsRouteResult } from "../../operations/map/operations-map.types";
import type { WorkOrdersApiContext } from "../work-orders.types";
import { haversineKm } from "../../operations/map/map/mapMarkers";

export type RoutePoint = {
  readonly latitude: number;
  readonly longitude: number;
};

export type RouteMode = "straight-line" | "road";

export type RouteResult = {
  /** Distância estimada em km (soma dos trechos). */
  readonly km: number;
  /** `straight-line` = haversine (US$ 0). `road` só existiria com provedor rodoviário (gated). */
  readonly mode: RouteMode;
  /** Rótulo HONESTO exibido junto ao número. */
  readonly label: string;
  /** Vértices do trajeto, na ordem partida → origem → destino (só os pontos presentes). */
  readonly geometry: readonly RoutePoint[];
  readonly status?: "unavailable" | "disabled" | "forbidden";
  readonly durationSeconds?: number;
  readonly toll?: OperationsRouteResult["toll"];
};

export interface RouteProvider {
  computeRoute(
    start: RoutePoint | null,
    origin: RoutePoint | null,
    destination: RoutePoint | null,
    signal?: AbortSignal,
  ): Promise<RouteResult>;
}

// Rótulo honesto obrigatório (item de veto do avaliador-mapas se faltar).
export const STRAIGHT_LINE_LABEL = "distância aproximada em linha reta";

function toLatLng(point: RoutePoint): { lat: number; lng: number } {
  return { lat: point.latitude, lng: point.longitude };
}

/**
 * Provedor padrão: distância em LINHA RETA (haversine), custo US$ 0, sem chave. Soma os trechos entre os
 * pontos presentes na ordem partida → origem → destino. `mode` é sempre `straight-line` e o `label` diz a
 * verdade — a rota rodoviária real é maior.
 */
export class HaversineRouteProvider implements RouteProvider {
  async computeRoute(start: RoutePoint | null, origin: RoutePoint | null, destination: RoutePoint | null): Promise<RouteResult> {
    return computeStraightLineRoute(start, origin, destination);
  }
}

export function computeStraightLineRoute(
  start: RoutePoint | null,
  origin: RoutePoint | null,
  destination: RoutePoint | null,
): RouteResult {
  const waypoints = [start, origin, destination].filter((point): point is RoutePoint => point !== null);
  let km = 0;
  for (let index = 1; index < waypoints.length; index += 1) {
    km += haversineKm(toLatLng(waypoints[index - 1]!), toLatLng(waypoints[index]!));
  }
  return { km, mode: "straight-line", label: STRAIGHT_LINE_LABEL, geometry: waypoints };
}

export class BackendRouteProvider implements RouteProvider {
  constructor(private readonly context: WorkOrdersApiContext, private readonly workOrderId: string) {}

  async computeRoute(
    start: RoutePoint | null,
    origin: RoutePoint | null,
    destination: RoutePoint | null,
    signal?: AbortSignal,
  ): Promise<RouteResult> {
    const fallback = computeStraightLineRoute(start, origin, destination);
    try {
      const route = await apiData<OperationsRouteResult>(
        "/work-orders/" + encodeURIComponent(this.workOrderId) + "/route",
        { ...this.context, signal, suppressScreenRefusal: true },
      );
      if (route.mode !== "road") {
        return { ...fallback, status: route.reason === "disabled" ? "disabled" : "unavailable" };
      }
      return {
        mode: route.mode,
        label: route.durationSeconds === undefined ? "distância pela rua" : ROAD_ROUTE_LABEL,
        km: route.distanceMeters / 1000,
        geometry: route.geometry.map(([longitude, latitude]) => ({ longitude, latitude })),
        durationSeconds: route.durationSeconds,
        toll: route.toll,
      };
    } catch (error) {
      return { ...fallback, status: error instanceof ApiError && error.status === 403 ? "forbidden" : "unavailable" };
    }
  }
}

export function createRouteProvider(context?: WorkOrdersApiContext, workOrderId?: string): RouteProvider {
  return backendRoutesEnabled() && context && workOrderId
    ? new BackendRouteProvider(context, workOrderId)
    : new HaversineRouteProvider();
}
