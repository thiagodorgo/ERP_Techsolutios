import type { Prisma } from "@prisma/client";

export type PayoutHoldRow = {
  readonly id: string;
  readonly tenantId: string;
  readonly chargeId: string;
  readonly intentId: string;
  readonly processId: string;
  readonly yardId: string;
  readonly ruleId: string | null;
  readonly dueRecipientId: string | null;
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

type PayoutHoldReleaseRuleSnapshot = {
  version: number;
  rule: { id: string; status: string; version: number; scope: string; percentage: string | null; yardPercentage: string | null };
  account: { recipientId: string; paymentAccountRef: string; confirmedAt: string };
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
      rule_id: string | null; due_recipient_id: string | null;
      status: string; amount_cents: bigint; remaining_cents: bigint;
    }>>`
      SELECT h.id, h.charge_id, h.intent_id, h.process_id, c.yard_id,
             c.rule_id, h.due_recipient_id,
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
      yardId: row.yard_id, ruleId: row.rule_id, dueRecipientId: row.due_recipient_id,
      status: row.status, amountCents: row.amount_cents, remainingCents: row.remaining_cents,
    };
  }

  /**
   * G3: regra ACTIVE e conta confirmada são lidas NO BANCO, na MESMA transação do release —
   * nunca do corpo do pedido. Devolve o snapshot a gravar em `payout_hold_releases.rule_snapshot`
   * ou undefined quando a regra não está ACTIVE ou a conta do recebedor não está confirmada.
   */
  async readConfirmedReleaseRule(tenantId: string, ruleId: string, dueRecipientId: string): Promise<PayoutHoldReleaseRuleSnapshot | undefined> {
    const rows = await this.tx.$queryRaw<Array<{
      rule_id: string; rule_version: number; rule_status: string; rule_scope: string;
      rule_percentage: string | null; rule_yard_percentage: string | null;
      recipient_id: string; payment_account_ref: string; account_confirmed_at: Date;
    }>>`
      SELECT r.id AS rule_id, r.version AS rule_version, r.status AS rule_status, r.scope AS rule_scope,
             (r.percentage)::text AS rule_percentage, r.yard_percentage::text AS rule_yard_percentage,
             rec.id AS recipient_id, rec.payment_account_ref, rec.account_confirmed_at
      FROM payout_rules r
      JOIN payout_recipients rec ON rec.tenant_id = r.tenant_id AND rec.id = ${dueRecipientId}::uuid
      WHERE r.tenant_id = ${tenantId}::uuid AND r.id = ${ruleId}::uuid
        AND r.status = 'ACTIVE' AND r.confirmed_at IS NOT NULL AND r.confirmed_by IS NOT NULL
        AND rec.status = 'ACTIVE' AND rec.payment_account_ref IS NOT NULL AND rec.account_confirmed_at IS NOT NULL
    `;
    const row = rows[0];
    if (!row) return undefined;
    return {
      version: row.rule_version,
      rule: { id: row.rule_id, status: row.rule_status, version: row.rule_version, scope: row.rule_scope, percentage: row.rule_percentage, yardPercentage: row.rule_yard_percentage },
      account: { recipientId: row.recipient_id, paymentAccountRef: row.payment_account_ref, confirmedAt: row.account_confirmed_at.toISOString() },
    };
  }

  async findRelease(tenantId: string, holdId: string, idempotencyKey: string): Promise<PayoutHoldReleaseRow | undefined> {
    const rows = await this.tx.$queryRaw<Array<{
      id: string; hold_id: string; outbox_event_id: string; released_cents: bigint;
    }>>`
      SELECT r.id, r.hold_id, r.outbox_event_id, (r.released_amount * 100)::bigint AS released_cents
      FROM payout_hold_releases r
      JOIN payout_outbox_events e ON e.tenant_id = r.tenant_id AND e.id = r.outbox_event_id
      WHERE r.tenant_id = ${tenantId}::uuid AND r.hold_id = ${holdId}::uuid
        AND (r.cancelled_at IS NULL OR e.idempotency_key = ${idempotencyKey})
      ORDER BY (e.idempotency_key = ${idempotencyKey}) DESC, r.created_at DESC
      LIMIT 1
    `;
    const row = rows[0];
    if (!row) return undefined;
    return { id: row.id, tenantId, holdId: row.hold_id, outboxEventId: row.outbox_event_id, releasedCents: row.released_cents };
  }

  async createRelease(input: {
    tenantId: string; holdId: string; outboxEventId: string; ruleSnapshot: PayoutHoldReleaseRuleSnapshot;
    releasedCents: bigint; yardCents: bigint; managerResidualCents: bigint;
  }): Promise<PayoutHoldReleaseRow> {
    const rows = await this.tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO payout_hold_releases (
        tenant_id, hold_id, outbox_event_id, rule_snapshot, released_amount, yard_amount, manager_residual_amount
      )
      VALUES (${input.tenantId}::uuid, ${input.holdId}::uuid, ${input.outboxEventId}::uuid,
        ${JSON.stringify(input.ruleSnapshot)}::jsonb, ${input.releasedCents}::numeric / 100,
        ${input.yardCents}::numeric / 100, ${input.managerResidualCents}::numeric / 100)
      RETURNING id
    `;
    const row = rows[0];
    if (!row) throw new Error("Payout hold release could not be recorded.");
    return { id: row.id, tenantId: input.tenantId, holdId: input.holdId, outboxEventId: input.outboxEventId, releasedCents: input.releasedCents };
  }

  async findReleaseEvent(tenantId: string, holdId: string) {
    const [row] = await this.tx.$queryRaw<Array<{ event_id: string; status: string | null }>>`
      SELECT r.outbox_event_id AS event_id, e.status
      FROM payout_hold_releases r
      LEFT JOIN payout_outbox_events e ON e.tenant_id = r.tenant_id AND e.id = r.outbox_event_id
        AND e.aggregate_type = 'hold_release' AND e.aggregate_id = r.hold_id AND e.event_type = 'hold_release'
      WHERE r.tenant_id = ${tenantId}::uuid AND r.hold_id = ${holdId}::uuid AND r.cancelled_at IS NULL
    `;
    return row;
  }

  async cancelRelease(tenantId: string, holdId: string, eventId: string, cancelledAt: Date): Promise<boolean> {
    const count = await this.tx.$executeRaw`
      UPDATE payout_hold_releases SET cancelled_at = ${cancelledAt}
      WHERE tenant_id = ${tenantId}::uuid AND hold_id = ${holdId}::uuid
        AND outbox_event_id = ${eventId}::uuid AND cancelled_at IS NULL
    `;
    return count === 1;
  }

  /** A posição liberável é a decisão canônica do produtor do recibo daquele pagamento. */
  async readReleasableProvider(hold: PayoutHoldRow): Promise<string | undefined> {
    const [row] = await this.tx.$queryRaw<Array<{ provider: string }>>`
      SELECT i.provider
      FROM impound_payment_intents i
      WHERE i.tenant_id = ${hold.tenantId}::uuid AND i.id = ${hold.intentId}::uuid
        AND i.status = 'settled'
        AND EXISTS (
          SELECT 1 FROM impound_payment_receipts p
          JOIN payout_obligation_receipts r ON r.tenant_id = p.tenant_id AND r.payment_ref = p.external_charge_id
          WHERE p.tenant_id = i.tenant_id AND p.intent_id = i.id AND p.provider = i.provider
            AND p.refunded_observed_cents = 0 AND p.dispute_id IS NULL AND NOT p.is_duplicate
            AND r.process_id = ${hold.processId}::uuid AND r.yard_id = ${hold.yardId}::uuid
            AND r.channel = 'NEW' AND r.kind = 'PRIMARY' AND r.payout = 'RELEASABLE'
        )
    `;
    return row?.provider;
  }

  /** Estorno antes do despacho: reduz o hold na MESMA transação (sem criar release). No zero,
   * o gatilho de ciclo de vida move o status para CANCELLED (DUE→CANCELLED). */
  async reduceHoldForRefund(tenantId: string, holdId: string, cents: bigint): Promise<bigint> {
    const rows = await this.tx.$queryRaw<Array<{ remaining_cents: bigint }>>`
      UPDATE payout_holds
      SET remaining_amount = remaining_amount - (${cents}::numeric / 100),
          status = CASE WHEN (remaining_amount - (${cents}::numeric / 100)) = 0 THEN 'CANCELLED' ELSE status END
      WHERE tenant_id = ${tenantId}::uuid AND id = ${holdId}::uuid AND remaining_amount >= (${cents}::numeric / 100)
      RETURNING (remaining_amount * 100)::bigint AS remaining_cents
    `;
    const row = rows[0];
    if (!row) throw new Error("Payout hold refund exceeds the retained amount.");
    return row.remaining_cents;
  }
}