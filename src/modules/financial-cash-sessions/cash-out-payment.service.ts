import { deriveBusinessDate, deriveCompetencia, parseBusinessDate } from "../../config/business-time.js";
import { cashOutInsufficientDrawerError, parseCashOut, type CashOutInput } from "./cash-out.js";
import { FinancialCashSessionError } from "./financial-cash-session.service.js";
import type { FinancialCashSession, FinancialCashSessionActor } from "./financial-cash-session.types.js";

export type CashOutResult = {
  readonly id: string;
  readonly status: string;
  readonly entryId?: string;
  readonly requestedBy?: string;
  readonly cashSessionId?: string;
};

export type CashOutReviewRecord = CashOutResult & {
  readonly cashSessionId: string;
  readonly yardId: string;
  readonly requestedBy: string;
  readonly requestedAt: Date;
  readonly input: CashOutInput;
};

/** Todas as operações deste contrato pertencem à MESMA transação da organização. */
export interface CashOutPaymentTransaction {
  lockCashOutLimit(tenantId: string): Promise<void>;
  lockActorScope(tenantId: string, userId: string): Promise<void>;
  lockFinancialPeriod(tenantId: string, period: string): Promise<void>;
  findSessionWithYard(tenantId: string, sessionId: string): Promise<{ readonly session: FinancialCashSession } | undefined>;
  findOpenForUpdate(tenantId: string, sessionId: string): Promise<FinancialCashSession | undefined>;
  canAccessYard(tenantId: string, userId: string, yardId: string): Promise<boolean>;
  lockYardForCashOut(tenantId: string, yardId: string): Promise<void>;
  resolveScopeYards(tenantId: string, userId: string): Promise<{ readonly organizationWide: boolean; readonly yardIds: readonly string[] }>;
  findYardForPending(tenantId: string, yardId: string): Promise<boolean>;
  listPendingCashOuts(tenantId: string, yardIds: readonly string[] | null, limit: number, offset: number): Promise<{ readonly rows: readonly CashOutReviewRecord[]; readonly total: number }>;
  findUserNames(tenantId: string, userIds: readonly string[]): Promise<Map<string, string>>;
  findCashOutById(tenantId: string, requestId: string): Promise<CashOutReviewRecord | undefined>;
  findCashOutForUpdate(tenantId: string, requestId: string): Promise<CashOutReviewRecord | undefined>;
  receiptForReview(tenantId: string, sessionId: string, userId: string, receiptId: string, requestId: string): Promise<boolean>;
  markCashOutApproved(tenantId: string, requestId: string, entryId: string, approvedBy: string, at: Date): Promise<CashOutResult>;
  markCashOutRejected(tenantId: string, requestId: string, rejectedBy: string, reason: string, at: Date): Promise<CashOutResult>;
  findCashOutByClientAction(tenantId: string, actionId: string): Promise<CashOutResult | undefined>;
  /** Trava o anexo e o verifica como não usado, da sessão, organização e autor. */
  receiptAvailable(tenantId: string, sessionId: string, userId: string, receiptId: string): Promise<boolean>;
  sumCashMovements(tenantId: string, sessionId: string): Promise<{ inflowCents: bigint; outflowCents: bigint }>;
  getCashOutLimit(tenantId: string): Promise<number>;
  sumCashOutsByDestinationDay(tenantId: string, yardId: string, destination: string, start: Date, end: Date): Promise<bigint>;
  createCashOut(tenantId: string, session: FinancialCashSession, userId: string, input: CashOutInput, status: "pending" | "registered", requestedAt: Date): Promise<CashOutResult>;
  createCashOutEntry(tenantId: string, session: FinancialCashSession, userId: string, input: CashOutInput, requestId: string, now: Date): Promise<string>;
  markCashOutPaid(tenantId: string, requestId: string, entryId: string): Promise<CashOutResult>;
}

export interface CashOutPaymentUow {
  run<T>(tenantId: string, work: (ctx: CashOutPaymentTransaction) => Promise<T>): Promise<T>;
}

// Se o relógio atravessar o dia durante a espera ou a soma, desfazemos a tentativa sem escrita.
// A nova tentativa toma o advisory da competência ANTES de qualquer trava de linha.
class CashOutClockRollover extends Error {}

export async function runCashOutWithPeriod<T>(uow: CashOutPaymentUow, tenantId: string, work: (ctx: CashOutPaymentTransaction, period: string) => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const period = deriveCompetencia(new Date());
    try {
      return await uow.run(tenantId, (ctx) => work(ctx, period));
    } catch (error) {
      if (!(error instanceof CashOutClockRollover)) throw error;
      if (attempt === 1) throw new FinancialCashSessionError(409, "cash_out_day_changed", "O dia mudou; tente novamente.");
    }
  }
  throw new FinancialCashSessionError(409, "cash_out_day_changed", "O dia mudou; tente novamente.");
}

export function cashOutBusinessInstant(lockedPeriod: string): Date {
  const instant = new Date();
  if (deriveCompetencia(instant) !== lockedPeriod) throw new CashOutClockRollover();
  return instant;
}

export function assertCashOutDayUnchanged(instant: Date): void {
  if (deriveBusinessDate(new Date()) !== deriveBusinessDate(instant)) throw new CashOutClockRollover();
}

const fields = new Set(["kind", "amount", "destination", "description", "responsible_name", "client_action_id", "receipt"]);
function notFound(): FinancialCashSessionError {
  return new FinancialCashSessionError(404, "cash_session_not_found", "Caixa não encontrado para este pátio.");
}

export class CashOutPaymentService {
  constructor(private readonly uow: CashOutPaymentUow) {}

  async register(actor: FinancialCashSessionActor, cashSessionId: string, raw: Record<string, unknown>): Promise<CashOutResult> {
    if (Object.keys(raw).some((key) => !fields.has(key))) {
      throw new FinancialCashSessionError(400, "invalid_body_field", "Campo não reconhecido no corpo.");
    }
    const input = parseCashOut(raw);
    return runCashOutWithPeriod(this.uow, actor.tenantId, async (ctx, period) => {
      await ctx.lockCashOutLimit(actor.tenantId);
      await ctx.lockActorScope(actor.tenantId, actor.userId);
      await ctx.lockFinancialPeriod(actor.tenantId, period);
      const session = await ctx.findOpenForUpdate(actor.tenantId, cashSessionId); // CASH_OUT_SESSION_LOCK
      if (!session) {
        const existingSession = await ctx.findSessionWithYard(actor.tenantId, cashSessionId);
        if (!existingSession || !(await ctx.canAccessYard(actor.tenantId, actor.userId, existingSession.session.yardId))) throw notFound();
        const known = await ctx.findCashOutByClientAction(actor.tenantId, input.clientActionId);
        if (known && known.cashSessionId === cashSessionId && known.requestedBy === actor.userId) return known;
        throw new FinancialCashSessionError(409, "cash_session_closed", "O caixa está fechado.");
      }
      if (!(await ctx.canAccessYard(actor.tenantId, actor.userId, session.yardId))) throw notFound();
      await ctx.lockYardForCashOut(actor.tenantId, session.yardId);
      const known = await ctx.findCashOutByClientAction(actor.tenantId, input.clientActionId); // CASH_OUT_REPLAY
      if (known) {
        if (known.cashSessionId !== session.id || known.requestedBy !== actor.userId) throw notFound();
        return known;
      }
      if (input.receipt && !(await ctx.receiptAvailable(actor.tenantId, session.id, actor.userId, input.receipt))) {
        throw new FinancialCashSessionError(404, "cash_out_receipt_not_found", "Comprovante não encontrado.");
      }
      const now = cashOutBusinessInstant(period);
      const totals = await ctx.sumCashMovements(actor.tenantId, session.id);
      const drawerCents = session.openingAmountCents + totals.inflowCents - totals.outflowCents;
      if (BigInt(input.amountCents) > drawerCents) throw cashOutInsufficientDrawerError(Number(drawerCents));
      const dayStart = parseBusinessDate(deriveBusinessDate(now));
      const dayEnd = new Date(dayStart.getTime() + 86_400_000);
      const limitCents = await ctx.getCashOutLimit(actor.tenantId);
      const sameDestDayCents = await ctx.sumCashOutsByDestinationDay(actor.tenantId, session.yardId, input.destination, dayStart, dayEnd);
      const needsApproval = BigInt(input.amountCents) + sameDestDayCents > BigInt(limitCents);
      assertCashOutDayUnchanged(now);
      const request = await ctx.createCashOut(actor.tenantId, session, actor.userId, input, needsApproval ? "pending" : "registered", now);
      if (needsApproval) return request;
      const entryId = await ctx.createCashOutEntry(actor.tenantId, session, actor.userId, input, request.id, now);
      return ctx.markCashOutPaid(actor.tenantId, request.id, entryId);
    });
  }
}
