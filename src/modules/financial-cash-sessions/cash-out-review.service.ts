import { deriveBusinessDate, deriveCompetencia, parseBusinessDate } from "../../config/business-time.js";
import { cashOutInsufficientDrawerError, normalizeDestinationKey } from "./cash-out.js";
import type { CashOutPaymentTransaction, CashOutPaymentUow, CashOutResult, CashOutReviewRecord } from "./cash-out-payment.service.js";
import { FinancialCashSessionError } from "./financial-cash-session.service.js";
import type { FinancialCashSessionActor } from "./financial-cash-session.types.js";

function notFound(): FinancialCashSessionError {
  return new FinancialCashSessionError(404, "cash_out_not_found", "Saída não encontrada.");
}
function notPending(): FinancialCashSessionError {
  return new FinancialCashSessionError(409, "cash_out_not_pending", "A saída não está pendente.");
}

export class CashOutReviewService {
  constructor(private readonly uow: CashOutPaymentUow) {}

  async approve(actor: FinancialCashSessionActor, requestId: string): Promise<CashOutResult> {
    const now = new Date();
    return this.uow.run(actor.tenantId, async (ctx) => {
      await ctx.lockCashOutLimit(actor.tenantId);
      await ctx.lockActorScope(actor.tenantId, actor.userId);
      await ctx.lockFinancialPeriod(actor.tenantId, deriveCompetencia(now));
      const found = await this.visibleRequest(ctx, actor, requestId);
      const session = await ctx.findOpenForUpdate(actor.tenantId, found.cashSessionId);
      if (!session) throw new FinancialCashSessionError(409, "cash_session_closed", "O caixa está fechado.");
      if (session.yardId !== found.yardId) throw notFound();
      await ctx.lockYardForCashOut(actor.tenantId, found.yardId);
      const locked = await ctx.findCashOutForUpdate(actor.tenantId, requestId);
      if (!locked || locked.yardId !== found.yardId || locked.cashSessionId !== session.id) throw notFound();
      if (locked.status !== "pending") throw notPending();
      if (locked.input.kind === "expense" && !locked.input.receipt) {
        throw new FinancialCashSessionError(422, "cash_out_receipt_required", "Comprovante obrigatório.");
      }
      if (locked.input.receipt && !(await ctx.receiptForReview(actor.tenantId, session.id, locked.requestedBy, locked.input.receipt, locked.id))) {
        throw new FinancialCashSessionError(404, "cash_out_receipt_not_found", "Comprovante não encontrado.");
      }
      const totals = await ctx.sumCashMovements(actor.tenantId, session.id);
      const drawer = session.openingAmountCents + totals.inflowCents - totals.outflowCents;
      if (BigInt(locked.input.amountCents) > drawer) throw cashOutInsufficientDrawerError(Number(drawer));
      const start = parseBusinessDate(deriveBusinessDate(now));
      const end = new Date(start.getTime() + 86_400_000);
      const same = await ctx.sumCashOutsByDestinationDay(actor.tenantId, locked.yardId, normalizeDestinationKey(locked.input.destination), start, end);
      const currentIsInSum = locked.requestedAt >= start && locked.requestedAt < end;
      const total = same + (currentIsInSum ? 0n : BigInt(locked.input.amountCents));
      if (total > BigInt(await ctx.getCashOutLimit(actor.tenantId))) {
        throw new FinancialCashSessionError(422, "cash_out_limit_exceeded_on_approval", "O limite atual foi excedido.");
      }
      const entryId = await ctx.createCashOutEntry(actor.tenantId, session, locked.requestedBy, locked.input, locked.id, now);
      return ctx.markCashOutApproved(actor.tenantId, locked.id, entryId, actor.userId, now);
    });
  }

  async reject(actor: FinancialCashSessionActor, requestId: string, body: Record<string, unknown>): Promise<CashOutResult> {
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (Object.keys(body).some((key) => key !== "reason") || reason.length < 3 || reason.length > 500) {
      throw new FinancialCashSessionError(422, "cash_out_reason_invalid", "Motivo inválido.");
    }
    const now = new Date();
    return this.uow.run(actor.tenantId, async (ctx) => {
      await ctx.lockCashOutLimit(actor.tenantId);
      await ctx.lockActorScope(actor.tenantId, actor.userId);
      const found = await this.visibleRequest(ctx, actor, requestId);
      await ctx.lockYardForCashOut(actor.tenantId, found.yardId);
      const locked = await ctx.findCashOutForUpdate(actor.tenantId, requestId);
      if (!locked || locked.yardId !== found.yardId || locked.cashSessionId !== found.cashSessionId) throw notFound();
      if (locked.status !== "pending") throw notPending();
      return ctx.markCashOutRejected(actor.tenantId, locked.id, actor.userId, reason, now);
    });
  }

  private async visibleRequest(ctx: CashOutPaymentTransaction, actor: FinancialCashSessionActor, id: string): Promise<CashOutReviewRecord> {
    const found = await ctx.findCashOutById(actor.tenantId, id);
    if (!found || !(await ctx.canAccessYard(actor.tenantId, actor.userId, found.yardId))) throw notFound();
    return found;
  }
}
