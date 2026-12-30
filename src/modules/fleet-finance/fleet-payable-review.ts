import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { canSeeFinancialRow } from "../financial-entries/financial-yard-scope.js";
import { FinancialTitleError, type FinancialTitleSourceType } from "../financial-titles/financial-title.types.js";
import { parseRequiredUuid, roundMoney } from "../financial-titles/financial-title.validators.js";
import type { FinancialUowContext } from "../financial-uow/financial-uow.js";
import { reconcileFleetCostInUnit } from "./fleet-cost-link.js";
import type { FleetCost, FleetCostActor } from "./fleet-cost.types.js";

type ReviewedPayable = {
  readonly id: string;
  readonly sourceType: FinancialTitleSourceType;
  readonly amountCents: number;
  readonly incurredAt: string;
  readonly dueDate: string;
  readonly partyName: string;
  readonly description: string;
};

export function requireFleetPayableReview(
  finance: FinancialUowContext | undefined,
  scope: EffectiveUserAccessScope | undefined,
): FinancialUowContext {
  if (!finance) {
    throw new FinancialTitleError(403, "FINANCIAL_TITLE_FORBIDDEN", "module_not_enabled", "Financeiro não habilitado.");
  }
  if (!canSeeFinancialRow(scope, undefined)) {
    throw new FinancialTitleError(403, "FINANCIAL_TITLE_FORBIDDEN", "area_needs_whole_company", "A conferência de contas sem pátio exige acesso à organização inteira.");
  }
  return finance;
}

export function fleetPayableSnapshot(cost: FleetCost): ReviewedPayable {
  return {
    id: cost.sourceId, sourceType: cost.sourceType, amountCents: Math.round(roundMoney(cost.amount) * 100),
    incurredAt: cost.incurredAt.toISOString(), dueDate: cost.dueDate.toISOString(),
    partyName: cost.partyName, description: cost.description,
  };
}

export function parseFleetPayableSelection(value: unknown, origin: FinancialTitleSourceType): ReviewedPayable[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100) throw invalidSelection();
  const items = value.map((entry): ReviewedPayable => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw invalidSelection();
    const { id, sourceType, amountCents, incurredAt, dueDate, partyName, description } = entry as Record<string, unknown>;
    if (sourceType !== origin || typeof amountCents !== "number" || !Number.isSafeInteger(amountCents) || amountCents <= 0 ||
        typeof incurredAt !== "string" || typeof dueDate !== "string" || typeof partyName !== "string" || typeof description !== "string") {
      throw invalidSelection();
    }
    return { id: parseRequiredUuid(id, "id").toLowerCase(), sourceType: origin, amountCents, incurredAt, dueDate, partyName, description };
  });
  if (new Set(items.map(({ id }) => id)).size !== items.length) throw invalidSelection();
  return items;
}

export async function isFleetPayableReviewPending(finance: FinancialUowContext, tenantId: string, sourceType: FinancialTitleSourceType, sourceId: string): Promise<boolean> {
  const page = await finance.titles.list({
    tenantId, sourceTypes: [sourceType], sourceId, direction: "payable", includeDeleted: true, limit: 1, offset: 0,
  });
  return page.total === 0;
}

export async function confirmReviewedPayable(
  finance: FinancialUowContext,
  actor: FleetCostActor,
  cost: FleetCost | undefined,
  reviewed: ReviewedPayable,
) {
  if (!cost) throw changedReview(reviewed.sourceType);
  const current = fleetPayableSnapshot(cost);
  if (
    reviewed.amountCents !== current.amountCents || reviewed.incurredAt !== current.incurredAt ||
    reviewed.dueDate !== current.dueDate || reviewed.partyName !== current.partyName || reviewed.description !== current.description
  ) throw changedReview(reviewed.sourceType);

  const title = await finance.titles.findActiveBySource(actor.tenantId, cost.sourceType, cost.sourceId, "payable");
  if (title) {
    if (
      title.amount === roundMoney(cost.amount) && title.issueDate.getTime() === cost.incurredAt.getTime() &&
      title.dueDate.getTime() === cost.dueDate.getTime() && title.partyId === cost.partyId &&
      title.partyName === cost.partyName && title.description === cost.description &&
      (cost.yardId === undefined || title.yardId === cost.yardId)
    ) return { id: cost.sourceId, titleId: title.id };
    throw changedReview(reviewed.sourceType);
  }
  if (!(await isFleetPayableReviewPending(finance, actor.tenantId, cost.sourceType, cost.sourceId))) {
    throw changedReview(reviewed.sourceType);
  }

  const outcome = await reconcileFleetCostInUnit(finance, actor, { ...cost, launchLegacy: true });
  if (outcome.kind !== "created") throw changedReview(reviewed.sourceType);
  return { id: cost.sourceId, titleId: outcome.title.id };
}

function invalidSelection(): FinancialTitleError {
  return new FinancialTitleError(400, "FINANCIAL_TITLE_INVALID", "invalid_fleet_review", "Selecione de 1 a 100 gastos distintos com os dados conferidos.");
}

function changedReview(sourceType: FinancialTitleSourceType): FinancialTitleError {
  return new FinancialTitleError(409, "FINANCIAL_TITLE_CONFLICT", sourceType + "_review_changed", "O gasto mudou. Atualize a lista e confira novamente.");
}
