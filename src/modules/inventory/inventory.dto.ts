import type { AbcSummary } from "./inventory.abc.js";
import type {
  CustodySummary,
  InventoryItemWithSaldo,
  ListInventoryItemsResult,
  ListStockMovementsResult,
  StockMovement,
  StockTransferResult,
  TechnicianStock,
  TechnicianStockCustody,
} from "./inventory.types.js";

/** Accepts the F7b derived view, tolerating the F7a saldo-only shape (reorder fields default). */
type InventoryItemDtoInput = InventoryItemWithSaldo & {
  readonly reorderPoint?: number | null;
  readonly needsReorder?: boolean;
};

/**
 * The external `tenant_id` is never exposed. `saldo` is the DERIVED balance
 * (R7.1 — Σ quantidade_sinalizada, never a stored column), `belowMin` is the
 * derived below-minimum flag (saldo < minQuantity), and `reorderPoint`/
 * `needsReorder` are the DERIVED reorder-point signals (R7.5 — never stored;
 * reorderPoint is null when leadTimeDays is unknown).
 */
export function toInventoryItemDto(item: InventoryItemDtoInput, costsVisible: boolean) {
  const money = (value: number): number | null => (costsVisible ? value : null); // custo
  return {
    id: item.id,
    sku: item.sku,
    name: item.name,
    unit: item.unit,
    minQuantity: item.minQuantity,
    maxQuantity: item.maxQuantity ?? null,
    abcClass: item.abcClass ?? null,
    avgCost: money(item.avgCost),
    leadTimeDays: item.leadTimeDays ?? null,
    safetyStock: item.safetyStock ?? null,
    saldo: item.saldo,
    belowMin: item.saldo < item.minQuantity,
    reorderPoint: item.reorderPoint ?? null,
    needsReorder: item.needsReorder ?? false,
    isActive: item.isActive,
    // Ω4C PR-08 — AutEM item fields (labels PT-BR na fronteira; enum-app em inglês).
    isFuel: item.isFuel,
    itemType: item.itemType,
    purchasePrice: item.purchasePrice == null ? null : money(item.purchasePrice),
    salePrice: item.salePrice == null ? null : money(item.salePrice),
    description: item.description ?? null,
    createdBy: item.createdBy ?? null,
    updatedBy: item.updatedBy ?? null,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
    // B-SEG-ORCAMENTO-ESTOQUE-PATIO (PR 1) — sinal para a tela: quem NÃO vê a organização inteira
    // recebe custo/preço null E este false (o formulário esconde e não envia Compra/Venda).
    costsVisible,
  };
}

export function toInventoryItemListDto(result: ListInventoryItemsResult, costsVisible: boolean) {
  const money = (value: number): number | null => (costsVisible ? value : null); // custo
  return {
    items: result.items.map((item) => ({
      id: item.id,
      sku: item.sku,
      name: item.name,
      unit: item.unit,
      minQuantity: item.minQuantity,
      maxQuantity: item.maxQuantity ?? null,
      abcClass: item.abcClass ?? null,
      avgCost: money(item.avgCost),
      leadTimeDays: item.leadTimeDays ?? null,
      safetyStock: item.safetyStock ?? null,
      saldo: item.saldo,
      belowMin: item.saldo < item.minQuantity,
      reorderPoint: item.reorderPoint ?? null,
      needsReorder: item.needsReorder,
      isActive: item.isActive,
      isFuel: item.isFuel,
      itemType: item.itemType,
      purchasePrice: item.purchasePrice == null ? null : money(item.purchasePrice),
      salePrice: item.salePrice == null ? null : money(item.salePrice),
      description: item.description ?? null,
      createdAt: item.createdAt.toISOString(),
      costsVisible,
    })),
    pagination: {
      limit: result.limit,
      offset: result.offset,
      total: result.total,
    },
    // B-SEG-ORCAMENTO-ESTOQUE-PATIO (PR 1) — sinal no topo da lista (o formulário de NOVO item
    // também precisa saber se pode mostrar Compra/Venda; a lista vazia não tem item para inferir).
    costsVisible,
  };
}

/** R7.4 — the ABC recalc summary: how many items landed in each class + when. */
export function toAbcRecalculateDto(summary: AbcSummary, recalculatedAt: Date) {
  return {
    counts: { A: summary.A, B: summary.B, C: summary.C },
    total: summary.A + summary.B + summary.C,
    recalculatedAt: recalculatedAt.toISOString(),
  };
}

/**
 * Immutable ledger row — `tenant_id` is never exposed (§2.8). Ω4C PR-08 surfaces the custody (BASE by
 * default), the transfer pair (`transferGroupId`) and the reversal link (`reversesMovementId`). Custody
 * profile/vehicle are IDs only here — the LABEL (name/plate) comes from the custody-summary (avoids N+1).
 */
export function toStockMovementDto(movement: StockMovement, costsVisible: boolean) {
  const money = (value: number): number | null => (costsVisible ? value : null); // custo
  return {
    id: movement.id,
    itemId: movement.itemId,
    type: movement.type,
    quantidadeSinalizada: movement.quantidadeSinalizada,
    unitCost: movement.unitCost == null ? null : money(movement.unitCost),
    workOrderId: movement.workOrderId ?? null,
    vehicleId: movement.vehicleId ?? null,
    reason: movement.reason ?? null,
    cycleCountId: movement.cycleCountId ?? null,
    custodyType: movement.custodyType,
    custodyOperatorProfileId: movement.custodyOperatorProfileId ?? null,
    custodyVehicleId: movement.custodyVehicleId ?? null,
    transferGroupId: movement.transferGroupId ?? null,
    reversesMovementId: movement.reversesMovementId ?? null,
    // Ω4C PR-08b — proveniência da baixa automática (machine token + id no MESMO tenant; §2.8: sem tenant externo).
    sourceType: movement.sourceType ?? null,
    sourceId: movement.sourceId ?? null,
    createdBy: movement.createdBy ?? null,
    createdAt: movement.createdAt.toISOString(),
  };
}

export function toStockMovementListDto(result: ListStockMovementsResult, costsVisible: boolean) {
  return {
    items: result.items.map((movement) => toStockMovementDto(movement, costsVisible)),
    pagination: {
      limit: result.limit,
      offset: result.offset,
      total: result.total,
    },
  };
}

/** Ω4C PR-08 — the sibling pair of a LINK/UNLINK transfer (both legs share `transferGroupId`). */
export function toStockTransferDto(transfer: StockTransferResult, costsVisible: boolean) {
  return {
    transferGroupId: transfer.from.transferGroupId ?? null,
    movements: [toStockMovementDto(transfer.from, costsVisible), toStockMovementDto(transfer.to, costsVisible)],
  };
}

/** Ω4C PR-08 — the compensating movement(s) posted by an estorno (1 for a single row, 2 for a transfer). */
export function toStockReverseDto(movements: readonly StockMovement[], costsVisible: boolean) {
  return {
    movements: movements.map((movement) => toStockMovementDto(movement, costsVisible)),
  };
}

/** Ω4C PR-08 (D-Ω4C-INV-CUSTODY-SUMMARY) — per-custody quantities + labelled professionals/vehicles (never CNH). */
export function toCustodySummaryDto(itemId: string, summary: CustodySummary) {
  return {
    itemId,
    baseQty: summary.baseQty,
    professionalTotalQty: summary.professionalTotalQty,
    vehicleTotalQty: summary.vehicleTotalQty,
    total: summary.total,
    professionals: summary.professionals.map((entry) => ({
      operatorProfileId: entry.operatorProfileId,
      name: entry.name,
      qty: entry.qty,
    })),
    vehicles: summary.vehicles.map((entry) => ({
      vehicleId: entry.vehicleId,
      plate: entry.plate,
      qty: entry.qty,
    })),
  };
}

/**
 * B-SAN3-15a (P2; contrato `technician_stock@2026-11.b-san3-15a`) — o estoque do técnico, MÍNIMO (§2.8): nunca
 * `tenant_id`, id de perfil, ids de custódia nem custo. `kind` é `professional` ou `base` (a custódia que o servidor
 * escolheu pelo ator); `label` é o nome do profissional ou "Base da organização". `custody: null` = sem custódia.
 */
export function toTechnicianStockDto(stock: TechnicianStock) {
  return {
    custody: stock.custody ? toTechnicianStockCustodyDto(stock.custody) : null,
    items: stock.items.map((entry) => ({
      itemId: entry.itemId,
      sku: entry.sku,
      name: entry.name,
      unit: entry.unit,
      available: entry.available,
    })),
    generatedAt: stock.generatedAt.toISOString(),
  };
}

function toTechnicianStockCustodyDto(custody: TechnicianStockCustody) {
  return {
    kind: custody.custodyType === "base" ? ("base" as const) : ("professional" as const),
    label: custody.label,
  };
}
