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
  readonly recipientId: string;
  readonly percentage: string;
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

export type PayoutScope = {
  readonly tenantId: string;
  readonly yardId: string;
  readonly scope: PayoutRuleScope;
  readonly yardPriceSheetId?: string;
  readonly priceSheetItemId?: string;
};

export class PayoutError extends Error {
  constructor(
    readonly statusCode: number,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = "PayoutError";
  }
}
