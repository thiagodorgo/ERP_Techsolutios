import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { isMockMode } from "../../../config/env";
import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { getLatestFieldLocations, subscribeOperationsMapEvents } from "./operations-map.service";
import { useMapRemovals } from "./hooks/useMapRemovals";
import { buildMapCalls, groupMapCalls } from "./map-calls.logic";
import { getOperationalVehiclePositions, type VehiclePositionLayer } from "./vehicle-assignments.service";
import type { OperationsMapData, OperationsMapRealtimeState, OperationsMapRealtimeStatus } from "./operations-map.types";

import { OPERATIONS_ROUTE_REFRESH_MS, postOperationsMapRoutes } from "./operations-map-routes.service";
import type { OperationsMapApiContext, OperationsRouteItem, OperationsRoutePair } from "./operations-map.types";

type RouteEntry = {
  readonly item?: OperationsRouteItem;
  readonly nextAt?: number;
  readonly failed?: boolean;
};

export function useOperationsMapRoutes(
  context: OperationsMapApiContext,
  pairs: readonly OperationsRoutePair[],
  enabled: boolean,
  options: { periodic?: boolean; chosen?: boolean } = {},
) {
  const { periodic, chosen } = options;
  const key = enabled ? JSON.stringify(pairs) : "[]";
  const requested = useMemo(() => (JSON.parse(key) as OperationsRoutePair[]).map((pair) => ({
    pair,
    routeKey: JSON.stringify([pair.workOrderId, pair.fieldLocationUserId]),
  })), [key]);
  const scope = useMemo(() => ({
    context, chosen, enabled, entries: new Map<string, RouteEntry>(),
  }), [context, chosen, enabled]);
  const controllerRef = useRef<AbortController | undefined>(undefined);
  const [snapshot, setSnapshot] = useState<{
    scope: typeof scope;
    entries: ReadonlyMap<string, RouteEntry>;
  }>();

  useEffect(() => {
    const controller = new AbortController();
    controllerRef.current = controller;
    return () => {
      controller.abort();
      scope.entries.clear();
    };
  }, [scope]);

  useEffect(() => {
    const controller = controllerRef.current;
    if (!scope.enabled || !requested.length || !controller) return;
    const { signal } = controller;
    const { entries } = scope;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const publish = () => setSnapshot({ scope, entries: new Map(entries) });

    async function refreshRoutes(due: typeof requested) {
      for (const { routeKey } of due) entries.set(routeKey, { item: entries.get(routeKey)?.item });
      publish();
      let result: OperationsRouteItem[] | undefined;
      try {
        result = await postOperationsMapRoutes(scope.context, due.map(({ pair }) => pair), { signal, chosen: scope.chosen });
      } catch {
        // A tela mantém o fallback e a tentativa seguinte respeita a mesma cadência.
      }
      if (signal.aborted) return;
      const nextAt = performance.now() + OPERATIONS_ROUTE_REFRESH_MS;
      due.forEach(({ routeKey }, index) => {
        entries.set(routeKey, { item: result?.[index], nextAt, failed: !result });
      });
      publish();
    }

    function schedule() {
      const now = performance.now();
      const activeKeys = new Set(requested.map(({ routeKey }) => routeKey));
      for (const [routeKey, entry] of entries) {
        if (!activeKeys.has(routeKey) && entry.nextAt !== undefined && entry.nextAt <= now) entries.delete(routeKey);
      }
      const due = requested.filter(({ routeKey }) => {
        const entry = entries.get(routeKey);
        return !entry || (entry.nextAt !== undefined && entry.nextAt <= now);
      });
      if (due.length) {
        void refreshRoutes(due);
      } else if (periodic) {
        const nextAt = Math.min(...requested.map(({ routeKey }) => entries.get(routeKey)?.nextAt ?? Infinity));
        if (Number.isFinite(nextAt)) timer = setTimeout(schedule, Math.ceil(nextAt - now));
      }
    }

    schedule();
    return () => clearTimeout(timer);
  }, [periodic, requested, scope, snapshot]);

  return useMemo(() => {
    const entries = requested.map(({ routeKey }) =>
      snapshot?.scope === scope ? snapshot.entries.get(routeKey) : undefined,
    );
    const items = entries.map((entry) => entry?.item);
    if (!entries.length) return { items, status: "idle" as const };
    if (entries.some((entry) => entry?.nextAt === undefined)) return { items, status: "loading" as const };
    return { items, status: entries.some((entry) => entry?.failed) ? "error" as const : "ready" as const };
  }, [requested, scope, snapshot]);
}

const POLL_INTERVAL_MS = 30_000;
const REALTIME_RECONNECT_MS = 10_000;

type OperationsMapHookState = OperationsMapData & {
  readonly scope?: OperationsMapApiContext;
  readonly loading: boolean;
  readonly isRefreshing: boolean;
  readonly error?: string;
  readonly refreshedAt?: string;
  readonly realtime: OperationsMapRealtimeState;
};

export function useOperationsMap() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { permissions } = usePermissions();
  const context = useMemo(
    () => ({
      token: session?.accessToken,
      tenantId: activeContext?.tenantId,
      branchId: activeContext?.branchId,
      role: activeContext?.role,
      permissions,
    }),
    [activeContext, session?.accessToken, permissions],
  );

  return useOperationsMapSnapshot(context, Boolean(activeContext));
}

/** Leitura do mapa separada dos provedores, com contexto e sequência conferidos antes de publicar. */
export function useOperationsMapSnapshot(context: OperationsMapApiContext, enabled = true) {
  // D-007: estado inicial SEMPRE vazio — modo mock nunca semeia pins fabricados.
  const initialData = useMemo<OperationsMapData>(
    () => ({ locations: [], source: isMockMode() ? "mock" : "api" }),
    [],
  );
  const [state, setState] = useState<OperationsMapHookState>({
    ...initialData,
    loading: !isMockMode(),
    isRefreshing: false,
    refreshedAt: isMockMode() ? new Date().toISOString() : undefined,
    realtime: createRealtimeState(isMockMode() ? "fallback" : "unavailable"),
  });
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [reconnectAttempt, setReconnectAttempt] = useState(0);
  const refreshingRef = useRef<{ context: OperationsMapApiContext; sequence: number } | undefined>(undefined);
  const pendingRefreshRef = useRef<OperationsMapApiContext | undefined>(undefined);
  const latestSequenceRef = useRef(0);
  const refreshRef = useRef<(background?: boolean) => Promise<void>>(async () => {});
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const vehiclePositions = useVehiclePositions(context);
  const removals = useMapRemovals(context, enabled, true);
  const refreshRemovals = removals.refresh;
  const currentContextRef = useRef(context);
  currentContextRef.current = context;
  const refresh = useCallback(async (background = false) => {
    if (!enabled || currentContextRef.current !== context) return;
    if (background && refreshingRef.current?.context === context) {
      pendingRefreshRef.current = context;
      return;
    }

    const sequence = ++latestSequenceRef.current;
    refreshingRef.current = { context, sequence };
    setState((current) => {
      const hasExistingData = current.scope === context && (current.refreshedAt !== undefined ||
        current.workOrderPins !== undefined || current.workOrdersWithoutLocation !== undefined);
      return {
        ...current,
        loading: !background && !hasExistingData,
        isRefreshing: background || hasExistingData,
        error: undefined,
      };
    });

    let data: OperationsMapData;
    try {
      [data] = await Promise.all([getLatestFieldLocations(context), refreshRemovals()]);
    } catch {
      data = { locations: [], source: "fallback", fallbackReason: "Não foi possível atualizar o mapa.", workOrdersKnown: false, dispatchesKnown: false };
    }
    if (sequence !== latestSequenceRef.current) return;
    if (currentContextRef.current !== context) return;
    setState((current) => {
      const merged = mergeOperationsMapRefresh(current.scope === context ? current : initialData, data);
      const preservedExisting = merged !== data;
      return {
        ...merged,
        scope: context,
        loading: false,
        isRefreshing: false,
        error: data.source === "fallback" ? data.fallbackReason
          : data.workOrdersKnown === false ? "Não foi possível consultar os chamados."
          : data.dispatchesKnown === false && context.permissions?.includes("field_dispatch:read") ? "Não foi possível consultar os despachos." : undefined,
        // Falha de atualização preserva o "Atualizado às HH:MM" verdadeiro do último dado real.
        refreshedAt: preservedExisting || data.workOrdersKnown === false ||
          (data.dispatchesKnown === false && context.permissions?.includes("field_dispatch:read")) ? current.refreshedAt : new Date().toISOString(),
        realtime: current.realtime,
      };
    });
    refreshingRef.current = undefined;
    if (pendingRefreshRef.current === context) {
      pendingRefreshRef.current = undefined;
      await refreshRef.current(true);
    }
  }, [enabled, context, initialData, refreshRemovals]);
  refreshRef.current = refresh;

  useEffect(() => {
    void refresh();
    return () => {
      ++latestSequenceRef.current;
      refreshingRef.current = undefined;
      pendingRefreshRef.current = undefined;
    };
  }, [refresh]);

  useEffect(() => {
    if (!shouldUseOperationsMapPollingFallback(autoRefresh, state.realtime.status)) return;

    const id = setInterval(() => {
      void refresh(true);
    }, POLL_INTERVAL_MS);
    return () => clearInterval(id);
  }, [autoRefresh, refresh, state.realtime.status]);

  useEffect(() => {
    if (isMockMode()) {
      setState((current) => ({ ...current, realtime: createRealtimeState("fallback") }));
      return;
    }

    if (!enabled || !context.permissions?.includes("field_location:read")) {
      setState((current) => ({
        ...current,
        realtime: createRealtimeState(
          "unavailable",
          !enabled
            ? "Selecione um contexto para habilitar realtime."
            : "Permissão field_location:read necessária para consumir realtime.",
        ),
      }));
      return;
    }

    let closed = false;

    setState((current) => ({
      ...current,
      realtime:
        current.realtime.status === "connected"
          ? current.realtime
          : createRealtimeState("degraded", "Tentando conectar ao SSE; polling de 30s segue ativo.", reconnectAttempt),
    }));

    const unsubscribe = subscribeOperationsMapEvents(context, {
      onOpen: () => {
        if (closed) return;

        setState((current) => ({
          ...current,
          realtime: createRealtimeState("connected", "Tempo real conectado.", reconnectAttempt, {
            lastConnectedAt: new Date().toISOString(),
          }),
        }));
      },
      onEvent: () => {
        if (closed) return;

        setState((current) => ({
          ...current,
          realtime: {
            ...createRealtimeState("connected", "Evento realtime recebido; dados do mapa atualizados em segundo plano.", reconnectAttempt, {
              lastConnectedAt: current.realtime.lastConnectedAt,
              lastEventAt: new Date().toISOString(),
            }),
          },
        }));
        void refresh(true);
      },
      onError: () => {
        if (closed) return;

        setState((current) => ({
          ...current,
          realtime: createRealtimeState(
            "degraded",
            "Tempo real indisponível; reconexão em andamento e atualização periódica de 30s ativa.",
            reconnectAttempt + 1,
            {
              lastConnectedAt: current.realtime.lastConnectedAt,
              lastEventAt: current.realtime.lastEventAt,
            },
          ),
        }));

        reconnectTimerRef.current = setTimeout(() => {
          setReconnectAttempt((attempt) => attempt + 1);
        }, REALTIME_RECONNECT_MS);
      },
    });

    return () => {
      closed = true;
      unsubscribe();
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
    };
  }, [enabled, context, reconnectAttempt, refresh]);

  const current = state.scope === context ? state : initialData;
  const calls = useMemo(() => buildMapCalls(current, removals.items), [current, removals.items]);
  const callGroups = useMemo(() => groupMapCalls(calls), [calls]);
  return {
    ...(state.scope === context ? state : { ...initialData, loading: !isMockMode(), isRefreshing: false, realtime: createRealtimeState("unavailable") }),
    removals,
    calls,
    callGroups,
    vehiclePositions,
    refresh,
    autoRefresh,
    setAutoRefresh,
  };
}

function useVehiclePositions(context: OperationsMapApiContext): VehiclePositionLayer & { loading: boolean } {
  const [snapshot, setSnapshot] = useState<{ context: OperationsMapApiContext; layer: VehiclePositionLayer }>();
  useEffect(() => {
    const controller = new AbortController();
    let inFlight = false;
    const load = async () => {
      if (inFlight || controller.signal.aborted) return;
      inFlight = true;
      try {
        const layer = await getOperationalVehiclePositions(context, controller.signal);
        if (!controller.signal.aborted) setSnapshot({ context, layer });
      } finally { inFlight = false; }
    };
    void load();
    // Também atualiza sem eventos: carro parado e encerramento de contrato não dependem do celular.
    const interval = setInterval(() => void load(), POLL_INTERVAL_MS);
    return () => { controller.abort(); clearInterval(interval); };
  }, [context]);
  // Uma troca de organização ou permissão nunca reutiliza a camada anterior.
  return snapshot?.context === context ? { ...snapshot.layer, loading: false } : { enabled: false, items: [], loading: true };
}

// Estado "dados desatualizados" (CLAUDE.md §7) sem violar D-007: quando um refresh
// FALHA (source "fallback", sempre vazio por contrato) e a tela já exibe um dataset
// vindo da API real, preserva-se esse último dado bom — nada é fabricado, apenas não
// se apaga o que a fonte real já entregou. A UI sinaliza a fonte indisponível e que
// os dados podem estar desatualizados. Refresh bem-sucedido substitui tudo.
export function mergeOperationsMapRefresh(current: OperationsMapData, incoming: OperationsMapData): OperationsMapData {
  const locationFailed = incoming.source === "fallback" && incoming.locations.length === 0 && current.locations.length > 0;
  const ordersFailed = incoming.workOrdersKnown === false;
  const dispatchesFailed = incoming.dispatchesKnown === false && current.dispatchesByWorkOrder !== undefined;
  const namesFailed = incoming.technicianOptionsKnown === false && current.technicianOptions !== undefined;
  if (!locationFailed && !ordersFailed && !dispatchesFailed && !namesFailed) return incoming;
  return {
    ...incoming,
    locations: locationFailed ? current.locations : incoming.locations,
    maintenanceVehicleIds: locationFailed ? current.maintenanceVehicleIds : incoming.maintenanceVehicleIds,
    insuredVehicleIds: locationFailed ? current.insuredVehicleIds : incoming.insuredVehicleIds,
    workOrderPins: ordersFailed || (locationFailed && incoming.workOrdersKnown === undefined) ? current.workOrderPins : incoming.workOrderPins,
    workOrdersWithoutLocation: ordersFailed || (locationFailed && incoming.workOrdersKnown === undefined) ? current.workOrdersWithoutLocation : incoming.workOrdersWithoutLocation,
    workOrdersTruncated: ordersFailed || (locationFailed && incoming.workOrdersKnown === undefined) ? current.workOrdersTruncated : incoming.workOrdersTruncated,
    dispatchesByWorkOrder: dispatchesFailed ? current.dispatchesByWorkOrder : incoming.dispatchesByWorkOrder,
    technicianOptions: namesFailed ? current.technicianOptions : incoming.technicianOptions,
  };
}

export function shouldUseOperationsMapPollingFallback(
  autoRefresh: boolean,
  _realtimeStatus: OperationsMapRealtimeStatus,
): boolean {
  return autoRefresh;
}

function createRealtimeState(
  status: OperationsMapRealtimeStatus,
  detail?: string,
  retryCount = 0,
  timestamps: Pick<OperationsMapRealtimeState, "lastConnectedAt" | "lastEventAt"> = {},
): OperationsMapRealtimeState {
  if (status === "connected") {
    return {
      status,
      label: "Realtime conectado",
      detail: detail ?? "Eventos de operação em campo chegam via SSE tenant-scoped.",
      fallbackPolling: false,
      retryCount,
      ...timestamps,
    };
  }

  if (status === "degraded") {
    return {
      status,
      label: "Realtime reconectando",
      detail: detail ?? "Atualização em tempo real degradada; usando atualização periódica de 30s.",
      fallbackPolling: true,
      retryCount,
      ...timestamps,
    };
  }

  if (status === "fallback") {
    return {
      status,
      label: "Atualização periódica",
      detail: detail ?? "A tela está usando atualização periódica em vez de tempo real.",
      fallbackPolling: true,
      retryCount,
      ...timestamps,
    };
  }

  return {
    status,
    label: "Tempo real indisponível",
    detail: detail ?? "Tempo real não está disponível neste contexto; a atualização periódica de 30s permanece ativa.",
    fallbackPolling: true,
    retryCount,
    ...timestamps,
  };
}
