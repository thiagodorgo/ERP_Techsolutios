export interface BillingSettlementEvent {
  processId: string;
  yardId: string | null;
  amount: string;
  currency: string;
  paidAt: Date;
  reversalAt: Date | null;
}

/** Each immutable receipt and reversal belongs to its own business window. */
export function projectBillingPaymentEvents(settlements: readonly BillingSettlementEvent[], from: Date, to: Date) {
  const events: Array<{ date: Date; processId: string; yardId: string | null; amount: string; currency: string }> = [];
  for (const settlement of settlements) {
    if (!/^(?:0|[1-9]\d*)\.\d{2}$/.test(settlement.amount) || !/^[A-Z]{3}$/.test(settlement.currency)) throw new Error("INVALID_MONEY");
    const add = (date: Date, amount: string) => {
      if (date >= from && date < to) events.push({ date, processId: settlement.processId, yardId: settlement.yardId, amount, currency: settlement.currency });
    };
    add(settlement.paidAt, settlement.amount);
    if (settlement.reversalAt) add(settlement.reversalAt, settlement.amount === "0.00" ? "0.00" : `-${settlement.amount}`);
  }
  return events.sort((a, b) => a.date.getTime() - b.date.getTime() || a.processId.localeCompare(b.processId))
    .map(({ date: _date, ...row }) => row);
}
