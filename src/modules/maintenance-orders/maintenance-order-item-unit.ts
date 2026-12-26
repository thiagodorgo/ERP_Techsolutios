import type { PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../database/rls.js";
import { isUniqueViolationOf, mapTransientDbFailure, PrismaInventoryRepository } from "../inventory/inventory-prisma.repository.js";
import { InventoryService } from "../inventory/inventory.service.js";
import { stockBusyError } from "../inventory/inventory.types.js";
import { PrismaMaintenanceOrderItemRepository } from "./maintenance-order-item-prisma.repository.js";
import { MaintenanceItemActionTakenError, type MaintenanceItemUnitOfWork } from "./maintenance-order.service.js";
import type { MaintenanceOrderActorContext } from "./maintenance-order.types.js";

const ACTION_INDEX = { name: "maintenance_order_items_client_action_key", columns: ["tenant_id", "client_action_id"] } as const;

export class PrismaMaintenanceItemUnit implements MaintenanceItemUnitOfWork {
  constructor(private readonly prisma: PrismaClient) {}

  async run<T>(actor: MaintenanceOrderActorContext, work: Parameters<MaintenanceItemUnitOfWork["run"]>[1]): Promise<T> {
    try {
      return await withTenantRls(this.prisma, actor.tenantId, async (tx) => {
        const items = new PrismaMaintenanceOrderItemRepository(tx);
        const stock = new InventoryService(new PrismaInventoryRepository(tx));
        return await work(items, async (input) => {
          await stock.createExitForSource(actor, {
            sourceType: "maintenance_item", sourceId: input.sourceId, itemId: input.stockItemId,
            quantity: input.quantity, vehicleId: input.vehicleId,
          });
        }, async (id) => { await stock.removeExitForSource(actor, "maintenance_item", id); }) as T;
      });
    } catch (error) {
      if (isUniqueViolationOf(error, ACTION_INDEX)) throw new MaintenanceItemActionTakenError();
      throw mapTransientDbFailure(error, stockBusyError);
    }
  }
}
