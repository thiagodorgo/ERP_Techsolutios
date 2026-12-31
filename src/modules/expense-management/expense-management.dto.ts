import { civilDueDate } from "../financial-titles/financial-title.validators.js";
import { expenseReportBalance } from "./expense-management.types.js";
import { sumExpenseItemAmounts } from "./expense-management.validators.js";
import type {
  ExpenseCategory,
  ExpenseItem,
  ExpensePolicy,
  ExpenseReport,
  ExpenseReportReview,
  ListResult,
  OwnReportSituation,
  SyncExpenseActionsResult,
} from "./expense-management.types.js";

export function toExpensePolicyDto(policy: ExpensePolicy) {
  return {
    id: policy.id,
    version: policy.version,
    name: policy.name,
    status: policy.status,
    categoryRules: policy.categoryRules,
    limits: policy.limits,
    approvalRules: policy.approvalRules,
    receiptRules: policy.receiptRules,
    effectiveFrom: policy.effectiveFrom.toISOString(),
    effectiveTo: policy.effectiveTo?.toISOString() ?? null,
    createdAt: policy.createdAt.toISOString(),
    updatedAt: policy.updatedAt.toISOString(),
  };
}

export function toExpenseCategoryDto(category: ExpenseCategory) {
  return {
    key: category.key,
    label: category.label,
    receiptRequired: category.receiptRequired,
    defaultLimit: category.defaultLimit ?? null,
  };
}

export function toExpenseReportDto(report: ExpenseReport) {
  return {
    id: report.id,
    employeeUserId: report.employeeUserId,
    status: report.status,
    periodStart: dateOnly(report.periodStart),
    periodEnd: dateOnly(report.periodEnd),
    origin: report.origin,
    workOrderId: report.workOrderId ?? null,
    projectId: report.projectId ?? null,
    costCenter: report.costCenter ?? null,
    city: report.city ?? null,
    advanceAmount: report.advanceAmount,
    totalAmount: report.totalAmount,
    reimbursementAmount: report.reimbursementAmount,
    advanceReturnAmount: expenseReportBalance(report.totalAmount, report.advanceAmount).advanceReturnAmount,
    currency: report.currency,
    policyVersion: report.policyVersion ?? null,
    createdBy: report.createdBy,
    submittedAt: report.submittedAt?.toISOString() ?? null,
    createdAt: report.createdAt.toISOString(),
    updatedAt: report.updatedAt.toISOString(),
    items: report.items.map(toExpenseItemDto),
    withdrawnItems: report.withdrawnItems.map(toExpenseItemDto),
    withdrawnAmount: sumExpenseItemAmounts(report.withdrawnItems).toNumber(),
  };
}

export function toOwnReportSituationDto({ id, status, submittedAt, updatedAt, lastDecision }: OwnReportSituation) {
  return {
    id,
    status,
    submittedAt: submittedAt?.toISOString() ?? null,
    updatedAt: updatedAt.toISOString(),
    lastDecision: lastDecision ? {
      decision: lastDecision.decision, reason: lastDecision.reason ?? null, decidedAt: lastDecision.decidedAt?.toISOString() ?? null,
    } : null,
  };
}

export function toExpenseReviewDto({ report, employeeName, lastDecision, reimbursement, actions }: ExpenseReportReview) {
  return {
    ...toExpenseReportDto(report),
    employeeName,
    lastDecision: lastDecision ? {
      decision: lastDecision.decision, reason: lastDecision.reason ?? null, actorName: lastDecision.actorName ?? null,
      decidedAt: lastDecision.decidedAt?.toISOString() ?? null,
    } : null,
    reimbursement: reimbursement ? { ...reimbursement, dueDate: civilDueDate(reimbursement.dueDate) } : null,
    actions,
  };
}

export function toExpenseItemDto(item: ExpenseItem) {
  const publicExpenseEffectDto = item.fleetEffectKind && item.fleetEffectId
    ? { kind: item.fleetEffectKind, id: item.fleetEffectId }
    : null;
  return {
    id: item.id,
    reportId: item.reportId,
    categoryKey: item.categoryKey,
    spentAt: item.spentAt.toISOString(),
    city: item.city ?? null,
    vendorName: item.vendorName ?? null,
    amount: item.amount,
    currency: item.currency,
    km: item.km ?? null,
    notes: item.notes ?? null,
    policyFlags: item.policyFlags ?? null,
    vehicleId: item.vehicleId ?? null,
    fuelLiters: item.fuelLiters ?? null,
    odometerKm: item.odometerKm ?? null,
    damageDescription: item.damageDescription ?? null,
    ...(item.categoryKey === "maintenance" ? { maintenanceDescription: item.maintenanceDescription ?? null } : {}),
    fleetEffect: publicExpenseEffectDto,
    ...(item.withdrawal ? { withdrawal: { reason: item.withdrawal.reason, withdrawnAt: item.withdrawal.withdrawnAt.toISOString() } } : {}),
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
  };
}

export function toSyncExpenseActionsDto(result: SyncExpenseActionsResult) {
  return {
    results: result.results.map((item) => ({
      clientActionId: item.clientActionId,
      type: item.type,
      status: item.status,
      resultRef: item.resultRef ?? null,
      replayed: item.replayed,
      // B-O6R-03a: `null` no sucesso; motivo do conflito por ação (v2 §4.2). O id devolvido é sempre o externo.
      errorCode: item.errorCode,
    })),
  };
}

export function toListDto<T>(result: ListResult<T>, mapItem: (item: T) => unknown) {
  return {
    items: result.items.map(mapItem),
    pagination: {
      limit: result.limit,
      offset: result.offset,
      total: result.total,
    },
  };
}

function dateOnly(date: Date): string {
  return date.toISOString().slice(0, 10);
}
