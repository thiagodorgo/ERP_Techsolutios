import { useCallback, useEffect, useRef, useState } from "react";
import { DISPATCH_STAGES } from "../../dispatches/dispatches-view.logic";
import { getDispatchFromApi } from "../../dispatches/dispatches.service";
import type { DispatchDetail, DispatchesApiContext } from "../../dispatches/dispatches.types";
import { formatAllocationRoute } from "../allocation";
import { haversineKm, isValidMapCoordinate } from "../map/mapMarkers";
import { subscribeOperationsMapEvents } from "../operations-map.service";
import type { FieldLocationItem, OperationsRouteResult } from "../operations-map.types";

export type DispatchFollowUpOptions = {
  readonly context: DispatchesApiContext;
  readonly dispatchId: string | null;
  readonly updatedAt?: string;
  /** Dados do mapa já lidos: não duplica consulta a posições nem cálculo de rotas. */
  readonly locations?: readonly FieldLocationItem[];
  readonly destination?: { readonly lat: number; readonly lng: number } | null;
  readonly route?: OperationsRouteResult;
};

/** Horas e histórico vêm exclusivamente do detalhe; campos ausentes continuam nulos. */
export function dispatchFollowUpModel(detail: DispatchDetail, options: Pick<DispatchFollowUpOptions, "locations" | "destination" | "route"> = {}, nowMs = Date.now()) {
  const approaching = ["assigned", "accepted", "on_route", "reassigned"].includes(detail.status);
  const location = approaching ? options.locations?.find(item => item.userId === detail.operatorUserId || item.operatorId === detail.operatorUserId) ?? null : null;
  const destination = options.destination;
  const distanceKm = location && destination && isValidMapCoordinate(location.latitude, location.longitude) && isValidMapCoordinate(destination.lat, destination.lng)
    ? haversineKm({ lat: location.latitude, lng: location.longitude }, destination) : null;
  const route = approaching && location && options.route?.workOrderId === detail.workOrderId ? options.route : undefined;
  const lastAssignment = detail.timeline.filter(event => event.toStatus === "assigned" || event.toStatus === "reassigned")
    .map(event => event.createdAt).filter(time => Number.isFinite(Date.parse(time))).sort().at(-1);
  const waitingSince = detail.status === "assigned" || detail.status === "reassigned"
    ? lastAssignment ?? (detail.status === "assigned" ? detail.createdAt : null) : null;
  const elapsed = (time: string | null | undefined) => time && Number.isFinite(Date.parse(time)) ? Math.max(0, nowMs - Date.parse(time)) : null;
  return {
    stages: DISPATCH_STAGES.map(stage => ({ status: stage.status, label: stage.label, time: stage.timeOf(detail) ?? null })),
    timeline: detail.timeline,
    location,
    distanceKm,
    route,
    routeLabel: approaching ? formatAllocationRoute(distanceKm, route) : null,
    positionAgeMs: elapsed(location?.capturedAt),
    positionStale: location ? location.isStale || (elapsed(location.capturedAt) ?? 0) > 15 * 60_000 : false,
    waitingSince,
    waitingMs: elapsed(waitingSince),
  };
}

export function useDispatchFollowUp(options: DispatchFollowUpOptions) {
  const { context, dispatchId, updatedAt } = options;
  const scope = JSON.stringify([context.token, context.tenantId, context.branchId, context.role, context.permissions, dispatchId]);
  const sequence = useRef(0);
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const [snapshot, setSnapshot] = useState<{ scope: string; detail: DispatchDetail | null; loading: boolean; problem: string | null; now: number } | null>(null);
  const allowed = context.permissions?.includes("field_dispatch:read") === true;
  const canFollow = allowed && context.permissions?.includes("field_location:read") === true;

  const refresh = useCallback(async () => {
    if (!dispatchId || !allowed) return;
    const mine = ++sequence.current;
    setSnapshot(previous => previous?.scope === scope ? { ...previous, loading: !previous.detail } : { scope, detail: null, loading: true, problem: null, now: Date.now() });
    const read = await getDispatchFromApi(context, dispatchId, { enrich: false });
    if (mine !== sequence.current || currentScope.current !== scope) return;
    setSnapshot(previous => ({ scope,
      detail: read.dispatch ?? (read.forbidden || read.notFound ? null : previous?.scope === scope ? previous.detail : null),
      loading: false,
      problem: read.dispatch ? null : read.notFound ? "O despacho não foi encontrado." : read.fallbackReason ?? "Não foi possível consultar o despacho.",
      now: Date.now(),
    }));
  }, [scope, allowed]);

  useEffect(() => {
    void refresh();
    return () => { sequence.current += 1; };
  }, [refresh, updatedAt]);

  useEffect(() => {
    if (!dispatchId || !allowed) return;
    // Continua ligado com SSE aberto: nem toda alteração produz evento de mapa.
    const timer = window.setInterval(() => void refresh(), 30_000);
    const unsubscribe = subscribeOperationsMapEvents(context, { onEvent: () => { void refresh(); } });
    return () => { window.clearInterval(timer); unsubscribe(); };
  }, [refresh, scope, allowed]);

  const data = snapshot?.scope === scope && allowed ? snapshot : null;
  const detail = data?.detail ?? null;
  return {
    detail,
    loading: Boolean(dispatchId && allowed && (!data || data.loading)),
    problem: data?.problem ?? null,
    refresh,
    ...(detail ? dispatchFollowUpModel(detail, { ...options, locations: canFollow ? options.locations : [], destination: canFollow ? options.destination : null, route: canFollow ? options.route : undefined }, data?.now) : {
      stages: [], timeline: [], location: null, distanceKm: null, route: undefined, routeLabel: null,
      positionAgeMs: null, positionStale: false, waitingSince: null, waitingMs: null,
    }),
  };
}
