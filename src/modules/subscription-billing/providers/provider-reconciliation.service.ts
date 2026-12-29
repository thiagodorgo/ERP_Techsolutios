import { env } from "../../../config/env.js";
import type { ConfirmedStripePatioSettlement } from "../outbox/channel.runtime.js";
import { frozenParts, readStripe05bBasis, type Stripe05bScope } from "../../impound-payments/impound-payment-payout-basis.js";
import type { TrustedImpoundPayment } from "../../impound-payments/impound-payment.types.js";
import {
  InMemoryProviderReconciliationRepository,
  type OpenProviderReconciliation,
  type ProviderReconciliation,
  type ProviderReconciliationFilters,
  type ProviderReconciliationRepository,
} from "./provider-reconciliation.repository.js";

export class ProviderReconciliationError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly reason: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = "ProviderReconciliationError";
    this.statusCode = statusCode;
    this.code = code;
    this.reason = code;
  }
}

export class ProviderReconciliationService {
  constructor(private readonly repository: ProviderReconciliationRepository, private readonly clock = () => new Date()) {}

  list(filters?: ProviderReconciliationFilters): Promise<readonly ProviderReconciliation[]> {
    return this.repository.list(filters);
  }

  async get(id: string): Promise<ProviderReconciliation> {
    const row = await this.repository.get(id);
    if (!row) throw new ProviderReconciliationError(404, "reconciliation_not_found", "Provider reconciliation was not found.");
    return row;
  }

  async projectFee(input: ConfirmedStripePatioSettlement): Promise<ProviderReconciliation> {
    if (!this.repository.projectFee) throw new Error("Fee projection requires a settlement unit.");
    return this.repository.projectFee(feeProjection(input), this.clock());
  }

  async recordFeeDifference(input: Omit<OpenProviderReconciliation, "reason" | "differenceCents">): Promise<ProviderReconciliation | null> {
    if (input.actualProviderFeeCents === input.expectedProviderFeeCents) return null;
    const reason = input.actualProviderFeeCents === null ? "provider_fee_missing" : "provider_fee_mismatch";
    const differenceCents = input.actualProviderFeeCents === null ? null : input.actualProviderFeeCents - input.expectedProviderFeeCents;
    return this.repository.openOrUpdate({ ...input, reason, differenceCents }, this.clock());
  }

  async decide(id: string, actorId: string | null, note: unknown): Promise<ProviderReconciliation> {
    if (!actorId) throw new ProviderReconciliationError(403, "platform_actor_required", "A platform actor is required.");
    if (typeof note !== "string" || note.trim().length < 3 || note.trim().length > 500) {
      throw new ProviderReconciliationError(422, "invalid_decision_note", "A decision note between 3 and 500 characters is required.");
    }
    try {
      const row = await this.repository.close(id, actorId, note.trim(), this.clock());
      if (!row) throw new ProviderReconciliationError(404, "reconciliation_not_found", "Provider reconciliation was not found.");
      return row;
    } catch (error) {
      if ((error as { code?: string }).code === "reconciliation_already_closed") {
        throw new ProviderReconciliationError(409, "reconciliation_already_closed", "Provider reconciliation is already closed.");
      }
      throw error;
    }
  }
}

let memory = new InMemoryProviderReconciliationRepository();
let prismaService: Promise<ProviderReconciliationService> | undefined;

export function resetProviderReconciliationRuntimeForTests(): void { memory = new InMemoryProviderReconciliationRepository(); prismaService = undefined; }

export async function createDefaultProviderReconciliationService(): Promise<ProviderReconciliationService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") return new ProviderReconciliationService(memory);
  prismaService ??= Promise.all([
    import("../../../database/prisma.js"),
    import("./provider-reconciliation.prisma.js"),
  ]).then(([database, repository]) => new ProviderReconciliationService(new repository.PrismaProviderReconciliationRepository(database.prisma)));
  return prismaService;
}

export function feeProjection(input: ConfirmedStripePatioSettlement) {
  const { tenantId, yardId, intentId, ledgerId, settlementId, providerIntentId, providerChargeId,
    expectedProviderFeeCents, platformMarginCents, publicPrincipalId } = input;
  if (expectedProviderFeeCents === undefined || platformMarginCents === undefined || !input.facts.length) {
    throw new Error("Missing frozen Stripe fee basis.");
  }
  const facts = input.facts.map(fact => ({ ...fact, occurredAt: fact.occurredAt.toISOString() }));
  return {
    tenantId, yardId, intentId, ledgerId, expectedProviderFeeCents,
    basis: { settlementId, providerIntentId, providerChargeId, platformMarginCents, facts,
      ...(publicPrincipalId ? { publicPrincipalId } : {}) },
  };
}

/** Usada pela confirmação, pelo replay e pela agenda. O último só precisa do ato e de evidência reconsultada. */
export async function projectConfirmedStripe05bFee(scope: Stripe05bScope & {
  notice?: TrustedImpoundPayment;
  project?: (confirmed: ConfirmedStripePatioSettlement) => Promise<void>;
  now?: Date;
  ledgerId?: string;
}, settlementId: string) {
  const basis = await readStripe05bBasis(scope, settlementId, true);
  if (!basis || (scope.ledgerId && basis.ledger.id !== scope.ledgerId)) return;
  const { notice } = scope;
  const stripe = notice?.stripeCharge;
  if (notice && (notice.tenantId !== basis.tenantId || notice.intentId !== basis.intentId ||
      notice.provider !== "stripe" || !stripe || stripe.chargeId !== basis.providerChargeId ||
      stripe.intentId !== basis.providerIntentId ||
      (stripe.ledgerReference && stripe.ledgerReference !== basis.ledger.externalReference))) return;

  const capturedCents = stripe?.capturedOnEventCents ?? notice?.paidCents;
  const facts: ConfirmedStripePatioSettlement["facts"] = basis.facts.map(fact => {
    if (!stripe?.feeMovementId || !notice || notice.providerFeeCents === undefined || capturedCents === undefined ||
        notice.providerPaidAt?.getTime() !== fact.occurredAt.getTime()) return fact;
    const previous = stripe.previousCapturedCents;
    const key = previous === undefined ? stripe.chargeId : `${stripe.chargeId}:captured:${capturedCents}`;
    if (fact.factKey !== key || fact.grossCents !== capturedCents - (previous ?? 0)) return fact;
    return { ...fact, fee: { movementId: stripe.feeMovementId, cents: notice.providerFeeCents } };
  });
  if (stripe?.adjustmentPending && !facts.some(fact => fact.fee)) return;
  const confirmed: ConfirmedStripePatioSettlement = {
    tenantId: basis.tenantId, yardId: basis.yardId, intentId: basis.intentId, ledgerId: basis.ledger.id,
    settlementId: basis.settlementId, providerIntentId: basis.providerIntentId, providerChargeId: basis.providerChargeId,
    expectedProviderFeeCents: basis.ledger.providerFeeCents, platformMarginCents: basis.ledger.platformMarginCents, facts,
    ...(basis.publicPrincipalId ? { publicPrincipalId: basis.publicPrincipalId } : {}),
  };
  if (scope.project) return scope.project(confirmed);
  if (!frozenParts(basis.ledger)) throw new Error("Invalid frozen Stripe ledger.");
  if (!scope.unit.onlinePayments.projectStripeFee) throw new Error("Fee projection requires a settlement unit.");
  await scope.unit.onlinePayments.projectStripeFee(feeProjection(confirmed), scope.now ?? new Date());
}
