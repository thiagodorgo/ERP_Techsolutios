export type PayoutObligationChannel = "NEW" | "LEGACY";

export interface PayoutObligationScope {
  tenantId: string;
  yardId: string;
  obligationKey: string;
}

export interface PayoutObligationPaymentSource {
  tenantId: string;
  channel: PayoutObligationChannel;
  paymentRef: string;
}

export interface PayoutObligationRecipientCredit {
  recipientRef: string;
  creditRef: string;
  creditedCents: number;
  creditedAt: string;
}

/** Fatos que o produtor confirmou na fonte oficial. Valores em centavos inteiros. */
export interface PayoutObligationPaymentEvidence {
  evidenceRef: string;
  confirmedAt: string;
  currency: string;
  accumulatedCents: number;
  state: "PAID" | "PARTIALLY_PAID" | "PENDING";
  recipientCredits: readonly PayoutObligationRecipientCredit[];
}

interface PayoutObligationPaymentInput extends Omit<PayoutObligationScope, "obligationKey"> {
  obligationKey?: string | null;
  paymentRef: string;
  expectedCents: number;
}

export interface NewObligationPaymentConfirmation
  extends PayoutObligationPaymentInput, PayoutObligationPaymentEvidence {
  channel: "NEW";
}

export interface LegacyObligationPaymentConfirmation extends PayoutObligationPaymentInput {
  channel: "LEGACY";
}

export type PayoutObligationPaymentConfirmation =
  | NewObligationPaymentConfirmation
  | LegacyObligationPaymentConfirmation;

export type LegacyChargePosition =
  | { state: "PAYABLE" | "CLEARING" | "UNKNOWN" }
  | {
      state:
        | "NO_LEGACY_CHARGE"
        | "FINAL_WITHOUT_PARTNER_CREDIT"
        | "FINAL_WITH_PARTNER_CREDIT";
      obligationKey: string;
      evidenceRef: string;
    };

interface PayoutObligationReceiptFacts
  extends PayoutObligationScope, PayoutObligationPaymentSource, PayoutObligationPaymentEvidence {
  expectedCents: number;
  state: "PAID";
}

export type PayoutObligationReceipt = PayoutObligationReceiptFacts & (
  | { kind: "PRIMARY" }
  | { kind: "DUPLICATE_HELD"; refundCase: { status: "OPEN" | "RECOVERY_REQUIRED" } }
);

/** As duas leituras pertencem à mesma transação do chamador, sob a trava da obrigação. */
export interface PayoutObligationReceiptReader {
  findBySource(source: PayoutObligationPaymentSource): Promise<PayoutObligationReceipt | undefined>;
  findPrimary(tenantId: string, obligationKey: string): Promise<PayoutObligationReceipt | undefined>;
}

export type PayoutObligationReceiptDecision =
  | {
      status: "REVIEW";
      reason: "INVALID_OBLIGATION_KEY" | "UNVERIFIED_PAYMENT" | "CONFLICTING_EVIDENCE";
    }
  | { status: "REPLAY"; receipt: PayoutObligationReceipt }
  | {
      status: "NEW_RECEIPT";
      receipt: Extract<PayoutObligationReceipt, { kind: "PRIMARY" }>;
      /** RELEASABLE confirma apenas o fim da retenção pela cobrança antiga. */
      payout: "HELD" | "RELEASABLE" | "LEGACY_RECONCILIATION";
    }
  | {
      status: "NEW_RECEIPT";
      receipt: Extract<PayoutObligationReceipt, { kind: "DUPLICATE_HELD" }>;
      payout: "NO_NEW_PAYOUT";
    };
