import type { FinancialEntryActorContext, FinancialEntryPaymentMethod } from "./financial-entry.types.js";

export type SettlementBatchActor = FinancialEntryActorContext;
export type SettlementBatchStatus = "settled" | "pending_cheque";

export type SettlementBatchPart = {
  readonly amountCents: number;
  readonly paymentMethod: FinancialEntryPaymentMethod;
  readonly accountId: string;
  readonly financialCategoryId?: string;
  readonly cheque?: { readonly bank: string; readonly chequeNumber: string; readonly dueDate?: Date; readonly isSight: boolean };
};

export type SettlementBatchTitle = {
  readonly financialTitleId: string;
  readonly parts: readonly SettlementBatchPart[];
};

export type CreateSettlementBatchInput = {
  readonly yardId: string;
  readonly clientActionId: string;
  readonly occurredAt: Date;
  readonly direction: "in" | "out";
  readonly currency: "BRL";
  readonly titles: readonly SettlementBatchTitle[];
};

export type SettlementBatchResult = {
  readonly id: string;
  readonly yardId: string;
  readonly status: SettlementBatchStatus;
  readonly clientActionId: string;
  readonly occurredAt: Date;
  // Sempre em ordem de id: a repetição devolve a mesma resposta do primeiro envio.
  readonly titleIds: readonly string[];
  readonly entryIds: readonly string[];
  readonly chequeIds: readonly string[];
  readonly replayed: boolean;
};

export type SettlementBatchAccountOption = {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
};

export type SettlementBatchPreview = {
  readonly yardId: string;
  readonly currency: string;
  readonly total: number;
  readonly totalsByPaymentMethod: Partial<Record<FinancialEntryPaymentMethod, number>>;
  readonly installmentCount: number;
  readonly installments: readonly { financialTitleId: string; remainingBalance: number }[];
  readonly accounts: readonly SettlementBatchAccountOption[];
};

export type SettlementBatchListQuery = {
  readonly yardId?: string;
  readonly direction?: CreateSettlementBatchInput["direction"];
  readonly from?: Date;
  readonly to?: Date;
  readonly limit: number;
  readonly offset: number;
};

export type SettlementBatchLine = {
  readonly id: string;
  readonly financialTitleId: string | null;
  readonly accountId: string;
  readonly paymentMethod: string;
  readonly amount: number;
  readonly reversed: boolean;
  readonly chequeStatus?: string;
  readonly clearedEntryId?: string | null;
};

export type SettlementBatchDetails = {
  readonly id: string;
  readonly yardId: string;
  readonly actorUserId: string;
  readonly occurredAt: Date;
  readonly direction: string;
  readonly currency: string;
  readonly total: number;
  readonly status: "registered" | "partially_reversed" | "reversed";
  readonly lines: readonly SettlementBatchLine[];
};

export type SettlementBatchList = {
  readonly items: readonly SettlementBatchDetails[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
};
export class FinancialSettlementBatchError extends Error {
  readonly code = "FINANCIAL_SETTLEMENT_BATCH_ERROR";
  constructor(
    readonly statusCode: number,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "FinancialSettlementBatchError";
  }
}

export function clientActionCollisionError(): FinancialSettlementBatchError {
  return new FinancialSettlementBatchError(409, "client_action_collision", "The client action is already associated with another request.");
}

export function settlementBatchTimeoutError(): FinancialSettlementBatchError {
  return new FinancialSettlementBatchError(503, "settlement_batch_timeout", "O lote demorou demais e nada foi gravado. Tente de novo.");
}
