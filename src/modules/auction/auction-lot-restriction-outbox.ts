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
  readonly type: LegalRestrictionType;
};

export async function enqueueAuctionLotRestrictionNotice(
  tx: Prisma.TransactionClient,
  { tenantId, processId, restrictionId, type }: RestrictionAct,
): Promise<void> {
  const event = RESTRICTION_NOTICE_EVENTS[type];
  if (!event) return;

  const items = await tx.auctionLotDispatchItem.findMany({
    where: {
      tenant_id: tenantId,
      lot: { tenant_id: tenantId, process_id: processId },
      dispatch: {
        tenant_id: tenantId,
        status: { not: "SUPERSEDED" },
        // Um reenvio pode mudar o estado atual de um despacho que o leiloeiro já recebeu.
        OR: [
          { status: { in: ["SENT", "CONFIRMED"] } },
          { confirmed_at: { not: null } },
          { attempts: { some: { tenant_id: tenantId, status: "SENT" } } },
        ],
      },
    },
    select: {
      dispatch_id: true,
      lot_id: true,
      lot: { select: { lot_number: true, process: { select: { vehicle_plate: true } } } },
    },
  });
  if (items.length === 0) return;

  await tx.auctionLotDispatchOutbox.createMany({
    data: items.map(({ dispatch_id, lot_id, lot }) => ({
      tenant_id: tenantId,
      dispatch_id,
      idempotency_key: `${dispatch_id}:restriction-created:${restrictionId}`,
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
