import type { PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../database/rls.js";
import { env } from "../../config/env.js";
import { normalizeModuleKeys } from "../platform/platform-modules.service.js";

export async function organizationShowsVehicles(tenantId: string, deps?: { prisma: PrismaClient; now?: Date }): Promise<boolean> {
  try {
    if (!deps && env.CORE_SAAS_PERSISTENCE !== "prisma") return false;
    const client = deps?.prisma ?? (await import("../../database/prisma.js")).prisma;
    const at = deps?.now ?? new Date();
    return await withTenantRls(client, tenantId, async (tx) => {
      const tenant = await tx.tenant.findUnique({ where: { id: tenantId }, select: { modules: true } });
      const modules = normalizeModuleKeys(tenant?.modules);
      if (!modules.includes("vehicles") || !modules.includes("telemetry")) return false;
      const subscription = await tx.tenantSubscription.findFirst({
        where: { tenant_id: tenantId, valid_from: { lte: at }, OR: [{ valid_to: null }, { valid_to: { gt: at } }] },
        orderBy: { valid_from: "desc" },
        select: { addons: { where: { tenant_id: tenantId, valid_from: { lte: at }, OR: [{ valid_to: null }, { valid_to: { gt: at } }], plan: { kind: "addon_tracking" } }, select: { id: true }, take: 1 } },
      });
      return subscription === null || subscription.addons.length > 0;
    });
  } catch { return false; }
}
