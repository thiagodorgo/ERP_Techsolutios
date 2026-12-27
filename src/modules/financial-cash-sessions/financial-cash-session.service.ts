import { parseMoneyCents } from "../financial-entries/financial-settlement-batch.service.js";
import type { CashSessionTransaction, FinancialCashSessionUow } from "./financial-cash-session.repository.js";
import type { FinancialCashSession, FinancialCashSessionActor } from "./financial-cash-session.types.js";

export type { CashSessionTransaction } from "./financial-cash-session.repository.js";

export class FinancialCashSessionError extends Error {
  readonly code = "FINANCIAL_CASH_SESSION_ERROR";
  constructor(
    readonly statusCode: number,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "FinancialCashSessionError";
  }
}

export class FinancialCashSessionService {
  constructor(private readonly uow: FinancialCashSessionUow) {}

  async current(actor: FinancialCashSessionActor, rawYardId: string, rawAccountId: string): Promise<FinancialCashSession | undefined> {
    const yardId = uuid(rawYardId, "yard_id");
    const accountId = uuid(rawAccountId, "account_id");
    return this.uow.run(actor.tenantId, async (ctx) => {
      await assertYardAccess(ctx, actor, yardId);
      return ctx.findCurrent(actor.tenantId, yardId, accountId);
    });
  }

  async open(actor: FinancialCashSessionActor, raw: Record<string, unknown>, requireCurrentYardAccount = false): Promise<FinancialCashSession> {
    const yardId = uuid(raw.yard_id ?? raw.yardId, "yard_id");
    const accountId = uuid(raw.account_id ?? raw.accountId, "account_id");
    const openingAmountCents = BigInt(parseMoneyCents(raw.opening_amount ?? raw.openingAmount, "opening_amount"));
    return this.uow.run(actor.tenantId, async (ctx) => {
      await assertYardAccess(ctx, actor, yardId);
      const account = await ctx.findLinkedAccount(actor.tenantId, accountId, yardId);
      if (requireCurrentYardAccount) {
        const yard = await ctx.findYardForCounter(actor.tenantId, yardId);
        if (!yard || yard.financialAccountId !== accountId) {
          throw cashError(409, "yard_account_changed", "A conta financeira do pátio foi alterada.");
        }
      }
      if (!account) throw cashError(422, "account_not_linked_to_yard", "The financial account is not linked to the yard.");
      if (!account.isActive) throw cashError(422, "account_inactive", "The referenced financial account is inactive.");
      const opened = (await ctx.findCurrent(actor.tenantId, yardId, accountId))
        ? undefined
        : await ctx.create({ tenantId: actor.tenantId, yardId, accountId, openingAmountCents, openedBy: actor.userId });
      if (!opened) throw cashError(409, "cash_session_already_open", "A cash session is already open.");
      return opened;
    });
  }

  async close(actor: FinancialCashSessionActor, cashSessionId: string, raw: Record<string, unknown>): Promise<FinancialCashSession> {
    const parsed = {
      countedAmountCents: BigInt(parseMoneyCents(raw.counted_amount ?? raw.countedAmount, "counted_amount")),
      differenceJustification: optionalText(raw.difference_justification ?? raw.differenceJustification, 500),
    };
    return this.uow.run(actor.tenantId, async (ctx) => {
      const session = await ctx.findOpenForUpdate(actor.tenantId, uuid(cashSessionId, "cash_session_id"));
      if (!session) throw cashError(404, "cash_session_not_found", "Cash session was not found.");
      await assertYardAccess(ctx, actor, session.yardId);
      const totals = await ctx.sumCashMovements(actor.tenantId, session.id);
      const openingAmount = session.openingAmountCents;
      const inflow = totals.inflowCents;
      const outflow = totals.outflowCents;
      const expectedAmountCents = openingAmount + inflow - outflow;
      const differenceCents = parsed.countedAmountCents - expectedAmountCents;
      const input = parsed;
      if (differenceCents !== 0n && !input.differenceJustification) throw cashSessionJustificationRequiredError();
      return ctx.close(actor.tenantId, {
        cashSessionId: session.id,
        expectedAmountCents,
        countedAmountCents: parsed.countedAmountCents,
        differenceAmountCents: differenceCents,
        differenceJustification: parsed.differenceJustification,
        closedBy: actor.userId,
        closedAt: new Date(),
      });
    });
  }
}

export function cashSessionJustificationRequiredError(): FinancialCashSessionError {
  return cashError(422, "cash_session_difference_justification_required", "A justification is required when counted and expected amounts differ.");
}

async function assertYardAccess(ctx: CashSessionTransaction, actor: FinancialCashSessionActor, yardId: string): Promise<void> {
  if (!(await ctx.canAccessYard(actor.tenantId, actor.userId, yardId))) {
    throw cashError(404, "cash_session_not_found", "Cash session was not found.");
  }
}

function optionalText(value: unknown, max: number): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || value.trim().length > max) throw cashError(400, "invalid_difference_justification", "difference_justification is invalid.");
  return value.trim();
}

function uuid(value: unknown, field: string): string {
  if (typeof value !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw cashError(400, `invalid_${field}`, `${field} must be a UUID.`);
  }
  return value.toLowerCase();
}

function cashError(statusCode: number, reason: string, message: string): FinancialCashSessionError {
  return new FinancialCashSessionError(statusCode, reason, message);
}

let defaultService: Promise<FinancialCashSessionService> | undefined;
export function createDefaultFinancialCashSessionService(): Promise<FinancialCashSessionService> {
  defaultService ??= import("./financial-cash-session-prisma.repository.js").then(async ({ createPrismaFinancialCashSessionUow }) =>
    new FinancialCashSessionService(await createPrismaFinancialCashSessionUow()),
  );
  return defaultService;
}

