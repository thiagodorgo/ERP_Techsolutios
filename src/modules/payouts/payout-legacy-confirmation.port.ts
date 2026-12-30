import type { Prisma } from "@prisma/client";

import type {
  LegacyChargePosition,
  PayoutObligationPaymentEvidence,
  PayoutObligationScope,
} from "./payout-obligation.types.js";

/** Consulta a evidência validada pelo importador de extratos, no escopo do chamador. */
export interface LegacyObligationConfirmationPort {
  findBySource(source: PayoutObligationScope & { paymentRef: string }): Promise<
    (PayoutObligationScope & PayoutObligationPaymentEvidence & { paymentRef: string }) | undefined
  >;
}

/** Reads the latest position from verified old-system evidence inside the caller's transaction. */
export type ReadLegacyPayoutPosition = (
  tx: Prisma.TransactionClient,
  scope: PayoutObligationScope,
) => Promise<LegacyChargePosition | undefined>;
