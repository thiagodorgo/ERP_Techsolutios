import type { PayoutRecipient, PayoutRule, PayoutRuleView } from "./payout.types.js";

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
    ...(rule.profileId ? { profileId: rule.profileId, yardPercentage: rule.yardPercentage ?? null } : {}),
    recipientId: rule.recipientId,
    percentage: rule.percentage,
    status: rule.status,
    version: rule.version,
    effectiveFrom: rule.effectiveFrom?.toISOString() ?? null,
  };
}

/** Leitura da regra: as partes com o nome de cada recebedor (nunca a conta) e o item da tabela de preço. */
export function toPayoutRuleViewDto(rule: PayoutRuleView) {
  return {
    ...toPayoutRuleDto(rule),
    shares: rule.shares.map(({ recipientId, recipientName, percentage }) => ({ recipientId, recipientName, percentage })),
    ...(rule.scope === "YARD_ITEM" ? { priceSheetItemName: rule.priceSheetItemName ?? null, vehicleCategory: rule.vehicleCategory ?? null } : {}),
    ...(rule.pendingReason ? { pendingReason: rule.pendingReason, confirmable: rule.pendingReason !== "active_rule_exists" } : {}),
  };
}

/** Uma versão no histórico do pátio. O motivo e o nome de quem confirmou são para as pessoas; o identificador dela não sai. */
export function toPayoutRuleHistoryDto(rule: PayoutRuleView) {
  return {
    ...toPayoutRuleViewDto(rule),
    effectiveTo: rule.effectiveTo?.toISOString() ?? null,
    reason: rule.reason,
    confirmedAt: rule.confirmedAt?.toISOString() ?? null,
    confirmedByName: rule.confirmedByName ?? null,
  };
}
