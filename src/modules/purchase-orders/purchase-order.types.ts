import type { Permission, Role } from "../core-saas/permissions/catalog.js";

export const PURCHASE_ORDER_PERMISSIONS = {
  read: "purchase_orders:read",
  create: "purchase_orders:create",
  update: "purchase_orders:update",
  receive: "purchase_orders:receive",
  approve: "purchase_orders:approve",
} as const;

export const PURCHASE_ORDER_STATUSES = ["draft", "submitted", "approved", "rejected", "ordered", "received", "canceled"] as const;
export type PurchaseOrderStatus = (typeof PURCHASE_ORDER_STATUSES)[number];

export type PurchaseOrderActorContext = {
  readonly tenantId: string;
  readonly userId: string;
  readonly roles: readonly Role[];
  readonly permissions: readonly Permission[];
};

export type PurchaseOrderItem = {
  readonly id: string;
  readonly position: number;
  readonly inventory_item_id: string | null;
  readonly description: string;
  readonly part_number: string | null;
  readonly quantity: string;
  readonly unit_value: string;
  readonly remaining_quantity?: string;
  readonly unit?: string;
};

export type PurchaseOrder = {
  readonly id: string;
  readonly tenant_id: string;
  readonly supplier_id: string;
  readonly supplier_name: string | null;
  readonly vehicle_id: string | null;
  readonly yard_id: string | null;
  readonly title: string;
  readonly notes: string | null;
  readonly status: PurchaseOrderStatus;
  readonly approval_id: string | null;
  readonly yard_name?: string | null;
  readonly requester_name?: string | null;
  readonly approver_name?: string | null;
  readonly receipts?: readonly { readonly number: string | null; readonly series: string | null; readonly dueDate: string | null }[];
  readonly requested_by: string;
  readonly submitted_at: Date | null;
  readonly decided_at: Date | null;
  readonly ordered_at: Date | null;
  readonly canceled_at: Date | null;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly items: readonly PurchaseOrderItem[];
};

export type PurchaseOrderItemInput = {
  readonly inventoryItemId: string | null;
  readonly description: string;
  readonly partNumber: string | null;
  readonly quantity: string;
  readonly unitValue: string;
};

/** Item enviado por quem não vê o valor: `unitValue` nulo = não informado; `id` casa com o item já gravado. */
export type PurchaseOrderHiddenValueItemInput = Omit<PurchaseOrderItemInput, "unitValue"> & { readonly id: string | null; readonly unitValue: string | null };

export type CreatePurchaseOrderInput = {
  readonly tenantId: string;
  readonly supplierId: string;
  readonly supplierName: string;
  readonly vehicleId: string | null;
  readonly yardId: string | null;
  readonly title: string;
  readonly notes: string | null;
  readonly requestedBy: string;
  readonly items: readonly PurchaseOrderItemInput[];
};

export type UpdatePurchaseOrderDraftInput = {
  readonly tenantId: string;
  readonly id: string;
  readonly supplierId?: string;
  readonly supplierName?: string;
  readonly vehicleId?: string | null;
  readonly yardId?: string | null;
  readonly title?: string;
  readonly notes?: string | null;
  /** Lista pronta, ou calculada sobre os itens gravados, lidos já sob a trava do rascunho. */
  readonly items?: readonly PurchaseOrderItemInput[] | ((stored: readonly PurchaseOrderItem[]) => readonly PurchaseOrderItemInput[]);
};

export type ListPurchaseOrdersInput = {
  readonly tenantId: string;
  readonly yardIds?: readonly string[];
  readonly status?: PurchaseOrderStatus;
  readonly supplierId?: string;
  readonly limit: number;
  readonly offset: number;
};

export type ListPurchaseOrdersResult = {
  readonly items: readonly PurchaseOrder[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};

export class PurchaseOrderError extends Error {
  constructor(readonly statusCode: number, readonly code: string, readonly reason: string, message: string, readonly field?: string) {
    super(message);
    this.name = "PurchaseOrderError";
  }
}

export const purchaseOrderNotFound = () => new PurchaseOrderError(404, "PURCHASE_ORDER_NOT_FOUND", "not_found", "Pedido de compra não encontrado.");
export const purchaseOrderReferenceNotFound = (field: string) => new PurchaseOrderError(404, "PURCHASE_ORDER_REFERENCE_NOT_FOUND", "reference_not_found", "Registro relacionado não encontrado.", field);

/** Item recebido: só a quantidade; o item do pedido é dono do preço e do vínculo de estoque. */
export type ReceivePurchaseOrderItemInput = {
  readonly orderItemId: string;
  readonly quantity: string;
};

export type ReceivePurchaseOrderInput = {
  readonly tenantId: string;
  readonly orderId: string;
  readonly receivedBy: string;
  readonly clientActionId: string;
  readonly nfNumber: string;
  readonly nfSeries: string | null;
  readonly receivedAt: Date;
  readonly dueDate: Date;
  readonly items: readonly ReceivePurchaseOrderItemInput[];
};

export type PurchaseOrderReceiptItem = {
  readonly id: string;
  readonly purchaseOrderItemId: string;
  readonly quantity: string;
};

export type PurchaseOrderReceipt = {
  readonly id: string;
  readonly tenantId: string;
  readonly purchaseOrderId: string;
  readonly clientActionId: string;
  readonly nfNumber: string | null;
  readonly nfSeries: string | null;
  readonly receivedAt: Date;
  readonly receivedBy: string;
  readonly createdAt: Date;
  /** true = replay idempotente: o recebimento já existia e nada novo foi gravado. */
  readonly replayed: boolean;
  readonly items: readonly PurchaseOrderReceiptItem[];
  /** Id do título a pagar gerado por este recebimento (Prisma); null no caminho em memória/legado. */
  readonly titleId: string | null;
  /** Valor do título = Σ quantidade recebida × valor unitário, Decimal(12,2) em texto. */
  readonly titleAmount: string;
};

export const purchaseOrderNotApproved = () => new PurchaseOrderError(409, "PURCHASE_ORDER_NOT_APPROVED", "purchase_order_not_approved", "O pedido de compra ainda não foi aprovado para recebimento.");
export const purchaseOrderOverReceipt = () => new PurchaseOrderError(422, "PURCHASE_ORDER_OVER_RECEIPT", "over_receipt", "A quantidade recebida excede a quantidade pedida do item.");
export const purchaseOrderReceiptItemNotInInventory = () => new PurchaseOrderError(422, "PURCHASE_ORDER_INVALID", "receipt_item_not_in_inventory", "O item recebido não está vinculado a um item de estoque desta organização.");
export const purchaseOrderReceiveItemNotInOrder = () => new PurchaseOrderError(422, "PURCHASE_ORDER_INVALID", "receipt_item_not_in_order", "O item recebido não pertence ao pedido de compra.");
export const purchaseOrderReceiveQuantityInvalid = () => new PurchaseOrderError(400, "PURCHASE_ORDER_INVALID", "receipt_item_quantity_invalid", "Quantidade recebida deve ser um número decimal positivo.");
export const purchaseOrderReceiveDuplicateItem = () => new PurchaseOrderError(400, "PURCHASE_ORDER_INVALID", "receipt_item_duplicated", "O mesmo item do pedido aparece mais de uma vez no recebimento.");
