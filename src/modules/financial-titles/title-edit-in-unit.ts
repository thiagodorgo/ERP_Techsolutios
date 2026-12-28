import type { FinancialUowContext } from "../financial-uow/financial-uow.js";
import type { ChequePendingReader } from "./cheque-pending-reader.js";
import { periodClosedError } from "./financial-title.repository.js";
import { FinancialTitleError, type FinancialTitle } from "./financial-title.types.js";

export async function assertNotFleetManaged(ctx: FinancialUowContext, title: FinancialTitle, sourceRemoval = false): Promise<void> {
  if (title.sourceType !== "fuel_log" || !title.sourceId) return;
  if (await ctx.isFleetManagedFuelLog(title.sourceId)) {
    throw new FinancialTitleError(409, "FINANCIAL_TITLE_CONFLICT", sourceRemoval ? "fleet_cost_linked" : "title_owned_by_fleet", "Desative ou corrija o abastecimento na Frota.");
  }
}

export async function assertNoPendingCheque(reader: ChequePendingReader, tenantId: string, financialTitleId: string): Promise<void> {
  const pending = await reader.findPendingByTitle(tenantId, financialTitleId);
  if (pending.length > 0) {
    throw new FinancialTitleError(
      422,
      "FINANCIAL_TITLE_UNPROCESSABLE",
      "title_has_pending_cheque",
      "The financial title has a linked cheque awaiting clearance; unlink the cheque before changing or deleting the title.",
    );
  }
}

export function dueDateToIso(dueDate: Date | null | undefined): string | null {
  return dueDate instanceof Date ? dueDate.toISOString() : null;
}

/** Correção monetária de origem já atestada, na unidade financeira do importador. */
export async function applyM04OriginAdjustment(
  ctx: FinancialUowContext,
  input: { tenantId: string; titleId: string; competencia: string; actorUserId: string; previous: bigint; next: bigint; predecessorChangeId?: string },
) {
  await ctx.assertPeriodOpenShared(input.competencia, periodClosedError);
  const locked = await ctx.titles.findByIdForUpdate(input.tenantId, input.titleId);
  if (!locked || locked.deletedAt || locked.status !== "open" || locked.paidAmount !== 0
    || BigInt(Math.round(locked.amount * 100)) !== input.previous) return undefined;
  const [previousChange] = await ctx.titleChanges.listByTitle(input.tenantId, locked.id, 1);
  if ((previousChange?.kind === "updated" ? previousChange.id : undefined) !== input.predecessorChangeId) return undefined;
  await assertNotFleetManaged(ctx, locked);
  await assertNoPendingCheque(ctx.cheques, input.tenantId, locked.id);
  const result = await ctx.titles.update({
    tenantId: input.tenantId, financialTitleId: locked.id, amount: Number(input.next) / 100,
    updatedBy: input.actorUserId,
  });
  if (result.outcome !== "updated") return undefined;
  const change = await ctx.titleChanges.record({
    tenantId: input.tenantId, titleId: locked.id, kind: "updated", actorUserId: input.actorUserId,
    changes: {
      ...updatedChanges(locked, result.title),
      amount: { from: locked.amount, to: result.title.amount, deltaCents: (input.next - input.previous).toString() },
    },
  });
  return { titleId: locked.id, changeId: change.id };
}

export function updatedChanges(before: FinancialTitle, after: FinancialTitle): Record<string, unknown> {
  const changes: Record<string, unknown> = {};
  const pair = (field: string, from: unknown, to: unknown): void => {
    if (from === to) return;
    changes[field] = { from: from ?? null, to: to ?? null };
  };
  pair("amount", before.amount, after.amount);
  pair("dueDate", dueDateToIso(before.dueDate), dueDateToIso(after.dueDate));
  pair("document", before.document, after.document);
  pair("accountId", before.accountId, after.accountId);
  pair("costCenterId", before.costCenterId, after.costCenterId);
  pair("financialCategoryId", before.financialCategoryId, after.financialCategoryId);
  pair("originCategoryId", before.originCategoryId, after.originCategoryId);
  pair("documentTypeId", before.documentTypeId, after.documentTypeId);
  pair("partyId", before.partyId, after.partyId);
  pair("category", before.category, after.category);
  // O PATCH de valor pode recalcular a situação (paid/partially_paid/open): entra como os demais.
  pair("status", before.status, after.status);
  if (before.partyName !== after.partyName) changes.partyName = { changed: true };
  if ((before.description ?? undefined) !== (after.description ?? undefined)) changes.description = { changed: true };
  return changes;
}
