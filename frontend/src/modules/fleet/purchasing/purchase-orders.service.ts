import { readAllApiPages } from "../../../services/api/read-all-api-pages";
import { apiRequest } from "../../../services/api/client";
import type { DraftPurchase, PurchaseDraftPayload } from "./purchase-draft.types";

export type PurchaseOrderItem = {
  readonly id: string;
  readonly description: string;
  readonly partNumber?: string | null;
  readonly quantity: string;
  readonly unitValue: string | null;
  readonly inventoryItemId?: string | null;
  readonly remainingQuantity?: string;
  readonly unit?: string;
};

export type PurchaseOrderRow = Omit<DraftPurchase, "items"> & {
  readonly status: string;
  readonly createdAt: string;
  readonly items: readonly PurchaseOrderItem[];
  readonly canDecide?: boolean;
  readonly yardName?: string | null;
  readonly requesterName?: string | null;
  readonly approverName?: string | null;
  readonly receipts?: readonly { readonly number: string | null; readonly series: string | null; readonly dueDate: string | null }[];
};
export type PurchaseOrderContext = { token?: string; tenantId?: string; branchId?: string; role?: string; permissions?: string[] };

type ReceiptPayload = {
  readonly clientActionId: string;
  readonly nf_number: string;
  readonly nf_series: string | null;
  readonly received_at: string;
  readonly due_date: string;
  readonly items: readonly { orderItemId: string; quantity: string }[];
};

export type PurchaseReceipt = { readonly id: string; readonly titleId: string | null; readonly titleAmount: string | null };

const orderPath = (id: string) => `/purchase-orders/${encodeURIComponent(id)}`;

export async function getPurchaseOrder(context: PurchaseOrderContext, id: string): Promise<PurchaseOrderRow> {
  const response = await apiRequest<{ data: PurchaseOrderRow }>(orderPath(id), context);
  return response.data;
}

export async function savePurchaseOrder(context: PurchaseOrderContext, body: PurchaseDraftPayload, id?: string): Promise<PurchaseOrderRow> {
  const response = id
    ? await apiRequest<{ data: PurchaseOrderRow }>(orderPath(id), { ...context, method: "PATCH", body })
    : await apiRequest<{ data: PurchaseOrderRow }>("/purchase-orders", { ...context, method: "POST", body });
  return response.data;
}

export async function receivePurchaseOrder(context: PurchaseOrderContext, id: string, body: ReceiptPayload): Promise<PurchaseReceipt> {
  const response = await apiRequest<{ data: PurchaseReceipt }>(`${orderPath(id)}/receive`, { ...context, method: "POST", body });
  return response.data;
}

export function canReceiveOrder(order: PurchaseOrderRow): boolean {
  return ["approved", "ordered", "received"].includes(order.status) && order.items.some(canReceiveItem);
}

export function canReceiveItem(item: PurchaseOrderItem): boolean {
  return Boolean(item.inventoryItemId && item.remainingQuantity && Number(item.remainingQuantity) > 0);
}

export async function listPurchaseOrders(context: PurchaseOrderContext): Promise<PurchaseOrderRow[]> {
  const response = await readAllApiPages<unknown>("/purchase-orders?limit=100", context);
  const payload = response as { items?: PurchaseOrderRow[]; data?: { items?: PurchaseOrderRow[] } };
  return payload.items ?? payload.data?.items ?? [];
}

export async function changePurchaseOrder(context: PurchaseOrderContext, id: string, status: string): Promise<void> {
  await apiRequest(`/purchase-orders/${id}`, { ...context, method: "PATCH", body: { status } });
}

export async function decidePurchaseOrder(context: PurchaseOrderContext, id: string, decision: "approve" | "reject", reason?: string): Promise<void> {
  const request = { ...context, method: "POST" as const, body: reason ? { reason } : {} };
  if (decision === "approve") await apiRequest(`/purchase-orders/${id}/approve`, request);
  else await apiRequest(`/purchase-orders/${id}/reject`, request);
}
