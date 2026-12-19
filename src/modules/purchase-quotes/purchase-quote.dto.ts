import type { ListPurchaseQuotesResult, PurchaseQuote } from "./purchase-quote.types.js";
import { computeQuoteTotal } from "./purchase-quote.validators.js";

// Dinheiro e quantidade saem SEMPRE como string decimal canônica (nunca `number`). Sem `tenant_id` na resposta (§2.8).
export function toPurchaseQuoteDto(quote: PurchaseQuote) {
  return {
    id: quote.id,
    supplierId: quote.supplier_id,
    supplierName: quote.supplier_name,
    vehicleId: quote.vehicle_id,
    yardId: quote.yard_id,
    title: quote.title,
    notes: quote.notes,
    status: quote.status,
    approvalId: quote.approval_id,
    total: computeQuoteTotal(quote.items),
    frozenTotal: quote.frozen_total,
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
      unitValue: item.unit_value,
      frozenUnitPrice: item.frozen_unit_price,
    })),
  };
}

export function toPurchaseQuoteListDto(result: ListPurchaseQuotesResult) {
  return {
    items: result.items.map(toPurchaseQuoteDto),
    pagination: { limit: result.limit, offset: result.offset, total: result.total },
  };
}
