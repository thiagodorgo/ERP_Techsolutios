import type { Prisma } from "@prisma/client";

import type { PayoutPlan } from "./payout-allocation.types.js";

export type ReservePayoutPlanInput = {
  readonly tenantId: string;
  readonly intentId: string;
  readonly processId: string;
  readonly yardId: string;
  readonly yardActive: boolean;
  /** Selected at the intent's business time, including when the yard's entire share is held. */
  readonly rule: { readonly id: string; readonly profileId?: string } | null;
  readonly plan: PayoutPlan;
};

export interface PayoutAllocationRepository {
  /** The caller owns the tenant-scoped transaction and propagates reservation errors. */
  reservePlan(tx: Prisma.TransactionClient, input: ReservePayoutPlanInput): Promise<string>;
}
