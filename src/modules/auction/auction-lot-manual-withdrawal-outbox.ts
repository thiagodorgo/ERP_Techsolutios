import type { Prisma } from "@prisma/client";

import { findLatestDeliveredLotDispatchItems } from "./auction-lot-restriction-outbox.js";
import { buildAuctionLotWithdrawalNotice } from "./auction-lot-withdrawal-notice.js";

export async function enqueueAuctionLotManualWithdrawalNotice(
  tx: Prisma.TransactionClient,
  { tenantId, processId, lotId }: { tenantId: string; processId: string; lotId: string },
): Promise<void> {
  const items = await findLatestDeliveredLotDispatchItems(tx, { tenantId, processId, lotId });
  if (items.length === 0) return;

  await tx.auctionLotDispatchOutbox.createMany({
    data: items.map(({ dispatch_id, lot }) => ({
      tenant_id: tenantId,
      dispatch_id,
      idempotency_key: `${dispatch_id}:manual-withdrawal:${lotId}`,
      event_type: "auction.lot_dispatch.manual_withdrawal_notice_requested",
      status: "PENDING",
      payload: {
        lot_id: lotId,
        ...buildAuctionLotWithdrawalNotice({
          event: "withdrawal", plate: lot.process.vehicle_plate, lotNumber: lot.lot_number,
        }),
      },
    })),
    skipDuplicates: true,
  });
}
