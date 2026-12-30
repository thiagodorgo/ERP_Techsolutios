import type { ListMaintenanceOrdersResult, MaintenanceOrder } from "./maintenance-order.types.js";
import type { MaintenanceOrderItem, MaintenanceOrderTotals } from "./maintenance-order-item.types.js";
import type { FleetOdometerSuggestion } from "./maintenance-order.fleet-odometer.js";
import { computeLineTotal } from "./maintenance-order-item.validators.js";

const EMPTY_TOTALS: MaintenanceOrderTotals = { totalServices: 0, totalProducts: 0, total: 0, itemCount: 0 };

export type MaintenanceOrderDetail = {
  readonly totals?: MaintenanceOrderTotals;
  readonly items?: readonly MaintenanceOrderItem[];
  readonly showDamage?: boolean;
};

// §2.8 — DTO da linha: NUNCA tenant_id/maintenance_order_id-cross/client_action_id. lineTotal é DERIVADO.
export function toMaintenanceOrderItemDto(item: MaintenanceOrderItem) {
  return {
    id: item.id,
    itemType: item.itemType,
    description: item.description,
    unitValue: item.unitValue,
    quantity: item.quantity,
    lineTotal: computeLineTotal(item.unitValue, item.quantity),
    // Ω4C PR-08b — item de estoque baixado no item Tipo=ESTOQUE (id no MESMO tenant; §2.8: sem tenant externo).
    stockItemId: item.stockItemId ?? null,
    notes: item.notes ?? null,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
  };
}

export function toMaintenanceOrderDto(order: MaintenanceOrder, detail: MaintenanceOrderDetail = {}) {
  return {
    id: order.id,
    vehicleId: order.vehicleId,
    ...(order.expenseItemId ? { origin: "expense_report" } : {}),
    ...(detail.showDamage && order.damageId ? { damageId: order.damageId } : {}),
    workshopStatus: order.workshopStatus ?? "scheduled",
    vehicleStoppedAt: order.vehicleStoppedAt?.toISOString() ?? null,
    vehicleRestoredAt: order.vehicleRestoredAt?.toISOString() ?? null,
    type: order.type,
    status: order.status,
    scheduledFor: order.scheduledFor ? order.scheduledFor.toISOString() : null,
    completedAt: order.completedAt ? order.completedAt.toISOString() : null,
    cost: order.cost ?? null,
    budgetDueDate: order.budgetDueDate?.toISOString().slice(0, 10) ?? null,
    supplier: order.supplier ?? null,
    supplierId: order.supplierId ?? null,
    odometer: order.odometer ?? null,
    nextDueAt: order.nextDueAt ? order.nextDueAt.toISOString() : null,
    nextDueOdometer: order.nextDueOdometer ?? null,
    description: order.description,
    isActive: order.isActive,
    // Total do cabeçalho = Σ itens, DERIVADO server-side (o `cost` legado permanece; total é adicional/honesto).
    totals: detail.totals ?? EMPTY_TOTALS,
    ...(detail.items ? { items: detail.items.map(toMaintenanceOrderItemDto) } : {}),
    ...(order.accountingPosting ? { accountingPosting: order.accountingPosting } : {}),
    createdBy: order.createdBy ?? null,
    updatedBy: order.updatedBy ?? null,
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
  };
}

export function toMaintenanceOrderListDto(
  result: ListMaintenanceOrdersResult,
  totalsByOrderId: ReadonlyMap<string, MaintenanceOrderTotals> = new Map(),
) {
  return {
    items: result.items.map((order) => {
      const totals = totalsByOrderId.get(order.id) ?? EMPTY_TOTALS;
      return {
        id: order.id,
        vehicleId: order.vehicleId,
        ...(order.expenseItemId ? { origin: "expense_report" } : {}),
        workshopStatus: order.workshopStatus ?? "scheduled",
        vehicleStoppedAt: order.vehicleStoppedAt?.toISOString() ?? null,
        vehicleRestoredAt: order.vehicleRestoredAt?.toISOString() ?? null,
        type: order.type,
        status: order.status,
        scheduledFor: order.scheduledFor ? order.scheduledFor.toISOString() : null,
        completedAt: order.completedAt ? order.completedAt.toISOString() : null,
        cost: order.cost ?? null,
        budgetDueDate: order.budgetDueDate?.toISOString().slice(0, 10) ?? null,
        supplier: order.supplier ?? null,
        supplierId: order.supplierId ?? null,
        odometer: order.odometer ?? null,
        nextDueAt: order.nextDueAt ? order.nextDueAt.toISOString() : null,
        nextDueOdometer: order.nextDueOdometer ?? null,
        description: order.description,
        isActive: order.isActive,
        itemCount: totals.itemCount,
        itemsTotal: totals.total,
        createdAt: order.createdAt.toISOString(),
      };
    }),
    pagination: {
      limit: result.limit,
      offset: result.offset,
      total: result.total,
    },
  };
}

// GET /maintenance-orders/odometer-suggestion — { suggestedOdometer, source, recordedAt } | null (sem histórico).
// source agora inclui "traccar" (a MAIOR amostra válida de telemetria vira a proveniência, quando `vehicles` E
// `telemetry` estão ligados). recordedAt carrega o carimbo da amostra de telemetria (null p/ manual). O guard
// monotônico (422) permanece; a sugestão só pré-preenche — nunca reescreve histórico.
export function toOdometerSuggestionDto(suggestion: FleetOdometerSuggestion | null) {
  if (!suggestion) {
    return { data: null };
  }
  return {
    data: {
      suggestedOdometer: suggestion.suggestedOdometer,
      source: suggestion.source,
      recordedAt: suggestion.recordedAt ? suggestion.recordedAt.toISOString() : null,
    },
  };
}
