import type { ChargeLookup } from "../subscription-billing/providers/payment/payment-provider.port.js";
import { sameAccount } from "../impound-payments/impound-payment.online-apply.js";
import type { IntentAccount } from "../impound-payments/impound-payment.types.js";
import type { LegacyObligationConfirmationPort } from "./payout-legacy-confirmation.port.js";
import type {
  LegacyChargePosition,
  NewObligationPaymentConfirmation,
  PayoutObligationRecipientCredit,
  PayoutObligationScope,
  PayoutObligationPaymentConfirmation,
  PayoutObligationPaymentEvidence,
  PayoutObligationReceiptDecision,
  PayoutObligationReceiptReader,
} from "./payout-obligation.types.js";

export interface PayoutCreditBinding extends PayoutObligationScope {
  processId: string;
  intentId: string;
  provider: string;
  paymentRef: string;
  account: IntentAccount;
}

export interface ConfirmedPayoutCredit extends PayoutObligationRecipientCredit {
  accountRef: string;
}

interface FrozenPayoutPart {
  id: string;
  recipientRef: string;
  accountRef: string | null;
  amountCents: number;
  status: string;
}

export interface PayoutCreditStore {
  readCharge(binding: PayoutCreditBinding): Promise<{
    grossCents: number;
    currency: string;
    provider: string;
    account: IntentAccount;
    allocations: readonly FrozenPayoutPart[];
  } | undefined>;
  hasRecordedCredit(tenantId: string, allocationId: string | null, credit: ConfirmedPayoutCredit): Promise<boolean>;
  insertCredit(binding: PayoutCreditBinding, allocationId: string, credit: ConfirmedPayoutCredit): Promise<void>;
}

/** Consumes individually verified credits inside the caller's tenant transaction and process lock. */
export async function settleConfirmedPayoutCredits(
  binding: PayoutCreditBinding,
  payment: Omit<NewObligationPaymentConfirmation, "recipientCredits"> & {
    recipientCredits: readonly ConfirmedPayoutCredit[];
  },
  legacyChargePosition: LegacyChargePosition | undefined,
  context: {
    receipts: PayoutObligationReceiptStore;
    credits: PayoutCreditStore;
    legacyConfirmation: LegacyObligationConfirmationPort;
  },
  mode: "validate" | "record" = "record",
): Promise<PayoutObligationReceiptDecision> {
  const review = { status: "REVIEW", reason: "CONFLICTING_EVIDENCE" } as const;
  if (!isCanonicalObligationKey(payment.obligationKey)) {
    return { status: "REVIEW", reason: "INVALID_OBLIGATION_KEY" };
  }
  if (!isVerifiedPaid(payment, payment.expectedCents)) {
    return { status: "REVIEW", reason: "UNVERIFIED_PAYMENT" };
  }
  if (payment.tenantId !== binding.tenantId || payment.yardId !== binding.yardId ||
      payment.obligationKey !== binding.obligationKey || payment.paymentRef !== binding.paymentRef ||
      !(await context.receipts.lockObligation(binding))) return review;

  const charge = await context.credits.readCharge(binding);
  if (!charge || charge.grossCents !== payment.expectedCents || charge.currency !== payment.currency ||
      charge.provider !== binding.provider || !sameAccount(charge.account, binding.account)) return review;

  const matchedParts = new Map<string, { part: FrozenPayoutPart; credit: ConfirmedPayoutCredit }>();
  const creditRefs = new Set<string>();
  for (const credit of payment.recipientCredits) {
    const matching = charge.allocations.filter(part =>
      part.recipientRef === credit.recipientRef && part.accountRef === credit.accountRef &&
      part.amountCents === credit.creditedCents);
    const [part] = matching;
    if (!hasReference(credit.accountRef) || matching.length !== 1 || !part ||
        matchedParts.has(part.id) || creditRefs.has(credit.creditRef)) return review;
    matchedParts.set(part.id, { part, credit });
    creditRefs.add(credit.creditRef);
  }

  // O recibo guarda os fatos monetários allowlisted, sem a referência de conta.
  const receiptPayment = {
    ...payment,
    recipientCredits: payment.recipientCredits.map(({ recipientRef, creditRef, creditedCents, creditedAt }) =>
      ({ recipientRef, creditRef, creditedCents, creditedAt })),
  };
  const decision = await decidePayoutObligationReceipt(
    { payment: receiptPayment, ...(legacyChargePosition && { legacyChargePosition }) }, context);
  if (decision.status === "REVIEW") return decision;
  const writes = new Map<string, ConfirmedPayoutCredit>();
  if (decision.receipt.kind === "PRIMARY" && newPayoutDisposition(binding.obligationKey, legacyChargePosition) === "RELEASABLE") {
    for (const { part, credit } of matchedParts.values()) {
      if (part.status === "SETTLED") {
        if (!(await context.credits.hasRecordedCredit(binding.tenantId, part.id, credit))) return review;
      } else if (part.status === "SENT") {
        if (await context.credits.hasRecordedCredit(binding.tenantId, null, credit)) return review;
        writes.set(part.id, credit);
      } else {
        return review;
      }
    }
  }
  if (mode === "record") {
    if (decision.status === "NEW_RECEIPT") await context.receipts.save(decision);
    for (const [part, credit] of writes) await context.credits.insertCredit(binding, part, credit);
  }
  return decision;
}

/** Preserva a diferença entre valor desconhecido e zero informado pelo provedor. */
export function parsePaidCentsPreserveAbsent(
  result: Pick<ChargeLookup, "paidCents">,
): number | undefined {
  return result.paidCents;
}

export interface PayoutObligationReceiptStore extends PayoutObligationReceiptReader {
  lockObligation(scope: PayoutObligationScope): Promise<boolean>;
  save(decision: Extract<PayoutObligationReceiptDecision, { status: "NEW_RECEIPT" }>): Promise<void>;
}

/** Call inside the producer transaction. Review and replay do not write. */
export async function persistPayoutObligationReceipt(
  input: Parameters<typeof decidePayoutObligationReceipt>[0],
  context: { receipts: PayoutObligationReceiptStore; legacyConfirmation: LegacyObligationConfirmationPort },
): Promise<PayoutObligationReceiptDecision> {
  const { obligationKey, tenantId, yardId } = input.payment;
  if (!isCanonicalObligationKey(obligationKey)) {
    return { status: "REVIEW", reason: "INVALID_OBLIGATION_KEY" };
  }
  if (!hasReference(tenantId) || !hasReference(yardId)) {
    return { status: "REVIEW", reason: "UNVERIFIED_PAYMENT" };
  }
  if (!(await context.receipts.lockObligation({ tenantId, yardId, obligationKey }))) {
    return { status: "REVIEW", reason: "CONFLICTING_EVIDENCE" };
  }
  const decision = await decidePayoutObligationReceipt(input, context);
  if (decision.status === "NEW_RECEIPT") await context.receipts.save(decision);
  return decision;
}

function isCanonicalObligationKey(key: unknown): key is string {
  return hasReference(key) && key === key.trim() && !key.startsWith("stripe05b:");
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
  if (!isCanonicalObligationKey(obligationKey)) {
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
        (!isVerifiedPaid(payment, expectedCents) ||
          payment.currency !== existing.currency ||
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

export function newPayoutDisposition(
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
