import { deriveCompetencia, parseBusinessDate } from "../../config/business-time.js";
import { periodClosedError } from "../financial-titles/financial-title.repository.js";
import type { FinancialUowContext } from "../financial-uow/financial-uow.js";
import { roundMoney } from "../financial-titles/financial-title.validators.js";
import type { FuelLog, FuelLogActorContext } from "../fuel-logs/fuel-log.types.js";

/** Criação da conta na mesma transação do combustível; não abre unidade própria. */
export async function createFuelTitleInUnit(
  ctx: FinancialUowContext,
  actor: FuelLogActorContext,
  log: FuelLog,
  supplierName: string | undefined,
): Promise<void> {
  const amount = roundMoney(log.totalValue);
  if (!log.isActive || log.stationType === "internal" || log.paymentMode === "internal" ||
      log.paymentMode === "expense_report" || log.paymentMode === "not_informed" || amount <= 0) return;

  const competencia = deriveCompetencia(log.fueledAt);
  await ctx.assertPeriodOpenShared(competencia, periodClosedError);
  const dueDate = parseBusinessDate(log.paymentDueDate ?? log.fueledAt);
  const title = await ctx.titles.create({
    tenantId: actor.tenantId,
    direction: "payable",
    partyType: log.supplierId ? "supplier" : "other",
    partyId: log.supplierId,
    partyName: supplierName ?? "Posto não informado",
    description: "Abastecimento da frota",
    amount,
    currency: "BRL",
    issueDate: log.fueledAt,
    dueDate,
    status: "open",
    competencia,
    sourceType: "fuel_log",
    sourceId: log.id,
    createdBy: actor.userId,
    updatedBy: actor.userId,
  });
  await ctx.titleChanges.record({
    tenantId: actor.tenantId, titleId: title.id, kind: "launched",
    changes: { amount: title.amount, dueDate: title.dueDate.toISOString() }, actorUserId: actor.userId,
  });
}
