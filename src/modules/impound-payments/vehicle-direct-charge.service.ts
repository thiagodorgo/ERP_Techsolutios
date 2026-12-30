import { randomUUID } from "node:crypto";
import { STRIPE_MAX_CHARGE_CENTS } from "./impound-payment-ledger.service.js";

import { calculatePlatformMarginCents } from "../subscription-billing/providers/payment/split-payment-provider.port.js";
import {
  resolveVehicleConnectIssuance,
  type VehicleConnectMethod,
  type VehicleConnectScope,
  type VehicleConnectSnapshot,
} from "./vehicle-connect.service.js";

type Release = {
  credentialVersion: string;
  homologatedMethods: readonly VehicleConnectMethod[];
};

type DirectGuide = {
  intentId: string;
  yardId: string;
  serviceCents: number;
  issuedAt: Date;
  expiresAt: Date;
};

type FrozenRate = { id: string; version: number; percent: string };
export type VehicleDirectFeeQuote = {
  id: string;
  amountCents: number;
  feeCents: number;
  currency: "BRL";
  processingPaidBy: "connected_account";
  expiresAt: Date;
};

export type VehicleDirectAttempt = VehicleConnectScope & DirectGuide & {
  id: string;
  version: number;
  bindingVersion: number;
  accountId: string;
  credentialVersion: string;
  method: VehicleConnectMethod;
  rate: FrozenRate;
  quoteId: string;
  marginCents: number;
  feeCents: number;
  amountCents: number;
};

export type VehicleDirectResult =
  | { status: "found"; attemptId: string; providerIntentId: string; accountId: string; currency: "brl"; amountCents: number; applicationFeeCents: number }
  | { status: "not_found" }
  | { status: "refused"; code: "method_unavailable" | "invalid_request" };

const providerMethods: Record<VehicleConnectMethod, "pix" | "boleto" | "card"> = {
  pix: "pix",
  boleto: "boleto",
  credit: "card",
  debit: "card",
};

export interface VehicleDirectChargeProvider {
  create(request: {
    options: { stripeAccount: string; idempotencyKey: string };
    environment: VehicleConnectScope["environment"];
    method: VehicleConnectMethod;
    params: {
      currency: "brl";
      amount: number;
      application_fee_amount: number;
      payment_method_types: readonly ["pix" | "boleto" | "card"];
      metadata: { vehicle_attempt_id: string };
    };
  }): Promise<VehicleDirectResult>;
  find(request: {
    environment: VehicleConnectScope["environment"];
    stripeAccount: string;
    attemptId: string;
  }): Promise<VehicleDirectResult>;
}

export class VehicleDirectChargeError extends Error {
  constructor(public readonly code: "dispatch_off" | "guide_unavailable" | "rate_unavailable" |
    "quote_invalid" | "attempt_pending" | "attempt_conflict") {
    super(code);
  }
}

export function prepareVehicleDirectAttempt(input: VehicleConnectScope & {
  guide: DirectGuide;
  binding: VehicleConnectSnapshot | null;
  rate: FrozenRate | null;
  method: VehicleConnectMethod;
  quote: VehicleDirectFeeQuote;
  release: Release | null;
  version: number;
  now: Date;
}): VehicleDirectAttempt {
  const { guide, rate, quote, method, now } = input;
  const binding = resolveVehicleConnectIssuance({
    tenantId: input.tenantId,
    environment: input.environment,
    method,
    platformEnabled: input.release?.homologatedMethods.includes(method) === true,
    credentialVersion: input.release?.credentialVersion ?? null,
    snapshot: input.binding,
  });
  if (!binding) throw new VehicleDirectChargeError("dispatch_off");
  if (!(guide.issuedAt <= now && now < guide.expiresAt) ||
      !Number.isSafeInteger(guide.serviceCents) || guide.serviceCents <= 0) {
    throw new VehicleDirectChargeError("guide_unavailable");
  }
  if (!rate || Number(rate.percent) <= 0) throw new VehicleDirectChargeError("rate_unavailable");

  const marginCents = calculatePlatformMarginCents(guide.serviceCents, rate.percent);
  const amountCents = guide.serviceCents + marginCents + quote.feeCents;
  if (
    !quote.id.trim() || !Number.isSafeInteger(quote.feeCents) || quote.feeCents < 0 ||
    !Number.isSafeInteger(amountCents) || amountCents > STRIPE_MAX_CHARGE_CENTS || quote.amountCents !== amountCents ||
    quote.currency !== "BRL" || quote.processingPaidBy !== "connected_account" ||
    !(quote.expiresAt >= guide.expiresAt)
  ) throw new VehicleDirectChargeError("quote_invalid");

  return {
    tenantId: input.tenantId,
    environment: input.environment,
    ...guide,
    id: randomUUID(),
    version: input.version,
    bindingVersion: binding.version,
    accountId: binding.accountId,
    credentialVersion: binding.credentialVersion,
    method,
    rate,
    quoteId: quote.id,
    marginCents,
    feeCents: quote.feeCents,
    amountCents,
  };
}

type ActiveDispatch = { action: "create" | "find"; attempt: VehicleDirectAttempt };
export type VehicleDirectDispatchOutcome =
  | { state: "sent"; providerIntentId: string }
  | { state: "refused"; code: string }
  | { state: "divergent" }
  | { state: "uncertain" };

export interface VehicleDirectDispatchStore {
  claim(scope: VehicleConnectScope, attemptId: string, now: Date, release: Release | null): Promise<ActiveDispatch | null>;
  finish(attempt: VehicleDirectAttempt, outcome: VehicleDirectDispatchOutcome): Promise<void>;
}

export async function dispatchVehicleDirectCharge(
  store: VehicleDirectDispatchStore,
  provider: VehicleDirectChargeProvider,
  scope: VehicleConnectScope,
  attemptId: string,
  now: Date,
  release: Release | null,
) {
  const work = await store.claim(scope, attemptId, now, release);
  if (!work) return "idle";
  const { attempt } = work;
  let result: VehicleDirectResult;
  try {
    result = work.action === "find"
      ? await provider.find({
        environment: attempt.environment, stripeAccount: attempt.accountId, attemptId: attempt.id,
      })
      : await provider.create({
        environment: attempt.environment,
        method: attempt.method,
        options: { stripeAccount: attempt.accountId, idempotencyKey: attempt.id },
        params: {
          currency: "brl",
          amount: attempt.amountCents,
          application_fee_amount: attempt.marginCents,
          payment_method_types: [providerMethods[attempt.method]],
          metadata: { vehicle_attempt_id: attempt.id },
        },
      });
  } catch {
    await store.finish(attempt, { state: "uncertain" });
    return "uncertain";
  }
  const outcome: VehicleDirectDispatchOutcome = result.status === "found"
    ? /^pi_[A-Za-z0-9]+$/.test(result.providerIntentId) &&
      result.attemptId === attempt.id && result.accountId === attempt.accountId && result.currency === "brl" &&
      result.amountCents === attempt.amountCents && result.applicationFeeCents === attempt.marginCents
      ? { state: "sent", providerIntentId: result.providerIntentId }
      : { state: "divergent" }
    : result.status === "refused" && work.action === "create"
      ? { state: "refused", code: result.code }
      : { state: "uncertain" };
  await store.finish(attempt, outcome);
  return outcome.state;
}
