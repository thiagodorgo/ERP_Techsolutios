import { deriveCompetencia } from "../../config/business-time.js";
import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { canSeeFinancialRow } from "../financial-entries/financial-yard-scope.js";
import { periodClosedError, titleNotFoundError } from "../financial-titles/financial-title.repository.js";
import { FinancialTitleError, type FinancialTitle } from "../financial-titles/financial-title.types.js";
import type { FinancialUowContext } from "../financial-uow/financial-uow.js";
import { roundMoney } from "../financial-titles/financial-title.validators.js";
import type { FleetCost, FleetCostActor, FleetCostOutcome } from "./fleet-cost.types.js";

function costAlreadyPaid(): FinancialTitleError {
  return new FinancialTitleError(409, "FINANCIAL_TITLE_CONFLICT", "fleet_cost_already_paid", "Já foi pago. Peça ao Financeiro para estornar antes.");
}

/** Conta com pagamento, abatimento ou cheque pendente não muda por correção do gasto: o Financeiro estorna antes. */
export async function assertFleetTitleUnsettled(ctx: FinancialUowContext, tenantId: string, locked: FinancialTitle): Promise<void> {
  if (locked.paidAmount > 0 || locked.abatementAmount > 0 ||
      await ctx.abatements.findActiveByTitle(tenantId, locked.id) ||
      (await ctx.cheques.findPendingByTitle(tenantId, locked.id)).length > 0) throw costAlreadyPaid();
}

export function assertFleetSourceTitleAccess(
  title: FinancialTitle,
  scope: EffectiveUserAccessScope | undefined,
  userId: string,
  sourceCreatedBy: string | undefined,
): void {
  if (canSeeFinancialRow(scope, title.yardId)) return;
  if (!title.yardId && title.createdBy === userId && sourceCreatedBy === userId) return;
  throw titleNotFoundError();
}

/** A conta nova cai no pátio que a viatura tinha no dia. Quem não alcança esse pátio recebe o mesmo 404 de quem não vê o gasto. */
export function newFleetYardAccess(scope: EffectiveUserAccessScope | undefined, notFound: () => Error): (yardId: string) => void {
  return (yardId) => {
    if (!canSeeFinancialRow(scope, yardId)) throw notFound();
  };
}

/** Concilia o estado desejado usando exclusivamente o contexto da transação da origem. */
export async function reconcileFleetCostInUnit(
  ctx: FinancialUowContext,
  actor: FleetCostActor,
  cost: FleetCost,
  assertCurrentTitleAccess?: (title: FinancialTitle) => void,
  assertNewYardAccess?: (yardId: string) => void,
): Promise<FleetCostOutcome> {
  const current = await ctx.titles.findActiveBySource(actor.tenantId, cost.sourceType, cost.sourceId, "payable");
  const amount = roundMoney(cost.amount);
  const payable = cost.active && cost.eligible && amount > 0;
  // Reativação repõe uma obrigação já conhecida. Sem histórico, só um lançamento explícito pode adotá-la.
  const previous = !current && payable && cost.legacy && cost.recreateAfterReactivation
    ? (await ctx.titles.list({
        tenantId: actor.tenantId, sourceTypes: [cost.sourceType], sourceId: cost.sourceId,
        direction: "payable", includeDeleted: true, limit: 1, offset: 0,
      })).items[0]
    : undefined;
  const wanted = payable && (!cost.legacy || current !== undefined || !!cost.launchLegacy || previous?.deletedAt !== undefined);
  if (!current && !wanted) return { kind: "not_required" };

  let issueDate = cost.incurredAt;
  if (!current && !previous && cost.postLateAt) {
    issueDate = await lockNewFleetCostPosting(ctx, cost.incurredAt, cost.postLateAt);
  } else {
    for (const period of [...new Set([deriveCompetencia(issueDate), ...(current ? [current.competencia] : [])])].sort()) {
      await ctx.assertPeriodOpenShared(period, periodClosedError);
    }
  }
  const competencia = deriveCompetencia(issueDate);
  if (current) {
    const locked = await ctx.titles.findByIdForUpdate(actor.tenantId, current.id);
    if (!locked || locked.deletedAt) throw new FinancialTitleError(409, "FINANCIAL_TITLE_CONFLICT", "title_status_conflict", "A conta mudou; tente novamente.");
    assertCurrentTitleAccess?.(locked);
    const preserve = cost.preserveExisting;
    const next: Pick<FinancialTitle, "amount" | "dueDate" | "issueDate" | "competencia" | "partyId" | "partyType" | "partyName"> = {
      amount: preserve?.amount ? locked.amount : amount,
      dueDate: preserve?.dueDate ? locked.dueDate : cost.dueDate,
      issueDate: preserve?.issueDate ? locked.issueDate : cost.incurredAt,
      competencia: preserve?.issueDate ? locked.competencia : competencia,
      partyId: preserve?.party ? locked.partyId : cost.partyId,
      partyType: preserve?.party ? locked.partyType : cost.partyId ? "supplier" : "other",
      partyName: preserve?.party ? locked.partyName : cost.partyName,
    };
    if (wanted && locked.amount === next.amount && locked.dueDate.getTime() === next.dueDate.getTime() &&
        locked.partyId === next.partyId && locked.partyType === next.partyType &&
        (cost.sourceType === "fuel_log" || locked.partyName === next.partyName) &&
        locked.issueDate.getTime() === next.issueDate.getTime() && locked.competencia === next.competencia) {
      return { kind: "unchanged" };
    }
    await assertFleetTitleUnsettled(ctx, actor.tenantId, locked);
    if (!wanted) {
      const deleted = await ctx.titles.softDelete(actor.tenantId, locked.id, actor.userId);
      if (deleted.outcome !== "deleted") throw costAlreadyPaid();
      await ctx.titleChanges.record({ tenantId: actor.tenantId, titleId: locked.id, kind: "deleted", changes: { status: locked.status, amount: locked.amount }, actorUserId: actor.userId });
      return { kind: "removed", title: deleted.title };
    }
    const result = await ctx.titles.update({ tenantId: actor.tenantId, financialTitleId: locked.id, ...next, updatedBy: actor.userId });
    if (result.outcome !== "updated") throw costAlreadyPaid();
    const changes: Record<string, unknown> = {};
    if (locked.issueDate.getTime() !== result.title.issueDate.getTime()) changes.issueDate = { from: locked.issueDate.toISOString(), to: result.title.issueDate.toISOString() };
    if (locked.competencia !== result.title.competencia) changes.competencia = { from: locked.competencia, to: result.title.competencia };
    if (locked.amount !== result.title.amount) changes.amount = { from: locked.amount, to: result.title.amount };
    if (locked.dueDate.getTime() !== result.title.dueDate.getTime()) changes.dueDate = { from: locked.dueDate.toISOString(), to: result.title.dueDate.toISOString() };
    if (locked.partyId !== result.title.partyId) changes.partyId = { from: locked.partyId ?? null, to: result.title.partyId ?? null };
    if (locked.partyName !== result.title.partyName) changes.partyName = { changed: true };
    if (Object.keys(changes).length) await ctx.titleChanges.record({ tenantId: actor.tenantId, titleId: locked.id, kind: "updated", changes, actorUserId: actor.userId });
    return { kind: "updated", title: result.title };
  }
  if (previous) assertCurrentTitleAccess?.(previous);
  // O pátio é o do DIA do gasto, mesmo quando a contabilização cai noutro mês. Conta reposta conserva o pátio que tinha.
  const yardId = previous ? previous.yardId
    : cost.yardId ?? (cost.vehicleId ? await ctx.vehicleBaseYardOn?.(cost.vehicleId, cost.incurredAt) : undefined);
  if (!previous && yardId) assertNewYardAccess?.(yardId);
  const title = await ctx.titles.create({
    costCenterId: previous ? previous.costCenterId : await ctx.findActiveCostCenterIdByName?.("Frota"),
    tenantId: actor.tenantId, direction: "payable", partyType: cost.partyId ? "supplier" : "other", partyId: cost.partyId,
    partyName: cost.partyName, description: cost.description, amount, currency: "BRL",
    issueDate, dueDate: cost.dueDate, status: "open", competencia, sourceType: cost.sourceType, sourceId: cost.sourceId, yardId,
    createdBy: actor.userId, updatedBy: actor.userId,
  });
  await ctx.titleChanges.record({ tenantId: actor.tenantId, titleId: title.id, kind: "launched",
    changes: { amount: title.amount, dueDate: title.dueDate.toISOString() }, actorUserId: actor.userId });
  return { kind: "created", title };
}

/** A origem e o vencimento ficam intactos. Só a data de contabilização segue o mês aberto. */
async function lockNewFleetCostPosting(ctx: FinancialUowContext, incurredAt: Date, postingAt: Date): Promise<Date> {
  const incurredPeriod = deriveCompetencia(incurredAt);
  const postingPeriod = deriveCompetencia(postingAt);
  try {
    await ctx.assertPeriodOpenShared(incurredPeriod, periodClosedError);
    return incurredAt;
  } catch (error) {
    if (!(error instanceof FinancialTitleError) || error.reason !== "period_closed" || postingPeriod <= incurredPeriod) throw error;
  }
  await ctx.assertPeriodOpenShared(postingPeriod, periodClosedError);
  return postingAt;
}
