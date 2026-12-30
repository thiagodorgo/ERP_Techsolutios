import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../database/rls.js";
import { OUTBOX_MAX_ATTEMPTS, OUTBOX_ORPHAN_MS } from "../subscription-billing/outbox/outbox.types.js";
import type { ReadLegacyPayoutPosition } from "./payout-legacy-confirmation.port.js";
import { lockCanonicalObligation } from "./payout-obligation-lock.js";
import { newPayoutDisposition } from "./payout-settlement.service.js";
import { PayoutOutboxDispatcher, payoutSendMayHaveStarted } from "./payout-outbox.dispatcher.js";
import { PAYOUT_DISPATCH_NEEDS_REVIEW, PAYOUT_REFUND_RECOVERY_SEEN, PAYOUT_SEND_NOT_STARTED, PAYOUT_SEND_OUTCOME_UNKNOWN, payoutProofHash } from "./payout-outbox.types.js";
import type {
  ConfirmedRefundRecovery, ObservedRefundRecovery, PayoutDebit, PayoutDispatchDeps, PayoutDispatchCommand,
  PayoutDispatchLease, PayoutDispatchResult, PayoutDispatchStore,
} from "./payout-outbox.dispatcher.js";

import { checkPayoutRefundCounters, recordPayoutRefundCounters, type ResolvePayoutCounterEntries } from "./payout-refund-counters.js";

const leaseLostAfterCounters = Symbol("payout_dispatch_lease_lost_after_counters");

export class PrismaPayoutDispatchStore implements PayoutDispatchStore {
  constructor(
    private readonly client: PrismaClient,
    private readonly resolveRefundCounters?: ResolvePayoutCounterEntries,
    private readonly readLegacyPosition?: ReadLegacyPayoutPosition,
  ) {}

  claim(tenantId: string, targets: readonly string[], now: Date): Promise<PayoutDispatchLease | undefined> {
    const token = randomUUID();
    const expires = new Date(now.getTime() + OUTBOX_ORPHAN_MS);
    // Tentativa anterior sem marcador pode ser uma execução antiga ou uma queda antes do fecho.
    return withTenantRls(this.client, tenantId, async (tx) => {
      const [row] = await tx.$queryRaw<Array<Omit<PayoutDispatchLease, "tenantId" | "token">>>`
        WITH candidate AS (
          SELECT id, attempts, claim_token IS NOT NULL AS reclaimed FROM payout_outbox_events
          WHERE tenant_id = ${tenantId}::uuid AND status = 'PENDING'
            AND (event_type = 'hold_release' OR (${this.resolveRefundCounters !== undefined} AND event_type = 'refund'))
            AND target = ANY(${[...targets]}::text[])
            AND (next_attempt_at IS NULL OR next_attempt_at <= ${now})
            AND (lease_until IS NULL OR lease_until <= ${now})
          ORDER BY occurred_at, id
          LIMIT 1 FOR UPDATE SKIP LOCKED
        )
        UPDATE payout_outbox_events e SET
          claim_token = ${token}::uuid, lease_until = ${expires},
          attempts = LEAST(e.attempts + 1, ${OUTBOX_MAX_ATTEMPTS}::integer),
          refund_observation_tokens = CASE WHEN e.event_type = 'refund'
            THEN COALESCE(e.refund_observation_tokens, array_remove(ARRAY[e.claim_token], NULL))
            ELSE e.refund_observation_tokens END,
          operation_fingerprint = CASE
            WHEN e.event_type = 'refund' AND e.operation_fingerprint = ${PAYOUT_SEND_NOT_STARTED}
              AND cardinality(COALESCE(e.refund_observation_tokens, array_remove(ARRAY[e.claim_token], NULL))) > 0
              THEN ${PAYOUT_SEND_OUTCOME_UNKNOWN}
            ELSE COALESCE(e.operation_fingerprint,
              CASE WHEN e.attempts > 0 THEN ${PAYOUT_SEND_OUTCOME_UNKNOWN}::text ELSE ${PAYOUT_SEND_NOT_STARTED}::text END)
          END,
          last_error = CASE WHEN e.attempts >= ${OUTBOX_MAX_ATTEMPTS}::integer
            THEN ${PAYOUT_DISPATCH_NEEDS_REVIEW}::text ELSE e.last_error END
        FROM candidate
        WHERE e.tenant_id = ${tenantId}::uuid AND e.id = candidate.id
        RETURNING e.id, candidate.reclaimed, e.aggregate_id AS "aggregateId", e.event_type AS "eventType", e.target,
          e.attempts AS attempt, e.operation_fingerprint AS "operationFingerprint",
          candidate.attempts < ${OUTBOX_MAX_ATTEMPTS}::integer AS "sendWindowOpen"
      `;
      return row && { ...row, tenantId, token };
    });
  }

  readCommand(lease: PayoutDispatchLease): Promise<PayoutDispatchCommand | undefined> {
    return lease.eventType === "hold_release" ? this.readRelease(lease) : this.readRefund(lease);
  }

  beginSend(lease: PayoutDispatchLease, now: Date): Promise<boolean> {
    return withTenantRls(this.client, lease.tenantId, async (tx) => {
      const updated = await tx.$executeRaw`
        UPDATE payout_outbox_events
        SET operation_fingerprint = ${PAYOUT_SEND_OUTCOME_UNKNOWN}, last_error = NULL
        WHERE tenant_id = ${lease.tenantId}::uuid AND id = ${lease.id}::uuid AND status = 'PENDING'
          AND claim_token = ${lease.token}::uuid AND lease_until > ${now}
          AND (operation_fingerprint IS NULL OR operation_fingerprint = ${PAYOUT_SEND_NOT_STARTED})
          AND (event_type <> 'refund' OR refund_observation_tokens = ARRAY[${lease.token}::uuid])
      `;
      return updated === 1;
    });
  }

  private readRelease({ tenantId, id, aggregateId, target, operationFingerprint }: PayoutDispatchLease) {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<Array<Omit<Extract<PayoutDispatchCommand, { kind: "release" }>, "kind" | "heldCents" | "yardCents"> & {
        heldCents: bigint; yardCents: bigint; obligation_key: string; yard_id: string;
      }>>`
        SELECT p.external_charge_id AS "chargeRef", r.id AS "releaseId", h.id AS "holdId", h.charge_id AS "chargeId",
          o.obligation_key, o.yard_id,
          h.provider_split_ref AS "holdSplitRef", a.payment_account_ref AS "fromRecipientRef",
          r.rule_snapshot #>> '{account,paymentAccountRef}' AS "toRecipientRef",
          (r.released_amount * 100)::bigint AS "heldCents", (r.yard_amount * 100)::bigint AS "yardCents"
        FROM payout_hold_releases r
        JOIN payout_holds h ON h.tenant_id = r.tenant_id AND h.id = r.hold_id
        JOIN payout_charges c ON c.tenant_id = h.tenant_id AND c.id = h.charge_id
        JOIN impound_payment_intents i ON i.tenant_id = h.tenant_id AND i.id = h.intent_id AND i.status = 'settled'
        JOIN payout_allocations a ON a.tenant_id = h.tenant_id AND a.charge_id = h.charge_id AND a.kind = 'RESIDUAL'
        JOIN impound_payment_receipts p ON p.tenant_id = h.tenant_id AND p.intent_id = h.intent_id
        JOIN payout_obligation_receipts o ON o.tenant_id = p.tenant_id AND o.process_id = h.process_id
          AND o.yard_id = c.yard_id AND o.channel = 'NEW' AND o.payment_ref = p.external_charge_id AND o.kind = 'PRIMARY' AND o.payout IN ('HELD', 'RELEASABLE')
        WHERE r.tenant_id = ${tenantId}::uuid AND r.outbox_event_id = ${id}::uuid AND h.id = ${aggregateId}::uuid
          AND r.cancelled_at IS NULL AND h.status = 'DUE' AND h.remaining_amount = r.released_amount
          AND h.provider_split_ref IS NOT NULL AND r.yard_amount IS NOT NULL
          AND a.payment_account_ref IS NOT NULL AND p.provider = ${target} AND NOT p.is_duplicate
          AND p.refunded_observed_cents = 0 AND p.dispute_id IS NULL
      `;
      const [row] = rows;
      if (rows.length !== 1 || !row || !row.chargeRef?.trim() || !row.holdSplitRef?.trim() ||
          !row.fromRecipientRef?.trim() || !row.toRecipientRef?.trim() || row.fromRecipientRef === row.toRecipientRef ||
          row.heldCents <= 0n || row.yardCents < 0n || row.yardCents > row.heldCents) return;
      const { obligation_key: obligationKey, yard_id: yardId, ...binding } = row;
      if (row.yardCents === 0n || !payoutSendMayHaveStarted(operationFingerprint)) {
        if (!this.readLegacyPosition) return;
        await lockCanonicalObligation(tx, tenantId, obligationKey);
        const position = await this.readLegacyPosition(tx, { tenantId, yardId, obligationKey });
        if (newPayoutDisposition(obligationKey, position) !== "RELEASABLE") return;
      }
      return { kind: "release", ...binding, heldCents: Number(row.heldCents), yardCents: Number(row.yardCents) } as const;
    });
  }

  private readRefund({ id, tenantId, aggregateId, target }: PayoutDispatchLease) {
    return withTenantRls(this.client, tenantId, async (tx) => {
      const payments = await tx.$queryRaw<Array<{
        charge_ref: string; refund_cents: bigint; occurred_at: Date;
        refund_recovery_evidence: Array<ObservedRefundRecovery | ConfirmedRefundRecovery>;
      }>>`
        SELECT p.external_charge_id AS charge_ref, (r.amount * 100)::bigint AS refund_cents, e.occurred_at,
          e.refund_recovery_evidence
        FROM payout_refunds r
        JOIN payout_outbox_events e ON e.tenant_id = r.tenant_id AND e.aggregate_id = r.id
          AND e.event_type = 'refund' AND e.id = ${id}::uuid
        JOIN impound_payment_receipts p ON p.tenant_id = r.tenant_id AND p.intent_id = r.intent_id
        WHERE r.tenant_id = ${tenantId}::uuid AND r.id = ${aggregateId}::uuid AND r.status IN ('PENDING', 'PROCESSING')
          AND p.provider = ${target} AND NOT p.is_duplicate AND p.dispute_id IS NULL
      `;
      const [payment] = payments;
      if (payments.length !== 1 || !payment?.charge_ref?.trim()) return;
      const rows = await tx.$queryRaw<Array<Omit<PayoutDebit, "amountCents" | "heldCents"> & {
        amountCents: bigint; heldCents: bigint;
      }>>`
        WITH refund_debits AS (
          SELECT CASE a.kind WHEN 'RULE' THEN 'YARD' WHEN 'RESIDUAL' THEN 'MANAGER' END AS role,
            CASE WHEN s.id IS NOT NULL THEN a.payment_account_ref END AS recipient_ref,
            p.amount AS amount, 0::numeric AS held, p.id AS part_id, s.credit_ref AS source_ref
          FROM payout_refund_parts p
          JOIN payout_allocations a ON a.tenant_id = p.tenant_id AND a.id = p.allocation_id
          LEFT JOIN payout_settlements s ON s.tenant_id = a.tenant_id AND s.allocation_id = a.id
          WHERE p.tenant_id = ${tenantId}::uuid AND p.refund_id = ${aggregateId}::uuid

          UNION ALL

          SELECT 'MANAGER', CASE WHEN h.provider_split_ref IS NOT NULL THEN a.payment_account_ref END, p.amount, p.amount, p.id, h.provider_split_ref
          FROM payout_hold_refund_parts p
          JOIN payout_holds h ON h.tenant_id = p.tenant_id AND h.id = p.hold_id
          JOIN payout_allocations a ON a.tenant_id = h.tenant_id AND a.charge_id = h.charge_id AND a.kind = 'RESIDUAL'
          WHERE p.tenant_id = ${tenantId}::uuid AND p.refund_id = ${aggregateId}::uuid
        )
        SELECT role, recipient_ref AS "recipientRef", (SUM(amount) * 100)::bigint AS "amountCents",
          (SUM(held) * 100)::bigint AS "heldCents", array_agg(part_id ORDER BY part_id) AS "partIds",
          array_agg(DISTINCT source_ref ORDER BY source_ref) AS "sourceRefs"
        FROM refund_debits GROUP BY role, recipient_ref
      `;
      if (rows.some((part) => !part.role || !part.recipientRef?.trim() || part.amountCents <= 0n ||
          part.sourceRefs.some((ref) => !ref?.trim())) ||
          rows.reduce((sum, part) => sum + part.amountCents, 0n) !== payment.refund_cents) return;
      const debits = rows.map((part) => ({ ...part, amountCents: Number(part.amountCents), heldCents: Number(part.heldCents) }));
      const bindings = await this.resolveRefundCounters?.(tx, { tenantId, refundId: aggregateId });
      if (!bindings?.length || new Set(bindings.map((binding) => binding.entryId)).size !== bindings.length ||
          bindings.some((binding) => !Number.isSafeInteger(binding.amountCents) || binding.amountCents <= 0) ||
          bindings.reduce((sum, binding) => sum + BigInt(binding.amountCents), 0n) !== payment.refund_cents) return;
      const chargeHash = payoutProofHash(payment.charge_ref);
      const confirmation = payment.refund_recovery_evidence.find((evidence): evidence is ConfirmedRefundRecovery =>
        "confirmedParts" in evidence && evidence.chargeHash === chargeHash);
      return {
        kind: "refund", chargeRef: payment.charge_ref, refundId: aggregateId, debits,
        counterEntries: { occurredAt: payment.occurred_at, bindings: [...bindings].sort((a, b) => a.entryId.localeCompare(b.entryId)) },
        confirmedRecovery: confirmation?.confirmedParts,
      } as const;
    });
  }

  async checkRefundCounters(lease: PayoutDispatchLease, command: Extract<PayoutDispatchCommand, { kind: "refund" }>) {
    const counters = command.counterEntries;
    if (!counters) throw new Error("payout_counter_binding_missing");
    await withTenantRls(this.client, lease.tenantId, (tx) =>
      checkPayoutRefundCounters(tx, lease.tenantId, counters.occurredAt, counters.bindings));
  }

  beginRefundObservation(lease: PayoutDispatchLease, now: Date): Promise<boolean> {
    // O evento identifica a organização, o provedor e a chave payout-refund:<aggregate_id>.
    return withTenantRls(this.client, lease.tenantId, async (tx) => {
      const updated = await tx.$executeRaw`
        UPDATE payout_outbox_events SET refund_observation_tokens = array_append(refund_observation_tokens, ${lease.token}::uuid)
        WHERE tenant_id = ${lease.tenantId}::uuid AND id = ${lease.id}::uuid AND event_type = 'refund'
          AND aggregate_id = ${lease.aggregateId}::uuid AND target = ${lease.target}
          AND status = 'PENDING' AND claim_token = ${lease.token}::uuid AND lease_until > ${now}
          AND NOT (${lease.token}::uuid = ANY(refund_observation_tokens))
      `;
      return updated === 1;
    });
  }

  async endRefundObservation(
    lease: PayoutDispatchLease, evidence: readonly ObservedRefundRecovery[], confirmation?: ConfirmedRefundRecovery,
  ): Promise<void> {
    const documents = confirmation ? [...evidence, confirmation] : evidence;
    await withTenantRls(this.client, lease.tenantId, (tx) => tx.$executeRaw`
      UPDATE payout_outbox_events SET
        refund_observation_tokens = array_remove(refund_observation_tokens, ${lease.token}::uuid),
        operation_fingerprint = CASE WHEN ${documents.length > 0}
          THEN ${PAYOUT_REFUND_RECOVERY_SEEN} ELSE operation_fingerprint END,
        refund_recovery_evidence = CASE WHEN ${documents.length > 0} THEN (
          SELECT jsonb_agg(DISTINCT proof)
          FROM jsonb_array_elements(refund_recovery_evidence || ${JSON.stringify(documents)}::jsonb) AS proofs(proof)
        ) ELSE refund_recovery_evidence END
      WHERE tenant_id = ${lease.tenantId}::uuid AND id = ${lease.id}::uuid AND event_type = 'refund'
        AND aggregate_id = ${lease.aggregateId}::uuid AND target = ${lease.target}
        AND status = 'PENDING' AND ${lease.token}::uuid = ANY(refund_observation_tokens)
    `);
  }

  finish(lease: PayoutDispatchLease, command: PayoutDispatchCommand | undefined, result: PayoutDispatchResult, now: Date) {
    return withTenantRls(this.client, lease.tenantId, async (tx) => {
      if (result.status === "FAILED" && command?.kind === "refund") {
        await tx.$queryRaw`
          SELECT c.id FROM payout_charges c JOIN payout_refunds r ON r.tenant_id = c.tenant_id AND r.charge_id = c.id
          WHERE c.tenant_id = ${lease.tenantId}::uuid AND r.id = ${lease.aggregateId}::uuid FOR UPDATE OF c
        `;
      }
      if (result.status === "SENT" && command?.kind === "release") {
        await tx.$queryRaw`
          SELECT id FROM payout_charges WHERE tenant_id = ${lease.tenantId}::uuid AND id = ${command.chargeId}::uuid
          FOR UPDATE
        `;
      }
      const postsCounters = result.status === "SENT" && command?.kind === "refund";
      if (postsCounters) {
        if (!command.counterEntries) throw new Error("payout_counter_binding_missing");
        await recordPayoutRefundCounters(tx, lease.tenantId, command.counterEntries.occurredAt, command.counterEntries.bindings);
      }
      if (result.status === "FAILED" && command?.kind === "refund" && result.finalNoDebit === true) {
        // A prova definitiva resolve as observações anteriores desta chave. Uma evidência gravada
        // antes deste UPDATE prevalece. O mesmo COMMIT encerra o estorno e recompõe a retenção.
        await tx.$executeRaw`
          UPDATE payout_outbox_events SET refund_observation_tokens = '{}'::uuid[]
          WHERE tenant_id = ${lease.tenantId}::uuid AND id = ${lease.id}::uuid AND event_type = 'refund'
            AND status = 'PENDING' AND claim_token = ${lease.token}::uuid AND lease_until > ${now}
            AND operation_fingerprint = 'refund_refused_once' AND cardinality(refund_observation_tokens) > 0
            AND refund_recovery_evidence = '[]'::jsonb
        `;
      }
      const evidence = result.status === "SENT" ? JSON.stringify(result.evidence) : null;
      const updated = await tx.$executeRaw`
        UPDATE payout_outbox_events SET status = ${result.status},
          last_error = ${result.status === "SENT" ? null : result.reason},
          claim_token = NULL, lease_until = NULL,
          refund_observation_tokens = CASE WHEN event_type = 'refund' AND ${result.status}::text = 'SENT'
            THEN '{}'::uuid[] ELSE refund_observation_tokens END,
          operation_fingerprint = COALESCE(
            CASE WHEN operation_fingerprint = ${PAYOUT_REFUND_RECOVERY_SEEN} THEN operation_fingerprint END,
            ${result.status === "PENDING" ? result.operationFingerprint ?? null : null},
            operation_fingerprint,
            ${result.status === "PENDING" ? PAYOUT_SEND_NOT_STARTED : null}
          ),
          next_attempt_at = ${result.status === "PENDING" ? result.retryAt : null},
          provider_evidence = ${evidence}::jsonb
        WHERE tenant_id = ${lease.tenantId}::uuid AND id = ${lease.id}::uuid AND status = 'PENDING'
          AND claim_token = ${lease.token}::uuid AND lease_until > ${now}
          AND (event_type <> 'refund' OR ${result.status}::text <> 'FAILED'
            OR (operation_fingerprint = 'refund_refused_once' AND cardinality(refund_observation_tokens) = 0
              AND refund_recovery_evidence = '[]'::jsonb))
      `;
      if (updated !== 1) {
        if (postsCounters) throw leaseLostAfterCounters;
        return false;
      }
      if (result.status === "SENT" && command?.kind === "release") {
        const changed = await tx.$executeRaw`
          UPDATE payout_holds h SET remaining_amount = 0, status = 'RELEASED'
          FROM payout_hold_releases r
          WHERE h.tenant_id = ${lease.tenantId}::uuid AND h.id = ${command.holdId}::uuid AND h.status = 'DUE'
            AND r.tenant_id = h.tenant_id AND r.hold_id = h.id AND r.id = ${command.releaseId}::uuid
            AND r.outbox_event_id = ${lease.id}::uuid AND r.cancelled_at IS NULL AND h.remaining_amount = r.released_amount
        `;
        if (changed !== 1) throw new Error("payout_release_balance_changed");
      }
      if (lease.eventType === "refund" && result.status !== "PENDING") {
        const changed = await tx.$executeRaw`
          UPDATE payout_refunds SET status = ${result.status === "SENT" ? "REFUNDED" : "FAILED"}
          WHERE tenant_id = ${lease.tenantId}::uuid AND id = ${lease.aggregateId}::uuid AND status IN ('PENDING', 'PROCESSING')
        `;
        if (changed !== 1) throw new Error("payout_refund_state_changed");
      }
      return true;
    }).catch((error: unknown) => {
      if (error === leaseLostAfterCounters) return false;
      throw error;
    });
  }
}

/** Explicit composition point for the disabled-by-default payout worker. */
export function createPrismaPayoutOutboxDispatcher(
  client: PrismaClient,
  options: Omit<PayoutDispatchDeps, "store"> & {
    resolveRefundCounters?: ResolvePayoutCounterEntries;
    readLegacyPosition?: ReadLegacyPayoutPosition;
  },
) {
  const { resolveRefundCounters, readLegacyPosition, ...deps } = options;
  return new PayoutOutboxDispatcher({
    ...deps,
    store: new PrismaPayoutDispatchStore(client, resolveRefundCounters, readLegacyPosition),
  });
}
