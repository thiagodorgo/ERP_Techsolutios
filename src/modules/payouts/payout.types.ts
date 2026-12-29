export const PAYOUT_RECIPIENT_STATUSES = ["PENDING_ACCOUNT", "ACTIVE", "INACTIVE"] as const;
export type PayoutRecipientStatus = (typeof PAYOUT_RECIPIENT_STATUSES)[number];

export const PAYOUT_RULE_STATUSES = ["DRAFT", "ACTIVE", "ARCHIVED"] as const;
export type PayoutRuleStatus = (typeof PAYOUT_RULE_STATUSES)[number];

export const PAYOUT_RULE_SCOPES = ["YARD", "YARD_ITEM"] as const;
export type PayoutRuleScope = (typeof PAYOUT_RULE_SCOPES)[number];

export type PayoutActor = {
  readonly tenantId: string;
  readonly userId: string;
};

export type PayoutRecipient = {
  readonly id: string;
  readonly tenantId: string;
  readonly yardId: string;
  readonly displayName: string;
  readonly effectiveFrom?: Date;
  readonly status: PayoutRecipientStatus;
  readonly paymentAccountRef?: string;
  readonly accountConfirmedAt?: Date;
  readonly createdBy: string;
  readonly updatedBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type PayoutRule = {
  readonly id: string;
  readonly tenantId: string;
  readonly yardId: string;
  readonly scope: PayoutRuleScope;
  readonly yardPriceSheetId?: string;
  readonly priceSheetItemId?: string;
  // B-LEG-M05-05 F2 — regra pendurada em perfil: profile_id OU (recipient_id + percentage), nunca os dois.
  readonly profileId?: string;
  readonly recipientId?: string;
  readonly percentage?: string;
  readonly yardPercentage?: string;
  readonly status: PayoutRuleStatus;
  readonly version: number;
  readonly supersedesRuleId?: string;
  readonly reason: string;
  readonly confirmedBy?: string;
  readonly confirmedAt?: Date;
  readonly effectiveFrom?: Date;
  readonly effectiveTo?: Date;
  readonly createdBy: string;
  readonly updatedBy: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

/** Quanto fica com cada recebedor da regra; o percentual é texto decimal, como foi gravado. */
export type PayoutRuleShareView = { readonly recipientId: string; readonly recipientName: string; readonly percentage: string };

/** A regra com o que a pessoa precisa ver antes de confirmar: as partes e o item da tabela de preço a que ela se aplica. */
export type PayoutRuleView = PayoutRule & {
  readonly shares: readonly PayoutRuleShareView[];
  readonly priceSheetItemName?: string;
  readonly vehicleCategory?: string;
  readonly confirmedByName?: string;
  /** Só nos rascunhos históricos: por que ainda não valem. Com regra em vigor no escopo, não podem ser confirmados. */
  readonly pendingReason?: "awaiting_confirmation" | "active_rule_exists";
};

export type PayoutScope = {
  readonly tenantId: string;
  readonly yardId: string;
  readonly scope: PayoutRuleScope;
  readonly yardPriceSheetId?: string;
  readonly priceSheetItemId?: string;
};

export class PayoutError extends Error {
  readonly code: string;

  constructor(
    readonly statusCode: number,
    readonly reason: string,
    message: string,
    readonly missingFields?: readonly string[],
  ) {
    super(message);
    this.name = "PayoutError";
    this.code = statusCode === 404 ? "NOT_FOUND"
      : statusCode === 422 ? "UNPROCESSABLE_ENTITY"
      : statusCode === 409 ? "CONFLICT"
      : statusCode >= 500 ? "INTERNAL_SERVER_ERROR"
      : "BAD_REQUEST";
  }
}

export const YARD_PAYOUT_RECEIPT_MODES = ["PLATFORM_ACCOUNT", "CARD_MACHINE_MANUAL"] as const;
export type YardPayoutReceiptMode = (typeof YARD_PAYOUT_RECEIPT_MODES)[number];
export type YardPayoutProfileShare = {
  readonly recipientId: string;
  readonly percentage: string;
  readonly enteredProfileAt: Date; // data de entrada do recebedor no perfil do pátio (D-DONO-1812, item 1)
  readonly entrySeq: bigint; // ordem do registro (empate restante)
};
export type YardPayoutProfile = {
  readonly id: string;
  readonly tenantId: string;
  readonly yardId: string;
  readonly receiptMode: YardPayoutReceiptMode;
  readonly version: number;
  readonly status: "DRAFT" | "ACTIVE" | "ARCHIVED";
  readonly shares: readonly YardPayoutProfileShare[];
};
export type PayoutCentsAllocation = { readonly recipientId: string; readonly cents: bigint };
