// B-LEG-M05-10 (F1) — o que `GET /payouts`, `/payouts/summary` e `/payouts/:id` devolvem. Dinheiro é sempre o texto decimal
// que o servidor calculou: a tela formata, nunca soma.

export type PayoutView = "to_pay" | "settled" | "retained" | "month_fees" | "month_taxes";
export type PayoutStatus = "TO_PAY" | "SENT" | "SETTLED" | "RETAINED" | "RELEASED" | "CANCELLED";
export type PayoutHoldReason = "NO_RULE" | "PENDING_ACCOUNT" | "YARD_INACTIVE";

export type PayoutRow = {
  readonly id: string;
  readonly payoutId: string;
  readonly kind: "share" | "hold";
  readonly plate: string | null;
  readonly processNumber: string | null;
  readonly yardId: string;
  readonly yardName: string;
  readonly timezone: string;
  readonly recipientName: string | null;
  readonly paymentMethod: string | null;
  readonly paidAt: string;
  readonly paidAmount: string;
  readonly gatewayFee: string;
  readonly taxes: string;
  readonly percentage: string | null;
  readonly amount: string;
  readonly status: PayoutStatus;
  readonly holdReason: PayoutHoldReason | null;
};

export type PayoutList = { readonly items: readonly PayoutRow[]; readonly page: number; readonly pageSize: number; readonly total: number; readonly totalAmount?: string };

export type PayoutTotal = { readonly amount: string; readonly count: number };

export type PayoutMonth = {
  readonly month: string;
  readonly yards: string;
  readonly retained: string;
  readonly organization: string;
  readonly platformMargin: string;
  readonly charges: string;
  readonly gross: string;
};

/** Comparação mensal calculada pelo servidor, no fuso do pátio. */
export type PayoutMonthlyChange = {
  readonly yardId: string;
  readonly month: string;
  readonly closed: boolean;
  readonly amount: string;
  readonly previousAmount: string | null;
  readonly dropAlert: boolean;
};

export type PayoutSummary = {
  readonly yardMonthlyPayouts: readonly PayoutMonthlyChange[];
  readonly toPay: PayoutTotal;
  readonly settled: PayoutTotal;
  readonly retained: PayoutTotal;
  readonly monthFees: PayoutTotal;
  readonly monthTaxes: PayoutTotal;
  readonly retainedByReason: readonly (PayoutTotal & { readonly reason: PayoutHoldReason })[];
  readonly months: readonly PayoutMonth[];
  readonly yards: readonly { readonly id: string; readonly name: string }[];
};

export type PayoutCalculation = {
  readonly gross: string;
  readonly platformMargin: string;
  readonly serviceDue: string;
  readonly gatewayFee: string;
  readonly invoiceTax: string;
  readonly municipalTax: string;
  readonly distributableBase: string;
  readonly yardPercentage: string | null;
  readonly organizationNet: string;
};

export type PayoutPart = {
  readonly id: string;
  readonly kind: "share" | "hold";
  readonly recipientName: string | null;
  readonly percentage: string | null;
  readonly ruleVersion: number | null;
  readonly amount: string;
  readonly originalAmount: string;
  readonly status: PayoutStatus;
  readonly holdReason: PayoutHoldReason | null;
};

export type PayoutDetail = { readonly id: string; readonly calculation: PayoutCalculation; readonly parts: readonly PayoutPart[] };

export type PayoutFilters = { readonly view?: PayoutView; readonly yardId?: string; readonly plate?: string; readonly month?: string; readonly page: number };
export type PayoutsStatus = "loading" | "ready" | "empty" | "error" | "forbidden";

/** Detalhe da linha aberta. `null` = nenhuma aberta. */
export type PayoutDetailState = { readonly status: "loading" | "error" } | { readonly status: "ready"; readonly detail: PayoutDetail } | null;
