import { deriveBusinessDate, parseBusinessDate } from "../../config/business-time.js";
import { cashOutInsufficientDrawerError } from "./cash-out.js";
import type { CashOutPaymentTransaction, CashOutPaymentUow, CashOutResult, CashOutReviewRecord } from "./cash-out-payment.service.js";
import { assertCashOutDayUnchanged, cashOutBusinessInstant, runCashOutWithPeriod } from "./cash-out-payment.service.js";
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

  async listPending(actor: FinancialCashSessionActor, query: Record<string, unknown>) {
    const rawYard = query.yard_id;
    if (rawYard !== undefined && (typeof rawYard !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(rawYard))) {
      throw new FinancialCashSessionError(400, "invalid_yard_id", "Pátio inválido.");
    }
    const pagination = (value: unknown, fallback: number, min: number, max: number) => {
      if (value === undefined) return fallback;
      if (typeof value !== "string" || !/^[0-9]+$/.test(value)) throw new FinancialCashSessionError(400, "invalid_pagination", "Paginação inválida.");
      const parsed = Number(value);
      if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) throw new FinancialCashSessionError(400, "invalid_pagination", "Paginação inválida.");
      return parsed;
    };
    const limit = pagination(query.limit, 50, 1, 200);
    const offset = pagination(query.offset, 0, 0, 10000);
    return this.uow.run(actor.tenantId, async (ctx) => {
      await ctx.lockActorScope(actor.tenantId, actor.userId);
      const scope = await ctx.resolveScopeYards(actor.tenantId, actor.userId);
      let yards: readonly string[] | null = scope.organizationWide ? null : scope.yardIds;
      if (typeof rawYard === "string") {
        if (!(await ctx.canAccessYard(actor.tenantId, actor.userId, rawYard)) || !(await ctx.findYardForPending(actor.tenantId, rawYard))) throw notFound();
        yards = [rawYard];
      }
      const page = await ctx.listPendingCashOuts(actor.tenantId, yards, limit, offset);
      const names = await ctx.findUserNames(actor.tenantId, page.rows.map((row) => row.requestedBy));
      return {
        total: page.total, limit, offset,
        items: page.rows.map((row) => ({
          id: row.id, cashSessionId: row.cashSessionId, yardId: row.yardId, kind: row.input.kind,
          amount: (row.input.amountCents / 100).toFixed(2), destination: row.input.destination,
          description: row.input.description ?? null, responsibleName: row.input.responsibleName ?? null,
          receiptId: row.input.receipt ?? null, requestedAt: row.requestedAt.toISOString(),
          requestedBy: names.get(row.requestedBy) ?? "Usuário removido",
        })),
      };
    });
  }

  async approve(actor: FinancialCashSessionActor, requestId: string): Promise<CashOutResult> {
    return runCashOutWithPeriod(this.uow, actor.tenantId, async (ctx, period) => {
      await ctx.lockCashOutLimit(actor.tenantId);
      await ctx.lockActorScope(actor.tenantId, actor.userId);
      await ctx.lockFinancialPeriod(actor.tenantId, period);
      const found = await this.visibleRequest(ctx, actor, requestId);
      const session = await ctx.findOpenForUpdate(actor.tenantId, found.cashSessionId);
      if (!session) throw new FinancialCashSessionError(409, "cash_session_closed", "O caixa está fechado.");
      if (session.yardId !== found.yardId) throw notFound();
      await ctx.lockYardForCashOut(actor.tenantId, found.yardId);
      const locked = await ctx.findCashOutForUpdate(actor.tenantId, requestId);
      if (!locked || locked.yardId !== found.yardId || locked.cashSessionId !== session.id) throw notFound();
      if (locked.status !== "pending") throw notPending();
      if (locked.requestedBy === actor.userId) throw new FinancialCashSessionError(403, "cash_out_self_approval_forbidden", "O solicitante não pode autorizar a própria saída.");
      if (locked.input.kind === "expense" && !locked.input.receipt) {
        throw new FinancialCashSessionError(422, "cash_out_receipt_required", "Comprovante obrigatório.");
      }
      if (locked.input.receipt && !(await ctx.receiptForReview(actor.tenantId, session.id, locked.requestedBy, locked.input.receipt, locked.id))) {
        throw new FinancialCashSessionError(404, "cash_out_receipt_not_found", "Comprovante não encontrado.");
      }
      const now = cashOutBusinessInstant(period);
      const totals = await ctx.sumCashMovements(actor.tenantId, session.id);
      const drawer = session.openingAmountCents + totals.inflowCents - totals.outflowCents;
      if (BigInt(locked.input.amountCents) > drawer) throw cashOutInsufficientDrawerError(Number(drawer));
      const start = parseBusinessDate(deriveBusinessDate(now));
      const end = new Date(start.getTime() + 86_400_000);
      const same = await ctx.sumCashOutsByDestinationDay(actor.tenantId, locked.yardId, locked.input.destination, start, end);
      const currentIsInSum = locked.requestedAt >= start && locked.requestedAt < end;
      const total = same + (currentIsInSum ? 0n : BigInt(locked.input.amountCents));
      const limit = await ctx.getCashOutLimit(actor.tenantId);
      assertCashOutDayUnchanged(now);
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
