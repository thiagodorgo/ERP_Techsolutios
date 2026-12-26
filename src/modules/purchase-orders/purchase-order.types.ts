import type { Permission, Role } from "../core-saas/permissions/catalog.js";

export const PURCHASE_ORDER_PERMISSIONS = {
  read: "purchase_orders:read",
  create: "purchase_orders:create",
  update: "purchase_orders:update",
  receive: "purchase_orders:receive",
  approve: "purchase_orders:approve",
} as const;

export const PURCHASE_ORDER_STATUSES = ["draft", "submitted", "approved", "rejected", "ordered", "canceled"] as const;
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
