import type { Prisma, PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { PrismaAuctionRepository } from "./auction-prisma.repository.js";
import { notifySettledLotsAfterCommit } from "./auction-settled-notice.js";

export type AuctionLotHandOverInput = { tenantId: string; dispatchId: string; attemptId: string };
export type AuctionLotHandOver = (input: AuctionLotHandOverInput) => Promise<void>;

type AcceptedDispatch = {
  eventId: string;
  eventBranchId: string | null;
  dispatchBranchId: string | null;
  actorId: string;
  version: number;
  outboxId: string;
};

async function lockAcceptedDispatch(
  tx: Prisma.TransactionClient, { tenantId, dispatchId, attemptId }: AuctionLotHandOverInput,
): Promise<AcceptedDispatch | undefined> {
  const [dispatch] = await tx.$queryRaw<AcceptedDispatch[]>`
    SELECT d.event_id::text AS "eventId", e.branch_id::text AS "eventBranchId", d.branch_id::text AS "dispatchBranchId",
           coalesce(o.payload->>'passage_actor_id', d.updated_by::text) AS "actorId", d.version, o.id::text AS "outboxId"
      FROM auction_lot_dispatches d
      JOIN auction_events e ON e.tenant_id=d.tenant_id AND e.id=d.event_id
      JOIN auction_lot_dispatch_attempts a ON a.tenant_id=d.tenant_id AND a.dispatch_id=d.id
      JOIN auction_lot_dispatch_outboxes o ON o.tenant_id=d.tenant_id AND o.dispatch_id=d.id
        AND o.event_type='auction.lot_dispatch.send_requested' AND o.payload->>'attempt_id'=a.id::text
     WHERE d.tenant_id=${tenantId}::uuid AND d.id=${dispatchId}::uuid AND d.status <> 'SUPERSEDED'
       AND a.id=${attemptId}::uuid AND a.status='SENT' AND nullif(btrim(a.message_id), '') IS NOT NULL
       AND coalesce(o.payload->>'passage_version', d.version::text)=d.version::text
       AND o.status='PENDING'
     FOR NO KEY UPDATE OF d
  `;
  return dispatch;
}

/** A passagem lança, numa só transação, todas as diárias em atraso; o prazo padrão de 5 s não basta e desfaria tudo a cada tentativa. */
export const HAND_OVER_TX_BUDGET = { maxWait: 5_000, timeout: 60_000 } as const;

export async function handOverToAuctioneer(client: PrismaClient, input: AuctionLotHandOverInput): Promise<void> {
  const { tenantId, dispatchId } = input;
  const snapshot = await withTenantRls(client, tenantId, async (tx) => {
    const dispatch = await lockAcceptedDispatch(tx, input);
    if (!dispatch) return undefined;
    const members = await tx.auctionLotDispatchItem.findMany({
      where: { tenant_id: tenantId, dispatch_id: dispatchId },
      orderBy: [{ created_at: "asc" }, { id: "asc" }],
      select: { id: true, lot_id: true, lot: { select: { process_id: true } } },
    });
    return { version: dispatch.version, members };
  });
  if (!snapshot) return;

  const settledLots: string[] = [];
  for (const member of snapshot.members) {
    const result = await withTenantRls(client, tenantId, async (tx) => {
      const dispatch = await lockAcceptedDispatch(tx, input);
      if (!dispatch || dispatch.version !== snapshot.version) return undefined;
      const [prior] = await tx.$queryRaw<Array<{ result: string | null }>>`
        SELECT payload->'passage_items'->>${member.id}::text AS result
          FROM auction_lot_dispatch_outboxes
         WHERE tenant_id=${tenantId}::uuid AND id=${dispatch.outboxId}::uuid
      `;
      if (prior?.result) return prior.result;
      const result = await new PrismaAuctionRepository(tx).handOverToAuctioneerAtomic({
        tenantId, dispatchId, lotId: member.lot_id, processId: member.lot.process_id,
        eventId: dispatch.eventId, eventBranchId: dispatch.eventBranchId, dispatchBranchId: dispatch.dispatchBranchId,
        actorId: dispatch.actorId, occurredAt: new Date(),
      });
      await tx.$executeRaw`
        UPDATE auction_lot_dispatch_outboxes
           SET payload=jsonb_set(payload, '{passage_items}',
             coalesce(payload->'passage_items', '{}'::jsonb) || jsonb_build_object(${member.id}::text, ${result}::text))
         WHERE tenant_id=${tenantId}::uuid AND id=${dispatch.outboxId}::uuid
      `;
      return result;
    }, HAND_OVER_TX_BUDGET);
    if (result === undefined) return;
    if (result === "lot_withdrawn_settled") settledLots.push(member.lot_id);
  }

  // O aviso de quitação existente é idempotente e precisa da tentativa SENT já visível.
  await notifySettledLotsAfterCommit({ tenantId, lotIds: settledLots });
  await withTenantRls(client, tenantId, async (tx) => {
    const dispatch = await lockAcceptedDispatch(tx, input);
    if (!dispatch || dispatch.version !== snapshot.version) return;
    await tx.$executeRaw`
      UPDATE auction_lot_dispatch_outboxes o
         SET payload=o.payload || '{"passage_checked":true}'::jsonb
       WHERE o.tenant_id=${tenantId}::uuid AND o.id=${dispatch.outboxId}::uuid
         AND NOT EXISTS (
           SELECT 1 FROM auction_lot_dispatch_items i
            WHERE i.tenant_id=o.tenant_id AND i.dispatch_id=o.dispatch_id
              AND o.payload->'passage_items'->>i.id::text IS NULL
         )
    `;
  });
}
