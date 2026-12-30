import { createHash } from "node:crypto";

// B-LEG-M05-03 F2 — fila de captura do repasse. F2 só grava PENDING e cancela para CANCELLED;
// `SENT` existe no CHECK para o drenador do M05-11 (F2 nunca escreve SENT).

export const PAYOUT_OUTBOX_AGGREGATE_TYPES = ["hold_release", "refund"] as const;
export type PayoutOutboxAggregateType = (typeof PAYOUT_OUTBOX_AGGREGATE_TYPES)[number];

export const PAYOUT_OUTBOX_STATUSES = ["PENDING", "CANCELLED", "SENT", "FAILED"] as const;
export type PayoutOutboxStatus = (typeof PAYOUT_OUTBOX_STATUSES)[number];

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
