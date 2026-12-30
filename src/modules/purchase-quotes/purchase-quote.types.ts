import type { Permission, Role } from "../core-saas/permissions/catalog.js";

// B-FROTA-COMPRAS fatia (b) — cotação de compra com quadro comparativo e aprovação por alçada (EMENDA 18/12).
// A cotação NÃO gera contas a pagar (EM-1.3): a decisão é de quem tem `purchase_quotes:approve`, com segregação
// (quem pediu não decide), pela esteira durável `operational_approvals` (entity_type = 'purchase_quote').

export const PURCHASE_QUOTE_PERMISSIONS = {
  read: "purchase_quotes:read",
  create: "purchase_quotes:create",
  approve: "purchase_quotes:approve",
  share: "purchase_quotes:share",
} as const;

// draft → submitted → approved|rejected → void. `void` também a partir do rascunho; nunca com a decisão pendente.
export const PURCHASE_QUOTE_STATUSES = ["draft", "submitted", "approved", "rejected", "void"] as const;
export type PurchaseQuoteStatus = (typeof PURCHASE_QUOTE_STATUSES)[number];

export const PURCHASE_QUOTE_VOIDABLE_FROM: readonly PurchaseQuoteStatus[] = ["draft", "approved", "rejected"];

export type PurchaseQuoteShareLink = {
  readonly status: "active" | "used" | "revoked" | "expired";
  readonly expiresAt: string;
};

export type PurchaseQuoteDetail = PurchaseQuote & {
  readonly shareLink?: PurchaseQuoteShareLink | null;
  readonly canDecide?: boolean;
};

export type PurchaseQuoteActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

// Dinheiro e quantidade trafegam como string decimal canônica (Decimal(12,2) e Decimal(10,3)); nunca `number`.
export type PurchaseQuoteItem = {
  readonly id: string;
  readonly position: number;
  readonly inventory_item_id: string | null;
  readonly description: string;
  readonly part_number: string | null;
  readonly quantity: string;
  readonly unit_value: string;
  readonly frozen_unit_price: string | null;
};

// Campos em snake_case: espelham a linha do banco (as âncoras do plano citam `quote.yard_id`). O DTO é camelCase.
export type PurchaseQuote = {
  readonly id: string;
  readonly tenant_id: string;
  readonly supplier_id: string;
  readonly supplier_name: string | null;
  readonly vehicle_id: string | null;
  readonly yard_id: string | null;
  readonly title: string;
  readonly notes: string | null;
  readonly status: PurchaseQuoteStatus;
  readonly approval_id: string | null;
  readonly frozen_total: string | null;
  readonly frozen_at: Date | null;
  readonly requested_by: string;
  readonly submitted_at: Date | null;
  readonly decided_at: Date | null;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly items: readonly PurchaseQuoteItem[];
};

export type PurchaseQuoteItemInput = {
  readonly inventoryItemId: string | null;
  readonly description: string;
  readonly partNumber: string | null;
  readonly quantity: string;
  readonly unitValue: string;
};

/** Item enviado por quem não vê o valor: `unitValue` nulo = não informado; `id` casa com o item já gravado. */
export type PurchaseQuoteHiddenValueItemInput = Omit<PurchaseQuoteItemInput, "unitValue"> & { readonly id: string | null; readonly unitValue: string | null };

export type CreatePurchaseQuoteInput = {
  readonly tenantId: string;
  readonly supplierId: string;
  readonly supplierName: string;
  readonly vehicleId: string | null;
  readonly yardId: string | null;
  readonly title: string;
  readonly notes: string | null;
  readonly requestedBy: string;
  readonly items: readonly PurchaseQuoteItemInput[];
};

export type UpdatePurchaseQuoteDraftInput = {
  readonly tenantId: string;
  readonly id: string;
  readonly supplierId?: string;
  readonly supplierName?: string;
  readonly vehicleId?: string | null;
  readonly yardId?: string | null;
  readonly title?: string;
  readonly notes?: string | null;
  /** Lista pronta, ou calculada sobre os itens gravados, lidos já sob a trava do rascunho. */
  readonly items?: readonly PurchaseQuoteItemInput[] | ((stored: readonly PurchaseQuoteItem[]) => readonly PurchaseQuoteItemInput[]);
};

// Filtro do quadro comparativo: veículo, número da peça, fornecedor e estado. O recorte por pátio vem do alcance do
// ator (nunca do cliente): `yardIds` undefined = organização inteira.
export type ListPurchaseQuotesInput = {
  readonly tenantId: string;
  readonly yardIds?: readonly string[];
  readonly status?: PurchaseQuoteStatus;
  readonly supplierId?: string;
  readonly vehicleId?: string;
  readonly partNumber?: string;
  readonly limit: number;
  readonly offset: number;
};

export type ListPurchaseQuotesResult = {
  readonly items: readonly PurchaseQuote[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

export class PurchaseQuoteError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly reason: string,
    message: string,
    readonly field?: string,
  ) {
    super(message);
    this.name = "PurchaseQuoteError";
  }
}

export function purchaseQuoteNotFound(): PurchaseQuoteError {
  return new PurchaseQuoteError(404, "PURCHASE_QUOTE_NOT_FOUND", "not_found", "Cotação de compra não encontrada.");
}

export function purchaseQuoteReferenceNotFound(field: string): PurchaseQuoteError {
  return new PurchaseQuoteError(404, "PURCHASE_QUOTE_REFERENCE_NOT_FOUND", "reference_not_found", "Registro relacionado não encontrado.", field);
}
