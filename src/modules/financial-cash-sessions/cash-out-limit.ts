import { FinancialCashSessionError } from "./financial-cash-session.service.js";
import type { FinancialCashSessionActor } from "./financial-cash-session.types.js";

export interface CashOutLimitTransaction {
  lockLimit(tenantId: string): Promise<void>;
  readLimit(tenantId: string): Promise<string | undefined>;
  writeLimit(tenantId: string, userId: string, value: number): Promise<void>;
}
export interface CashOutLimitUow {
  run<T>(tenantId: string, work: (ctx: CashOutLimitTransaction) => Promise<T>): Promise<T>;
}

export function effectiveCashOutLimit(value: string | undefined): number {
  const parsed = value !== undefined && /^[0-9]+$/.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(parsed) && parsed >= 100 && parsed <= 1000000 ? parsed : 5000;
}

export class CashOutLimitService {
  constructor(private readonly uow: CashOutLimitUow) {}

  read(actor: FinancialCashSessionActor): Promise<number> {
    return this.uow.run(actor.tenantId, async (ctx) => effectiveCashOutLimit(await ctx.readLimit(actor.tenantId)));
  }

  async write(actor: FinancialCashSessionActor, body: Record<string, unknown>): Promise<number> {
    const value = body.limit_cents;
    if (Object.keys(body).some((key) => key !== "limit_cents") || typeof value !== "number" || !Number.isSafeInteger(value) || value < 100 || value > 1000000) {
      throw new FinancialCashSessionError(422, "cash_out_limit_invalid", "Limite inválido.");
    }
    return this.uow.run(actor.tenantId, async (ctx) => {
      await ctx.lockLimit(actor.tenantId);
      await ctx.writeLimit(actor.tenantId, actor.userId, value);
      return value;
    });
  }
}
