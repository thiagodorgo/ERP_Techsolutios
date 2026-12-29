import type { Prisma } from "@prisma/client";

export type PayoutHoldRow = {
  readonly id: string;
  readonly tenantId: string;
  readonly chargeId: string;
  readonly intentId: string;
  readonly processId: string;
  readonly yardId: string;
  readonly status: string;
  readonly amountCents: bigint;
  readonly remainingCents: bigint;
};

export type PayoutHoldReleaseRow = {
  readonly id: string;
  readonly tenantId: string;
  readonly holdId: string;
  readonly outboxEventId: string;
  readonly releasedCents: bigint;
};

/**
 * Repositório tx-local do hold/release (F2). Recebe o client da transação aberta pelo
 * chamador — não abre transação própria, não fala com rede. Valores em centavos inteiros.
 */
export class PrismaPayoutHoldRepository {
  constructor(private readonly tx: Prisma.TransactionClient) {}

  /** Trava o hold (`FOR UPDATE`) para serializar release×release e release×estorno. */
  async lockHold(tenantId: string, holdId: string): Promise<PayoutHoldRow | undefined> {
    const rows = await this.tx.$queryRaw<Array<{
      id: string; charge_id: string; intent_id: string; process_id: string; yard_id: string;
      status: string; amount_cents: bigint; remaining_cents: bigint;
    }>>`
      SELECT h.id, h.charge_id, h.intent_id, h.process_id, c.yard_id,
             h.status, (h.amount * 100)::bigint AS amount_cents,
             (h.remaining_amount * 100)::bigint AS remaining_cents
      FROM payout_holds h
      JOIN payout_charges c ON c.tenant_id = h.tenant_id AND c.id = h.charge_id
      WHERE h.tenant_id = ${tenantId}::uuid AND h.id = ${holdId}::uuid
      FOR UPDATE OF h
    `;
    const row = rows[0];
    if (!row) return undefined;
    return {
      id: row.id, tenantId, chargeId: row.charge_id, intentId: row.intent_id, processId: row.process_id,
      yardId: row.yard_id, status: row.status, amountCents: row.amount_cents, remainingCents: row.remaining_cents,
    };
  }

  async findRelease(tenantId: string, holdId: string): Promise<PayoutHoldReleaseRow | undefined> {
    const rows = await this.tx.$queryRaw<Array<{
      id: string; hold_id: string; outbox_event_id: string; released_cents: bigint;
    }>>`
      SELECT id, hold_id, outbox_event_id, (released_amount * 100)::bigint AS released_cents
      FROM payout_hold_releases
      WHERE tenant_id = ${tenantId}::uuid AND hold_id = ${holdId}::uuid
    `;
    const row = rows[0];
    if (!row) return undefined;
    return { id: row.id, tenantId, holdId: row.hold_id, outboxEventId: row.outbox_event_id, releasedCents: row.released_cents };
  }

  async createRelease(input: {
    tenantId: string; holdId: string; outboxEventId: string; ruleSnapshot: unknown | null; releasedCents: bigint;
  }): Promise<PayoutHoldReleaseRow> {
    const rows = await this.tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO payout_hold_releases (tenant_id, hold_id, outbox_event_id, rule_snapshot, released_amount)
      VALUES (${input.tenantId}::uuid, ${input.holdId}::uuid, ${input.outboxEventId}::uuid,
        ${input.ruleSnapshot == null ? "{}" : JSON.stringify(input.ruleSnapshot)}::jsonb,
        ${input.releasedCents}::numeric / 100)
      RETURNING id
    `;
    const row = rows[0];
    if (!row) throw new Error("Payout hold release could not be recorded.");
    return { id: row.id, tenantId: input.tenantId, holdId: input.holdId, outboxEventId: input.outboxEventId, releasedCents: input.releasedCents };
  }

  /** Reduz o retido e move o status para RELEASED quando zerar. O gatilho de ciclo de vida valida. */
  async decreaseHold(tenantId: string, holdId: string, cents: bigint): Promise<bigint> {
    const rows = await this.tx.$queryRaw<Array<{ remaining_cents: bigint }>>`
      UPDATE payout_holds
      SET remaining_amount = remaining_amount - (${cents}::numeric / 100),
          status = CASE WHEN (remaining_amount - (${cents}::numeric / 100)) = 0 THEN 'RELEASED' ELSE status END
      WHERE tenant_id = ${tenantId}::uuid AND id = ${holdId}::uuid AND status = 'DUE'
      RETURNING (remaining_amount * 100)::bigint AS remaining_cents
    `;
    const row = rows[0];
    if (!row) throw new Error("Payout hold could not be decreased.");
    return row.remaining_cents;
  }

  /** Estorno antes do despacho: reduz o hold na MESMA transação (sem criar release). */
  async reduceHoldForRefund(tenantId: string, holdId: string, cents: bigint): Promise<bigint> {
    const rows = await this.tx.$queryRaw<Array<{ remaining_cents: bigint }>>`
      UPDATE payout_holds
      SET remaining_amount = remaining_amount - (${cents}::numeric / 100)
      WHERE tenant_id = ${tenantId}::uuid AND id = ${holdId}::uuid AND remaining_amount >= (${cents}::numeric / 100)
      RETURNING (remaining_amount * 100)::bigint AS remaining_cents
    `;
    const row = rows[0];
    if (!row) throw new Error("Payout hold refund exceeds the retained amount.");
    return row.remaining_cents;
  }
}