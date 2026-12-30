import { apiBlobRequest, apiRequest } from "../../../services/api/client";
import type { FinanceApiContext } from "../entries/financial-entries.types";

export type FieldExpenseCategory = "fuel" | "maintenance";

export type FieldExpense = {
  id: string;
  reportId: string;
  spentAt: string;
  amount: number;
  currency: string;
  yardId: string | null;
  category: FieldExpenseCategory;
  plate: string | null;
  employeeName: string | null;
  reportStatus: string;
  hasReceipt: boolean;
};

type FieldExpensePage = {
  items: FieldExpense[];
  pagination: { limit: number; offset: number; total: number };
};

export function listFieldExpenses(
  context: FinanceApiContext,
  filters: { category: FieldExpenseCategory | null; offset: number; limit: number; itemId?: string | null; maintenanceOrderId?: string; order?: "asc" | "desc" },
  signal: AbortSignal,
) {
  const params = new URLSearchParams({ view: "field", limit: String(filters.limit), offset: String(filters.offset), order: filters.order ?? "desc" });
  if (filters.category) params.set("category", filters.category);
  if (filters.itemId) params.set("item_id", filters.itemId);
  if (filters.maintenanceOrderId) params.set("maintenance_order_id", filters.maintenanceOrderId);
  return apiRequest<FieldExpensePage>(`/expense-reports?${params}`, { ...context, signal });
}

export function getFieldExpenseReceipt(context: FinanceApiContext, item: FieldExpense, signal: AbortSignal) {
  const reportId = encodeURIComponent(item.reportId);
  const itemId = encodeURIComponent(item.id);
  return apiBlobRequest(`/expense-reports/${reportId}/items/${itemId}/receipt/file`, { ...context, signal });
}
