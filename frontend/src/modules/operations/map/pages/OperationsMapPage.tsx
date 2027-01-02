import { BellRing, Inbox, Send, Truck, Users, Wrench, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";

import { boxesStorageKey, FloatingBox, FloatingBoxBar, useFloatingBoxes, useStageSize, type FloatingBoxBarItem, type BoxDefault, type Size } from "../../../../components/floating-boxes";
import { StaleDataBanner, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Button, Skeleton } from "../../../../components/ui";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import {
  filterFieldLocationsByWorkOrder,
  formatIncomingCallSlaProxy,
  isInServiceWorkOrderStatus,
} from "../operations-map.adapter";
import type { FieldLocationItem, OperationsIncomingCall, OperationsMapFocusTarget } from "../operations-map.types";
import { useOperationsMap, useOperationsMapRoutes } from "../useOperationsMap";
import { activeRoutePairs, allocationRoutePairs, backendRoutesEnabled } from "../operations-map-routes.service";
import type { OperationsRoutePair, OperationsRouteResult } from "../operations-map.types";
import { resolveMapTechnicianName, type MapCall } from "../map-calls.logic";
import { useNewWorkOrderAlert } from "../hooks/useNewWorkOrderAlert";
import { useTechnicianPerformance } from "../hooks/useTechnicianPerformance";
import { useLegendFilter } from "../hooks/useLegendFilter";
import { useMapViewMemory } from "../hooks/useMapViewMemory";
import { changedSince, useMapDispatchActions, type MapDispatchResult } from "../hooks/useMapDispatchActions";
import { useDispatchFollowUp } from "../hooks/useDispatchFollowUp";
import { getWorkOrderPriorityColor, isAllocatableFieldLocationStatus, isValidMapCoordinate } from "../map/mapMarkers";
import { buildWorkOrderRouteFeatureCollection } from "../map/routeLines";
import {
  buildAllocationCandidates,
  computeDistanceKm,
  estimateTravelMinutes,
  formatAllocationRoute,
  operatorUserIdOf,
  type Coordinate,
} from "../allocation";
import type { DispatchListItem } from "../../dispatches/dispatches.types";
import { getWorkOrderPriorityLabel } from "../../../work-orders/work-orders.adapter";
import { OperationsMapCanvas } from "../components/OperationsMapCanvas";
import { OperationsVehicleFicha, OperationsVehiclesList, canListAllocationVehicles, useAllocationVehicles } from "../components/OperationsVehiclesList";
import { OperationsIncomingCallsList } from "../components/OperationsIncomingCallsList";
import { OperationsInServiceList } from "../components/OperationsInServiceList";
import { OperationsOperatorList, TECHNICIAN_STATE_LABEL, technicianState } from "../components/OperationsOperatorList";
import { OperationsMapLegendFooter } from "../components/OperationsMapLegendFooter";
import { OperationsTechnicianDetailPopover } from "../components/OperationsTechnicianDetailPopover";
import { OperationsAllocationToast } from "../components/OperationsAllocationToast";
import {
  DispatchBoxHeading,
  dispatchCreatePayload,
  EMPTY_DISPATCH_DRAFT,
  OperationsDispatchBox,
  type DispatchBoxCall,
  type DispatchConfirmRequest,
  type DispatchDrafts,
  type DispatchTechnicianOption,
} from "../components/OperationsDispatchBox";
import { OperationsDispatchWindows, type DispatchOutcome, type DispatchWindow } from "../components/OperationsDispatchWindows";
import { OperationsTechnicianWindow, type FichaCall } from "../components/OperationsTechnicianWindow";
import { geocodeWorkOrder } from "../../../work-orders/work-orders.service";

/**
 * Mapa Operacional: mapa em tela cheia com cinco caixas móveis (Recebidas, Atendimento, Técnicos,
 * Veículos e Despacho). O despacho inteiro acontece aqui, sempre com confirmação antes de gravar;
 * o servidor é a autoridade de cada ação. Legenda-filtro, memória da visão, alerta de chamado novo,
 * rota e pedágio e o endereço ?workOrderId continuam.
 */

const ALLOCATION_TOAST_TTL_MS = 3600;

type PendingWindow = {
  readonly kind: DispatchWindow["kind"];
  readonly callId: string;
  /** O despacho que a pessoa viu ao abrir; é contra ele que a gravação confere. */
  readonly seen?: DispatchListItem;
  readonly request?: DispatchConfirmRequest;
};

// Canto inferior direito do mapa: controles de aproximação e atribuição. Nenhuma caixa cobre.
export const MAP_CONTROLS_RESERVE = { width: 300, height: 84 } as const;

// As caixas do mapa: quem nasce onde.
export const MAP_BOX_IDS = ["recebidas", "atendimento", "tecnicos", "veiculos", "despacho"] as const;
/** O despacho só abre com um chamado escolhido: nasce sempre fechado. */
const MAP_TRANSIENT_BOXES = ["despacho"] as const;
/** Abrir o despacho recolhe o que ele cobriria. */
const DISPATCH_BOX = { width: 652, height: 352 } as const;
/** Altura que sobra para Técnicos acima da caixa Despacho. Com pouca, a caixa é recolhida. */
const techniciansRoom = (stage: Size) => stage.height - MAP_CONTROLS_RESERVE.height - DISPATCH_BOX.height - 12 - 8;
const MIN_TECHNICIANS_ROOM = 160;

/** Alturas que o conteúdo pede (0 = fechada); sem medida vale o desenho inicial. */
export type MapBoxContent = { readonly atendimento?: number; readonly tecnicos?: number; readonly veiculos?: number };

export function mapBoxDefaults(stage: Size, content: MapBoxContent = {}, dispatching = false): Record<(typeof MAP_BOX_IDS)[number], BoxDefault> {
  // Esquerda: quem tem pouco em Atendimento deixa o resto para Recebidas.
  const left = stage.height - 24 - 8;
  const attending = left - Math.floor(left * 0.54);
  const calls = left - Math.min(content.atendimento ?? attending, attending);
  // Direita: Técnicos cresce com o conteúdo e Veículos vem logo abaixo, sem chegar nos controles do mapa.
  const right = stage.height - 12 - 8 - MAP_CONTROLS_RESERVE.height;
  const share = Math.floor(right * 0.38);
  const fitted = Math.min(content.tecnicos ?? 208, right - Math.min(content.veiculos ?? share, share));
  // Com o Despacho aberto, Técnicos encurta (e rola) para continuar à vista, em vez de recolher.
  const room = techniciansRoom(stage);
  const technicians = dispatching && room >= MIN_TECHNICIANS_ROOM ? Math.min(fitted, room) : fitted;
  const base = { x: 12, y: 12, width: 320, aberta: true, min: false } as const;
  return {
    recebidas: { ...base, ax: "l", ay: "t", height: calls, z: 4 },
    atendimento: { ...base, ax: "l", ay: "b", height: attending, z: 3 },
    tecnicos: { ...base, ax: "r", ay: "t", height: technicians, z: 2 },
    veiculos: { ...base, ax: "r", ay: "t", y: technicians ? 12 + technicians + 8 : 12, height: right - technicians, z: 1 },
    despacho: { ...base, ax: "r", ay: "b", y: MAP_CONTROLS_RESERVE.height, ...DISPATCH_BOX, aberta: false, z: 5 },
  };
}
const DRIVER_FOCUS_MINIMUM_ZOOM = 14;

export function OperationsMapPage() {
  const {
    locations,
    source,
    fallbackReason,
    workOrderPins,
    workOrdersWithoutLocation,
    loading,
    refresh,
    refreshedAt,
    maintenanceVehicleIds,
    insuredVehicleIds,
    vehiclePositions,
    calls,
    callGroups,
    removals,
    dispatchesByWorkOrder,
    dispatchesKnown,
    workOrdersKnown,
    technicianOptions,
  } = useOperationsMap();
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can, permissions } = usePermissions();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  // Chamado escolhido (abre o despacho), janelas, pan imperativo e aviso.
  const [selectedWorkOrderId, setSelectedWorkOrderId] = useState<string | undefined>(undefined);
  const [drafts, setDrafts] = useState<DispatchDrafts>({});
  const [pendingWindow, setPendingWindow] = useState<PendingWindow | null>(null);
  const [technicianWindowId, setTechnicianWindowId] = useState<string>();
  const [vehicleWindowId, setVehicleWindowId] = useState<string>();
  const [detailId, setDetailId] = useState<string | undefined>(undefined);
  const [panTarget, setPanTarget] = useState<OperationsMapFocusTarget | null>(null);
  const [allocToast, setAllocToast] = useState<{ message: string; tone: "success" | "error" } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [chosen, setChosen] = useState<{ tenantId?: string; pair: OperationsRoutePair }>();

  // Caixas móveis: posição e estado são preferência da pessoa naquela organização.
  const [stageRef, stageSize] = useStageSize();
  const [boxContent, setBoxContent] = useState<MapBoxContent>({});
  const contentOf = useMemo(() => {
    const report = (id: keyof MapBoxContent) => (height: number) =>
      setBoxContent((current) => (current[id] === height ? current : { ...current, [id]: height }));
    return { atendimento: report("atendimento"), tecnicos: report("tecnicos"), veiculos: report("veiculos") };
  }, []);
  const [dispatching, setDispatching] = useState(false);
  const boxDefaults = useCallback((stage: Size) => mapBoxDefaults(stage, boxContent, dispatching), [boxContent, dispatching]);
  const boxFolds = useMemo(
    () => ({ despacho: techniciansRoom(stageSize) >= MIN_TECHNICIANS_ROOM ? ["veiculos"] : ["veiculos", "tecnicos"] }),
    [stageSize],
  );
  const boxes = useFloatingBoxes({
    storageKey: boxesStorageKey(activeContext?.tenantId, session?.user?.id),
    ids: MAP_BOX_IDS,
    defaults: boxDefaults,
    stage: stageSize,
    transient: MAP_TRANSIENT_BOXES,
    foldTargets: boxFolds,
    reserved: MAP_CONTROLS_RESERVE,
  });
  const dispatchShown = boxes.boxes.despacho.aberta && !boxes.boxes.despacho.min;
  useEffect(() => setDispatching(dispatchShown), [dispatchShown]);

  const workOrderContextId = searchParams.get("workOrderId")?.trim() || undefined;
  const canReadWorkOrders = can("work_orders:read");
  const canReadDispatches = can("field_dispatch:read");
  const canCreateDispatches = can("field_dispatch:create");
  const canGeocodeWorkOrders = can("work_orders:update");

  const dispatchContext = useMemo(
    () => ({
      token: session?.accessToken,
      tenantId: activeContext?.tenantId,
      branchId: activeContext?.branchId,
      role: activeContext?.role,
      permissions,
    }),
    [activeContext, session?.accessToken, permissions],
  );

  // Deep-link ?workOrderId — preservado (divergência 8: os DEMAIS params de filtro saíram).
  const workOrderContextLocations = useMemo(
    () => filterFieldLocationsByWorkOrder(locations, workOrderContextId),
    [locations, workOrderContextId],
  );
  const workOrderContextLabel =
    workOrderContextLocations.find((location) => location.currentWorkOrder?.id === workOrderContextId)?.currentWorkOrder?.code ??
    workOrderContextId;
  const clearWorkOrderContext = useCallback(() => {
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete("workOrderId");
    setSearchParams(nextParams, { replace: true });
    setDetailId(undefined);
  }, [searchParams, setSearchParams]);

  // Ω1b — pins de chamado só quando o papel pode ler OS (backend é a autoridade; UI só esconde).
  const visibleWorkOrderPins = canReadWorkOrders ? workOrderPins ?? [] : [];
  const visibleWorkOrdersWithoutLocation = canReadWorkOrders ? workOrdersWithoutLocation ?? [] : [];

  // D6 — legenda-filtro page-level: contagens reais + arrays filtrados para QUALQUER canvas.
  const legend = useLegendFilter(workOrderContextLocations, visibleWorkOrderPins);

  const canRequestRoutes = Boolean(activeContext && canReadWorkOrders && can("field_location:read") && backendRoutesEnabled());
  const activeRoadRoutes = useOperationsMapRoutes(
    dispatchContext, activeRoutePairs(visibleWorkOrderPins, workOrderContextLocations), canRequestRoutes, { periodic: true },
  );
  const routesByWorkOrder = useMemo(() => new Map(activeRoadRoutes.items.flatMap((item) =>
    item && "mode" in item ? [[item.workOrderId, item] as const] : [],
  )), [activeRoadRoutes.items]);

  // Rotas tracejadas técnico→OS: só pares completos e VISÍVEIS (a rota segue o grupo da OS).
  const routes = useMemo(
    () =>
      buildWorkOrderRouteFeatureCollection(
        legend.visibleWorkOrderPins.filter((pin) => isInServiceWorkOrderStatus(pin.status)),
        legend.visibleLocations,
        routesByWorkOrder,
      ),
    [legend.visibleWorkOrderPins, legend.visibleLocations, routesByWorkOrder],
  );

  // D4 — memória da visão por tenant (câmera inicial salva > Brasil z4; savenote no moveend).
  const viewMemory = useMapViewMemory(activeContext?.tenantId);

  // J-MAPAS-7 — índice de conclusão (gateado por field_dispatch:create; ordenação + popup).
  const technicianPerformance = useTechnicianPerformance(dispatchContext, canCreateDispatches);

  // Coordenada do CHAMADO (LGPD §12: fica NESTE mapa auxiliar só p/ cálculo/pan — nunca em lista/log).
  const callCoordinateById = useMemo(() => {
    const map = new Map<string, Coordinate>();
    for (const pin of visibleWorkOrderPins) {
      if (isValidMapCoordinate(pin.latitude, pin.longitude)) map.set(pin.id, { lat: pin.latitude, lng: pin.longitude });
    }
    return map;
  }, [visibleWorkOrderPins]);

  // Nome do técnico: posição, depois o cadastro de quem despacha; só na falta real "Nome indisponível".
  const namedLocations = useMemo(
    () => workOrderContextLocations.map((location) => ({
      ...location,
      displayName: resolveMapTechnicianName(location.userId ?? location.operatorId, [location], technicianOptions, location.operatorId),
    })),
    [workOrderContextLocations, technicianOptions],
  );
  const selectedCall = useMemo(
    () => calls.find((call) => call.id === selectedWorkOrderId) ?? null,
    [calls, selectedWorkOrderId],
  );
  const selectedCallCoordinate = selectedCall ? callCoordinateById.get(selectedCall.id) ?? null : null;

  const rankedPairs = useMemo(() => selectedCall ? allocationRoutePairs(selectedCall.id, buildAllocationCandidates(
    workOrderContextLocations.filter((location) => isAllocatableFieldLocationStatus(location.status)),
    selectedCallCoordinate,
    technicianPerformance.byOperator,
  )) : [], [selectedCall, selectedCallCoordinate, technicianPerformance.byOperator, workOrderContextLocations]);
  const [candidateSelection, setCandidateSelection] = useState<{
    context: typeof dispatchContext;
    workOrderId: string;
    pairs: readonly OperationsRoutePair[];
  }>();
  const selectedId = selectedCall?.id;
  useEffect(() => {
    if (!selectedId || !canRequestRoutes) {
      setCandidateSelection(undefined);
    } else if (rankedPairs.length) {
      setCandidateSelection((previous) => previous?.context === dispatchContext && previous.workOrderId === selectedId
        ? previous : { context: dispatchContext, workOrderId: selectedId, pairs: rankedPairs });
    }
  }, [selectedId, canRequestRoutes, dispatchContext, rankedPairs]);
  const candidatePairs = candidateSelection?.context === dispatchContext && candidateSelection.workOrderId === selectedId
    ? candidateSelection.pairs : [];
  const candidateRoutes = useOperationsMapRoutes(dispatchContext, candidatePairs, canRequestRoutes);
  const candidateRoutesByUser = useMemo(() => {
    const results = new Map<string, OperationsRouteResult>();
    // O lote responde na ordem do pedido, inclusive para itens com erro.
    candidatePairs.forEach((pair, index) => {
      const item = candidateRoutes.items[index];
      if (item && "mode" in item) results.set(pair.fieldLocationUserId, item);
    });
    return results;
  }, [candidatePairs, candidateRoutes.items]);
  const chosenRoute = useOperationsMapRoutes(
    dispatchContext, chosen && chosen.tenantId === dispatchContext.tenantId ? [chosen.pair] : [],
    canRequestRoutes && allocToast?.tone === "success", { chosen: true },
  ).items.find((item): item is OperationsRouteResult => !!item && "mode" in item);

  const detailLocation = detailId ? namedLocations.find((location) => location.id === detailId) : undefined;

  const bumpPan = useCallback((coordinate: Coordinate, minimumZoom?: number) => {
    setPanTarget({ ...coordinate, minimumZoom });
  }, []);

  // M-5 — alerta de OS nova sobre a fila de RECEBIDAS (diff client-side; anti-spam; LGPD).
  const { toasts: newCallToasts, newIds: newCallIds, pulseIds: pulsingWorkOrderIds, dismissToast } =
    useNewWorkOrderAlert({ calls: callGroups.received as unknown as OperationsIncomingCall[] });

  // Viaturas da organização (caixa, seletores e ficha).
  const vehicles = useAllocationVehicles(dispatchContext);
  const reloadAll = useCallback(async () => {
    vehicles.reload();
    await refresh();
  }, [refresh, vehicles.reload]);

  const showAllocationToast = useCallback((message: string, tone: "success" | "error") => {
    setAllocToast({ message, tone });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setAllocToast(null), ALLOCATION_TOAST_TTL_MS);
  }, []);
  useEffect(
    () => () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    },
    [],
  );

  const viewerUserId = session?.user?.id;
  const actions = useMapDispatchActions({ context: dispatchContext, viewerUserId, onChanged: reloadAll });
  const selectedDispatch = selectedCall?.dispatch ?? null;
  const followUp = useDispatchFollowUp({
    context: dispatchContext,
    dispatchId: selectedDispatch?.id ?? null,
    updatedAt: selectedDispatch?.updatedAt,
    locations: namedLocations,
    destination: selectedCallCoordinate,
    route: selectedCall ? routesByWorkOrder.get(selectedCall.id) : undefined,
  });
  // O detalhe do despacho não traz a situação da OS (a lista traz); sem ela a trava de "No local" se perderia.
  const currentDispatch = followUp.detail && followUp.detail.id === selectedDispatch?.id
    ? { ...followUp.detail, workOrderStatus: followUp.detail.workOrderStatus ?? selectedDispatch.workOrderStatus }
    : selectedDispatch;
  const dispatchPermissions = actions.permissions(currentDispatch);

  /** O chamado escolhido aceita este técnico? Rascunho só o próprio; o servidor é a autoridade final. */
  const canAllocateTo = useCallback((call: MapCall | null, operatorUserId: string) => {
    if (!canCreateDispatches || !call?.canDispatch) return false;
    if (call.dispatch?.status !== "draft") return true;
    return call.dispatch.operatorUserId === operatorUserId && can("field_dispatch:update");
  }, [canCreateDispatches, can]);

  const technicianChoices = useMemo<DispatchTechnicianOption[]>(() => {
    const seen = new Set<string>();
    const fromMap = namedLocations.flatMap((location) => {
      const userId = operatorUserIdOf(location);
      seen.add(userId);
      seen.add(location.operatorId);
      const state = technicianState(location);
      if (state === "off") return [];
      const distanceKm = computeDistanceKm(location, selectedCallCoordinate);
      const route = selectedCall ? candidateRoutesByUser.get(userId) : undefined;
      return [{
        userId,
        name: location.displayName,
        status: state,
        statusLabel: TECHNICIAN_STATE_LABEL[state],
        distanceKm,
        minutes: route?.mode === "road" && route.durationSeconds !== undefined ? route.durationSeconds / 60
          : distanceKm === null ? null : estimateTravelMinutes(distanceKm),
      }];
    });
    const withoutPosition = [...(technicianOptions ?? new Map<string, string>())]
      .filter(([userId]) => !seen.has(userId))
      .map(([userId, name]) => ({ userId, name, status: "available" as const, statusLabel: "Sem posição" }));
    const distance = (option: DispatchTechnicianOption) => option.distanceKm ?? Number.POSITIVE_INFINITY;
    return [...fromMap, ...withoutPosition as DispatchTechnicianOption[]].sort((a, b) => (distance(a) === distance(b) ? a.name.localeCompare(b.name, "pt-BR") : distance(a) - distance(b)));
  }, [namedLocations, technicianOptions, selectedCall, selectedCallCoordinate, candidateRoutesByUser]);

  const boxCallOf = useCallback((call: MapCall): DispatchBoxCall => ({
    workOrderId: call.workOrderId ?? call.id,
    code: call.code,
    priority: call.priority === "unknown" ? "medium" : call.priority,
    agency: call.removal ? call.removal.authorityUnitName ?? call.removal.authorityName : null,
    yardName: call.removal?.yardName,
    customerName: call.customerName,
    dueLabel: call.slaDueAt ? formatIncomingCallSlaProxy(call as unknown as OperationsIncomingCall, new Date()).label : null,
    serviceLabel: call.title,
    plate: call.removal?.plate,
    vehicleDescription: [call.removal?.vehicleModel, call.removal?.vehicleColor].filter(Boolean).join(" · ") || null,
    neighborhood: call.neighborhood,
    address: call.serviceAddress,
    orderVehicleId: call.vehicleId,
    canLocate: Boolean(call.workOrderId && !call.hasLocation && call.serviceAddress && canGeocodeWorkOrders),
  }), [canGeocodeWorkOrders]);
  const boxCall = useMemo(() => (selectedCall ? boxCallOf(selectedCall) : null), [selectedCall, boxCallOf]);

  const openCall = useCallback((id: string, options?: { readonly pan?: boolean }) => {
    setSelectedWorkOrderId(id);
    setDetailId(undefined);
    boxes.open("despacho");
    const coordinate = callCoordinateById.get(id);
    if (options?.pan !== false && coordinate) bumpPan(coordinate);
  }, [boxes.open, bumpPan, callCoordinateById]);

  const handleSelectCall = useCallback(
    (call: MapCall, options?: { readonly pan?: boolean }) => openCall(call.id, options),
    [openCall],
  );
  const handleSelectWorkOrderFromMap = useCallback(
    (id: string) => {
      if (calls.some((call) => call.id === id)) openCall(id, { pan: false });
    },
    [calls, openCall],
  );

  // Alocar, soltar e Despachar só abrem a confirmação; quem grava é o "sim" da janela.
  const openConfirmation = useCallback((call: MapCall, request: DispatchConfirmRequest) => {
    setTechnicianWindowId(undefined);
    openCall(call.id, { pan: false });
    setPendingWindow({ kind: "confirm", callId: call.id, seen: call.dispatch, request });
  }, [openCall]);
  const openDispatchConfirmation = useCallback((workOrderId: string, operatorUserId: string) => {
    const call = calls.find((item) => item.id === workOrderId);
    if (!call || !canAllocateTo(call, operatorUserId)) return;
    const draft = drafts[call.workOrderId ?? call.id] ?? EMPTY_DISPATCH_DRAFT;
    const operatorName = technicianChoices.find((item) => item.userId === operatorUserId)?.name
      ?? resolveMapTechnicianName(operatorUserId, namedLocations, technicianOptions);
    openConfirmation(call, { ...draft, operatorUserId, operatorName });
  }, [calls, canAllocateTo, drafts, technicianChoices, namedLocations, technicianOptions, openConfirmation]);

  const handleDropAllocate = useCallback(
    (workOrderId: string, location: FieldLocationItem) => {
      openDispatchConfirmation(workOrderId, operatorUserIdOf(location));
    },
    [openDispatchConfirmation],
  );

  const outcomeOf = useCallback((result: MapDispatchResult): DispatchOutcome => {
    if (result.kind === "busy") return { kind: "refused", message: "Aguarde a gravação em andamento." };
    if (result.kind === "stale") void reloadAll();
    // A resposta se perdeu, mas a releitura mostrou o efeito: a pessoa fica sabendo.
    if (result.kind === "ok" && result.recovered) showAllocationToast("✓ Alteração já registrada", "success");
    return { kind: result.kind, ...("message" in result ? { message: result.message } : {}) };
  }, [reloadAll, showAllocationToast]);

  const confirmDispatch = useCallback(async (call: MapCall, request: DispatchConfirmRequest): Promise<DispatchOutcome> => {
    const workOrderId = call.workOrderId ?? call.id;
    const result = await actions.confirmDispatch(dispatchCreatePayload(workOrderId, request), pendingWindow?.seen ?? null);
    if (result.kind === "ok") {
      const location = namedLocations.find((item) => operatorUserIdOf(item) === request.operatorUserId);
      const coordinate = callCoordinateById.get(call.id) ?? null;
      const km = location && coordinate ? computeDistanceKm(location, coordinate) : null;
      const name = request.operatorName ?? location?.displayName ?? "Nome indisponível";
      const vehicle = result.dispatch.fixedVehicleSkipped ? "Carro fixo indisponível; escolha outro no chamado"
        : result.dispatch.towVehicle ? `Viatura: ${result.dispatch.towVehicle.plate} · ${result.dispatch.towVehicle.model}` : "Viatura não informada";
      // Estimativa sempre rotulada; nunca uma hora de chegada.
      const route = km === null ? "" : ` — ${formatAllocationRoute(km, candidateRoutesByUser.get(request.operatorUserId))}`;
      showAllocationToast(`✓ ${call.code} alocada para ${name}${route} · ${vehicle}`, "success");
      setChosen(location?.userId ? { tenantId: dispatchContext.tenantId, pair: { workOrderId, fieldLocationUserId: location.userId } } : undefined);
      setDrafts((current) => { const { [workOrderId]: _done, ...rest } = current; return rest; });
    }
    return outcomeOf(result);
  }, [actions.confirmDispatch, pendingWindow?.seen, namedLocations, callCoordinateById, candidateRoutesByUser, showAllocationToast, dispatchContext.tenantId, outcomeOf]);

  // A janela guarda o despacho que a pessoa viu; mudança de outra pessoa trava o gravar até conferir.
  const liveCall = pendingWindow ? calls.find((call) => call.id === pendingWindow.callId) ?? null : null;
  // Chamado que saiu da lista: a janela segue com a última leitura dele, para não perder o que foi digitado.
  const lastWindowCall = useRef<MapCall | null>(null);
  if (liveCall) lastWindowCall.current = liveCall;
  const windowCall = pendingWindow && lastWindowCall.current?.id === pendingWindow.callId ? lastWindowCall.current : null;
  const readDispatch = liveCall ? liveCall.dispatch : pendingWindow ? dispatchesByWorkOrder?.get(pendingWindow.callId) ?? windowCall?.dispatch : undefined;
  const windowDispatch = followUp.detail && followUp.detail.id === readDispatch?.id ? followUp.detail : readDispatch;
  const changedElsewhere = Boolean(pendingWindow && (pendingWindow.seen
    ? !windowDispatch || changedSince(pendingWindow.seen, windowDispatch)
    : windowDispatch));
  const closeWindow = useCallback(() => setPendingWindow(null), []);

  function buildWindow(): DispatchWindow | null {
    if (!pendingWindow || !windowCall) return null;
    if (pendingWindow.kind === "confirm") {
      const draftDispatch = pendingWindow.seen?.status === "draft" ? pendingWindow.seen : undefined;
      return {
        kind: "confirm",
        request: pendingWindow.request!,
        technician: technicianChoices.find((item) => item.userId === pendingWindow.request!.operatorUserId),
        ...(draftDispatch ? { draftVehiclePlate: draftDispatch.towVehicle?.plate ?? null } : {}),
        onSubmit: (request) => confirmDispatch(windowCall, request),
      };
    }
    const seen = pendingWindow.seen;
    if (!seen) return null;
    const technicianName = windowCall.technicianName;
    const currentVehiclePlate = seen.towVehicle?.plate ?? vehicles.items.find((item) => item.id === seen.towVehicleId)?.plate ?? null;
    if (pendingWindow.kind === "status") {
      return { kind: "status", technicianName, status: seen.status, options: actions.permissions(seen).nextStatuses,
        onSubmit: async (value) => outcomeOf(await actions.changeStatus(seen, value)) };
    }
    if (pendingWindow.kind === "cancel") {
      return { kind: "cancel", technicianName, status: seen.status,
        onSubmit: async (value) => outcomeOf(await actions.cancel(seen, value.reason, value.observation)) };
    }
    if (pendingWindow.kind === "technician") {
      return { kind: "technician", technicianName, currentOperatorUserId: seen.operatorUserId, currentVehiclePlate, technicians: technicianChoices,
        onSubmit: async (value) => outcomeOf(await actions.reassign(seen, value)) };
    }
    return { kind: "vehicle", technicianName, operatorUserId: seen.operatorUserId, currentVehicleId: seen.towVehicleId, currentVehiclePlate,
      onSubmit: async (value) => outcomeOf(await actions.changeVehicle(seen, value.towVehicleId ?? null)) };
  }

  // Esc limpa a seleção e o detalhe; as janelas consomem o próprio Esc.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      setSelectedWorkOrderId(undefined);
      setDetailId(undefined);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Hover mostra o detalhe e some ao sair; o clique abre a ficha e leva o mapa até a pessoa.
  const openTechnicianDetail = useCallback(
    (location: FieldLocationItem, minimumZoom?: number) => {
      setDetailId(undefined);
      setTechnicianWindowId(location.id);
      if (isValidMapCoordinate(location.latitude, location.longitude)) {
        bumpPan({ lat: location.latitude, lng: location.longitude }, minimumZoom);
      }
    },
    [bumpPan],
  );
  const hoverTechnicianDetail = useCallback((location: FieldLocationItem | null) => setDetailId(location?.id), []);

  // Ω1b-2 — geocodificar sob demanda (no despacho do chamado sem posição): work_orders:update.
  const locateSelectedCall = useCallback(async () => {
    const id = selectedCall?.workOrderId;
    if (!id) return;
    try {
      const result = await geocodeWorkOrder(dispatchContext, id);
      if (result.geocoded) await refresh();
      else showAllocationToast(result.reason ?? "Endereço não localizado.", "error");
    } catch {
      showAllocationToast("Falha ao localizar. Tente de novo.", "error");
    }
  }, [selectedCall?.workOrderId, dispatchContext, refresh, showAllocationToast]);

  // Chamados abertos de uma pessoa ou viatura, para as fichas.
  const fichaCalls = (matches: (dispatch: DispatchListItem) => boolean, detail: (call: MapCall) => string | null | undefined): FichaCall[] =>
    calls.flatMap((call) => call.dispatch && !["completed", "cancelled", "failed"].includes(call.dispatch.status) && matches(call.dispatch)
      ? [{ workOrderId: call.id, code: call.code, status: call.dispatch.status, detail: detail(call) }] : []);
  const openCallFromFicha = (id: string) => {
    setTechnicianWindowId(undefined);
    setVehicleWindowId(undefined);
    openCall(id);
  };
  const windowTechnician = technicianWindowId ? namedLocations.find((location) => location.id === technicianWindowId) : undefined;
  const windowTechnicianUserId = windowTechnician ? operatorUserIdOf(windowTechnician) : undefined;
  const windowVehicle = vehicleWindowId ? vehicles.items.find((item) => item.id === vehicleWindowId) : undefined;
  const technicianCallCode = selectedCall && windowTechnicianUserId && canAllocateTo(selectedCall, windowTechnicianUserId) ? selectedCall.code : null;
  const fixedVehicleOfTechnician = vehicles.items.find((vehicle) => vehicle.holder && "operatorUserId" in vehicle.holder && vehicle.holder.operatorUserId === windowTechnicianUserId);

  const hasMapContent =
    workOrderContextLocations.length > 0 || visibleWorkOrderPins.length > 0 || visibleWorkOrdersWithoutLocation.length > 0 || (vehiclePositions.enabled && vehiclePositions.items.length > 0);
  const showEmptyState = !loading && locations.length === 0 && !hasMapContent && source !== "fallback";
  const showContextEmptyState =
    !loading && locations.length > 0 && workOrderContextLocations.length === 0 && Boolean(workOrderContextId);
  const panelSkeleton = loading && locations.length === 0;
  // §7 — a consulta falhou: com dado real na tela, faixa de atraso; sem dado, erro (ou acesso, sem a permissão).
  const failed = !loading && source === "fallback";
  const stale = failed && hasMapContent;
  const denied = failed && !hasMapContent && !can("field_location:read");

  const canListVehicles = canListAllocationVehicles(dispatchContext);
  const ordersUnknown = !loading && workOrdersKnown === false;
  const callsWarning = (count: number) => ordersUnknown && count === 0 ? (
    <div className="opmap-empty" role="alert">
      <p>Não foi possível consultar os chamados.</p>
      <Button type="button" size="sm" variant="secondary" onClick={() => void refresh()}>Tentar novamente</Button>
    </div>
  ) : ordersUnknown ? <div className="opmap-box__stale"><StaleDataBanner lastUpdatedAt={refreshedAt ?? null} onRetry={() => void refresh()} /></div>
    : canReadDispatches && dispatchesKnown === false ? <p className="opmap-box__warn" role="status">Não foi possível conferir os despachos</p>
    : null;
  const barItems: FloatingBoxBarItem[] = [
    ...(canReadWorkOrders ? [
      { id: "recebidas", label: "Recebidas", icon: <Inbox size={16} aria-hidden="true" />, count: callGroups.received.length },
      { id: "atendimento", label: "Atendimento", icon: <Wrench size={16} aria-hidden="true" />, count: callGroups.inService.length },
    ] : []),
    { id: "tecnicos", label: "Técnicos", icon: <Users size={16} aria-hidden="true" />, count: namedLocations.length },
    ...(canListVehicles ? [{ id: "veiculos", label: "Veículos", icon: <Truck size={16} aria-hidden="true" />, count: vehicles.items.length }] : []),
    ...(canReadWorkOrders ? [{ id: "despacho", label: "Despacho", icon: <Send size={16} aria-hidden="true" />, disabled: !selectedCall }] : []),
  ];

  return (
    <div className="operations-map-page opmap-page">
      <div className="opmap-head">
        <h1>Mapa Operacional</h1>
        <FloatingBoxBar api={boxes} items={barItems} label="Caixas do mapa" />
      </div>

      <main ref={stageRef} className="opmap-stage" aria-label="Mapa operacional em tempo real">
        {/* M-5 — região viva do alerta de OS nova (intacta): role=status → aria-live=polite; nunca
            rouba o foco. LGPD §12: SÓ código + prioridade — NUNCA coordenada. */}
        <div
          className="operations-map-toasts"
          role="status"
          aria-live="polite"
          aria-atomic="false"
          aria-label="Avisos de novos chamados"
        >
          {newCallToasts.map((toast) => (
            <div
              key={toast.key}
              className="operations-map-toast"
              data-priority={toast.priority}
              style={{ "--call-priority": getWorkOrderPriorityColor(toast.priority) } as CSSProperties}
            >
              <BellRing size={16} aria-hidden="true" className="operations-map-toast__icon" />
              <span className="operations-map-toast__text">
                Novo chamado: <strong>{toast.code}</strong> — {getWorkOrderPriorityLabel(toast.priority)}
              </span>
              <button
                type="button"
                className="operations-map-toast__dismiss"
                onClick={() => dismissToast(toast.key)}
                aria-label={`Dispensar aviso do chamado ${toast.code}`}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
        <div className="opmap-stage__map">
          <OperationsMapCanvas
            vehiclePositions={vehiclePositions.enabled ? vehiclePositions.items : []}
            locations={legend.visibleLocations}
            selectedId={technicianWindowId ?? detailId}
            canDropWorkOrder={canCreateDispatches}
            onDropWorkOrder={handleDropAllocate}
            onSelectVehicle={setVehicleWindowId}
            onSelect={openTechnicianDetail}
            onHoverTechnician={hoverTechnicianDetail}
            showDispatches={canReadDispatches}
            workOrderPins={legend.visibleWorkOrderPins}
            selectedWorkOrderId={selectedWorkOrderId}
            onSelectWorkOrder={handleSelectWorkOrderFromMap}
            pulsingWorkOrderIds={pulsingWorkOrderIds}
            routes={routes}
            initialView={viewMemory.initialView}
            onMoveEnd={viewMemory.handleMoveEnd}
            panTarget={panTarget}
            maintenanceVehicleIds={maintenanceVehicleIds}
            insuredVehicleIds={insuredVehicleIds}
          />
        </div>

        {/* Diretiva do dono (2026-08-06): os chips passivos do topo-esquerdo SAÍRAM ("é para
            sair/excluir"). O que resta é o mínimo honesto (D-007/§7): erro de carga com retry e
            o contexto de OS filtrada com saída — e SÓ quando esses estados existem. */}
        {stale ? (
          <div className="opmap-error-banner">
            <StaleDataBanner lastUpdatedAt={refreshedAt ?? null} onRetry={() => void refresh()} />
          </div>
        ) : null}
        {canRequestRoutes && (activeRoadRoutes.status === "loading" || candidateRoutes.status === "loading") ? (
          <div className="opmap-error-banner" role="status">{activeRoadRoutes.items.some(Boolean) && activeRoadRoutes.status === "loading"
            ? "Atualizando rotas. O mapa ainda mostra o cálculo anterior."
            : "Calculando rotas…"}</div>
        ) : null}
        {canRequestRoutes && (activeRoadRoutes.status === "error" || candidateRoutes.status === "error" ||
          activeRoadRoutes.items.some((item) => item && ("error" in item || item.reason))) ? (
          <div className="opmap-error-banner" role="status">Linha reta (rota indisponível).</div>
        ) : null}
        {workOrderContextId ? (
          <div className="opmap-context-banner">
            <span>OS filtrada: {workOrderContextLabel}</span>
            <button type="button" onClick={clearWorkOrderContext} aria-label="Limpar contexto da OS">
              <X size={12} />
            </button>
          </div>
        ) : null}

        {/* D4 — savenote da memória da visão ("✓ Visão do mapa salva", fade 1.2s). */}
        <div className="opmap-savenote" data-visible={viewMemory.savenoteVisible ? "true" : undefined} aria-hidden="true">
          ✓ Visão do mapa salva
        </div>

        {denied ? (
          <div className="opmap-empty-overlay">
            <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar a localização da equipe de campo." />
          </div>
        ) : null}
        {failed && !hasMapContent && !denied ? (
          <div className="opmap-empty-overlay">
            <StatePanel
              tone="error"
              title="Não foi possível carregar o mapa"
              detail={fallbackReason ?? "Não foi possível consultar a API de localização."}
              actions={<StatePanelAction label="Tentar novamente" onClick={() => void refresh()} />}
            />
          </div>
        ) : null}
        {showEmptyState ? (
          <div className="opmap-empty-overlay">
            <StatePanel
              tone="empty"
              title="Nenhum técnico ou chamado no mapa"
              detail="Quando os Técnicos de Campo enviarem localização pelo aplicativo de campo, ou houver ordens de serviço abertas com endereço geolocalizado, os pontos aparecerão aqui automaticamente. Verifique se há despachos ativos — a tela se atualiza sozinha."
            />
          </div>
        ) : null}
        {showContextEmptyState ? (
          <div className="opmap-empty-overlay">
            <StatePanel
              tone="empty"
              title="Nenhum técnico ou despacho para esta OS"
              detail="O mapa não encontrou Técnicos de Campo ou despachos vinculados à OS informada no contexto atual."
              actions={<StatePanelAction label="Limpar contexto da OS" variant="secondary" onClick={clearWorkOrderContext} />}
            />
          </div>
        ) : null}

        {canReadWorkOrders ? (
          <>
            <FloatingBox
              id="recebidas"
              title="Recebidas"
              api={boxes}
              count={callGroups.received.length}
              countClassName={newCallIds.size > 0 ? "opmap-cnt--new" : undefined}
              countLabel={newCallIds.size > 0
                ? `${callGroups.received.length} chamados, ${newCallIds.size} novo${newCallIds.size === 1 ? "" : "s"}`
                : undefined}
            >
              {loading && !calls.length ? <Skeleton lines={3} /> : (
                <>
                  {callsWarning(callGroups.received.length)}
                  {ordersUnknown && !callGroups.received.length ? null : (
                    <OperationsIncomingCallsList
                      calls={callGroups.received}
                      selectedId={selectedWorkOrderId}
                      onSelect={handleSelectCall}
                      newIds={newCallIds}
                      draggableEnabled={canCreateDispatches}
                    />
                  )}
                  {removals.status === "error" ? <p className="opmap-box__warn" role="status">Não foi possível consultar os pedidos das autoridades</p> : null}
                </>
              )}
            </FloatingBox>
            <FloatingBox id="atendimento" title="Atendimento" api={boxes} onContentHeight={contentOf.atendimento} count={callGroups.inService.length}>
              {loading && !calls.length ? <Skeleton lines={2} /> : (
                <>
                  {callsWarning(callGroups.inService.length)}
                  {ordersUnknown && !callGroups.inService.length ? null : (
                    <OperationsInServiceList calls={callGroups.inService} selectedId={selectedWorkOrderId} onSelect={handleSelectCall} />
                  )}
                </>
              )}
            </FloatingBox>
          </>
        ) : null}
        <FloatingBox id="tecnicos" title="Técnicos" api={boxes} onContentHeight={contentOf.tecnicos} count={namedLocations.length}>
          {panelSkeleton ? (
            <Skeleton lines={4} />
          ) : failed && !namedLocations.length ? (
            <div className="opmap-empty" role="alert">
              <p>Não foi possível carregar os técnicos.</p>
              <Button type="button" size="sm" variant="secondary" onClick={() => void refresh()}>Tentar novamente</Button>
            </div>
          ) : (
            <OperationsOperatorList
              locations={namedLocations}
              selectedCallId={selectedCall?.id}
              selectedCallCode={selectedCall?.code}
              selectedCallCoordinate={selectedCallCoordinate}
              routesByUser={candidateRoutesByUser}
              canAllocate={canCreateDispatches}
              canAllocateLocation={(location) => canAllocateTo(selectedCall, operatorUserIdOf(location))}
              completionByOperator={technicianPerformance.byOperator}
              onAllocate={(location) =>
                selectedCall ? openDispatchConfirmation(selectedCall.id, operatorUserIdOf(location)) : undefined
              }
              onDropAllocate={handleDropAllocate}
              onOpenDetail={(location) => openTechnicianDetail(location, DRIVER_FOCUS_MINIMUM_ZOOM)}
              onHoverDetail={hoverTechnicianDetail}
            />
          )}
        </FloatingBox>
        {canListVehicles ? (
          <FloatingBox id="veiculos" title="Veículos" api={boxes} onContentHeight={contentOf.veiculos} count={vehicles.items.length}>
            <OperationsVehiclesList state={vehicles} positionsError={vehiclePositions.error} onOpen={setVehicleWindowId} />
          </FloatingBox>
        ) : null}
        {canReadWorkOrders ? (
          <FloatingBox id="despacho" title="Despacho" api={boxes} headerExtra={<DispatchBoxHeading call={boxCall} status={currentDispatch?.status} />}>
            <OperationsDispatchBox
              call={boxCall}
              dispatch={currentDispatch}
              dispatchesKnown={dispatchesKnown === true}
              refused={!canReadDispatches}
              onRetry={() => void refresh()}
              technicians={technicianChoices}
              vehicles={vehicles.items}
              preferredOperatorUserId={selectedCall && selectedCall.dispatch?.status === "draft" ? selectedCall.dispatch.operatorUserId : null}
              technicianName={selectedCall?.technicianName}
              tracking={{
                distanceKm: followUp.distanceKm,
                minutes: followUp.route?.mode === "road" && followUp.route.durationSeconds !== undefined ? followUp.route.durationSeconds / 60
                  : followUp.distanceKm === null ? null : estimateTravelMinutes(followUp.distanceKm),
                positionAgeMinutes: followUp.positionAgeMs === null ? null : followUp.positionAgeMs / 60_000,
              }}
              canDispatch={canCreateDispatches && Boolean(selectedCall?.canDispatch)}
              permissions={{
                changeStatus: dispatchPermissions.nextStatuses.length > 0,
                cancel: dispatchPermissions.cancel,
                reassign: dispatchPermissions.reassign,
                create: dispatchPermissions.create,
              }}
              drafts={drafts}
              onDraftsChange={setDrafts}
              onRequestDispatch={(_call, request) => { if (selectedCall) openConfirmation(selectedCall, request); }}
              onAction={(action) => { if (selectedCall?.dispatch) setPendingWindow({ kind: action, callId: selectedCall.id, seen: currentDispatch ?? selectedCall.dispatch }); }}
              onOpenOrder={selectedCall?.workOrderId ? () => navigate(`/work-orders/${selectedCall.workOrderId}`) : undefined}
              onLocate={() => void locateSelectedCall()}
              historyError={Boolean(followUp.problem)}
              onRetryHistory={() => void followUp.refresh()}
              busy={actions.pending}
            />
          </FloatingBox>
        ) : null}

        {detailLocation && !technicianWindowId ? (
          <OperationsTechnicianDetailPopover location={detailLocation} currentWorkOrder={detailLocation.currentWorkOrder ?? null} onClose={() => setDetailId(undefined)} />
        ) : null}

        {/* Toast de alocação bottom-center (copy honesta; erro real do backend em vermelho). */}
        <OperationsAllocationToast toll={chosenRoute?.toll} message={allocToast?.message ?? null} tone={allocToast?.tone ?? "success"} />
      </main>

      {/* As janelas ficam fora do palco: o palco isola a pilha e as caixas passariam por cima delas. */}
      <OperationsDispatchWindows
        key={pendingWindow ? `${pendingWindow.callId}:${pendingWindow.kind}` : "none"}
        window={buildWindow()}
        call={windowCall ? boxCallOf(windowCall) : null}
        vehicles={vehicles.items}
        close={closeWindow}
        changedElsewhere={changedElsewhere}
        current={windowDispatch}
        gone={Boolean(pendingWindow && !liveCall)}
        onAcknowledge={() => setPendingWindow((current) => {
          if (!current) return current;
          // Fora da criação, a intenção é sobre aquele despacho: conferir nunca a passa para outro.
          if (current.kind !== "confirm" && windowDispatch?.id !== current.seen?.id) return current;
          return { ...current, seen: windowDispatch };
        })}
      />
      {windowTechnician ? (
        <OperationsTechnicianWindow
          key={windowTechnician.id}
          name={windowTechnician.displayName}
          statusLabel={TECHNICIAN_STATE_LABEL[technicianState(windowTechnician)]}
          fixedVehicleLabel={canListVehicles ? (fixedVehicleOfTechnician ? `${fixedVehicleOfTechnician.plate} · ${fixedVehicleOfTechnician.model}` : null) : undefined}
          positionAgeMinutes={Math.max(0, (Date.now() - Date.parse(windowTechnician.capturedAt)) / 60_000)}
          calls={fichaCalls((dispatch) => dispatch.operatorUserId === windowTechnicianUserId, (call) => call.customerName)}
          allocateCode={technicianCallCode}
          onAllocate={() => { if (selectedCall && windowTechnicianUserId) openDispatchConfirmation(selectedCall.id, windowTechnicianUserId); }}
          onLocate={() => { setTechnicianWindowId(undefined); bumpPan({ lat: windowTechnician.latitude, lng: windowTechnician.longitude }, DRIVER_FOCUS_MINIMUM_ZOOM); }}
          onOpenCall={openCallFromFicha}
          onClose={() => setTechnicianWindowId(undefined)}
        />
      ) : null}
      {windowVehicle ? (
        <OperationsVehicleFicha
          key={windowVehicle.id}
          context={dispatchContext}
          vehicle={windowVehicle}
          positions={vehiclePositions}
          technicians={[...(technicianOptions ?? new Map<string, string>())].map(([userId, name]) => ({ userId, name }))}
          calls={fichaCalls((dispatch) => dispatch.towVehicleId === windowVehicle.id, (call) => call.technicianName)}
          onChanged={() => void reloadAll()}
          onOpenCall={openCallFromFicha}
          onClose={() => setVehicleWindowId(undefined)}
          onPan={(lat, lng) => setPanTarget({ lat, lng, minimumZoom: DRIVER_FOCUS_MINIMUM_ZOOM })}
        />
      ) : null}

      {/* D6 — legenda-FILTRO no rodapé, fora do palco: as caixas nunca a cobrem. */}
      <OperationsMapLegendFooter entries={legend.entries} onToggle={legend.toggle} showsVehicles={vehiclePositions.enabled} />
    </div>
  );
}
