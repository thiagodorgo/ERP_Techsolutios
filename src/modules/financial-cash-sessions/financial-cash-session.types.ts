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

/** B-FECHA-BALCAO-CAIXA C1a — linha de leitura do quadro do balcão (um pátio por linha). */
export type CounterBoardRow = {
  readonly yardId: string;
  readonly yardName: string;
  readonly accountName: string | null;
  readonly accountIsActive: boolean | null;
  readonly openSessionId: string | null;
  readonly openSessionOpenedAt: Date | null;
  readonly openSessionOpenedBy: string | null;
  readonly openSessionOpeningCents: bigint | null;
};

/** B-FECHA-BALCAO-CAIXA C1a — somas de um caixa, em centavos. "Outras" é o que não vem de quitação do pátio. */
export type CashSessionFlows = {
  readonly inflowCents: bigint;
  readonly outflowCents: bigint;
  readonly otherInflowCents: bigint;
  readonly otherOutflowCents: bigint;
  readonly receiptTotal: number;
};

/** B-FECHA-BALCAO-CAIXA C1a — linha de recibo do detalhe do caixa do balcão. */
export type CounterReceiptRow = {
  readonly id: string;
  readonly amountCents: bigint;
  readonly occurredAt: Date;
  readonly createdBy: string;
  readonly origin: "settlement" | "other";
};

