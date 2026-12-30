import { apiBlobRequest, apiRequest } from "../../../services/api/client";
import type { FinanceApiContext } from "../entries/financial-entries.types";

export type FieldExpenseCategory = "fuel" | "maintenance" | "damage" | "other";
/** Situações que alguém da empresa acompanha; a quantidade de cada uma vem pronta do servidor. */
export type FieldExpenseReviewStatus = "submitted" | "approved_manager" | "approved_finance" | "returned" | "rejected";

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
  summary?: Record<FieldExpenseReviewStatus, number>;
};

export type ExpenseReviewAction = "approve_manager" | "approve_finance" | "return" | "reject";

type ExpenseReviewItem = {
  id: string; categoryKey: string; spentAt: string; amount: number; currency: string; notes: string | null;
  maintenanceDescription?: string | null; damageDescription?: string | null;
};

export type ExpenseReportReview = {
  id: string;
  employeeName: string | null;
  status: string;
  periodStart: string;
  periodEnd: string;
  totalAmount: number;
  advanceAmount: number;
  reimbursementAmount: number;
  advanceReturnAmount: number;
  currency: string;
  costCenter: string | null;
  items: ExpenseReviewItem[];
  /** Gastos que o autor retirou depois da devolução: continuam no registro, fora do total. */
  withdrawnItems?: (ExpenseReviewItem & { withdrawal: { reason: string; withdrawnAt: string } })[];
  /** Soma dos retirados, feita no servidor. */
  withdrawnAmount: number;
  lastDecision: { decision: string; reason: string | null; actorName: string | null; decidedAt: string | null } | null;
  reimbursement: { titleId: string; amount: number; dueDate: string; status: string } | null;
  /** O que a pessoa pode fazer agora, decidido no servidor. */
  actions: ExpenseReviewAction[];
};

export function listFieldExpenses(
  context: FinanceApiContext,
  filters: { category: FieldExpenseCategory | null; reportStatus?: FieldExpenseReviewStatus | null; offset: number; limit: number; itemId?: string | null; maintenanceOrderId?: string; order?: "asc" | "desc" },
  signal: AbortSignal,
) {
  const params = new URLSearchParams({ view: "field", limit: String(filters.limit), offset: String(filters.offset), order: filters.order ?? "desc" });
  if (filters.category) params.set("category", filters.category);
  if (filters.reportStatus) params.set("report_status", filters.reportStatus);
  if (filters.itemId) params.set("item_id", filters.itemId);
  if (filters.maintenanceOrderId) params.set("maintenance_order_id", filters.maintenanceOrderId);
  return apiRequest<FieldExpensePage>(`/expense-reports?${params}`, { ...context, signal });
}

export function getFieldExpenseReceipt(context: FinanceApiContext, item: FieldExpense, signal: AbortSignal) {
  const reportId = encodeURIComponent(item.reportId);
  const itemId = encodeURIComponent(item.id);
  return apiBlobRequest(`/expense-reports/${reportId}/items/${itemId}/receipt/file`, { ...context, signal });
}

export async function getExpenseReview(context: FinanceApiContext, reportId: string, signal: AbortSignal) {
  const { data } = await apiRequest<{ data: ExpenseReportReview }>(`/expense-reports/${encodeURIComponent(reportId)}?view=review`, { ...context, signal });
  return data;
}

export function decideExpenseReport(context: FinanceApiContext, reportId: string, action: ExpenseReviewAction, body: { reason?: string; dueDate?: string }) {
  const id = encodeURIComponent(reportId);
  switch (action) {
    case "approve_manager": return apiRequest<unknown>(`/expense-reports/${id}/manager-approval`, { ...context, method: "POST", body });
    case "approve_finance": return apiRequest<unknown>(`/expense-reports/${id}/finance-approval`, { ...context, method: "POST", body });
    case "return": return apiRequest<unknown>(`/expense-reports/${id}/return`, { ...context, method: "POST", body });
    case "reject": return apiRequest<unknown>(`/expense-reports/${id}/rejection`, { ...context, method: "POST", body });
  }
}
