import { deriveCompetencia } from "../../config/business-time.js";
import { canSeeFinancialRow } from "../financial-entries/financial-yard-scope.js";
import { periodClosedError } from "../financial-titles/financial-title.repository.js";
import { roundMoney } from "../financial-titles/financial-title.validators.js";
import type { FinancialTitle } from "../financial-titles/financial-title.types.js";
import type { FinancialUowContext } from "../financial-uow/financial-uow.js";
import { ExpenseManagementError, type ExpenseReimbursement, type ExpenseReport, type ExpenseReviewContext } from "./expense-management.types.js";

/** Origem da conta do reembolso. Fica fora das origens da Frota: o relatório não é um custo da Frota no Financeiro. */
export const EXPENSE_REPORT_TITLE_SOURCE = "expense_report";

const day = new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC" });

/**
 * Uma conta a pagar por relatório, no valor do reembolso (total menos adiantamento). A conta ativa que já existe é
 * devolvida como está; o índice único por origem recusa a segunda mesmo com dois pedidos ao mesmo tempo.
 */
export async function launchExpenseReimbursementInUnit(
  ctx: FinancialUowContext,
  report: ExpenseReport,
  context: ExpenseReviewContext,
  input: { readonly actorUserId: string; readonly dueDate: Date; readonly issueDate: Date },
): Promise<ExpenseReimbursement> {
  const current = await ctx.titles.findActiveBySource(report.tenantId, EXPENSE_REPORT_TITLE_SOURCE, report.id, "payable");
  if (current) return toExpenseReimbursement(current);
  if (report.currency !== "BRL") {
    throw new ExpenseManagementError(422, "EXPENSE_REPORT_INVALID", "currency_not_supported", "Só relatórios em reais viram conta a pagar.");
  }
  if (!canSeeFinancialRow(context.yardScope, context.yardId)) {
    throw new ExpenseManagementError(404, "EXPENSE_NOT_FOUND", "not_found", "Relatório de despesas não encontrado.");
  }
  const competencia = deriveCompetencia(input.issueDate);
  await ctx.assertPeriodOpenShared(competencia, periodClosedError);
  const title = await ctx.titles.create({
    tenantId: report.tenantId, direction: "payable", partyType: "other", partyName: context.employeeName,
    description: `Reembolso de despesas de ${day.format(report.periodStart)} a ${day.format(report.periodEnd)}`,
    amount: roundMoney(report.reimbursementAmount), currency: "BRL",
    issueDate: input.issueDate, dueDate: input.dueDate, status: "open", competencia,
    costCenterId: report.costCenter ? await ctx.findActiveCostCenterIdByName?.(report.costCenter) : undefined,
    sourceType: EXPENSE_REPORT_TITLE_SOURCE, sourceId: report.id, yardId: context.yardId,
    createdBy: input.actorUserId, updatedBy: input.actorUserId,
  });
  await ctx.titleChanges.record({
    tenantId: report.tenantId, titleId: title.id, kind: "launched",
    changes: { amount: title.amount, dueDate: title.dueDate.toISOString() }, actorUserId: input.actorUserId,
  });
  return toExpenseReimbursement(title);
}

export async function findExpenseReimbursementInUnit(ctx: FinancialUowContext, tenantId: string, reportId: string): Promise<ExpenseReimbursement | undefined> {
  const title = await ctx.titles.findActiveBySource(tenantId, EXPENSE_REPORT_TITLE_SOURCE, reportId, "payable");
  return title ? toExpenseReimbursement(title) : undefined;
}

function toExpenseReimbursement(title: FinancialTitle): ExpenseReimbursement {
  return { titleId: title.id, amount: title.amount, dueDate: title.dueDate, status: title.status };
}
