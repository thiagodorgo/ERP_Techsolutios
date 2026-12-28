import type { PrismaClient } from "@prisma/client";
import { env } from "../../config/env.js";
import { withTenantRls } from "../../database/rls.js";
import { databaseErrorCodes } from "../../database/transient-db-error.js";
import { createLogger } from "../../infra/logging/logger.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import { canAccessRequiredYard, isSamePerson } from "../core-saas/access-scope/user-access-scope.js";
import { createDefaultNotificationService } from "../notifications/notification.service.js";
import type { CreateNotificationInput } from "../notifications/notification.types.js";

type SettledLotNoticeInput = {
  readonly tenantId: string;
  readonly lotIds: readonly string[];
  readonly actorId?: string;
  readonly skipActingSender?: boolean;
};

type Delivery = {
  readonly dispatchId: string;
  readonly lotId: string;
  readonly senderId: string;
  readonly plate: string | null;
  readonly lotNumber: string | null;
  readonly yardId: string | null;
};

type Warn = (fields: Record<string, unknown>, message: string) => void;
type NoticeDependencies = {
  readonly findDeliveries: (input: SettledLotNoticeInput) => Promise<readonly Delivery[]>;
  readonly canNotify: (tenantId: string, delivery: Delivery) => Promise<boolean>;
  readonly createNotification: (input: CreateNotificationInput) => Promise<unknown>;
  readonly warn: Warn;
};

export type SettledLotNotifier = (input: SettledLotNoticeInput) => Promise<void>;

const logger = createLogger();
const warn: Warn = (fields, message) => logger.warn(fields, message);

export async function notifySettledAuctionLots(input: SettledLotNoticeInput, deps: NoticeDependencies): Promise<void> {
  if (input.lotIds.length === 0) return;
  let deliveries: readonly Delivery[];
  try {
    deliveries = await deps.findDeliveries(input);
  } catch {
    deps.warn({ tenantId: input.tenantId, lotIds: input.lotIds }, "auction.settled_notice.lookup_failed");
    return;
  }

  for (const delivery of deliveries) {
    const { dispatchId, lotId, senderId, plate, lotNumber } = delivery;
    if (input.skipActingSender && isSamePerson(senderId, input.actorId)) continue;
    const fields = { tenantId: input.tenantId, dispatchId, lotId, senderId };
    let phase: "recipient_check" | "notification_write" = "recipient_check";
    try {
      if (!(await deps.canNotify(input.tenantId, delivery))) {
        deps.warn(fields, "auction.settled_notice.recipient_ineligible");
        continue;
      }
      const vehicle = plate ? `de placa ${plate}` : "sem placa identificada";
      const lot = lotNumber ? `do lote ${lotNumber}` : "do lote sem número cadastrado";
      phase = "notification_write";
      await deps.createNotification({
        tenantId: input.tenantId,
        recipientUserId: senderId,
        type: "auction.lot_settled",
        title: "Veículo quitado retirado do lote",
        message: `O veículo ${vehicle} foi quitado e retirado ${lot}. Avise o leiloeiro.`,
        severity: "warning",
        sourceType: "auction_lot",
        sourceId: lotId,
        idempotencyKey: `auction:lot-settled:${lotId}:${dispatchId}`,
      });
    } catch (error) {
      const codes = [...new Set(databaseErrorCodes(error).filter((code) => /^(?:P\d{4}|\d{2}[A-Z0-9]{3}|XX\d{3})$/.test(code)))];
      deps.warn({ ...fields, phase, codes }, "auction.settled_notice.delivery_failed");
    }
  }
}

export function createPrismaSettledLotNotifier(
  client: PrismaClient,
  notifications: typeof createDefaultNotificationService,
  report: Warn = warn,
): SettledLotNotifier {
  return (input) => notifySettledAuctionLots(input, {
    findDeliveries: ({ tenantId, lotIds }) => findDeliveredLots(client, tenantId, lotIds),
    canNotify: (tenantId, delivery) => canNotifySender(client, tenantId, delivery),
    createNotification: async (notice) => (await notifications()).createNotification(notice),
    warn: report,
  });
}

function findDeliveredLots(client: PrismaClient, tenantId: string, lotIds: readonly string[]): Promise<Delivery[]> {
  return withTenantRls(client, tenantId, async (tx) => {
    const items = await tx.auctionLotDispatchItem.findMany({
      where: {
        tenant_id: tenantId,
        lot_id: { in: [...lotIds] },
        lot: { tenant_id: tenantId, withdrawn_at: { not: null }, withdraw_reason: "owner_settled_before_auction" },
        dispatch: {
          tenant_id: tenantId,
          // Um reenvio pendente ou malsucedido pode mudar o estado do despacho que já chegou ao leiloeiro.
          OR: [
            { status: { in: ["SENT", "CONFIRMED"] } },
            { confirmed_at: { not: null } },
            { attempts: { some: { tenant_id: tenantId, status: "SENT" } } },
          ],
        },
      },
      select: {
        lot_id: true,
        dispatch_id: true,
        dispatch: { select: { created_by: true } },
        lot: { select: { lot_number: true, process: { select: { vehicle_plate: true, yard_id: true } } } },
      },
    });
    return items.map((item) => ({
      dispatchId: item.dispatch_id,
      lotId: item.lot_id,
      senderId: item.dispatch.created_by,
      plate: item.lot.process.vehicle_plate,
      lotNumber: item.lot.lot_number,
      yardId: item.lot.process.yard_id,
    }));
  });
}

function canNotifySender(client: PrismaClient, tenantId: string, { senderId, yardId }: Delivery): Promise<boolean> {
  return withTenantRls(client, tenantId, async (tx) => {
    const user = await tx.user.findFirst({
      where: { tenant_id: tenantId, id: senderId, status: "active" },
      select: { id: true },
    });
    if (!user) return false;
    const reach = await readEffectiveReachInTx(tx, { tenantId, userId: user.id });
    return canAccessRequiredYard(reach, yardId);
  });
}

export const notifySettledLotsAfterCommit: SettledLotNotifier = async (input) => {
  if (input.lotIds.length === 0 || env.CORE_SAAS_PERSISTENCE !== "prisma") return;
  const database = await import("../../database/prisma.js").catch(() => {
    warn({ tenantId: input.tenantId, lotIds: input.lotIds }, "auction.settled_notice.unavailable");
    return undefined;
  });
  if (database) await createPrismaSettledLotNotifier(database.prisma, createDefaultNotificationService)(input);
};
