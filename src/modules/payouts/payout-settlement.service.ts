import type { ChargeLookup } from "../subscription-billing/providers/payment/payment-provider.port.js";
import type { LegacyObligationConfirmationPort } from "./payout-legacy-confirmation.port.js";
import type {
  LegacyChargePosition,
  PayoutObligationPaymentConfirmation,
  PayoutObligationPaymentEvidence,
  PayoutObligationReceiptDecision,
  PayoutObligationReceiptReader,
} from "./payout-obligation.types.js";

/** Preserva a diferença entre valor desconhecido e zero informado pelo provedor. */
export function parsePaidCentsPreserveAbsent(
  result: Pick<ChargeLookup, "paidCents">,
): number | undefined {
  return result.paidCents;
}

/** Decide o recibo unitário. O chamador deve manter a trava até registrar a decisão. */
export async function decidePayoutObligationReceipt(
  input: {
    payment: PayoutObligationPaymentConfirmation;
    legacyChargePosition?: LegacyChargePosition;
  },
  context: {
    receipts: PayoutObligationReceiptReader;
    legacyConfirmation: LegacyObligationConfirmationPort;
  },
): Promise<PayoutObligationReceiptDecision> {
  const { payment, legacyChargePosition } = input;
  const { tenantId, yardId, obligationKey, channel, paymentRef, expectedCents } = payment;
  if (
    !hasReference(obligationKey) ||
    obligationKey !== obligationKey.trim() ||
    obligationKey.startsWith("stripe05b:")
  ) {
    return { status: "REVIEW", reason: "INVALID_OBLIGATION_KEY" };
  }
  if (
    (channel !== "NEW" && channel !== "LEGACY") ||
    !hasReference(paymentRef) ||
    !hasReference(tenantId) ||
    !hasReference(yardId)
  ) {
    return { status: "REVIEW", reason: "UNVERIFIED_PAYMENT" };
  }

  const source = { tenantId, channel, paymentRef };
  const existing = await context.receipts.findBySource(source);
  if (existing) {
    if (
      existing.obligationKey !== obligationKey ||
      existing.yardId !== yardId ||
      existing.expectedCents !== expectedCents ||
      (payment.channel === "NEW" &&
        (payment.currency !== existing.currency ||
          payment.accumulatedCents !== existing.accumulatedCents ||
          payment.state !== existing.state ||
          Date.parse(payment.confirmedAt) !== Date.parse(existing.confirmedAt)))
    ) {
      return { status: "REVIEW", reason: "CONFLICTING_EVIDENCE" };
    }
    return { status: "REPLAY", receipt: existing };
  }

  let evidence: PayoutObligationPaymentEvidence | undefined;
  if (payment.channel === "NEW") {
    evidence = payment;
  } else {
    const confirmation = await context.legacyConfirmation.findBySource({
      tenantId,
      yardId,
      obligationKey,
      paymentRef,
    });
    if (confirmation && (
      confirmation.tenantId !== tenantId ||
      confirmation.yardId !== yardId ||
      confirmation.obligationKey !== obligationKey ||
      confirmation.paymentRef !== paymentRef
    )) {
      return { status: "REVIEW", reason: "CONFLICTING_EVIDENCE" };
    }
    evidence = confirmation;
  }
  if (!evidence || !isVerifiedPaid(evidence, expectedCents)) {
    return { status: "REVIEW", reason: "UNVERIFIED_PAYMENT" };
  }

  const primary = await context.receipts.findPrimary(tenantId, obligationKey);
  if (primary && (primary.yardId !== yardId || primary.currency !== evidence.currency)) {
    return { status: "REVIEW", reason: "CONFLICTING_EVIDENCE" };
  }
  const receipt = {
    ...source,
    yardId,
    obligationKey,
    expectedCents,
    currency: evidence.currency,
    state: evidence.state,
    accumulatedCents: evidence.accumulatedCents,
    confirmedAt: evidence.confirmedAt,
    evidenceRef: evidence.evidenceRef,
    recipientCredits: evidence.recipientCredits.map((credit) => ({ ...credit })),
  };
  if (primary) {
    return {
      status: "NEW_RECEIPT",
      receipt: {
        ...receipt,
        kind: "DUPLICATE_HELD",
        refundCase: { status: receipt.recipientCredits.length > 0 ? "RECOVERY_REQUIRED" : "OPEN" },
      },
      payout: "NO_NEW_PAYOUT",
    };
  }

  return {
    status: "NEW_RECEIPT",
    receipt: { ...receipt, kind: "PRIMARY" },
    payout: channel === "NEW"
      ? newPayoutDisposition(obligationKey, legacyChargePosition)
      : "LEGACY_RECONCILIATION",
  };
}

function hasReference(reference: unknown): reference is string {
  return typeof reference === "string" && reference.trim().length > 0;
}

function hasReliableTimestamp(timestamp: string): boolean {
  return /(?:Z|[+-]\d{2}:\d{2})$/.test(timestamp) && Number.isFinite(Date.parse(timestamp));
}

function isVerifiedPaid(
  evidence: PayoutObligationPaymentEvidence,
  expectedCents: number,
): evidence is PayoutObligationPaymentEvidence & { state: "PAID" } {
  return evidence.state === "PAID" &&
    Number.isSafeInteger(expectedCents) && expectedCents > 0 &&
    Number.isSafeInteger(evidence.accumulatedCents) && evidence.accumulatedCents >= expectedCents &&
    /^[A-Z]{3}$/.test(evidence.currency) &&
    hasReference(evidence.evidenceRef) &&
    hasReliableTimestamp(evidence.confirmedAt) &&
    evidence.recipientCredits.every((credit) =>
      hasReference(credit.recipientRef) && hasReference(credit.creditRef) &&
      Number.isSafeInteger(credit.creditedCents) && credit.creditedCents > 0 &&
      hasReliableTimestamp(credit.creditedAt));
}

function newPayoutDisposition(
  obligationKey: string,
  position: LegacyChargePosition | undefined,
): "HELD" | "RELEASABLE" {
  if (
    (position?.state === "FINAL_WITHOUT_PARTNER_CREDIT" || position?.state === "NO_LEGACY_CHARGE") &&
    position.obligationKey === obligationKey &&
    hasReference(position.evidenceRef)
  ) {
    return "RELEASABLE";
  }
  return "HELD";
}
