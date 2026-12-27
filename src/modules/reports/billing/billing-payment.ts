import { deriveBusinessDate } from "../../../config/business-time.js";
import { formatCents, parseCents } from "./billing.money.js";
import type { BillingRow } from "./billing.types.js";

export interface BillingSettlementEvent {
  processId: string;
  yardId: string | null;
  amount: string;
  currency: string;
  paidAt: Date;
  reversalAt: Date | null;
  details?: Omit<BillingRow, "processId" | "amount" | "currency" | "yardId">;
}

/** Each immutable receipt and reversal belongs to its own business window. */
export function projectBillingPaymentEvents(settlements: readonly BillingSettlementEvent[], from: Date, to: Date): BillingRow[] {
  const events: { instant: Date; row: BillingRow }[] = [];
  for (const settlement of settlements) {
    const cents = parseCents(settlement.amount);
    if (!/^[A-Z]{3}$/.test(settlement.currency)) throw new Error("INVALID_MONEY");
    const add = (instant: Date, amount: string, eventKind: "receipt" | "reversal") => {
      if (instant < from || instant >= to) return;
      const { details, processId, yardId, currency } = settlement;
      const date = details ? deriveBusinessDate(instant) : undefined;
      events.push({
        instant,
        row: {
          ...details, processId, yardId, currency, amount,
          ...(date ? { date, paymentDate: deriveBusinessDate(settlement.paidAt), eventKind } : {}),
        },
      });
    };
    add(settlement.paidAt, settlement.amount, "receipt");
    if (settlement.reversalAt) {
      add(settlement.reversalAt, formatCents(-cents), "reversal");
    }
  }
  return events.sort((a, b) => a.instant.getTime() - b.instant.getTime() || a.row.processId.localeCompare(b.row.processId))
    .map(({ row }) => row);
}
