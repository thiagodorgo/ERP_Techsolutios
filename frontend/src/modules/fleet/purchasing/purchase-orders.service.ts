import { apiRequest } from "../../../services/api/client";

export type PurchaseOrderRow = { id: string; title: string; supplierName: string | null; status: string; createdAt: string; items: readonly { id: string; description: string; quantity: string; unitValue: string | null }[] };
export type PurchaseOrderContext = { token?: string; tenantId?: string; branchId?: string; role?: string; permissions?: string[] };

export async function listPurchaseOrders(context: PurchaseOrderContext): Promise<PurchaseOrderRow[]> {
  const response = await apiRequest<unknown>("/purchase-orders?limit=100", context);
  const payload = response as { items?: PurchaseOrderRow[]; data?: { items?: PurchaseOrderRow[] } };
  return payload.items ?? payload.data?.items ?? [];
}

export async function changePurchaseOrder(context: PurchaseOrderContext, id: string, status: string): Promise<void> {
  await apiRequest(`/purchase-orders/${id}`, { ...context, method: "PATCH", body: { status } });
}

export async function decidePurchaseOrder(context: PurchaseOrderContext, id: string, decision: "approve" | "reject", reason?: string): Promise<void> {
  await apiRequest(`/purchase-orders/${id}/${decision}`, { ...context, method: "POST", body: reason ? { reason } : {} });
}
