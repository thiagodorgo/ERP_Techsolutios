import type { FinancialEntryActorContext } from "../financial-entries/financial-entry.types.js";

export type FinancialCashSessionActor = FinancialEntryActorContext;

export type FinancialCashSession = {
  readonly id: string;
  readonly tenantId: string;
  readonly yardId: string;
  readonly accountId: string;
  readonly status: "open" | "closed";
  readonly openingAmountCents: bigint;
  readonly expectedAmountCents?: bigint;
  readonly countedAmountCents?: bigint;
  readonly differenceAmountCents?: bigint;
  readonly differenceJustification?: string;
  readonly openedBy: string;
  readonly openedAt: Date;
  readonly closedBy?: string;
  readonly closedAt?: Date;
};

