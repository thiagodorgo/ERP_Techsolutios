import type { PrismaClient } from "@prisma/client";

import { isUniqueViolationOf, PrismaInventoryRepository } from "../inventory/inventory-prisma.repository.js";
import { InventoryService } from "../inventory/inventory.service.js";
import { runStockTransaction, type StockRetryClock } from "../inventory/stock-retry.js";
import { PrismaMaintenanceOrderItemRepository } from "./maintenance-order-item-prisma.repository.js";
import { MaintenanceItemActionTakenError, type MaintenanceItemUnitOfWork } from "./maintenance-order.service.js";
import type { MaintenanceOrderActorContext } from "./maintenance-order.types.js";

const ACTION_INDEX = { name: "maintenance_order_items_client_action_key", columns: ["tenant_id", "client_action_id"] } as const;

export class PrismaMaintenanceItemUnit implements MaintenanceItemUnitOfWork {
  constructor(private readonly prisma: PrismaClient, private readonly retryClock?: StockRetryClock) {}

  async run<T>(actor: MaintenanceOrderActorContext, work: Parameters<MaintenanceItemUnitOfWork["run"]>[1]): Promise<T> {
    try {
      return await runStockTransaction(this.prisma, actor.tenantId, async (tx) => {
        const items = new PrismaMaintenanceOrderItemRepository(tx);
        const inventory = new PrismaInventoryRepository(tx);
        const stock = new InventoryService(inventory);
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
        ) as T;
      }, this.retryClock);
    } catch (error) {
      if (isUniqueViolationOf(error, ACTION_INDEX)) throw new MaintenanceItemActionTakenError();
      throw error;
    }
  }
}
