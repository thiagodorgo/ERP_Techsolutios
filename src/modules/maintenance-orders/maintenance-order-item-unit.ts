import type { PrismaClient } from "@prisma/client";

import { isUniqueViolationOf, PrismaInventoryRepository } from "../inventory/inventory-prisma.repository.js";
import { InventoryService } from "../inventory/inventory.service.js";
import { runStockTransaction, type StockRetryClock } from "../inventory/stock-retry.js";
import { PrismaMaintenanceOrderItemRepository } from "./maintenance-order-item-prisma.repository.js";
import { MaintenanceItemActionTakenError, type MaintenanceItemUnitOfWork } from "./maintenance-order.service.js";
import type { MaintenanceOrderActorContext, MaintenanceStatus } from "./maintenance-order.types.js";

const ACTION_INDEX = { name: "maintenance_order_items_client_action_key", columns: ["tenant_id", "client_action_id"] } as const;

export class PrismaMaintenanceItemUnit implements MaintenanceItemUnitOfWork {
  constructor(private readonly prisma: PrismaClient, private readonly retryClock?: StockRetryClock) {}

  async run<T>(actor: MaintenanceOrderActorContext, orderId: string, work: Parameters<MaintenanceItemUnitOfWork["run"]>[2]): Promise<T> {
    try {
      return await runStockTransaction(this.prisma, actor.tenantId, async (tx) => {
        const items = new PrismaMaintenanceOrderItemRepository(tx);
        const inventory = new PrismaInventoryRepository(tx);
        const stock = new InventoryService(inventory);
        // A trava da ordem precede a do estoque e coincide com a trava da conclusão.
        const lockedOrder = await tx.$queryRaw<Array<{ status: MaintenanceStatus }>>`SELECT status FROM maintenance_orders WHERE tenant_id = ${actor.tenantId}::uuid AND id = ${orderId}::uuid FOR NO KEY UPDATE`;
        return await work(
          items,
          async (input) => {
            await stock.createExitForSource(actor, {
              sourceType: "maintenance_item", sourceId: input.sourceId, itemId: input.stockItemId,
              quantity: input.quantity, vehicleId: input.vehicleId,
            });
          },
          async (id) => { await stock.removeExitForSource(actor, "maintenance_item", id); },
          (itemId) => inventory.lockItemBeforeConsumerInsert(actor.tenantId, itemId),
          lockedOrder[0]?.status,
          async (id) => Boolean(await stock.findExitBySource(actor, "maintenance_item", id)),
        ) as T;
      }, this.retryClock);
    } catch (error) {
      if (isUniqueViolationOf(error, ACTION_INDEX)) throw new MaintenanceItemActionTakenError();
      throw error;
    }
  }
}
