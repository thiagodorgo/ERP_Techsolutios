import { payoutProofHash } from "./payout-outbox.types.js";
import type { PayoutCounterEntryBinding } from "./payout-refund-counters.js";
import type {
  RecoveryPart, SplitPaymentProviderPort, SplitRole,
} from "../subscription-billing/providers/payment/split-payment-provider.port.js";
import { backoffMsForAttempt, OUTBOX_MAX_ATTEMPTS } from "../subscription-billing/outbox/outbox.types.js";

type PayoutDispatchProvider = Pick<SplitPaymentProviderPort,
  "getSplitStatus" | "transferBetweenRecipients" | "refundSplit" | "getRefundStatus">;

export type PayoutDispatchLease = {
  tenantId: string;
  id: string;
  aggregateId: string;
  eventType: "hold_release" | "refund";
  target: string;
  token: string;
  attempt: number;
  operationFingerprint: string | null;
};

export type PayoutDebit = {
  recipientRef: string;
  role: SplitRole;
  amountCents: number;
  heldCents: number;
  partIds: readonly string[];
  sourceRefs: readonly string[];
};

export type PayoutDispatchCommand =
  | {
      kind: "release"; chargeRef: string; releaseId: string; holdId: string; chargeId: string;
      holdSplitRef: string; fromRecipientRef: string; toRecipientRef: string;
      heldCents: number; yardCents: number;
    }
  | {
      kind: "refund"; chargeRef: string; refundId: string; debits: readonly PayoutDebit[];
      counterEntries?: { occurredAt: Date; bindings: readonly PayoutCounterEntryBinding[] };
    };

type ConfirmedPart = { role: SplitRole; amountCents: number; referenceHash: string; partKeys: readonly string[] };
export type PayoutDispatchResult =
  | { status: "SENT"; evidence: readonly ConfirmedPart[] }
  | { status: "FAILED"; reason: string }
  | { status: "PENDING"; reason: string; retryAt: Date; operationFingerprint?: string };

export interface PayoutDispatchStore {
  claim(tenantId: string, targets: readonly string[], now: Date): Promise<PayoutDispatchLease | undefined>;
  readCommand(lease: PayoutDispatchLease): Promise<PayoutDispatchCommand | undefined>;
  checkRefundCounters(lease: PayoutDispatchLease, command: Extract<PayoutDispatchCommand, { kind: "refund" }>): Promise<void>;
  finish(lease: PayoutDispatchLease, command: PayoutDispatchCommand | undefined, result: PayoutDispatchResult, now: Date): Promise<boolean>;
}

export type PayoutDispatchDeps = {
  store: PayoutDispatchStore;
  enabled?: boolean;
  targets?: readonly string[];
  resolvePort: (tenantId: string, target: string) => PayoutDispatchProvider | undefined;
  clock?: () => Date;
};

type Observation =
  | { status: "SENT"; evidence: readonly ConfirmedPart[] }
  | { status: "FAILED" | "PENDING"; reason: string; operationFingerprint?: string };

const validRef = (ref: string | undefined): ref is string => !!ref?.trim();

export class PayoutOutboxDispatcher {
  constructor(private readonly deps: PayoutDispatchDeps) {}

  async dispatchOne(tenantId: string): Promise<"DISABLED" | "EMPTY" | "LEASE_LOST" | PayoutDispatchResult["status"]> {
    if (this.deps.enabled !== true || !this.deps.targets?.length) return "DISABLED";
    const ports = new Map(this.deps.targets.flatMap((target) => {
      const port = this.deps.resolvePort(tenantId, target);
      return port ? [[target, port] as const] : [];
    }));
    if (!ports.size) return "DISABLED";

    const clock = this.deps.clock ?? (() => new Date());
    const lease = await this.deps.store.claim(tenantId, [...ports.keys()], clock());
    if (!lease) return "EMPTY";
    const port = ports.get(lease.target);
    if (lease.tenantId !== tenantId || !port) return "LEASE_LOST";

    const command = await this.deps.store.readCommand(lease);
    let observation: Observation;
    let retryAfterMs: number | undefined;
    try {
      observation = !command ? { status: "FAILED", reason: "dispatch_evidence_unavailable" }
        : command.kind === "release"
          ? await this.release(lease, port, command)
          : await this.refund(lease, port, command);
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "provider_rate_limited") {
        const delay = "retryAfterMs" in error ? error.retryAfterMs : undefined;
        retryAfterMs = typeof delay === "number" && Number.isFinite(delay) && delay > 0 ? delay : 60_000;
      }
      observation = { status: "PENDING", reason: retryAfterMs === undefined ? "provider_response_unavailable" : "provider_rate_limited" };
    }
    const now = clock();
    const result: PayoutDispatchResult = observation.status === "SENT" ? observation :
      observation.status === "FAILED" || (retryAfterMs === undefined && lease.attempt >= OUTBOX_MAX_ATTEMPTS)
        ? { status: "FAILED", reason: observation.reason }
        : { status: "PENDING", reason: observation.reason, operationFingerprint: observation.operationFingerprint,
            retryAt: new Date(now.getTime() + (retryAfterMs ?? backoffMsForAttempt(lease.attempt))) };
    return await this.deps.store.finish(lease, command, result, now) ? result.status : "LEASE_LOST";
  }

  private async release(
    lease: PayoutDispatchLease, port: PayoutDispatchProvider, command: Extract<PayoutDispatchCommand, { kind: "release" }>,
  ): Promise<Observation> {
    const idempotencyKey = `payout-release:${command.releaseId}:yard`;
    const { chargeId, parts } = await port.getSplitStatus(command.chargeRef);
    if (chargeId !== command.chargeRef) return { status: "FAILED", reason: "provider_charge_mismatch" };

    // A reconsulta correlaciona o crédito pela chave ou pela impressão da referência recebida.
    const credited = parts.filter((part) => part.allocationRef === idempotencyKey ||
      (lease.operationFingerprint !== null && validRef(part.providerRef) && payoutProofHash(part.providerRef) === lease.operationFingerprint));
    if (credited.length > 0) {
      const [part] = credited;
      if (credited.length !== 1 || part!.role !== "YARD" || part!.recipientRef !== command.toRecipientRef ||
          part!.amountCents !== command.yardCents) return { status: "FAILED", reason: "recipient_credit_mismatch" };
      if (part!.status === "CREDITED" && part!.creditedCents === command.yardCents && validRef(part!.providerRef)) {
        return { status: "SENT", evidence: [{ role: "YARD", amountCents: command.yardCents, referenceHash: payoutProofHash(part!.providerRef), partKeys: [idempotencyKey] }] };
      }
      return part!.status === "PENDING"
        ? { status: "PENDING", reason: "recipient_credit_pending", operationFingerprint: validRef(part!.providerRef) ? payoutProofHash(part!.providerRef) : undefined }
        : { status: "FAILED", reason: "recipient_credit_unconfirmed" };
    }

    if (lease.operationFingerprint) {
      return { status: "PENDING", reason: "recipient_credit_pending", operationFingerprint: lease.operationFingerprint };
    }

    const funding = parts.filter((part) => part.providerRef === command.holdSplitRef && part.status === "CREDITED" &&
      part.role === "MANAGER" && part.recipientRef === command.fromRecipientRef && (part.creditedCents ?? 0) >= command.heldCents);
    if (funding.length !== 1) return { status: "FAILED", reason: "hold_funding_unconfirmed" };
    if (command.yardCents === 0) {
      return { status: "SENT", evidence: [{ role: "MANAGER", amountCents: command.heldCents, referenceHash: payoutProofHash(command.holdSplitRef), partKeys: [idempotencyKey] }] };
    }

    const transfer = await port.transferBetweenRecipients({
      tenantId: lease.tenantId, fromRecipientRef: command.fromRecipientRef, toRecipientRef: command.toRecipientRef,
      amountCents: command.yardCents, idempotencyKey,
    });
    if (!validRef(transfer.transferRef) || transfer.status === "FAILED" ||
        (transfer.status === "CONFIRMED" && transfer.confirmedCents !== command.yardCents)) {
      return { status: "FAILED", reason: "recipient_credit_unconfirmed" };
    }
    // A transfer result alone does not identify the destination. The next observation must.
    return { status: "PENDING", reason: "recipient_credit_pending", operationFingerprint: payoutProofHash(transfer.transferRef) };
  }

  private async refund(
    lease: PayoutDispatchLease, port: PayoutDispatchProvider, command: Extract<PayoutDispatchCommand, { kind: "refund" }>,
  ): Promise<Observation> {
    const idempotencyKey = `payout-refund:${command.refundId}`;
    const recorded = await port.getRefundStatus(command.chargeRef, idempotencyKey);
    if (recorded.length) return verifiedRecovery(command.debits, recorded);

    const refundCents = command.debits.reduce((sum, part) => sum + part.amountCents, 0);
    if (!Number.isSafeInteger(refundCents) || refundCents <= 0) return { status: "FAILED", reason: "invalid_refund_amount" };
    const funding = await port.getSplitStatus(command.chargeRef);
    if (funding.chargeId !== command.chargeRef || command.debits.some((debit) =>
      !debit.sourceRefs.length || debit.sourceRefs.some((ref) =>
        !funding.parts.some((part) => part.role === debit.role && part.recipientRef === debit.recipientRef &&
          part.providerRef === ref && part.status === "CREDITED")))) {
      return { status: "FAILED", reason: "recipient_debit_unconfirmed" };
    }
    try {
      await this.deps.store.checkRefundCounters(lease, command);
    } catch {
      return { status: "PENDING", reason: "refund_counter_not_ready" };
    }
    const result = await port.refundSplit({ tenantId: lease.tenantId, chargeId: command.chargeRef, refundCents, idempotencyKey });
    return verifiedRecovery(command.debits, result);
  }
}

function verifiedRecovery(expected: readonly PayoutDebit[], parts: readonly RecoveryPart[]): Observation {
  if (!expected.length || parts.length !== expected.length) return { status: "FAILED", reason: "recipient_recovery_missing" };
  const evidence: ConfirmedPart[] = [];
  const references = new Set<string>();
  let pending = false;
  for (const debit of expected) {
    const matching = parts.filter((part) => part.role === debit.role && part.recipientRef === debit.recipientRef &&
      part.amountCents === debit.amountCents && part.holdReductionCents === debit.heldCents);
    const [part] = matching;
    if (matching.length !== 1 || !part || part.status === "FAILED") {
      return { status: "FAILED", reason: "recipient_recovery_mismatch" };
    }
    if (part.status === "PENDING") {
      pending = true;
      continue;
    }
    if (!validRef(part.recoveryRef) || references.has(part.recoveryRef) || part.recoveredCents !== debit.amountCents) {
      return { status: "FAILED", reason: "recipient_recovery_unconfirmed" };
    }
    references.add(part.recoveryRef);
    evidence.push({ role: part.role, amountCents: debit.amountCents, referenceHash: payoutProofHash(part.recoveryRef), partKeys: debit.partIds.map((id) => `payout-refund-part:${id}`) });
  }
  return pending ? { status: "PENDING", reason: "recipient_recovery_pending" } : { status: "SENT", evidence };
}
