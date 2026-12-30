import type { VehicleConnectMethod } from "./vehicle-connect.service.js";

type MarginOrigin = Readonly<{ serviceCents: number; marginCents: number }>;

export type FeeReturnEvidence = { feeAlreadyReturnedCents: number; evidence: string };

export type VehicleMarginReversal =
  | { kind: "refund"; movementId: string; returnedServiceCents: number; route: "provider" | "external"; externalProof?: string; feeReturn?: FeeReturnEvidence }
  | { kind: "dispute_open"; disputeId: string }
  | { kind: "dispute_won"; disputeId: string }
  | VehicleDisputeLoss;

export type VehicleDisputeLoss = {
  kind: "dispute_lost"; disputeId: string; movementId: string;
  returnedServiceCents: number; unrecoverableFeeCents: number; feeReturn?: FeeReturnEvidence;
};

export function acceptsVehicleRefundRoute(method: VehicleConnectMethod, request: VehicleMarginReversal) {
  if (request.kind !== "refund") return true;
  if (request.route === "provider") return method !== "boleto";
  return !!request.externalProof?.trim() && request.externalProof.length <= 200;
}
type PriorReversals = {
  appliedMovementIds: ReadonlySet<string>;
  returnedServiceCents: number;
  returnedMarginCents: number;
  openDisputeId: string | null;
};

function requireCents(value: number) {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError("Invalid cent amount for margin adjustment.");
}

export function decideVehicleMarginAdjustment(origin: MarginOrigin, prior: PriorReversals, request: VehicleMarginReversal, frozenGuide = origin) {
  requireCents(origin.serviceCents);
  requireCents(origin.marginCents);
  requireCents(frozenGuide.serviceCents);
  requireCents(frozenGuide.marginCents);
  requireCents(prior.returnedServiceCents);
  requireCents(prior.returnedMarginCents);
  if (!origin.serviceCents || origin.serviceCents > frozenGuide.serviceCents || origin.marginCents > frozenGuide.marginCents ||
      prior.returnedServiceCents > origin.serviceCents || prior.returnedMarginCents > origin.marginCents) {
    throw new RangeError("Invalid original margin or prior reversals.");
  }
  if (request.kind === "dispute_open") {
    if (prior.openDisputeId && prior.openDisputeId !== request.disputeId) return { kind: "review" } as const;
    return { kind: "reserve", disputeId: request.disputeId, marginCents: origin.marginCents - prior.returnedMarginCents } as const;
  }
  if (request.kind === "dispute_won") {
    return prior.openDisputeId === request.disputeId
      ? { kind: "release", disputeId: request.disputeId } as const : { kind: "review" } as const;
  }
  if (!request.movementId.trim()) return { kind: "review" } as const;
  const alreadyApplied = prior.appliedMovementIds.has(request.movementId);
  if (alreadyApplied && request.kind === "refund") return { kind: "replay" } as const;
  requireCents(request.returnedServiceCents);
  const remainder = origin.serviceCents - prior.returnedServiceCents;
  const returnedServiceCents = alreadyApplied ? 0 : request.returnedServiceCents;
  if (returnedServiceCents > remainder) return { kind: "review" } as const;
  const cumulative = prior.returnedServiceCents + returnedServiceCents;
  const denominator = BigInt(frozenGuide.serviceCents) * 2n;
  const target = Number((2n * BigInt(frozenGuide.marginCents) * BigInt(cumulative) + BigInt(frozenGuide.serviceCents)) / denominator);
  const delta = target - prior.returnedMarginCents;
  if (delta < 0 || target > origin.marginCents) return { kind: "review" } as const;
  const companyFeeCents = request.kind === "dispute_lost" ? request.unrecoverableFeeCents : 0;
  requireCents(companyFeeCents);
  if (request.kind === "dispute_lost" && prior.openDisputeId !== request.disputeId) {
    return { kind: "await_open", marginCents: delta } as const;
  }
  return {
    kind: "adjust",
    economicId: request.movementId,
    returnedServiceCents,
    returnedMarginCents: delta,
    separateCompanyFeeCents: companyFeeCents,
    resolvedDisputeId: request.kind === "dispute_lost" ? request.disputeId : null,
  } as const;
}

export type VehicleMarginReturn = Readonly<{
  economicId: string;
  amountCents: number;
  channel: "provider_refund" | "separate_fee";
  evidence: string;
}>;

/**
 * A return has one execution path. If the provider already returned the fee along with
 * the charge, the observed cents are recorded and no separate return is scheduled.
 */
export function planVehicleMarginReturn(input: {
  economicId: string;
  marginCents: number;
  feeAlreadyReturnedCents: number;
  mode: "provider_refund" | "external_confirmed" | "provider_refund_confirmed";
  evidence: string;
}): VehicleMarginReturn | null {
  requireCents(input.marginCents);
  requireCents(input.feeAlreadyReturnedCents);
  if (!input.economicId.trim() || !input.evidence.trim() || input.feeAlreadyReturnedCents > input.marginCents) {
    throw new RangeError("Invalid evidence for vehicle margin return.");
  }
  const amountCents = input.marginCents - input.feeAlreadyReturnedCents;
  if (!amountCents) return null;
  return {
    economicId: input.economicId, amountCents, evidence: input.evidence,
    channel: input.mode === "provider_refund" ? "provider_refund" : "separate_fee",
  };
}

export type VehicleMarginReturnClaim = VehicleMarginReturn & {
  receiptId: string;
  tenantId: string;
  accountId: string;
  environment: "test" | "live";
  providerFeeId: string;
  action: "create" | "find";
};

type VehicleMarginReturnOutcome =
  | { state: "uncertain" }
  | { state: "sent"; providerReturnId: string };

export interface VehicleMarginReturnStore {
  claim(tenantId: string, receiptId: string, economicId: string): Promise<VehicleMarginReturnClaim | null>;
  finish(claim: VehicleMarginReturnClaim, outcome: VehicleMarginReturnOutcome): Promise<void>;
}

type VehicleMarginReturnObservation = Readonly<{
  id: string;
  accountId: string;
  environment: "test" | "live";
  feeId: string;
  economicId: string;
  amountCents: number;
  currency: string;
}>;

export interface VehicleMarginReturnProvider {
  create(request: VehicleMarginReturnClaim & { idempotencyKey: string }): Promise<VehicleMarginReturnObservation | null>;
  find(request: VehicleMarginReturnClaim & { idempotencyKey: string }): Promise<VehicleMarginReturnObservation | null>;
}

export async function dispatchVehicleMarginReturn(
  store: VehicleMarginReturnStore,
  provider: VehicleMarginReturnProvider | null,
  input: { tenantId: string; receiptId: string; economicId: string },
) {
  if (!provider) return "idle";
  const claim = await store.claim(input.tenantId, input.receiptId, input.economicId);
  if (!claim) return "idle";
  const request = { ...claim, idempotencyKey: `vehicle-margin:${claim.receiptId}:${claim.economicId}` };
  let observation: VehicleMarginReturnObservation | null;
  try {
    observation = await provider[claim.action](request);
  } catch {
    observation = null;
  }
  const outcome = observation && /^fr_[A-Za-z0-9]+$/.test(observation.id) &&
    observation.amountCents === claim.amountCents && observation.currency === "brl" &&
    observation.accountId === claim.accountId && observation.environment === claim.environment &&
    observation.feeId === claim.providerFeeId && observation.economicId === claim.economicId
    ? { state: "sent", providerReturnId: observation.id } as const : { state: "uncertain" } as const;
  await store.finish(claim, outcome);
  return outcome.state;
}
