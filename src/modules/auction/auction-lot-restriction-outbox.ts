import type { Prisma } from "@prisma/client";

import type { LegalRestrictionType } from "../impound/impound.types.js";
import { buildAuctionLotWithdrawalNotice, type AuctionLotNoticeEvent } from "./auction-lot-withdrawal-notice.js";

const RESTRICTION_NOTICE_EVENTS: Partial<Record<LegalRestrictionType, AuctionLotNoticeEvent>> = {
  THEFT: "theft",
  BLOCK: "block",
  JUDICIAL_CASE: "judicial_process",
};

type RestrictionAct = {
  readonly tenantId: string;
  readonly processId: string;
  readonly restrictionId: string;
} & (
  | { readonly phase?: "created"; readonly type: LegalRestrictionType }
  | { readonly phase: "ended"; readonly type: "BLOCK" }
);

export async function enqueueAuctionLotRestrictionNotice(
  tx: Prisma.TransactionClient,
  { tenantId, processId, restrictionId, type, phase = "created" }: RestrictionAct,
): Promise<void> {
  const event = phase === "ended" ? "judicial_block_ended" : RESTRICTION_NOTICE_EVENTS[type];
  if (!event) return;

  const latestItems = await findLatestDeliveredLotDispatchItems(tx, { tenantId, processId });
  if (latestItems.length === 0) return;

  await tx.auctionLotDispatchOutbox.createMany({
    data: latestItems.map(({ dispatch_id, lot_id, lot }) => ({
      tenant_id: tenantId,
      dispatch_id,
      idempotency_key: `${dispatch_id}:restriction-${phase}:${restrictionId}`,
      event_type: "auction.lot_dispatch.restriction_notice_requested",
      status: "PENDING",
      payload: {
        lot_id,
        ...buildAuctionLotWithdrawalNotice({ event, plate: lot.process.vehicle_plate, lotNumber: lot.lot_number }),
      },
    })),
    skipDuplicates: true,
  });
}

export async function findLatestDeliveredLotDispatchItems(
  tx: Prisma.TransactionClient,
  { tenantId, processId, lotId }: { tenantId: string; processId: string; lotId?: string },
) {
  const items = await tx.auctionLotDispatchItem.findMany({
    where: {
      tenant_id: tenantId,
      lot_id: lotId,
      lot: { tenant_id: tenantId, process_id: processId },
      dispatch: {
        tenant_id: tenantId,
        // Um reenvio pode mudar o estado atual de um despacho que o leiloeiro já recebeu.
        OR: [
          { status: { in: ["SENT", "CONFIRMED"] } },
          { confirmed_at: { not: null } },
          { attempts: { some: { tenant_id: tenantId, status: "SENT" } } },
        ],
      },
    },
    orderBy: [{ dispatch: { created_at: "desc" } }, { dispatch_id: "desc" }],
    select: {
      dispatch_id: true,
      lot_id: true,
      dispatch: { select: { auctioneer_id: true } },
      lot: { select: { lot_number: true, process: { select: { vehicle_plate: true } } } },
    },
  });

  // Por lote e leiloeiro, a versão entregue mais recente substitui as anteriores.
  const noticedLots = new Set<string>();
  return items.filter(({ lot_id, dispatch }) => {
    const key = JSON.stringify([lot_id, dispatch.auctioneer_id]);
    if (noticedLots.has(key)) return false;
    noticedLots.add(key);
    return true;
  });
}
