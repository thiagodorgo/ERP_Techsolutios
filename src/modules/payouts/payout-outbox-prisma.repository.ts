import type { Prisma } from "@prisma/client";

import type { PayoutOutboxEventInput } from "./payout-outbox.types.js";

/**
 * Fila de captura do repasse. NÃO abre transação própria, NÃO fala com rede, NUNCA grava
 * `SENT` (o drenador é do M05-11). As duas funções recebem o client da transação aberta
 * pelo chamador (E1.3): a linha nasce na MESMA transação do dinheiro.
 */

export async function appendPayoutOutboxEventTx(
  tx: Prisma.TransactionClient,
  event: PayoutOutboxEventInput,
): Promise<string> {
  // UNIQUE (tenant_id, idempotency_key) torna o INSERT idempotente sob corrida: duas
  // liberações concorrentes gravam uma única linha (T-26).
  const inserted = await tx.$queryRaw<Array<{ id: string }>>`
    INSERT INTO payout_outbox_events (
      tenant_id, aggregate_type, aggregate_id, event_type, schema_version,
      payload, target, status, occurred_at, idempotency_key
    ) VALUES (
      ${event.tenantId}::uuid, ${event.aggregateType}, ${event.aggregateId}::uuid, ${event.eventType},
      1, ${JSON.stringify(event.payload)}::jsonb, ${event.target}, 'PENDING', ${event.occurredAt}, ${event.idempotencyKey}
    )
    ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
    RETURNING id
  `;
  if (inserted[0]) return inserted[0].id;
  const [existing] = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM payout_outbox_events
    WHERE tenant_id = ${event.tenantId}::uuid AND idempotency_key = ${event.idempotencyKey}
  `;
  if (!existing) throw new Error("Payout outbox event could not be recorded.");
  return existing.id;
}

/** Cancela a linha PENDING sob o mesmo lock do hold (estorno anterior ao despacho). Nunca DELETE. */
export async function cancelPayoutOutboxEventTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  eventId: string,
): Promise<boolean> {
  const changed = await tx.$executeRaw`
    UPDATE payout_outbox_events SET status = 'CANCELLED'
    WHERE tenant_id = ${tenantId}::uuid AND id = ${eventId}::uuid AND status = 'PENDING' AND attempts = 0
  `;
  return changed === 1;
}