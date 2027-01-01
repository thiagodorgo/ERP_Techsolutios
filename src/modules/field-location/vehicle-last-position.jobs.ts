import type { PrismaClient } from "@prisma/client";
import { env } from "../../config/env.js";
import { withTenantRls } from "../../database/rls.js";
import { getDefaultJobQueue } from "../../infra/jobs/job.queue.js";
import type { JobHandler } from "../../infra/jobs/job.registry.js";
import { organizationShowsVehicles } from "./vehicle-position-access.js";

const DAY_MS = 24 * 60 * 60 * 1000;

export async function cleanupVehicleLastPositions(client: PrismaClient, now = new Date()): Promise<void> {
  const tenants = await client.tenant.findMany({ select: { id: true } });
  for (const tenant of tenants) {
    await withTenantRls(client, tenant.id, async tx => {
      const enabled = await organizationShowsVehicles(tenant.id, { reader: tx, now });
      await tx.$executeRaw`
        DELETE FROM vehicle_last_positions p
        WHERE p.tenant_id = ${tenant.id}::uuid AND (
          NOT ${enabled}::boolean OR p.fix_time <= ${new Date(now.getTime() - 90 * DAY_MS)}
          OR NOT EXISTS (SELECT 1 FROM vehicles v WHERE v.tenant_id = p.tenant_id AND v.id = p.vehicle_id AND v.is_active)
          OR NOT EXISTS (SELECT 1 FROM vehicle_tracking_bindings b WHERE b.tenant_id = p.tenant_id
            AND b.id = p.binding_id AND b.vehicle_id = p.vehicle_id AND b.valid_to IS NULL AND b.valid_from <= ${now})
          OR NOT EXISTS (SELECT 1 FROM tenants t WHERE t.id = p.tenant_id AND t.status = 'active')
        )`;
    });
  }
}

export function createVehiclePositionCleanupJobHandler(): JobHandler {
  return async () => {
    try {
      if (env.CORE_SAAS_PERSISTENCE === "prisma") {
        const { prisma } = await import("../../database/prisma.js");
        await cleanupVehicleLastPositions(prisma);
      }
    } finally { await enqueueInitialVehiclePositionCleanup(); }
  };
}

export async function enqueueInitialVehiclePositionCleanup(): Promise<void> {
  await getDefaultJobQueue().enqueue("vehicle-positions.cleanup", {}, { delayMs: DAY_MS });
}
