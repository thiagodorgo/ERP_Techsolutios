import type { PayoutRecipientStatus, YardPayoutProfileShare } from "./payout.types.js";

/** Snapshots are selected and authorized by the server, not supplied by the payer. */
export type PayoutAccountSnapshot = {
  readonly status: PayoutRecipientStatus;
  readonly accountConfirmed: boolean;
  readonly paymentAccountRef?: string;
};

/** Candidates have already been selected by the caller; no account lookup happens here. */
export type PayoutDestinationCandidate = {
  readonly kind: "YARD" | "ORGANIZATION" | "PLATFORM";
  readonly status: PayoutRecipientStatus;
  readonly paymentAccountRef?: string | null;
  readonly accountConfirmed: boolean;
};

export function isEligiblePayoutDestination(candidate: PayoutDestinationCandidate): boolean {
  if (candidate.status !== "ACTIVE") return false;
  if (candidate.kind === "PLATFORM") {
    return candidate.paymentAccountRef === null && candidate.accountConfirmed === false;
  }
  return Boolean(candidate.paymentAccountRef?.trim()) && candidate.accountConfirmed === true;
}

export function hasEligiblePayoutDestinations(
  candidates: readonly PayoutDestinationCandidate[],
  platformMarginCents: PayoutPlan["platformMarginCents"],
): boolean {
  const eligible = (kind: PayoutDestinationCandidate["kind"]) => candidates.some((candidate) =>
    candidate.kind === kind && isEligiblePayoutDestination(candidate),
  );
  return eligible("ORGANIZATION") && (platformMarginCents <= 0n || eligible("PLATFORM"));
}
export type PayoutProfileShare = YardPayoutProfileShare & {
  readonly recipient: PayoutAccountSnapshot;
};
export type PayoutCalculationRule =
  | { readonly kind: "DIRECT"; readonly id: string; readonly version: number; readonly recipientId: string; readonly percentage: string; readonly recipient: PayoutAccountSnapshot }
  | { readonly kind: "PROFILE"; readonly id: string; readonly version: number; readonly profileId: string; readonly profileVersion: number; readonly yardPercentage?: string };
export type PayoutCalculationInput = {
  readonly serviceDueCents: bigint;
  readonly gatewayFeeCents: bigint;
  readonly invoiceRate: string;
  readonly municipalRate: string;
  /** Already resolved from the approved, applicable platform configuration; zero when absent. */
  readonly platformMarginRate: string;
  readonly yardActive: boolean;
  readonly rule: PayoutCalculationRule | null;
  readonly profileShares: readonly PayoutProfileShare[];
};
export type PayoutAllocation = {
  readonly status: "CALCULATED";
  readonly kind: "RULE" | "RESIDUAL" | "PLATFORM_MARGIN";
  readonly amountCents: bigint;
  readonly recipientId?: string;
  readonly paymentAccountRef?: string;
  readonly rate?: string;
  readonly ruleId?: string;
  readonly ruleVersion?: number;
  readonly profileId?: string;
  readonly profileVersion?: number;
};
export type PayoutHold = {
  readonly dueRecipientId: string | null;
  readonly amountCents: bigint;
  readonly remainingCents: bigint;
  readonly reason: "NO_RULE" | "PENDING_ACCOUNT" | "YARD_INACTIVE";
  readonly status: "DUE";
};
export type PayoutPlan = {
  readonly status: "CALCULATED";
  readonly serviceDueCents: bigint;
  readonly gatewayFeeCents: bigint;
  readonly invoiceTaxCents: bigint;
  readonly municipalTaxCents: bigint;
  readonly platformMarginCents: bigint;
  readonly grossCents: bigint;
  readonly distributableBaseCents: bigint;
  readonly allocations: readonly PayoutAllocation[];
  readonly holds: readonly PayoutHold[];
};
