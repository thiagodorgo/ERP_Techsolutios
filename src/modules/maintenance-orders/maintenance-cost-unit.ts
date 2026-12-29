import type { PrismaClient } from "@prisma/client";

import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { withTenantRls } from "../../database/rls.js";
import { readFleetCostFinanceInTx } from "../fleet-finance/fleet-cost-unit.js";
import type { FinancialUowContext } from "../financial-uow/financial-uow.js";
import { PrismaMaintenanceOrderItemRepository } from "./maintenance-order-item-prisma.repository.js";
import type { MaintenanceOrderItemRepository } from "./maintenance-order-item.repository.js";
import { PrismaMaintenanceOrderRepository } from "./maintenance-order-prisma.repository.js";
import type { MaintenanceOrderActorContext } from "./maintenance-order.types.js";
import type { MaintenanceOrderRepository } from "./maintenance-order.repository.js";

type MaintenanceCostWork<T> = (
  orders: MaintenanceOrderRepository,
  items: MaintenanceOrderItemRepository,
  finance?: FinancialUowContext,
  scope?: EffectiveUserAccessScope,
) => Promise<T>;

export interface MaintenanceCostUnit {
  run<T>(
    actor: MaintenanceOrderActorContext,
    orderIds: readonly string[],
    work: MaintenanceCostWork<T>,
  ): Promise<T>;
}

export class PrismaMaintenanceCostUnit implements MaintenanceCostUnit {
  constructor(private readonly prisma: PrismaClient) {}

  run<T>(actor: MaintenanceOrderActorContext, orderIds: readonly string[], work: MaintenanceCostWork<T>): Promise<T> {
    const { tenantId } = actor;
    return withTenantRls(this.prisma, actor.tenantId, async (tx) => {
      const { finance, scope } = await readFleetCostFinanceInTx(tx, this.prisma, actor);
      for (const orderId of [...orderIds].sort()) {
        await tx.$queryRaw`SELECT id FROM maintenance_orders WHERE tenant_id = ${tenantId}::uuid AND id = ${orderId}::uuid FOR NO KEY UPDATE`;
      }
      return work(new PrismaMaintenanceOrderRepository(tx), new PrismaMaintenanceOrderItemRepository(tx), finance, scope);
    });
  }
}
