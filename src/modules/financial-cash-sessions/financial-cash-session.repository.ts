import type { FinancialCashSession } from "./financial-cash-session.types.js";

export interface CashSessionTransaction {
  canAccessYard(tenantId: string, userId: string, yardId: string): Promise<boolean>;
  /** A conta, se ela serve a este pátio; undefined = não vinculada ou inexistente. */
  findLinkedAccount(tenantId: string, accountId: string, yardId: string): Promise<{ readonly isActive: boolean } | undefined>;
  findCurrent(tenantId: string, yardId: string, accountId: string): Promise<FinancialCashSession | undefined>;
  findOpenForUpdate(tenantId: string, cashSessionId: string): Promise<FinancialCashSession | undefined>;
  /** undefined = já existe um aberto neste pátio e conta, inclusive aberto na corrida. */
  create(input: {
    readonly tenantId: string;
    readonly yardId: string;
    readonly accountId: string;
    readonly openingAmountCents: bigint;
    readonly openedBy: string;
  }): Promise<FinancialCashSession | undefined>;
  sumCashMovements(tenantId: string, cashSessionId: string): Promise<{ readonly inflowCents: bigint; readonly outflowCents: bigint }>;
  close(
    tenantId: string,
    input: {
      readonly cashSessionId: string;
      readonly expectedAmountCents: bigint;
      readonly countedAmountCents: bigint;
      readonly differenceAmountCents: bigint;
      readonly differenceJustification?: string;
      readonly closedBy: string;
      readonly closedAt: Date;
    },
  ): Promise<FinancialCashSession>;
}

export interface FinancialCashSessionUow {
  run<T>(tenantId: string, work: (ctx: CashSessionTransaction) => Promise<T>): Promise<T>;
}

