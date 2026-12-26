import { deriveCompetencia, parseBusinessDate } from "../../config/business-time.js";
import { periodClosedError } from "../financial-titles/financial-title.repository.js";
import { FinancialTitleError, type FinancialTitle } from "../financial-titles/financial-title.types.js";
import type { FinancialUowContext } from "../financial-uow/financial-uow.js";
import { roundMoney } from "../financial-titles/financial-title.validators.js";
import type { FuelLog, FuelLogActorContext } from "../fuel-logs/fuel-log.types.js";

function costAlreadyPaid(): FinancialTitleError {
  return new FinancialTitleError(409, "FINANCIAL_TITLE_CONFLICT", "fleet_cost_already_paid", "Já foi pago. Peça ao Financeiro para estornar antes.");
}

function shouldHaveTitle(log: FuelLog, current: FinancialTitle | undefined): boolean {
  if (!log.isActive || log.stationType === "internal" || log.paymentMode === "internal" ||
      log.paymentMode === "expense_report" || roundMoney(log.totalValue) <= 0) return false;
  return log.paymentMode !== "not_informed" || current !== undefined;
}

/** Conciliação chamada somente com o contexto financeiro da mesma transação do gasto. */
export async function reconcileFleetCostInUnit(
  ctx: FinancialUowContext,
  actor: FuelLogActorContext,
  log: FuelLog,
  supplierName: string | undefined,
  options?: { readonly launchLegacy?: boolean; readonly yardId?: string; readonly skipMissing?: boolean },
): Promise<void> {
  const current = await ctx.titles.findActiveBySource(actor.tenantId, "fuel_log", log.id, "payable");
  if (!current && options?.skipMissing) return;
  const wanted = shouldHaveTitle(log, current) || (!!options?.launchLegacy && log.paymentMode === "not_informed" && log.isActive && log.stationType === "external" && roundMoney(log.totalValue) > 0);
  const amount = roundMoney(log.totalValue);
  const dueDate = parseBusinessDate(log.paymentDueDate ?? log.fueledAt);
  const same = (title: FinancialTitle): boolean => wanted && title.amount === amount &&
    title.dueDate.getTime() === dueDate.getTime() && title.partyId === log.supplierId &&
    title.partyType === (log.supplierId ? "supplier" : "other") && title.issueDate.getTime() === log.fueledAt.getTime();
  if (!current && !wanted) return;
  if (current && same(current)) return;

  const competencia = deriveCompetencia(log.fueledAt);
  for (const period of [...new Set([competencia, ...(current ? [current.competencia] : [])])].sort()) {
    await ctx.assertPeriodOpenShared(period, periodClosedError);
  }
  if (current) {
    const locked = await ctx.titles.findByIdForUpdate(actor.tenantId, current.id);
    if (!locked || locked.deletedAt) throw new FinancialTitleError(409, "FINANCIAL_TITLE_CONFLICT", "title_status_conflict", "A conta mudou; tente novamente.");
    if (same(locked)) return;
    if (locked.paidAmount > 0 || locked.abatementAmount > 0 ||
        await ctx.abatements.findActiveByTitle(actor.tenantId, locked.id) ||
        (await ctx.cheques.findPendingByTitle(actor.tenantId, locked.id)).length > 0) throw costAlreadyPaid();
    if (!wanted) {
      const deleted = await ctx.titles.softDelete(actor.tenantId, locked.id, actor.userId);
      if (deleted.outcome !== "deleted") throw costAlreadyPaid();
      await ctx.titleChanges.record({ tenantId: actor.tenantId, titleId: locked.id, kind: "deleted", changes: { status: locked.status, amount: locked.amount }, actorUserId: actor.userId });
      return;
    }
    const result = await ctx.titles.update({ tenantId: actor.tenantId, financialTitleId: locked.id, amount,
      dueDate, issueDate: log.fueledAt, competencia, partyType: log.supplierId ? "supplier" : "other", partyId: log.supplierId, partyName: supplierName ?? "Posto não informado", updatedBy: actor.userId });
    if (result.outcome !== "updated") throw costAlreadyPaid();
    const changes: Record<string, unknown> = {};
    if (locked.issueDate.getTime() !== result.title.issueDate.getTime()) changes.issueDate = { from: locked.issueDate.toISOString(), to: result.title.issueDate.toISOString() };
    if (locked.competencia !== result.title.competencia) changes.competencia = { from: locked.competencia, to: result.title.competencia };
    if (locked.amount !== result.title.amount) changes.amount = { from: locked.amount, to: result.title.amount };
    if (locked.dueDate.getTime() !== result.title.dueDate.getTime()) changes.dueDate = { from: locked.dueDate.toISOString(), to: result.title.dueDate.toISOString() };
    if (locked.partyId !== result.title.partyId) changes.partyId = { from: locked.partyId ?? null, to: result.title.partyId ?? null };
    if (locked.partyName !== result.title.partyName) changes.partyName = { changed: true };
    if (Object.keys(changes).length) await ctx.titleChanges.record({ tenantId: actor.tenantId, titleId: locked.id, kind: "updated", changes, actorUserId: actor.userId });
    return;
  }
  const title = await ctx.titles.create({
    tenantId: actor.tenantId, direction: "payable", partyType: log.supplierId ? "supplier" : "other", partyId: log.supplierId,
    partyName: supplierName ?? "Posto não informado", description: "Abastecimento da frota", amount, currency: "BRL",
    issueDate: log.fueledAt, dueDate, status: "open", competencia, sourceType: "fuel_log", sourceId: log.id, yardId: options?.yardId,
    createdBy: actor.userId, updatedBy: actor.userId,
  });
  await ctx.titleChanges.record({ tenantId: actor.tenantId, titleId: title.id, kind: "launched",
    changes: { amount: title.amount, dueDate: title.dueDate.toISOString() }, actorUserId: actor.userId });
}
