import type { ListPurchaseQuotesResult, PurchaseQuote, PurchaseQuoteDetail } from "./purchase-quote.types.js";
import { computeQuoteTotal } from "./purchase-quote.validators.js";

// Dinheiro e quantidade saem SEMPRE como string decimal canônica (nunca `number`). Sem `tenant_id` na resposta (§2.8).
// Valor de compra é custo do estoque: só para quem vê a empresa inteira (mesma regra de `resolveCostsVisibleForActor`).
// Quem não vê recebe `null` (nunca zero) e `costsVisible: false`.
export function toPurchaseQuoteDto(quote: PurchaseQuote, costsVisible: boolean) {
  const money = <T>(value: T): T | null => (costsVisible ? value : null);
  return {
    costsVisible,
    id: quote.id,
    supplierId: quote.supplier_id,
    supplierName: quote.supplier_name,
    vehicleId: quote.vehicle_id,
    yardId: quote.yard_id,
    title: quote.title,
    notes: quote.notes,
    status: quote.status,
    approvalId: quote.approval_id,
    total: money(computeQuoteTotal(quote.items)),
    frozenTotal: money(quote.frozen_total),
    frozenAt: quote.frozen_at ? quote.frozen_at.toISOString() : null,
    requestedBy: quote.requested_by,
    submittedAt: quote.submitted_at ? quote.submitted_at.toISOString() : null,
    decidedAt: quote.decided_at ? quote.decided_at.toISOString() : null,
    createdAt: quote.created_at.toISOString(),
    updatedAt: quote.updated_at.toISOString(),
    items: quote.items.map((item) => ({
      id: item.id,
      position: item.position,
      inventoryItemId: item.inventory_item_id,
      description: item.description,
      partNumber: item.part_number,
      quantity: item.quantity,
      unitValue: money(item.unit_value),
      frozenUnitPrice: money(item.frozen_unit_price),
    })),
  };
}

export function toPurchaseQuoteDetailDto(quote: PurchaseQuoteDetail, costsVisible: boolean) {
  return {
    ...toPurchaseQuoteDto(quote, costsVisible),
    ...(quote.shareLink !== undefined ? { shareLink: quote.shareLink } : {}),
    ...(quote.canDecide !== undefined ? { canDecide: quote.canDecide } : {}),
  };
}

export function toPurchaseQuoteListDto(result: ListPurchaseQuotesResult, costsVisible: boolean) {
  return {
    costsVisible,
    items: result.items.map((quote) => toPurchaseQuoteDto(quote, costsVisible)),
    pagination: { limit: result.limit, offset: result.offset, total: result.total },
  };
}
