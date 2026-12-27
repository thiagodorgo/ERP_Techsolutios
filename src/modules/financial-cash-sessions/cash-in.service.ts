import { parseCashIn } from "./cash-in.js";
import {
  assertCashOutDayUnchanged, cashActionReused, cashOutBusinessInstant, runCashOutWithPeriod,
  type CashOutPaymentUow, type CashOutReplay,
} from "./cash-out-payment.service.js";
import { FinancialCashSessionError } from "./financial-cash-session.service.js";
import type { FinancialCashSessionActor } from "./financial-cash-session.types.js";

function sessionNotFound(): FinancialCashSessionError {
  return new FinancialCashSessionError(404, "cash_session_not_found", "Caixa não encontrado para este pátio.");
}

function cashInNotFound(): FinancialCashSessionError {
  return new FinancialCashSessionError(404, "cash_in_not_found", "Entrada avulsa não encontrada.");
}

function sessionClosed(): FinancialCashSessionError {
  return new FinancialCashSessionError(409, "cash_session_closed", "O caixa está fechado.");
}

function replay(known: CashOutReplay, cashSessionId: string, userId: string) {
  if (known.cashSessionId !== cashSessionId || known.requestedBy !== userId) throw sessionNotFound();
  if (known.kind !== "supply") throw cashActionReused();
  if (!known.entryId) throw new Error("Entrada avulsa sem lançamento vinculado.");
  return { id: known.id, entryId: known.entryId, created: false };
}

export function mayReverseCashIn(actor: FinancialCashSessionActor, author: string): boolean {
  const approvalPermission = "charging:cash_out_approve";
  return actor.userId === author || (
    actor.permissions.includes(approvalPermission) && !actor.deniedPermissions?.includes(approvalPermission)
  );
}

export class CashInService {
  constructor(private readonly uow: CashOutPaymentUow) {}

  async register(actor: FinancialCashSessionActor, cashSessionId: string, body: Record<string, unknown>) {
    const input = parseCashIn(body);
    const { tenantId, userId } = actor;
    return runCashOutWithPeriod(this.uow, tenantId, async (ctx, period) => {
      await ctx.lockActorScope(tenantId, userId);
      await ctx.lockFinancialPeriod(tenantId, period);
      const session = await ctx.findOpenForUpdate(tenantId, cashSessionId);
      if (!session) {
        const existing = await ctx.findSessionWithYard(tenantId, cashSessionId);
        if (!existing || !await ctx.canAccessYard(tenantId, userId, existing.session.yardId)) throw sessionNotFound();
        const known = await ctx.findCashOutByClientAction(tenantId, input.clientActionId);
        if (known && known.cashSessionId === cashSessionId && known.requestedBy === userId) {
          return replay(known, cashSessionId, userId);
        }
        throw sessionClosed();
      }
      if (!await ctx.canAccessYard(tenantId, userId, session.yardId)) throw sessionNotFound();
      await ctx.lockYardForCashOut(tenantId, session.yardId);
      const known = await ctx.findCashOutByClientAction(tenantId, input.clientActionId);
      if (known) return replay(known, cashSessionId, userId);

      const now = cashOutBusinessInstant(period);
      assertCashOutDayUnchanged(now);
      const request = await ctx.createCashIn(tenantId, session, userId, input, now);
      const entryId = await ctx.createCashInEntry(tenantId, session, userId, input, request.id, now);
      await ctx.markCashOutPaid(tenantId, request.id, entryId);
      return { id: request.id, entryId, created: true };
    });
  }

  async reverse(actor: FinancialCashSessionActor, requestId: string, body: Record<string, unknown>) {
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (Object.keys(body).some((key) => key !== "reason") || reason.length < 3 || reason.length > 500) {
      throw new FinancialCashSessionError(422, "cash_in_reason_invalid", "Informe um motivo de 3 a 500 caracteres.");
    }
    const { tenantId, userId } = actor;
    return runCashOutWithPeriod(this.uow, tenantId, async (ctx, period) => {
      await ctx.lockActorScope(tenantId, userId);
      await ctx.lockFinancialPeriod(tenantId, period);
      const found = await ctx.findCashInById(tenantId, requestId);
      if (!found || !await ctx.canAccessYard(tenantId, userId, found.yardId)) throw cashInNotFound();
      if (!mayReverseCashIn(actor, found.requestedBy)) {
        throw new FinancialCashSessionError(403, "cash_in_reverse_forbidden", "Sem permissão para estornar a entrada de outra pessoa.");
      }
      const session = await ctx.findOpenForUpdate(tenantId, found.cashSessionId);
      if (!session) throw sessionClosed();
      if (session.yardId !== found.yardId) throw cashInNotFound();
      await ctx.lockYardForCashOut(tenantId, found.yardId);
      const locked = await ctx.findCashInForUpdate(tenantId, requestId);
      if (!locked || locked.yardId !== found.yardId || locked.cashSessionId !== session.id || locked.requestedBy !== found.requestedBy) {
        throw cashInNotFound();
      }
      if (locked.status === "cancelled") {
        throw new FinancialCashSessionError(409, "already_reversed", "Entrada avulsa já estornada.");
      }
      if (locked.status !== "paid" || !locked.entryId) {
        throw new FinancialCashSessionError(409, "cash_in_not_paid", "Entrada avulsa sem lançamento confirmado.");
      }
      const now = cashOutBusinessInstant(period);
      const counterEntryId = await ctx.reverseCashInEntry(tenantId, session, locked.id, locked.entryId, userId, reason, now);
      await ctx.markCashOutReversed(tenantId, locked.id, locked.entryId);
      return { id: locked.id, status: "cancelled" as const, entryId: locked.entryId, counterEntryId, reason };
    });
  }
}
