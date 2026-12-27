import type { PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";

export type ExternalStatusProcess = {
  id: string;
  tenantId: string;
  serviceOrderId: string | null;
  vehiclePlate: string | null;
  status: string;
  voidedAt: Date | null;
  enteredAt: Date | null;
  yardId: string | null;
};

export type ExternalStatusOrder = {
  id: string;
  process: ExternalStatusProcess | null;
};

export interface ExternalStatusRepository {
  findOrder(tenantId: string, code: string): Promise<ExternalStatusOrder | null>;
  findYard(tenantId: string, yardId: string): Promise<{ name: string } | null>;
}

export class PrismaExternalStatusRepository implements ExternalStatusRepository {
  constructor(private readonly prisma: PrismaClient) {}

  findOrder(tenantId: string, code: string): Promise<ExternalStatusOrder | null> {
    return withTenantRls(this.prisma, tenantId, async (tx) => {
      const order = await tx.workOrder.findUnique({
        where: { tenant_id_code: { tenant_id: tenantId, code } },
        select: {
          id: true,
          impound_processes: {
            select: {
              id: true,
              tenant_id: true,
              service_order_id: true,
              vehicle_plate: true,
              status: true,
              voided_at: true,
              entered_at: true,
              yard_id: true,
            },
          },
        },
      });
      if (!order) return null;
      // A FK composta e o índice único parcial admitem uma passagem vinculada por OS.
      const [process] = order.impound_processes;
      if (!process) return { id: order.id, process: null };
      return {
        id: order.id,
        process: {
          id: process.id,
          tenantId: process.tenant_id,
          serviceOrderId: process.service_order_id,
          vehiclePlate: process.vehicle_plate,
          status: process.status,
          voidedAt: process.voided_at,
          enteredAt: process.entered_at,
          yardId: process.yard_id,
        },
      };
    });
  }

  findYard(tenantId: string, yardId: string): Promise<{ name: string } | null> {
    return withTenantRls(this.prisma, tenantId, (tx) => tx.yard.findUnique({
      where: { tenant_id_id: { tenant_id: tenantId, id: yardId } },
      select: { name: true },
    }));
  }
}
