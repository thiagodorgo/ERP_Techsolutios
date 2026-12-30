import type { ListPurchaseOrdersResult, PurchaseOrder, PurchaseOrderReceipt } from "./purchase-order.types.js";
// Valor de compra é custo do estoque: só para quem vê a empresa inteira (mesma regra de `resolveCostsVisibleForActor`).
// Quem não vê recebe `null` (nunca zero) e `costsVisible: false`.
export function toPurchaseOrderDto(order: PurchaseOrder, costsVisible: boolean, canDecide?: boolean) {
  return {
    costsVisible, id: order.id, supplierId: order.supplier_id, supplierName: order.supplier_name,
    vehicleId: order.vehicle_id, yardId: order.yard_id, title: order.title, notes: order.notes,
    status: order.status, approvalId: order.approval_id, requestedBy: order.requested_by,
    ...(canDecide !== undefined ? { canDecide } : {}),
    submittedAt: order.submitted_at?.toISOString() ?? null, decidedAt: order.decided_at?.toISOString() ?? null,
    orderedAt: order.ordered_at?.toISOString() ?? null, canceledAt: order.canceled_at?.toISOString() ?? null,
    createdAt: order.created_at.toISOString(), updatedAt: order.updated_at.toISOString(),
    items: order.items.map((item) => ({
      id: item.id, position: item.position, inventoryItemId: item.inventory_item_id, description: item.description,
      partNumber: item.part_number, quantity: item.quantity, unitValue: costsVisible ? item.unit_value : null,
      ...(item.remaining_quantity !== undefined ? { remainingQuantity: item.remaining_quantity } : {}),
    })),
  };
}
export function toPurchaseOrderListDto(result: ListPurchaseOrdersResult, costsVisible: boolean) { return { costsVisible, items: result.items.map((order) => toPurchaseOrderDto(order, costsVisible)), pagination: { limit: result.limit, offset: result.offset, total: result.total } }; }
export function toPurchaseOrderReceiptDto(receipt: PurchaseOrderReceipt, costsVisible: boolean) {
  return {
    costsVisible,
    id: receipt.id,
    purchaseOrderId: receipt.purchaseOrderId,
    clientActionId: receipt.clientActionId,
    nfNumber: receipt.nfNumber,
    nfSeries: receipt.nfSeries,
    receivedAt: receipt.receivedAt.toISOString(),
    replayed: receipt.replayed,
    items: receipt.items.map((item) => ({ id: item.id, purchaseOrderItemId: item.purchaseOrderItemId, quantity: item.quantity })),
    titleId: receipt.titleId,
    // Valor do título é custo do pedido: mesma regra do unit_value — quem não vê custo recebe null.
    titleAmount: costsVisible ? receipt.titleAmount : null,
  };
}
