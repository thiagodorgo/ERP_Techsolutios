import { PAYOUT_DISPATCH_NEEDS_REVIEW, PAYOUT_REFUND_RECOVERY_SEEN, PAYOUT_SEND_NOT_STARTED, PAYOUT_SEND_OUTCOME_UNKNOWN, payoutProofHash } from "./payout-outbox.types.js";
import type { PayoutCounterEntryBinding } from "./payout-refund-counters.js";
import type {
  RecoveryPart, SplitPaymentProviderPort, SplitRole,
} from "../subscription-billing/providers/payment/split-payment-provider.port.js";
import { backoffMsForAttempt, OUTBOX_MAX_ATTEMPTS } from "../subscription-billing/outbox/outbox.types.js";

type PayoutDispatchProvider = Pick<SplitPaymentProviderPort,
  "getSplitStatus" | "transferBetweenRecipients" | "refundSplit" | "getRefundStatus"> & {
  /**
   * Optional reconciliation for an abandoned observation. True requires final evidence for the
   * same key that no debit ever occurred and that all earlier observations are resolved and
   * cannot return evidence of recovery. Ordinary FAILED parts and timeouts do not prove this.
   */
  confirmRefundNoDebit?(chargeId: string, idempotencyKey: string): Promise<boolean>;
};

export type PayoutDispatchLease = {
  tenantId: string;
  id: string;
  aggregateId: string;
  eventType: "hold_release" | "refund";
  target: string;
  token: string;
  attempt: number;
  sendWindowOpen: boolean;
  /** A concessão anterior expirou sem persistir a resposta da consulta. */
  reclaimed?: boolean;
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
      confirmedRecovery?: readonly ConfirmedPart[];
    };

type ConfirmedPart = { role: SplitRole; amountCents: number; referenceHash: string; partKeys: readonly string[] };
export type PayoutDispatchResult =
  | { status: "SENT"; evidence: readonly ConfirmedPart[] }
  | { status: "FAILED"; reason: string; finalNoDebit?: true }
  | { status: "PENDING"; reason: string; retryAt: Date; operationFingerprint?: string };

export type ObservedRefundRecovery = {
  role: SplitRole;
  recoveredCents: number | null;
  referenceHash: string | null;
};

export type ConfirmedRefundRecovery = {
  chargeHash: string;
  confirmedParts: readonly ConfirmedPart[];
};

export interface PayoutDispatchStore {
  claim(tenantId: string, targets: readonly string[], now: Date): Promise<PayoutDispatchLease | undefined>;
  readCommand(lease: PayoutDispatchLease): Promise<PayoutDispatchCommand | undefined>;
  beginSend(lease: PayoutDispatchLease, now: Date): Promise<boolean>;
  checkRefundCounters(lease: PayoutDispatchLease, command: Extract<PayoutDispatchCommand, { kind: "refund" }>): Promise<void>;
  beginRefundObservation(lease: PayoutDispatchLease, now: Date): Promise<boolean>;
  /** Persiste evidência e resolve a observação juntas, inclusive após perder a concessão. */
  endRefundObservation(
    lease: PayoutDispatchLease, evidence: readonly ObservedRefundRecovery[], confirmation?: ConfirmedRefundRecovery,
  ): Promise<void>;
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
  | { status: "FAILED"; reason: string }
  | { status: "PENDING"; reason: string; operationFingerprint?: string }
  | { status: "LEASE_LOST" };

const validRef = (ref: string | undefined): ref is string => !!ref?.trim();

export function payoutSendMayHaveStarted(fingerprint: string | null): boolean {
  return fingerprint !== null && fingerprint !== PAYOUT_SEND_NOT_STARTED;
}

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
    const beginSend = () => this.deps.store.beginSend(lease, clock());
    let observation: Observation;
    let retryAfterMs: number | undefined;
    try {
      observation = !command ? { status: "PENDING", reason: "dispatch_evidence_unavailable" }
        : command.kind === "release"
          ? await this.release(lease, port, command, beginSend)
          : await this.refund(lease, port, command, beginSend, clock);
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "provider_rate_limited") {
        const delay = "retryAfterMs" in error ? error.retryAfterMs : undefined;
        retryAfterMs = typeof delay === "number" && Number.isFinite(delay) && delay > 0 ? delay : 60_000;
      }
      observation = { status: "PENDING", reason: retryAfterMs === undefined ? "provider_response_unavailable" : "provider_rate_limited" };
    }
    if (observation.status === "LEASE_LOST") return observation.status;
    const now = clock();
    const result: PayoutDispatchResult = observation.status !== "PENDING" ? observation : {
      status: "PENDING",
      reason: lease.attempt >= OUTBOX_MAX_ATTEMPTS ? PAYOUT_DISPATCH_NEEDS_REVIEW : observation.reason,
      operationFingerprint: observation.operationFingerprint ??
        (lease.operationFingerprint === "refund_refused_once" ? PAYOUT_SEND_OUTCOME_UNKNOWN : undefined),
      retryAt: new Date(now.getTime() + (retryAfterMs ?? backoffMsForAttempt(lease.attempt))),
    };
    try {
      if (await this.deps.store.finish(lease, command, result, now)) return result.status;
      if (result.status !== "FAILED" || command?.kind !== "refund") return "LEASE_LOST";
      const finalNoDebit = await port.confirmRefundNoDebit?.(
        command.chargeRef, `payout-refund:${command.refundId}`,
      ).catch(() => false);
      if (finalNoDebit === true &&
          await this.deps.store.finish(lease, command, { ...result, finalNoDebit: true }, clock())) {
        return "FAILED";
      }
      const blockedAt = clock();
      const retry: PayoutDispatchResult = {
        status: "PENDING",
        reason: lease.attempt >= OUTBOX_MAX_ATTEMPTS ? PAYOUT_DISPATCH_NEEDS_REVIEW : "refund_observation_unresolved",
        retryAt: new Date(blockedAt.getTime() + backoffMsForAttempt(lease.attempt)),
      };
      return await this.deps.store.finish(lease, command, retry, blockedAt) ? "PENDING" : "LEASE_LOST";
    } catch (error) {
      if (result.status !== "SENT") throw error;
      // O provedor confirmou a operação. Se o COMMIT local falhou, apenas reagendamos a observação.
      // Se o COMMIT aconteceu apesar do erro de resposta, a concessão já não permite alterar a saída.
      const failedAt = clock();
      const retry: PayoutDispatchResult = {
        status: "PENDING",
        reason: lease.attempt >= OUTBOX_MAX_ATTEMPTS ? PAYOUT_DISPATCH_NEEDS_REVIEW : "dispatch_completion_unavailable",
        operationFingerprint: command?.kind === "refund" ? PAYOUT_REFUND_RECOVERY_SEEN : payoutSendMayHaveStarted(lease.operationFingerprint) ? undefined : PAYOUT_SEND_OUTCOME_UNKNOWN,
        retryAt: new Date(failedAt.getTime() + backoffMsForAttempt(lease.attempt)),
      };
      return await this.deps.store.finish(lease, command, retry, failedAt) ? "PENDING" : "LEASE_LOST";
    }
  }

  private async release(
    lease: PayoutDispatchLease, port: PayoutDispatchProvider, command: Extract<PayoutDispatchCommand, { kind: "release" }>,
    beginSend: () => Promise<boolean>,
  ): Promise<Observation> {
    const idempotencyKey = `payout-release:${command.releaseId}:yard`;
    const { chargeId, parts } = await port.getSplitStatus(command.chargeRef);
    if (chargeId !== command.chargeRef) return { status: "PENDING", reason: "provider_charge_mismatch" };

    // A reconsulta correlaciona o crédito pela chave ou pela impressão da referência recebida.
    const credited = parts.filter((part) => part.allocationRef === idempotencyKey ||
      (lease.operationFingerprint !== null && validRef(part.providerRef) && payoutProofHash(part.providerRef) === lease.operationFingerprint));
    if (credited.length > 0) {
      const [part] = credited;
      if (!part || credited.length !== 1 || part.role !== "YARD" || part.recipientRef !== command.toRecipientRef ||
          part.amountCents !== command.yardCents) {
        return {
          status: "PENDING", reason: "recipient_credit_mismatch",
          operationFingerprint: payoutSendMayHaveStarted(lease.operationFingerprint) ? undefined : PAYOUT_SEND_OUTCOME_UNKNOWN,
        };
      }
      if (part.status === "CREDITED" && part.creditedCents === command.yardCents && validRef(part.providerRef)) {
        return { status: "SENT", evidence: [{ role: "YARD", amountCents: command.yardCents, referenceHash: payoutProofHash(part.providerRef), partKeys: [idempotencyKey] }] };
      }
      if (part.status === "FAILED" && (part.creditedCents ?? 0) === 0) {
        return { status: "FAILED", reason: "recipient_credit_refused" };
      }
      return {
        status: "PENDING", reason: "recipient_credit_unconfirmed",
        operationFingerprint: validRef(part.providerRef) ? payoutProofHash(part.providerRef) : PAYOUT_SEND_OUTCOME_UNKNOWN,
      };
    }

    if (command.yardCents > 0 && payoutSendMayHaveStarted(lease.operationFingerprint)) {
      return { status: "PENDING", reason: "recipient_credit_pending" };
    }

    const funding = parts.filter((part) => part.providerRef === command.holdSplitRef && part.status === "CREDITED" &&
      part.role === "MANAGER" && part.recipientRef === command.fromRecipientRef && (part.creditedCents ?? 0) >= command.heldCents);
    if (funding.length !== 1) return { status: "PENDING", reason: "hold_funding_unconfirmed" };
    if (command.yardCents === 0) {
      return { status: "SENT", evidence: [{ role: "MANAGER", amountCents: command.heldCents, referenceHash: payoutProofHash(command.holdSplitRef), partKeys: [idempotencyKey] }] };
    }

    if (!lease.sendWindowOpen) return { status: "PENDING", reason: "send_window_exhausted" };
    if (!await beginSend()) return { status: "LEASE_LOST" };
    const transfer = await port.transferBetweenRecipients({
      tenantId: lease.tenantId, fromRecipientRef: command.fromRecipientRef, toRecipientRef: command.toRecipientRef,
      amountCents: command.yardCents, idempotencyKey,
    });
    if (transfer.status === "FAILED" && (transfer.confirmedCents ?? 0) === 0) {
      return { status: "FAILED", reason: "recipient_credit_refused" };
    }
    // A transfer result alone does not identify the destination. The next observation must.
    return {
      status: "PENDING", reason: "recipient_credit_pending",
      operationFingerprint: validRef(transfer.transferRef) ? payoutProofHash(transfer.transferRef) : undefined,
    };
  }

  private async refund(
    lease: PayoutDispatchLease, port: PayoutDispatchProvider, command: Extract<PayoutDispatchCommand, { kind: "refund" }>,
    beginSend: () => Promise<boolean>, clock: () => Date,
  ): Promise<Observation> {
    if (command.confirmedRecovery?.length) return { status: "SENT", evidence: command.confirmedRecovery };
    if (!await this.deps.store.beginRefundObservation(lease, clock())) return { status: "LEASE_LOST" };
    let evidence: ObservedRefundRecovery[] = [];
    let confirmation: ConfirmedRefundRecovery | undefined;
    try {
      const observation = await this.observeRefund(lease, port, command, beginSend, (parts) => {
        evidence = parts.filter(showsRecovery).map((part) => ({
          role: part.role,
          recoveredCents: part.recoveredCents !== undefined && Number.isSafeInteger(part.recoveredCents)
            ? part.recoveredCents : null,
          referenceHash: validRef(part.recoveryRef) ? payoutProofHash(part.recoveryRef) : null,
        }));
        return evidence.length > 0;
      });
      if (observation.status === "SENT") {
        confirmation = { chargeHash: payoutProofHash(command.chargeRef), confirmedParts: observation.evidence };
      }
      return observation;
    } finally {
      // Se o COMMIT falhar, a observação continua registrada e impede recompor a retenção.
      await this.deps.store.endRefundObservation(lease, evidence, confirmation);
    }
  }

  private async observeRefund(
    lease: PayoutDispatchLease, port: PayoutDispatchProvider, command: Extract<PayoutDispatchCommand, { kind: "refund" }>,
    beginSend: () => Promise<boolean>, rememberRecovery: (parts: readonly RecoveryPart[]) => boolean,
  ): Promise<Observation> {
    const idempotencyKey = `payout-refund:${command.refundId}`;
    const recorded = await port.getRefundStatus(command.chargeRef, idempotencyKey);
    if (recorded.length) {
      const recoverySeen = rememberRecovery(recorded);
      const observation = verifiedRecovery(command.debits, recorded);
      // Dinheiro já devolvido por uma parte não some se o provedor responder "recusado" depois.
      // Sem esta memória, duas recusas posteriores recomporiam uma retenção já debitada.
      if (observation.status === "PENDING" &&
          (lease.operationFingerprint === PAYOUT_REFUND_RECOVERY_SEEN || recoverySeen)) {
        return { ...observation, operationFingerprint: PAYOUT_REFUND_RECOVERY_SEEN };
      }
      if (observation.status === "PENDING" && observation.reason === "recipient_recovery_refused") {
        // FAILED não tem garantia de finalidade. Só duas consultas em concessões distintas contam.
        // Uma consulta abandonada pode ter visto uma recuperação antes de perder a concessão.
        // A primeira leitura após essa interrupção abre uma nova sequência.
        return !lease.reclaimed && lease.operationFingerprint === "refund_refused_once"
          ? { status: "FAILED", reason: observation.reason }
          : { ...observation, operationFingerprint: "refund_refused_once" };
      }
      return observation.status === "PENDING"
        ? { ...observation, operationFingerprint: PAYOUT_SEND_OUTCOME_UNKNOWN }
        : observation;
    }
    // Uma lista vazia pode ser atraso do provedor. Depois de iniciar, somente reconsultamos.
    if (payoutSendMayHaveStarted(lease.operationFingerprint) || !lease.sendWindowOpen) {
      return { status: "PENDING", reason: "recipient_recovery_pending" };
    }

    const refundCents = command.debits.reduce((sum, part) => sum + part.amountCents, 0);
    if (!Number.isSafeInteger(refundCents) || refundCents <= 0) return { status: "PENDING", reason: "invalid_refund_amount" };
    const funding = await port.getSplitStatus(command.chargeRef);
    if (funding.chargeId !== command.chargeRef || command.debits.some((debit) =>
      !debit.sourceRefs.length || debit.sourceRefs.some((ref) =>
        !funding.parts.some((part) => part.role === debit.role && part.recipientRef === debit.recipientRef &&
          part.providerRef === ref && part.status === "CREDITED")))) {
      return { status: "PENDING", reason: "recipient_debit_unconfirmed" };
    }
    try {
      await this.deps.store.checkRefundCounters(lease, command);
    } catch {
      return { status: "PENDING", reason: "refund_counter_not_ready" };
    }
    if (!await beginSend()) return { status: "LEASE_LOST" };
    const result = await port.refundSplit({ tenantId: lease.tenantId, chargeId: command.chargeRef, refundCents, idempotencyKey });
    const recoverySeen = rememberRecovery(result);
    const observation = verifiedRecovery(command.debits, result);
    return observation.status === "PENDING" && recoverySeen
      ? { ...observation, operationFingerprint: PAYOUT_REFUND_RECOVERY_SEEN }
      : observation;
  }
}

function showsRecovery(part: RecoveryPart): boolean {
  return part.status === "RECOVERED" || (part.recoveredCents ?? 0) > 0 || Boolean(part.recoveryRef);
}

function verifiedRecovery(expected: readonly PayoutDebit[], parts: readonly RecoveryPart[]): Observation {
  if (!expected.length || parts.length !== expected.length) return { status: "PENDING", reason: "recipient_recovery_missing" };
  const evidence: ConfirmedPart[] = [];
  const references = new Set<string>();
  if (new Set(expected.map(({ role, recipientRef }) => JSON.stringify([role, recipientRef]))).size !== expected.length) {
    return { status: "PENDING", reason: "recipient_recovery_mismatch" };
  }
  let refused = 0;
  for (const debit of expected) {
    const matching = parts.filter((part) => part.role === debit.role && part.recipientRef === debit.recipientRef &&
      part.amountCents === debit.amountCents && part.holdReductionCents === debit.heldCents);
    const [part] = matching;
    if (matching.length !== 1 || !part) {
      return { status: "PENDING", reason: "recipient_recovery_mismatch" };
    }
    if (part.status === "FAILED" && (part.recoveredCents === undefined || part.recoveredCents === 0) && !part.recoveryRef) {
      refused++;
      continue;
    }
    if (part.status === "PENDING") continue;
    if (part.status !== "RECOVERED" || !validRef(part.recoveryRef) ||
        references.has(part.recoveryRef) || part.recoveredCents !== debit.amountCents) {
      return { status: "PENDING", reason: "recipient_recovery_unconfirmed" };
    }
    references.add(part.recoveryRef);
    evidence.push({ role: part.role, amountCents: debit.amountCents, referenceHash: payoutProofHash(part.recoveryRef), partKeys: debit.partIds.map((id) => `payout-refund-part:${id}`) });
  }
  // A resposta do envio não conta como consulta independente.
  if (refused === expected.length) {
    return { status: "PENDING", reason: "recipient_recovery_refused", operationFingerprint: PAYOUT_SEND_OUTCOME_UNKNOWN };
  }
  if (evidence.length === expected.length) return { status: "SENT", evidence };
  return { status: "PENDING", reason: "recipient_recovery_pending" };
}
