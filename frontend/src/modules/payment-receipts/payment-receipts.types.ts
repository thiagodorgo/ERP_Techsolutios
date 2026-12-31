// B-LEG-M13-05c — a tela de recebimentos e distribuição. Dinheiro é sempre o texto que veio do servidor.
export const RECEIPT_STATUSES = ["TO_PAY", "SENT", "RECEIVED", "RETAINED", "RELEASED", "REFUNDED", "PLATFORM_MARGIN"] as const;
export type ReceiptStatus = (typeof RECEIPT_STATUSES)[number];
export const RECEIPT_METHODS = ["pix", "credit_card", "debit_card", "boleto", "cash", "card", "transfer", "check", "unknown"] as const;
export type ReceiptMethod = (typeof RECEIPT_METHODS)[number];
export type ReceiptPart = "RULE" | "RESIDUAL" | "PLATFORM_MARGIN" | "HOLD" | "COUNTER" | "COUNTER_REVERSAL";
export type ReceiptHoldReason = "NO_RULE" | "PENDING_ACCOUNT" | "YARD_INACTIVE";

export type ReceiptFilters = {
  readonly from: string;
  readonly to: string;
  readonly status?: ReceiptStatus;
  readonly method?: ReceiptMethod;
  readonly yardId?: string;
  readonly branchId?: string;
  readonly recipientId?: string;
  readonly search?: string;
  readonly limit: number;
  readonly offset: number;
};

export type ReceiptItem = {
  readonly id: string;
  readonly origin: "counter" | "online";
  readonly part: ReceiptPart;
  readonly status: ReceiptStatus;
  readonly holdReason: ReceiptHoldReason | null;
  readonly amount: string;
  readonly receivedAmount: string;
  readonly pendingAmount: string;
  readonly refundedAmount: string;
  readonly confirmedOn: string | null;
  readonly recipientId: string | null;
  readonly recipientName: string | null;
  readonly issuedOn: string;
  readonly paidOn: string;
  readonly plate: string | null;
  readonly removalNumber: string | null;
  readonly branchName: string | null;
  readonly yardName: string;
  readonly method: string | null;
};

export type ReceiptGroup<Key> = { readonly key: Key; readonly count: number; readonly amount: string };

export type ReceiptTotals = {
  readonly parts: number;
  readonly payments: number;
  readonly amount: string;
  readonly received: string;
  readonly toPay: string;
  readonly retained: string;
  readonly refunded: string;
  readonly platformMargin: string;
  readonly gross: string;
  readonly gatewayFee: string;
  readonly invoiceTax: string;
  readonly municipalTax: string;
  readonly byMethod: readonly ReceiptGroup<string | null>[];
  readonly byStatus: readonly ReceiptGroup<ReceiptStatus>[];
};

export type ReceiptReport = {
  readonly items: readonly ReceiptItem[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
  readonly currency: string | null;
  readonly totals: ReceiptTotals;
  readonly held: { readonly count: number; readonly amount: string };
};

export type ReceiptPageStatus = "loading" | "ready" | "empty" | "error" | "forbidden";
