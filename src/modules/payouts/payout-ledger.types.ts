// B-LEG-M05-10 (F1) — leitura do livro de repasses. Todo valor é texto decimal com duas casas, somado no banco; o
// recorte por pátio chega resolvido do serviço (`undefined` = a organização inteira).

export const PAYOUT_LEDGER_VIEWS = ["to_pay", "settled", "retained", "month_fees", "month_taxes"] as const;
export type PayoutLedgerView = (typeof PAYOUT_LEDGER_VIEWS)[number];

export type PayoutLedgerReach = { readonly tenantId: string; readonly yardIds?: readonly string[] };

export type PayoutLedgerFilter = {
  readonly view?: PayoutLedgerView;
  readonly yardId?: string;
  /** Placa, já em maiúsculas e só com letras e números. */
  readonly plate?: string;
  /** Mês do pagamento no fuso do pátio, `AAAA-MM`. */
  readonly month?: string;
  readonly page: number;
  readonly pageSize: number;
};

export type PayoutHoldReason = "NO_RULE" | "PENDING_ACCOUNT" | "YARD_INACTIVE";
export type PayoutPartStatus = "TO_PAY" | "SENT" | "SETTLED" | "RETAINED" | "RELEASED" | "CANCELLED";

/** Uma linha da lista: a parte de um recebedor num pagamento, ou o valor retido dele. */
export type PayoutLedgerRow = {
  readonly id: string;
  readonly payoutId: string;
  /** Id da cobrança de repasse (`payout_charges.id`). A tela de conferência M05-03 identifica o estorno por ele. */
  readonly chargeId: string;
  readonly intentId: string;
  readonly kind: "share" | "hold";
  readonly vehiclePlate: string | null;
  readonly removalDocumentNumber: string | null;
  readonly yardId: string;
  readonly yardName: string;
  readonly timezone: string;
  readonly recipientName: string | null;
  /** O meio, quando a cobrança só aceitava um. */
  readonly paymentMethod: string | null;
  readonly paidAt: Date;
  readonly paidAmount: string;
  readonly gatewayFee: string;
  readonly taxes: string;
  readonly platformMargin: string;
  readonly percentage: string | null;
  readonly amount: string;
  readonly status: PayoutPartStatus;
  readonly holdReason: PayoutHoldReason | null;
};

export type PayoutLedgerPart = {
  readonly id: string;
  readonly kind: "share" | "hold";
  readonly recipientName: string | null;
  readonly percentage: string | null;
  readonly ruleVersion: number | null;
  readonly amount: string;
  readonly originalAmount: string;
  readonly status: PayoutPartStatus;
  readonly holdReason: PayoutHoldReason | null;
};

/** A memória de cálculo de um pagamento, como foi congelada quando a cobrança nasceu. */
export type PayoutLedgerDetail = {
  readonly id: string;
  /** Id da cobrança de repasse (`payout_charges.id`); igual a `id` do detalhe. */
  readonly chargeId: string;
  readonly intentId: string;
  readonly vehiclePlate: string | null;
  readonly removalDocumentNumber: string | null;
  readonly yardId: string;
  readonly yardName: string;
  readonly timezone: string;
  readonly paymentMethod: string | null;
  readonly paidAt: Date;
  readonly paidAmount: string;
  readonly calculation: {
    readonly gross: string;
    readonly platformMargin: string;
    readonly serviceDue: string;
    readonly gatewayFee: string;
    readonly invoiceTax: string;
    readonly municipalTax: string;
    readonly distributableBase: string;
    /** Percentual congelado na cobrança, quando a versão da regra o registrava. */
    readonly yardPercentage: string | null;
    /** O que fica com a organização depois da tarifa e dos impostos. */
    readonly organizationNet: string;
  };
  readonly parts: readonly PayoutLedgerPart[];
};

export type PayoutLedgerTotal = { readonly amount: string; readonly count: number };

export type YardMonthlyPayout = {
  readonly yardId: string;
  /** Mês civil no fuso do pátio, AAAA-MM. */
  readonly month: string;
  readonly closed: boolean;
  /** Centavos inteiros em texto decimal para preservar a precisão no JSON. */
  readonly payoutCents: string;
  readonly previousPayoutCents: string | null;
  readonly dropAlert: boolean;
};

export type PayoutLedgerSummary = {
  readonly yardMonthlyPayouts: readonly YardMonthlyPayout[];
  readonly toPay: PayoutLedgerTotal;
  readonly settled: PayoutLedgerTotal;
  readonly retained: PayoutLedgerTotal;
  readonly monthFees: PayoutLedgerTotal;
  readonly monthTaxes: PayoutLedgerTotal;
  readonly retainedByReason: readonly (PayoutLedgerTotal & { readonly reason: PayoutHoldReason })[];
  /** Até seis meses com pagamento, do mais antigo para o mais novo. As partes de um mês somam o valor cobrado nele. */
  readonly months: readonly {
    readonly month: string;
    readonly yards: string;
    readonly retained: string;
    readonly organization: string;
    readonly platformMargin: string;
    readonly charges: string;
    readonly gross: string;
  }[];
  readonly yards: readonly { readonly id: string; readonly name: string }[];
};

export interface PayoutLedgerReader {
  list(reach: PayoutLedgerReach, filter: PayoutLedgerFilter, now: Date): Promise<{ readonly rows: PayoutLedgerRow[]; readonly total: number; readonly totalAmount: string }>;
  summary(reach: PayoutLedgerReach, now: Date): Promise<PayoutLedgerSummary>;
  find(reach: PayoutLedgerReach, payoutId: string): Promise<PayoutLedgerDetail | null>;
}

/** Sem banco não há livro: a leitura responde vazia. */
export class EmptyPayoutLedgerReader implements PayoutLedgerReader {
  async list() {
    return { rows: [], total: 0, totalAmount: "0.00" };
  }

  async summary(): Promise<PayoutLedgerSummary> {
    const none = { amount: "0.00", count: 0 };
    return { toPay: none, settled: none, retained: none, monthFees: none, monthTaxes: none, retainedByReason: [], months: [], yards: [], yardMonthlyPayouts: [] };
  }

  async find() {
    return null;
  }
}
