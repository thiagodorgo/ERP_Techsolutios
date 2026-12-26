import type { PayoutRecipient, PayoutRule } from "./payout.types.js";

export function toPayoutRecipientDto(recipient: PayoutRecipient) {
  return {
    id: recipient.id,
    yardId: recipient.yardId,
    displayName: recipient.displayName,
    status: recipient.status,
    accountConfirmed: recipient.accountConfirmedAt != null,
    effectiveFrom: recipient.effectiveFrom?.toISOString() ?? null,
  };
}

export function toPayoutRuleDto(rule: PayoutRule) {
  return {
    id: rule.id,
    yardId: rule.yardId,
    scope: rule.scope,
    ...(rule.yardPriceSheetId ? { yardPriceSheetId: rule.yardPriceSheetId } : {}),
    ...(rule.priceSheetItemId ? { priceSheetItemId: rule.priceSheetItemId } : {}),
    ...(rule.profileId ? { profileId: rule.profileId } : {}),
    recipientId: rule.recipientId,
    percentage: rule.percentage,
    status: rule.status,
    version: rule.version,
    effectiveFrom: rule.effectiveFrom?.toISOString() ?? null,
  };
}
