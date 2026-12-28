import type {
  PayoutObligationPaymentEvidence,
  PayoutObligationScope,
} from "./payout-obligation.types.js";

/** Consulta a evidência validada pelo importador de extratos, no escopo do chamador. */
export interface LegacyObligationConfirmationPort {
  findBySource(source: PayoutObligationScope & { paymentRef: string }): Promise<
    (PayoutObligationScope & PayoutObligationPaymentEvidence & { paymentRef: string }) | undefined
  >;
}
