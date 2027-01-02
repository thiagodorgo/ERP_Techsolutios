import type { DispatchListItem } from "../dispatches/dispatches.types";
import type { RemovalItem } from "../../patios/requests/requests.types";
import type { WorkOrderPriority, WorkOrderStatus } from "../../work-orders/work-orders.types";
import type { FieldLocationItem, OperationsMapData, OperationsMapWorkOrderWithoutLocation } from "./operations-map.types";

export type MapDispatchIndex = ReadonlyMap<string, DispatchListItem>;
export type MapCall = Omit<OperationsMapWorkOrderWithoutLocation, "status" | "priority"> & {
  readonly workOrderId: string | null;
  readonly status?: WorkOrderStatus;
  readonly priority: WorkOrderPriority | "unknown";
  readonly hasLocation: boolean;
  readonly removal?: RemovalItem;
  readonly dispatch?: DispatchListItem;
  readonly dispatchState: ReturnType<typeof mapCallDispatchState>;
  readonly technicianName: string;
  readonly canDispatch: boolean;
};

const terminalDispatches = new Set(["completed", "cancelled", "failed"]);
const terminalOrders = new Set(["completed", "cancelled", "rejected"]);

/** Um aberto vence qualquer encerrado; dentro de cada classe vale o mais recente. */
export function selectDispatchesByWorkOrder(dispatches: readonly DispatchListItem[]): MapDispatchIndex {
  const index = new Map<string, DispatchListItem>();
  const time = (dispatch: DispatchListItem) => Date.parse(dispatch.updatedAt ?? dispatch.createdAt) || 0;
  for (const dispatch of dispatches) {
    const previous = index.get(dispatch.workOrderId);
    const active = !terminalDispatches.has(dispatch.status);
    const wasActive = previous && !terminalDispatches.has(previous.status);
    if (!previous || (active && !wasActive) || (active === wasActive &&
      (time(dispatch) > time(previous) || (time(dispatch) === time(previous) && dispatch.id.localeCompare(previous.id) > 0)))) {
      index.set(dispatch.workOrderId, dispatch);
    }
  }
  return index;
}

export function mapCallDispatchState(dispatch: DispatchListItem | undefined, dispatchesKnown: boolean) {
  if (!dispatchesKnown) return "unknown";
  return dispatch?.status ?? "none";
}

/** Fonte da localização primeiro, opções de despacho depois; nenhum nome ou identificador inventado. */
export function resolveMapTechnicianName(
  userId: string | null | undefined,
  locations: readonly FieldLocationItem[],
  technicianOptions: ReadonlyMap<string, string> = new Map(),
  operatorId?: string | null,
): string {
  const location = locations.find((item) =>
    (userId && (item.userId === userId || item.operatorId === userId)) || (operatorId && item.operatorId === operatorId));
  const locationName = location?.operatorName?.trim() ||
    (location?.displayName !== "Nome indisponível" ? location?.displayName?.trim() : undefined);
  userId = userId ?? "";
  return (locationName || undefined)
    ?? technicianOptions.get(userId)
    ?? "Nome indisponível";
}

export function mapCallGroup(call: Pick<MapCall, "status" | "dispatch" | "workOrderId">): "received" | "inService" | null {
  if (!call.workOrderId) return "received";
  if (!call.status) return "received";
  if (terminalOrders.has(call.status)) return null;
  if (call.status !== "open") return "inService";
  return call.dispatch && call.dispatch.status !== "draft" && !terminalDispatches.has(call.dispatch.status)
    ? "inService" : "received";
}

/** União pela ordem, com os campos reais da ordem prevalecendo sobre o pedido. Sem coordenadas na lista. */
export function buildMapCalls(data: OperationsMapData, removals: readonly RemovalItem[] = []): MapCall[] {
  const dispatches = data.dispatchesByWorkOrder ?? new Map();
  const names = data.technicianOptions ?? new Map();
  const removalByOrder = new Map(removals.filter((item) => item.status === "RECEIVED" && item.workOrderId)
    .map((item) => [item.workOrderId!, item]));
  const calls: MapCall[] = [];
  const seen = new Set<string>();
  const orders = [
    ...(data.workOrderPins ?? []).map(({ latitude: _lat, longitude: _lng, ...item }) => ({ ...item, hasLocation: true })),
    ...(data.workOrdersWithoutLocation ?? []).map((item) => ({ ...item, hasLocation: false })),
  ];
  for (const order of orders) {
    const workOrderId = order.id;
    if (seen.has(workOrderId)) continue;
    seen.add(workOrderId);
    const dispatch = dispatches.get(workOrderId);
    const dispatchState = mapCallDispatchState(dispatch, data.dispatchesKnown === true);
    calls.push({
      ...order, workOrderId, removal: removalByOrder.get(workOrderId), dispatch, dispatchState,
      technicianName: resolveMapTechnicianName(dispatch?.operatorUserId ?? order.assignedUserId, data.locations, names, order.assignedOperatorId),
      canDispatch: data.workOrdersKnown === true && dispatchState !== "unknown" &&
        !terminalOrders.has(order.status) && ["none", "draft", "cancelled", "failed"].includes(dispatchState),
    });
  }
  for (const removal of removals) {
    if (removal.status !== "RECEIVED") continue;
    const workOrderId = removal.workOrderId;
    if (workOrderId && seen.has(workOrderId)) continue;
    if (workOrderId) seen.add(workOrderId);
    // O pedido não informa a situação atual da ordem. Só a leitura de ordens pode autorizar despacho.
    calls.push({
      id: workOrderId ?? `removal:${removal.id}`, workOrderId, code: removal.plate ?? "Pedido da autoridade",
      title: removal.occurrenceType ?? "Pedido da autoridade", priority: "unknown", hasLocation: false,
      customerName: removal.authorityUnitName ?? removal.authorityName, serviceAddress: removal.address,
      createdAt: removal.requestedAt, removal, dispatch: workOrderId ? dispatches.get(workOrderId) : undefined,
      dispatchState: mapCallDispatchState(workOrderId ? dispatches.get(workOrderId) : undefined, data.dispatchesKnown === true),
      technicianName: "Nome indisponível", canDispatch: false,
    });
  }
  return calls;
}

export function groupMapCalls(calls: readonly MapCall[]) {
  return {
    received: calls.filter((call) => mapCallGroup(call) === "received"),
    inService: calls.filter((call) => mapCallGroup(call) === "inService"),
  };
}

export const MAP_CALL_FILTERS = {
  all: (_call) => true,
  urgent: (call) => call.priority === "urgent",
  authority: (call) => Boolean(call.removal),
  withoutLocation: (call) => !call.hasLocation,
  waiting: (call) => ["assigned", "accepted", "reassigned"].includes(call.dispatch?.status ?? call.status ?? ""),
  onRoute: (call) => (call.dispatch?.status ?? call.status) === "on_route",
  onSite: (call) => ["arrived", "in_service", "on_site", "in_progress", "paused"].includes(call.dispatch?.status ?? call.status ?? ""),
} satisfies Record<string, (call: MapCall) => boolean>;
export type MapCallFilter = keyof typeof MAP_CALL_FILTERS;

export function filterMapCalls(calls: readonly MapCall[], filter: MapCallFilter): MapCall[] {
  return calls.filter(MAP_CALL_FILTERS[filter]);
}

export function countMapCalls(calls: readonly MapCall[]): Record<MapCallFilter, number> {
  return Object.fromEntries(Object.entries(MAP_CALL_FILTERS).map(([key, predicate]) => [key, calls.filter(predicate).length])) as Record<MapCallFilter, number>;
}

export function toggleMapCallFilter(current: MapCallFilter, clicked: MapCallFilter): MapCallFilter {
  return current === clicked ? "all" : clicked;
}
