import type { Prisma } from "@prisma/client";

export type PayoutRefundHeadRow = {
  readonly id: string;
  readonly tenantId: string;
  readonly chargeId: string;
  readonly refundRef: string;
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
      id: string; charge_id: string; refund_ref: string; amount_cents: bigint; status: string;
    }>>`
      SELECT id, charge_id, refund_ref, (amount * 100)::bigint AS amount_cents, status
      FROM payout_refunds
      WHERE tenant_id = ${tenantId}::uuid AND charge_id = ${chargeId}::uuid AND refund_ref = ${refundRef}
    `;
    const row = rows[0];
    if (!row) return undefined;
    return { id: row.id, tenantId, chargeId: row.charge_id, refundRef: row.refund_ref, amountCents: row.amount_cents, status: row.status };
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
    return { id: row.id, tenantId: input.tenantId, chargeId: input.chargeId, refundRef: input.refundRef, amountCents: input.amountCents, status: "PENDING" };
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