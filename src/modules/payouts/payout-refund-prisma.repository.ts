import type { Prisma } from "@prisma/client";

export type PayoutRefundHeadRow = {
  readonly id: string;
  readonly tenantId: string;
  readonly chargeId: string;
  readonly refundRef: string;
  readonly reason: string;
  readonly amountCents: bigint;
  readonly status: string;
};

/**
 * Repositório tx-local do estorno (F2/G3). Recebe o client da transação aberta pelo chamador
 * — não abre transação própria, não fala com rede. Valores em centavos inteiros.
 */
export class PrismaPayoutRefundRepository {
  constructor(private readonly tx: Prisma.TransactionClient) {}

  /** Reenvio com a mesma chave (tenant + cobrança + referência externa) não repete (G3). */
  async findHead(tenantId: string, chargeId: string, refundRef: string): Promise<PayoutRefundHeadRow | undefined> {
    const rows = await this.tx.$queryRaw<Array<{
      id: string; charge_id: string; refund_ref: string; reason: string; amount_cents: bigint; status: string;
    }>>`
      SELECT id, charge_id, refund_ref, reason, (amount * 100)::bigint AS amount_cents, status
      FROM payout_refunds
      WHERE tenant_id = ${tenantId}::uuid AND charge_id = ${chargeId}::uuid AND refund_ref = ${refundRef}
    `;
    const row = rows[0];
    if (!row) return undefined;
    return { id: row.id, tenantId, chargeId: row.charge_id, refundRef: row.refund_ref, reason: row.reason, amountCents: row.amount_cents, status: row.status };
  }

  async lockCharge(tenantId: string, chargeId: string, yardIds: string[] | null) {
    const [charge] = await this.tx.$queryRaw<Array<{
      id: string; intent_id: string; process_id: string; provider: string; payment_status: string;
    }>>`
      SELECT c.id, c.intent_id, c.process_id, i.provider, i.status AS payment_status
      FROM payout_charges c
      JOIN impound_payment_intents i ON i.tenant_id = c.tenant_id AND i.id = c.intent_id
      WHERE c.tenant_id = ${tenantId}::uuid AND c.id = ${chargeId}::uuid
        AND (${yardIds === null} OR c.yard_id = ANY(${yardIds ?? []}::uuid[]))
      FOR UPDATE OF c
    `;
    return charge;
  }

  async readLockedAllocations(tenantId: string, chargeId: string) {
    return this.tx.$queryRaw<Array<{ id: string; kind: string; status: string; rule_version: number | null; remaining_cents: bigint }>>`
      SELECT a.id, a.kind, a.status, a.rule_version,
        ((COALESCE(s.credited_amount, 0) - COALESCE(refunds.amount, 0)) * 100)::bigint AS remaining_cents
      FROM payout_allocations a
      LEFT JOIN payout_settlements s ON s.tenant_id = a.tenant_id AND s.allocation_id = a.id
      LEFT JOIN LATERAL (
        SELECT SUM(p.amount) AS amount FROM payout_refund_parts p
        JOIN payout_refunds head ON head.tenant_id = p.tenant_id AND head.id = p.refund_id AND head.status <> 'FAILED'
        WHERE p.tenant_id = a.tenant_id AND p.allocation_id = a.id
      ) refunds ON true
      WHERE a.tenant_id = ${tenantId}::uuid AND a.charge_id = ${chargeId}::uuid
        AND a.kind <> 'PLATFORM_MARGIN' AND a.status NOT IN ('CANCELLED', 'REVERSED') AND a.amount > 0
      ORDER BY a.id FOR UPDATE OF a
    `;
  }

  async readLockedHolds(tenantId: string, chargeId: string) {
    await this.tx.$queryRaw`
      SELECT id FROM payout_holds
      WHERE tenant_id = ${tenantId}::uuid AND charge_id = ${chargeId}::uuid
      ORDER BY id FOR UPDATE
    `;
    return this.tx.$queryRaw<Array<{ id: string; status: string; remaining_cents: bigint; release_exists: boolean }>>`
      SELECT h.id, h.status, (h.remaining_amount * 100)::bigint AS remaining_cents,
        r.id IS NOT NULL AND (h.status = 'RELEASED' OR e.status IN ('SENT', 'FAILED') OR e.attempts > 0 OR e.id IS NULL) AS release_exists
      FROM payout_holds h
      LEFT JOIN payout_hold_releases r ON r.tenant_id = h.tenant_id AND r.hold_id = h.id AND r.cancelled_at IS NULL
      LEFT JOIN payout_outbox_events e ON e.tenant_id = r.tenant_id AND e.id = r.outbox_event_id
        AND e.aggregate_type = 'hold_release' AND e.aggregate_id = r.hold_id AND e.event_type = 'hold_release'
      WHERE h.tenant_id = ${tenantId}::uuid AND h.charge_id = ${chargeId}::uuid
      ORDER BY h.id
    `;
  }

  async createHead(input: {
    tenantId: string; chargeId: string; intentId: string; processId: string; refundRef: string; amountCents: bigint; reason: string;
  }): Promise<PayoutRefundHeadRow> {
    const rows = await this.tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO payout_refunds (tenant_id, charge_id, intent_id, process_id, refund_ref, amount, reason)
      VALUES (${input.tenantId}::uuid, ${input.chargeId}::uuid, ${input.intentId}::uuid, ${input.processId}::uuid,
        ${input.refundRef}, ${input.amountCents}::numeric / 100, ${input.reason})
      RETURNING id
    `;
    const row = rows[0];
    if (!row) throw new Error("Payout refund head could not be recorded.");
    return { id: row.id, tenantId: input.tenantId, chargeId: input.chargeId, refundRef: input.refundRef, reason: input.reason, amountCents: input.amountCents, status: "PENDING" };
  }

  async createPart(input: { tenantId: string; refundId: string; allocationId: string; amountCents: bigint }): Promise<void> {
    const affected = await this.tx.$executeRaw`
      INSERT INTO payout_refund_parts (tenant_id, refund_id, allocation_id, amount)
      VALUES (${input.tenantId}::uuid, ${input.refundId}::uuid, ${input.allocationId}::uuid, ${input.amountCents}::numeric / 100)
    `;
    if (affected !== 1) throw new Error("Payout refund part could not be recorded.");
  }

  async createHoldPart(input: { tenantId: string; refundId: string; holdId: string; amountCents: bigint }): Promise<void> {
    const affected = await this.tx.$executeRaw`
      INSERT INTO payout_hold_refund_parts (tenant_id, refund_id, hold_id, amount)
      VALUES (${input.tenantId}::uuid, ${input.refundId}::uuid, ${input.holdId}::uuid, ${input.amountCents}::numeric / 100)
    `;
    if (affected !== 1) throw new Error("Payout hold refund part could not be recorded.");
  }
}