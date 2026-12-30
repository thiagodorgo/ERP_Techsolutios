import { createHash } from "node:crypto";

// B-LEG-M05-03 F2 — fila de captura do repasse. F2 só grava PENDING e cancela para CANCELLED;
// `SENT` existe no CHECK para o drenador do M05-11 (F2 nunca escreve SENT).

export const PAYOUT_OUTBOX_AGGREGATE_TYPES = ["hold_release", "refund"] as const;
export type PayoutOutboxAggregateType = (typeof PAYOUT_OUTBOX_AGGREGATE_TYPES)[number];

export const PAYOUT_OUTBOX_STATUSES = ["PENDING", "CANCELLED", "SENT", "FAILED"] as const;
export type PayoutOutboxStatus = (typeof PAYOUT_OUTBOX_STATUSES)[number];

// O campo operation_fingerprint guarda estes marcadores ou um SHA-256 da referência externa.
export const PAYOUT_SEND_NOT_STARTED = "not_started";
export const PAYOUT_SEND_OUTCOME_UNKNOWN = "outcome_unknown";
// Alguma parte já devolveu dinheiro. O marcador não sai mais: o estorno só conclui com todas as partes comprovadas.
export const PAYOUT_REFUND_RECOVERY_SEEN = "refund_recovery_seen";
export const PAYOUT_DISPATCH_NEEDS_REVIEW = "payout_dispatch_needs_review";

export type PayoutOutboxEventInput = {
  readonly tenantId: string;
  readonly aggregateType: PayoutOutboxAggregateType;
  readonly aggregateId: string;
  readonly eventType: string;
  /** Allowlist E4: só referências internas, valores em centavos e `verification_hash`. Nunca corpo bruto/token. */
  readonly payload: Record<string, unknown>;
  readonly target: string;
  readonly occurredAt: Date;
  readonly idempotencyKey: string;
};
export function payoutProofHash(reference: string): string {
  return createHash("sha256").update(reference, "utf8").digest("hex");
}
