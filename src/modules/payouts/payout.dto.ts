import type { PayoutRecipient } from "./payout.types.js";

export function toPayoutRecipientDto(recipient: PayoutRecipient) {
  return {
    id: recipient.id,
    yardId: recipient.yardId,
    displayName: recipient.displayName,
    status: recipient.status,
    accountConfirmed: recipient.accountConfirmedAt != null,
  };
}
