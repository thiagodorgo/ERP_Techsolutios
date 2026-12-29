import { PayoutError } from "./payout.types.js";

/** Splits a refund before payout dispatch using the hold and residual balances read under lock. */
export function splitRefundBeforePayoutRelease({
  holdRemainingCents,
  residualRemainingCents,
  refundCents,
}: {
  holdRemainingCents: bigint;
  residualRemainingCents: bigint;
  refundCents: bigint;
}) {
  const refundableCents = holdRemainingCents + residualRemainingCents;
  if (holdRemainingCents < 0n || residualRemainingCents < 0n ||
      refundCents <= 0n || refundCents > refundableCents) {
    throw new PayoutError(409, "invalid_refund_balance", "Estorno incompatível com o saldo reembolsável.");
  }

  const numerator = refundCents * holdRemainingCents;
  const holdRefundCents = (numerator + refundableCents / 2n) / refundableCents;
  const residualRefundCents = refundCents - holdRefundCents;
  return {
    holdRefundCents,
    residualRefundCents,
    holdRemainingCents: holdRemainingCents - holdRefundCents,
    residualRemainingCents: residualRemainingCents - residualRefundCents,
  };
}
