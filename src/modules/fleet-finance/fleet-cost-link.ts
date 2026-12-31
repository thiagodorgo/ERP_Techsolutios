import { deriveCompetencia } from "../../config/business-time.js";
import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { canSeeFinancialRow } from "../financial-entries/financial-yard-scope.js";
import { centavosToAmount, type InstallmentGrade } from "../financial-titles/financial-title.installments.js";
import { periodClosedError, sourceAlreadyLaunchedError, titleNotFoundError } from "../financial-titles/financial-title.repository.js";
import { FinancialTitleError, type FinancialTitle, type FinancialTitleSourceType } from "../financial-titles/financial-title.types.js";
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

// -----------------------------------------------------------------------------------------------
// B-FROTA-INTERLIGADA F4-SEGURO (D-DONO-3012-SEGURO-PARCELAS) — AGENDA DE PARCELAS POR ORIGEM.
// Uma conta a pagar POR PARCELA, UMA VEZ SÓ: cada título nasce identificado no índice de origem pelo
// source_installment (financial_titles_source_installment_active_key, migration 20270118140000), então
// dois pedidos simultâneos não dobram a agenda — o segundo colide no índice (P2002 → 409). A soma das
// parcelas é o valor total em centavos (a grade vem pronta e validada pelo módulo de origem). Tudo numa
// transação só: mês fechado recusa (422 period_closed) sem gravar nada.
// -----------------------------------------------------------------------------------------------

/** Lança a agenda: um título por parcela, na competência do fato gerador (ou do mês aberto, se tardio). */
export async function launchFleetCostScheduleInUnit(
  ctx: FinancialUowContext,
  actor: FleetCostActor,
  cost: FleetCost,
  grades: readonly InstallmentGrade[],
): Promise<FinancialTitle[]> {
  if (grades.length === 0) {
    throw new FinancialTitleError(400, "FINANCIAL_TITLE_INVALID", "invalid_installments", "A agenda precisa de ao menos uma parcela.");
  }
  // Uma vez só: qualquer título ATIVO da origem (único ou parcela) barra o lançamento; relançar exige
  // retirar antes. Na corrida entre dois pedidos, o índice por parcela é a rede final (P2002 → 409).
  const page = await ctx.titles.list({
    tenantId: actor.tenantId, sourceTypes: [cost.sourceType], sourceId: cost.sourceId,
    direction: "payable", includeDeleted: false, limit: 1, offset: 0,
  });
  if (page.total > 0) throw sourceAlreadyLaunchedError();

  // A contabilização é UM chokepoint para a agenda inteira: competência do fato gerador; mês fechado e
  // obrigação nova entram no mês aberto (o MESMO lockNewFleetCostPosting do título único).
  let issueDate = cost.incurredAt;
  if (cost.postLateAt) {
    issueDate = await lockNewFleetCostPosting(ctx, cost.incurredAt, cost.postLateAt);
  } else {
    await ctx.assertPeriodOpenShared(deriveCompetencia(issueDate), periodClosedError);
  }
  const competencia = deriveCompetencia(issueDate);
  const costCenterId = await ctx.findActiveCostCenterIdByName?.("Frota");
  const titles: FinancialTitle[] = [];
  for (const grade of grades) {
    const title = await ctx.titles.create({
      costCenterId,
      tenantId: actor.tenantId,
      direction: "payable",
      partyType: cost.partyId ? "supplier" : "other",
      partyId: cost.partyId,
      partyName: cost.partyName,
      description: `${cost.description} — parcela ${grade.label}`,
      amount: centavosToAmount(grade.amountCentavos),
      currency: "BRL",
      issueDate,
      dueDate: grade.dueDate,
      status: "open",
      competencia,
      sourceType: cost.sourceType,
      sourceId: cost.sourceId,
      sourceInstallment: grade.number,
      yardId: cost.yardId,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    });
    await ctx.titleChanges.record({
      tenantId: actor.tenantId, titleId: title.id, kind: "launched",
      changes: { amount: title.amount, dueDate: title.dueDate.toISOString(), sourceInstallment: grade.number },
      actorUserId: actor.userId,
    });
    titles.push(title);
  }
  return titles;
}

/**
 * Retira a agenda: TODAS as parcelas não pagas, ou NENHUMA (transação única — mês fechado em qualquer
 * uma recusa tudo, 422 sem retirar nada). PARCELA PAGA NÃO MUDA (D-DONO-3012-SEGURO-PARCELAS): paga,
 * abatida ou com cheque pendente fica de pé e volta em `kept`. Também retira um título único legado da
 * origem (sem parcela). `requireRemoval: true` (porta RETIRAR) exige ao menos uma remoção — só parcelas
 * pagas → 409 fleet_cost_already_paid; `false` (cancelar a origem) tolera não haver o que retirar.
 */
export async function removeFleetCostScheduleInUnit(
  ctx: FinancialUowContext,
  actor: FleetCostActor,
  sourceType: FinancialTitleSourceType,
  sourceId: string,
  options: { readonly requireRemoval: boolean; readonly assertTitleAccess?: (title: FinancialTitle) => Promise<void> },
): Promise<{ readonly removed: FinancialTitle[]; readonly kept: FinancialTitle[] }> {
  const page = await ctx.titles.list({
    tenantId: actor.tenantId, sourceTypes: [sourceType], sourceId,
    direction: "payable", includeDeleted: false, limit: 100, offset: 0,
  });
  const actives = [...page.items].sort(
    (left, right) =>
      (left.sourceInstallment ?? 0) - (right.sourceInstallment ?? 0) ||
      (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
  );
  if (actives.length === 0) {
    if (options.requireRemoval) throw titleNotFoundError();
    return { removed: [], kept: [] };
  }
  const removed: FinancialTitle[] = [];
  const kept: FinancialTitle[] = [];
  for (const item of actives) {
    const locked = await ctx.titles.findByIdForUpdate(actor.tenantId, item.id);
    if (!locked || locked.deletedAt) {
      throw new FinancialTitleError(409, "FINANCIAL_TITLE_CONFLICT", "title_status_conflict", "A conta mudou; tente novamente.");
    }
    await options.assertTitleAccess?.(locked);
    if (
      locked.paidAmount > 0 || locked.abatementAmount > 0 ||
      (await ctx.abatements.findActiveByTitle(actor.tenantId, locked.id)) ||
      (await ctx.cheques.findPendingByTitle(actor.tenantId, locked.id)).length > 0
    ) {
      kept.push(locked); // parcela paga não muda
      continue;
    }
    await ctx.assertPeriodOpenShared(locked.competencia, periodClosedError);
    const deleted = await ctx.titles.softDelete(actor.tenantId, locked.id, actor.userId);
    if (deleted.outcome !== "deleted") throw costAlreadyPaid();
    await ctx.titleChanges.record({
      tenantId: actor.tenantId, titleId: locked.id, kind: "deleted",
      changes: { status: locked.status, amount: locked.amount }, actorUserId: actor.userId,
    });
    removed.push(deleted.title);
  }
  if (options.requireRemoval && removed.length === 0) throw costAlreadyPaid();
  return { removed, kept };
}
