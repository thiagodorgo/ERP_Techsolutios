import { BellRing, Inbox, Truck, Users, Wrench, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";

import { boxesStorageKey, FloatingBox, FloatingBoxBar, useFloatingBoxes, useStageSize, type FloatingBoxBarItem, type BoxDefault, type Size } from "../../../../components/floating-boxes";
import { StaleDataBanner, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Skeleton } from "../../../../components/ui";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import {
  buildIncomingCalls,
  buildInServiceCalls,
  filterFieldLocationsByWorkOrder,
  isInServiceWorkOrderStatus,
  resolveAssignedTechnicianName,
} from "../operations-map.adapter";
import type { FieldLocationItem, OperationsIncomingCall, OperationsInServiceCall, OperationsMapFocusTarget } from "../operations-map.types";
import { useOperationsMap, useOperationsMapRoutes } from "../useOperationsMap";
import { activeRoutePairs, allocationRoutePairs, backendRoutesEnabled } from "../operations-map-routes.service";
import type { OperationsRoutePair, OperationsRouteResult } from "../operations-map.types";
import { useNewWorkOrderAlert } from "../hooks/useNewWorkOrderAlert";
import { useTechnicianPerformance } from "../hooks/useTechnicianPerformance";
import { useLegendFilter } from "../hooks/useLegendFilter";
import { useMapViewMemory } from "../hooks/useMapViewMemory";
import { getWorkOrderPriorityColor, isAllocatableFieldLocationStatus, isValidMapCoordinate } from "../map/mapMarkers";
import { buildWorkOrderRouteFeatureCollection, findAssignedLocation } from "../map/routeLines";
import {
  buildAllocationCandidates,
  computeDistanceKm,
  formatAllocationRoute,
  MAX_ALLOCATION_ROUTE_CANDIDATES,
  rankAllocationCandidates,
  operatorUserIdOf,
  type Coordinate,
} from "../allocation";
import { useAllocateDispatch } from "../hooks/useAllocateDispatch";
import { getWorkOrderPriorityLabel } from "../../../work-orders/work-orders.adapter";
import { OperationsMapCanvas } from "../components/OperationsMapCanvas";
import { OperationsVehiclesPanel } from "../components/OperationsVehiclesPanel";
import { OperationsIncomingCallsList } from "../components/OperationsIncomingCallsList";
import { OperationsInServiceList } from "../components/OperationsInServiceList";
import { OperationsOperatorList } from "../components/OperationsOperatorList";
import { OperationsMapLegendFooter } from "../components/OperationsMapLegendFooter";
import { OperationsTechnicianDetailPopover } from "../components/OperationsTechnicianDetailPopover";
import { OperationsOsMarkerPopup } from "../components/OperationsOsMarkerPopup";
import { OperationsAllocationToast } from "../components/OperationsAllocationToast";
import { geocodeWorkOrder } from "../../../work-orders/work-orders.service";
import { DispatchVehiclePicker, vehicleChoicePayload } from "../../dispatches/components/DispatchVehiclePicker";
import { DispatchVehicleChangeForm } from "../../dispatches/components/DispatchVehicleChangeForm";

/**
 * J-MAPAS-10 (PLANO-MAPA-PIXEL, PR-1) — Mapa Operacional recriado "pixel a pixel" sobre o
 * protótipo do dono (`Mapa Operacional.html`): stage full-viewport com o mapa CLARO, chips de
 * estado top-left, STACK de 3 painéis de vidro navy à direita (Chamados recebidos / Em
 * Atendimento / Técnicos de campo, com pills de colapso), LEGENDA-FILTRO no rodapé (8 itens,
 * contagem no tooltip, toggle de camada), memória da visão + savenote, detail popover do
 * técnico, popup do marker com os 3 mais próximos, seleção→Alocar por linha, drag-and-drop
 * nativo OS→técnico, toast de confirmação e Esc limpando a seleção.
 *
 * Divergências A2 consolidadas em D-MAPA-PIXEL (controle/decisoes.md): SummaryCards/barra de
 * filtros/params de URL/painéis de detalhe/popups D-E saíram; ?workOrderId permanece; alerta
 * M-5 de OS nova permanece; toast com copy honesta (D-007). Toda alocação usa o endpoint REAL
 * POST /operations/dispatches via useAllocateDispatch (404/409/422 traduzidos, nunca fabricado).
 */

const ALLOCATION_TOAST_TTL_MS = 3600;

// Canto inferior direito do mapa: controles de aproximação e atribuição. Nenhuma caixa cobre.
export const MAP_CONTROLS_RESERVE = { width: 300, height: 84 } as const;

// As caixas do mapa: quem nasce onde.
export const MAP_BOX_IDS = ["recebidas", "atendimento", "tecnicos", "veiculos", "despacho"] as const;
/** O despacho só abre com um chamado escolhido: nasce sempre fechado. */
const MAP_TRANSIENT_BOXES = ["despacho"] as const;
/** Abrir o despacho recolhe o que ele cobriria. */
const MAP_BOX_FOLDS = { despacho: ["veiculos", "tecnicos"] } as const;

export function mapBoxDefaults(stage: Size): Record<(typeof MAP_BOX_IDS)[number], BoxDefault> {
  const calls = Math.floor((stage.height - 24 - 8) * 0.54);
  const base = { x: 12, y: 12, width: 320, aberta: true, min: false } as const;
  return {
    recebidas: { ...base, ax: "l", ay: "t", height: calls, z: 4 },
    atendimento: { ...base, ax: "l", ay: "b", height: stage.height - 24 - 8 - calls, z: 3 },
    tecnicos: { ...base, ax: "r", ay: "t", height: 208, z: 2 },
    veiculos: { ...base, ax: "r", ay: "t", y: 12 + 208 + 8, height: Math.min(250, stage.height - 228 - MAP_CONTROLS_RESERVE.height), z: 1 },
    despacho: { ...base, ax: "r", ay: "b", y: MAP_CONTROLS_RESERVE.height, width: 652, height: 352, aberta: false, z: 5 },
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
  } = useOperationsMap();
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can, permissions } = usePermissions();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  // Seleção de OS ("os-selected") + detalhe de técnico + pan imperativo + popup/toast.
  const [selectedWorkOrderId, setSelectedWorkOrderId] = useState<string | undefined>(undefined);
  const [vehicleChoice, setVehicleChoice] = useState<{ workOrderId: string; value: string }>();
  const [vehicleConfirmationPending, setVehicleConfirmationPending] = useState(false);
  const [detailId, setDetailId] = useState<string | undefined>(undefined);
  const [panTarget, setPanTarget] = useState<OperationsMapFocusTarget | null>(null);
  const [closePopupSignal, setClosePopupSignal] = useState(0);
  const [allocToast, setAllocToast] = useState<{ message: string; tone: "success" | "error" } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [chosen, setChosen] = useState<{ tenantId?: string; pair: OperationsRoutePair }>();
  const pendingPairRef = useRef<typeof chosen>(undefined);
  const pendingSuccessToastRef = useRef<string | null>(null);

  // Caixas móveis: posição e estado são preferência da pessoa naquela organização.
  const [stageRef, stageSize] = useStageSize();
  const boxes = useFloatingBoxes({
    storageKey: boxesStorageKey(activeContext?.tenantId, session?.user?.id),
    ids: MAP_BOX_IDS,
    defaults: mapBoxDefaults,
    stage: stageSize,
    transient: MAP_TRANSIENT_BOXES,
    foldTargets: MAP_BOX_FOLDS,
    reserved: MAP_CONTROLS_RESERVE,
  });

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

  // Split rec/atd do protótipo (J-MAPAS-10) sobre as MESMAS listas já lidas (nenhum fetch novo).
  const incomingCalls = useMemo(
    () => buildIncomingCalls(visibleWorkOrderPins, visibleWorkOrdersWithoutLocation),
    [visibleWorkOrderPins, visibleWorkOrdersWithoutLocation],
  );
  const inServiceCalls = useMemo(
    () => buildInServiceCalls(visibleWorkOrderPins, visibleWorkOrdersWithoutLocation, workOrderContextLocations),
    [visibleWorkOrderPins, visibleWorkOrdersWithoutLocation, workOrderContextLocations],
  );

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

  const selectedCall = useMemo(
    () => incomingCalls.find((call) => call.id === selectedWorkOrderId) ?? null,
    [incomingCalls, selectedWorkOrderId],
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

  const detailLocation = detailId ? workOrderContextLocations.find((location) => location.id === detailId) : undefined;
  const detailCurrentWorkOrder = useMemo(() => {
    if (!detailLocation) return null;
    if (detailLocation.currentWorkOrder) {
      return { id: detailLocation.currentWorkOrder.id, code: detailLocation.currentWorkOrder.code };
    }
    const assignedPin = visibleWorkOrderPins.find(
      (pin) => isInServiceWorkOrderStatus(pin.status) && findAssignedLocation(pin, [detailLocation]) !== null,
    );
    return assignedPin ? { id: assignedPin.id, code: assignedPin.code } : null;
  }, [detailLocation, visibleWorkOrderPins]);

  const bumpPan = useCallback((coordinate: Coordinate, minimumZoom?: number) => {
    setPanTarget({ ...coordinate, minimumZoom });
  }, []);

  // M-5 — alerta de OS nova sobre a fila de RECEBIDAS (diff client-side; anti-spam; LGPD).
  const { toasts: newCallToasts, newIds: newCallIds, pulseIds: pulsingWorkOrderIds, dismissToast } =
    useNewWorkOrderAlert({ calls: incomingCalls });

  // Alocação REAL (POST /operations/dispatches) — feedback nunca fabricado.
  const allocation = useAllocateDispatch(dispatchContext, refresh);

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

  const performAllocation = useCallback(
    async (workOrder: { readonly id: string; readonly code: string }, location: FieldLocationItem) => {
      if (!canCreateDispatches) return;
      if (vehicleConfirmationPending) return;
      if (!isAllocatableFieldLocationStatus(location.status)) return; // pausado/offline/bloqueado não recebe; sem status, o backend decide
      const coordinate = callCoordinateById.get(workOrder.id) ?? null;
      const km = coordinate ? computeDistanceKm(location, coordinate) : null;
      const candidateRoute = workOrder.id === selectedCall?.id && location.userId
        ? candidateRoutesByUser.get(location.userId)
        : undefined;
      pendingPairRef.current = location.userId ? {
        tenantId: dispatchContext.tenantId,
        pair: { workOrderId: workOrder.id, fieldLocationUserId: location.userId },
      } : undefined;
      // Copy HONESTA (divergência 7): estimativa sempre rotulada; a frase de chegada do
      // protótipo é proibida pela regra ETA-honesto (J-MAPAS-7).
      pendingSuccessToastRef.current =
        km !== null
          ? `✓ ${workOrder.code} alocada para ${location.displayName} — ${formatAllocationRoute(km, candidateRoute)}`
          : `✓ ${workOrder.code} alocada para ${location.displayName}`;
      await allocation.allocate(
        { workOrderId: workOrder.id, operatorUserId: operatorUserIdOf(location), ...vehicleChoicePayload(vehicleChoice?.workOrderId === workOrder.id ? vehicleChoice.value : "") },
        location.displayName,
      );
    },
    [allocation, callCoordinateById, canCreateDispatches, candidateRoutesByUser, dispatchContext.tenantId, selectedCall?.id, vehicleChoice, vehicleConfirmationPending],
  );

  // Resultado REAL da alocação → toast (sucesso com a copy honesta; erro traduzido do backend).
  useEffect(() => {
    if (!allocation.feedback) return;
    if (allocation.feedback.kind === "success") {
      showAllocationToast(pendingSuccessToastRef.current
        ? `${pendingSuccessToastRef.current} · ${allocation.feedback.vehicleLabel ?? "Viatura não informada"}`
        : allocation.feedback.message, "success");
      setChosen(pendingPairRef.current);
      pendingPairRef.current = undefined;
      pendingSuccessToastRef.current = null;
      setSelectedWorkOrderId(undefined); // protótipo: alocada → seleção limpa
      setClosePopupSignal((value) => value + 1);
    } else {
      showAllocationToast(allocation.feedback.message, "error");
    }
    allocation.resetFeedback();
  }, [allocation, allocation.feedback, showAllocationToast]);

  // Esc limpa a seleção e fecha popover/popup (verbatim do protótipo).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setSelectedWorkOrderId(undefined);
      setDetailId(undefined);
      setClosePopupSignal((value) => value + 1);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const handleSelectCall = useCallback(
    (call: OperationsIncomingCall, options?: { readonly pan?: boolean }) => {
      setSelectedWorkOrderId((current) => (current === call.id ? undefined : call.id));
      if (options?.pan === false) return;
      const coordinate = callCoordinateById.get(call.id);
      if (coordinate) bumpPan(coordinate);
    },
    [bumpPan, callCoordinateById],
  );

  // Clique no MARKER de OS: seleciona só chamado RECEBIDO (protótipo); o popup abre no canvas.
  const handleSelectWorkOrderFromMap = useCallback(
    (id: string) => {
      if (incomingCalls.some((call) => call.id === id)) {
        setSelectedWorkOrderId((current) => (current === id ? undefined : id));
      }
    },
    [incomingCalls],
  );

  // Diretiva do dono (2026-08-06): o detalhe do técnico abre por HOVER (some sozinho ao sair o
  // mouse) E por CLIQUE (fica fixo até fechar manualmente). Hover nunca move o mapa; o pan só
  // acontece no clique — ação explícita do operador (o mapa não tem vida própria).
  const detailPinnedRef = useRef(false);

  const openTechnicianDetail = useCallback(
    (location: FieldLocationItem, minimumZoom?: number) => {
      detailPinnedRef.current = true;
      setDetailId(location.id);
      if (isValidMapCoordinate(location.latitude, location.longitude)) {
        bumpPan({ lat: location.latitude, lng: location.longitude }, minimumZoom);
      }
    },
    [bumpPan],
  );

  const hoverTechnicianDetail = useCallback((location: FieldLocationItem | null) => {
    if (location) {
      // Hover não rouba um detalhe já fixado por clique.
      if (!detailPinnedRef.current) setDetailId(location.id);
      return;
    }
    if (!detailPinnedRef.current) setDetailId(undefined);
  }, []);

  const closeTechnicianDetail = useCallback(() => {
    detailPinnedRef.current = false;
    setDetailId(undefined);
  }, []);

  const handlePanToInService = useCallback(
    (call: OperationsInServiceCall) => {
      const coordinate = callCoordinateById.get(call.id);
      if (coordinate) bumpPan(coordinate);
    },
    [bumpPan, callCoordinateById],
  );

  const handleDropAllocate = useCallback(
    (workOrderId: string, location: FieldLocationItem) => {
      const call = incomingCalls.find((item) => item.id === workOrderId);
      if (!call) return;
      void performAllocation({ id: call.id, code: call.code }, location);
    },
    [incomingCalls, performAllocation],
  );

  // Ω1b-2 — geocodificar sob demanda (CTA migrado para o card "Sem GPS"): work_orders:update.
  const handleGeocodeWorkOrder = canGeocodeWorkOrders
    ? async (id: string) => {
        const result = await geocodeWorkOrder(dispatchContext, id);
        if (result.geocoded) await refresh();
        return result;
      }
    : undefined;

  // D5.2 — popup do marker: 3 técnicos REAIS mais próximos (exclui pausado/offline/bloqueado, km asc, slice 3).
  const renderWorkOrderPopup = useCallback(
    (workOrderId: string): ReactNode => {
      const pin = visibleWorkOrderPins.find((item) => item.id === workOrderId);
      if (!pin) return null;
      const phase = isInServiceWorkOrderStatus(pin.status) ? "atd" : "rec";
      const popupCandidates =
        phase === "rec"
          ? rankAllocationCandidates(buildAllocationCandidates(
              workOrderContextLocations.filter((location) => isAllocatableFieldLocationStatus(location.status)),
              { lat: pin.latitude, lng: pin.longitude },
              technicianPerformance.byOperator,
            ), "nearest", false)
              .filter((candidate) => candidate.distanceKm !== null)
              .slice(0, MAX_ALLOCATION_ROUTE_CANDIDATES)
          : [];
      return (
        <OperationsOsMarkerPopup
          pin={pin}
          phase={phase}
          technicianName={phase === "atd" ? resolveAssignedTechnicianName(pin, workOrderContextLocations) : undefined}
          candidates={popupCandidates}
          routesByUser={selectedCall?.id === pin.id ? candidateRoutesByUser : undefined}
          canAllocate={canCreateDispatches && !vehicleConfirmationPending}
          pendingOperatorUserId={allocation.pendingOperatorUserId}
          onAllocate={(candidate) => void performAllocation({ id: pin.id, code: pin.code }, candidate.location)}
          onOpenWorkOrder={(id) => navigate(`/work-orders/${id}`)}
        />
      );
    },
    [
      allocation.pendingOperatorUserId,
      candidateRoutesByUser,
      selectedCall?.id,
      canCreateDispatches,
      navigate,
      performAllocation,
      technicianPerformance.byOperator,
      visibleWorkOrderPins,
      workOrderContextLocations,
      vehicleConfirmationPending,
    ],
  );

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

  const canListVehicles = ["work_orders:create", "work_orders:assign", "field_dispatch:create"].some((key) => can(key));
  const barItems: FloatingBoxBarItem[] = [
    ...(canReadWorkOrders ? [
      { id: "recebidas", label: "Recebidas", icon: <Inbox size={16} aria-hidden="true" />, count: incomingCalls.length },
      { id: "atendimento", label: "Atendimento", icon: <Wrench size={16} aria-hidden="true" />, count: inServiceCalls.length },
    ] : []),
    { id: "tecnicos", label: "Técnicos", icon: <Users size={16} aria-hidden="true" />, count: workOrderContextLocations.length },
    ...(canListVehicles ? [{ id: "veiculos", label: "Veículos", icon: <Truck size={16} aria-hidden="true" />, count: vehiclePositions.items.length }] : []),
  ];

  return (
    <div className="operations-map-page opmap-page">
      <div className="opmap-head">
        <h1>Mapa Operacional</h1>
        <FloatingBoxBar api={boxes} items={barItems} label="Caixas do mapa" />
      </div>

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

      <main ref={stageRef} className="opmap-stage" aria-label="Mapa operacional em tempo real">
        <div className="opmap-stage__map">
          <OperationsMapCanvas
            vehiclePositions={vehiclePositions.enabled ? vehiclePositions.items : []}
            locations={legend.visibleLocations}
            selectedId={detailId}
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
            renderWorkOrderPopup={renderWorkOrderPopup}
            closePopupSignal={closePopupSignal}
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
              count={incomingCalls.length}
              countClassName={newCallIds.size > 0 ? "opmap-cnt--new" : undefined}
              countLabel={newCallIds.size > 0
                ? `${incomingCalls.length} chamados, ${newCallIds.size} novo${newCallIds.size === 1 ? "" : "s"}`
                : undefined}
            >
              {panelSkeleton ? (
                <Skeleton lines={3} />
              ) : (
                <>
                  {canCreateDispatches && selectedCall ? <DispatchVehiclePicker key={selectedCall.id} context={dispatchContext}
                    value={vehicleChoice?.workOrderId === selectedCall.id ? vehicleChoice.value : ""}
                    onConfirmationChange={setVehicleConfirmationPending}
                    onChange={value => setVehicleChoice({ workOrderId: selectedCall.id, value })} /> : null}
                  <OperationsIncomingCallsList
                    calls={incomingCalls}
                    selectedId={selectedWorkOrderId}
                    onSelect={handleSelectCall}
                    newIds={newCallIds}
                    draggableEnabled={canCreateDispatches}
                    onGeocode={handleGeocodeWorkOrder}
                  />
                </>
              )}
            </FloatingBox>
            <FloatingBox id="atendimento" title="Atendimento" api={boxes} count={inServiceCalls.length}>
              {panelSkeleton ? <Skeleton lines={2} /> : <OperationsInServiceList calls={inServiceCalls} onPan={handlePanToInService} />}
            </FloatingBox>
          </>
        ) : null}
        <FloatingBox id="tecnicos" title="Técnicos" api={boxes} count={workOrderContextLocations.length}>
          {panelSkeleton ? (
            <Skeleton lines={4} />
          ) : (
            <OperationsOperatorList
              locations={workOrderContextLocations}
              selectedCallId={selectedCall?.id}
              selectedCallCoordinate={selectedCallCoordinate}
              routesByUser={candidateRoutesByUser}
              canAllocate={canCreateDispatches && !vehicleConfirmationPending}
              completionByOperator={technicianPerformance.byOperator}
              onAllocate={(location) =>
                selectedCall ? void performAllocation({ id: selectedCall.id, code: selectedCall.code }, location) : undefined
              }
              onDropAllocate={handleDropAllocate}
              onOpenDetail={(location) => openTechnicianDetail(location, DRIVER_FOCUS_MINIMUM_ZOOM)}
              onHoverDetail={hoverTechnicianDetail}
            />
          )}
        </FloatingBox>
        {canListVehicles ? (
          <FloatingBox id="veiculos" title="Veículos" api={boxes} count={vehiclePositions.items.length}>
            <OperationsVehiclesPanel
              key={`${activeContext?.tenantId}:${activeContext?.branchId}:${session?.accessToken}`}
              context={dispatchContext} positions={vehiclePositions}
              onChanged={() => void refresh()}
              onPan={(lat, lng) => setPanTarget({ lat, lng, minimumZoom: DRIVER_FOCUS_MINIMUM_ZOOM })}
            />
          </FloatingBox>
        ) : null}

        {/* Detail popover do técnico (270px, right 372 / top 64 — verbatim). */}
        {detailLocation ? (
          <OperationsTechnicianDetailPopover
            location={detailLocation}
            currentWorkOrder={detailCurrentWorkOrder}
            onClose={closeTechnicianDetail}
          >
            <p>{detailLocation.currentDispatch?.towVehicle ? `Viatura: ${detailLocation.currentDispatch.towVehicle.plate} · ${detailLocation.currentDispatch.towVehicle.model}` : "Viatura do chamado não informada"}</p>
            {/* A partir de "No local" a viatura trava, como o técnico. */}
            {canCreateDispatches && ["arrived", "in_service"].includes(detailLocation.currentDispatch?.status ?? "") ?
              <button type="button" className="ui-button ui-button--secondary" disabled title="Atendimento iniciado">Trocar viatura</button> : null}
            {canCreateDispatches && detailLocation.currentDispatch && !["arrived", "in_service", "completed", "cancelled", "failed"].includes(detailLocation.currentDispatch.status) ?
              <DispatchVehicleChangeForm key={`${activeContext?.tenantId}:${detailLocation.currentDispatch.id}`} context={dispatchContext} dispatchId={detailLocation.currentDispatch.id} onChanged={() => void refresh()} /> : null}
          </OperationsTechnicianDetailPopover>
        ) : null}

        {/* Toast de alocação bottom-center (copy honesta; erro real do backend em vermelho). */}
        <OperationsAllocationToast toll={chosenRoute?.toll} message={allocToast?.message ?? null} tone={allocToast?.tone ?? "success"} />
      </main>

      {/* D6 — legenda-FILTRO no rodapé, fora do palco: as caixas nunca a cobrem. */}
      <OperationsMapLegendFooter entries={legend.entries} onToggle={legend.toggle} showsVehicles={vehiclePositions.enabled} />
    </div>
  );
}
