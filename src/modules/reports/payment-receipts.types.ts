// B-LEG-M13-05c — partes congeladas de repasse on-line e atos de recebimento no balcão.
// Nada aqui recalcula percentual, imposto ou tarifa; o lançamento espelho não é uma segunda fonte.

export const PAYMENT_RECEIPT_METHODS = ["pix", "credit_card", "debit_card", "boleto", "cash", "card", "transfer", "check", "unknown"] as const;
export type PaymentReceiptMethod = (typeof PAYMENT_RECEIPT_METHODS)[number];

/**
 * TO_PAY: ainda não enviado · SENT: enviado, sem crédito confirmado · RECEIVED: crédito confirmado deste destinatário ·
 * RETAINED: retido, devido e não recebido · RELEASED: retido já liberado, sem crédito confirmado · REFUNDED: devolvido por
 * inteiro · PLATFORM_MARGIN: margem da plataforma, que não tem confirmação individual no livro.
 */
export const PAYMENT_RECEIPT_STATUSES = ["TO_PAY", "SENT", "RECEIVED", "RETAINED", "RELEASED", "REFUNDED", "PLATFORM_MARGIN"] as const;
export type PaymentReceiptStatus = (typeof PAYMENT_RECEIPT_STATUSES)[number];

export type PaymentReceiptPartKind = "RULE" | "RESIDUAL" | "PLATFORM_MARGIN" | "HOLD" | "COUNTER" | "COUNTER_REVERSAL";
export type PaymentReceiptHoldReason = "NO_RULE" | "PENDING_ACCOUNT" | "YARD_INACTIVE";

/** Datas civis no fuso do pátio: emissão da cobrança on-line ou data do recebimento de balcão, inclusivas. */
export type PaymentReceiptFilters = {
  readonly from: string;
  readonly to: string;
  readonly branchId?: string;
  readonly yardId?: string;
  readonly recipientId?: string;
  /** Placa parcial normalizada; a busca é aplicada antes de totais e paginação. */
  readonly search?: string;
  readonly method?: PaymentReceiptMethod;
  readonly status?: PaymentReceiptStatus;
};

/** `yardIds` ausente = a organização inteira; lista vazia = nada. Sempre resolvido do ator, nunca do pedido. */
export type PaymentReceiptQuery = PaymentReceiptFilters & { readonly tenantId: string; readonly yardIds?: readonly string[] };

/** Um fato por parte, como está gravado. Dinheiro em texto decimal de duas casas. */
export type PaymentReceiptFact = {
  readonly id: string;
  readonly paymentId: string;
  readonly origin?: "counter" | "online";
  readonly partKind: PaymentReceiptPartKind;
  readonly partStatus: string;
  readonly holdReason: PaymentReceiptHoldReason | null;
  readonly amount: string;
  readonly creditedAmount: string | null;
  readonly confirmedOn: string | null;
  readonly refundedAmount: string;
  readonly recipientId: string | null;
  readonly recipientName: string | null;
  readonly recipientKind: "YARD" | "ORGANIZATION" | "PLATFORM" | null;
  readonly issuedOn: string;
  readonly paidOn: string;
  readonly vehiclePlate: string | null;
  readonly removalDocumentNumber: string | null;
  readonly branchId: string | null;
  readonly branchName: string | null;
  readonly yardId: string;
  readonly yardName: string;
  readonly paymentMethod: string | null;
  readonly currency: string;
  readonly grossAmount: string;
  readonly gatewayFee: string;
  readonly invoiceTax: string;
  readonly municipalTax: string;
};

/** Pago e ainda não aplicado (por exemplo, pagamento parcial): não tem distribuição e nunca entra nas partes. */
export type PaymentReceiptHeld = { readonly currency: string; readonly count: number; readonly amount: string };
export type PaymentReceiptDataset = { readonly facts: readonly PaymentReceiptFact[]; readonly held: readonly PaymentReceiptHeld[] };

export type PaymentReceiptItem = Pick<PaymentReceiptFact,
  "id" | "paymentId" | "partKind" | "holdReason" | "amount" | "refundedAmount" | "confirmedOn" | "recipientId" | "recipientName" | "recipientKind"
  | "issuedOn" | "paidOn" | "vehiclePlate" | "removalDocumentNumber" | "branchId" | "branchName" | "yardId" | "yardName" | "paymentMethod" | "currency"> & {
  readonly receivedAmount: string;
  readonly origin: "counter" | "online";
  readonly pendingAmount: string;
  readonly status: PaymentReceiptStatus;
};

export type PaymentReceiptBreakdown<Key> = { readonly key: Key; readonly count: number; readonly amount: string };

export type PaymentReceiptTotals = {
  readonly currency: string | null;
  readonly parts: number;
  readonly payments: number;
  /** Soma das partes = recebido + a repassar + retido + devolvido + margem da plataforma. */
  readonly amount: string;
  readonly received: string;
  readonly toPay: string;
  readonly retained: string;
  readonly refunded: string;
  readonly platformMargin: string;
  /** Valores do pagamento, somados uma vez por cobrança, nunca por parte. */
  readonly gross: string;
  readonly gatewayFee: string;
  readonly invoiceTax: string;
  readonly municipalTax: string;
  readonly byMethod: readonly PaymentReceiptBreakdown<string | null>[];
  readonly byStatus: readonly PaymentReceiptBreakdown<PaymentReceiptStatus>[];
};

export type PaymentReceiptReport = {
  readonly items: readonly PaymentReceiptItem[];
  readonly totals: PaymentReceiptTotals;
  readonly heldPayments: { readonly count: number; readonly amount: string };
};

export interface PaymentReceiptSource {
  read(query: PaymentReceiptQuery): Promise<PaymentReceiptDataset>;
  recordExport(tenantId: string, actorUserId: string, metadata: Readonly<Record<string, string | number>>): Promise<void>;
}
