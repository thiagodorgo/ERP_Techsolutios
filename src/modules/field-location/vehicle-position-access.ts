import type { Prisma, PrismaClient } from "@prisma/client";
import { withTenantRls } from "../../database/rls.js";
import { env } from "../../config/env.js";
import { normalizeModuleKeys } from "../platform/platform-modules.service.js";

type ContractReader = Pick<Prisma.TransactionClient, "tenant" | "tenantSubscription">;

/** Ativação externa após a guarda de retenção e validação jurídica; ausente ou inválida fecha. */
export function vehicleTrackingReleased(): boolean {
  return process.env.ERP_VEHICLE_TRACKING_ENABLED === "true";
}

export async function organizationShowsVehicles(tenantId: string, deps?: { prisma?: PrismaClient; reader?: ContractReader; now?: Date }): Promise<boolean> {
  try {
    if (!deps?.reader && !deps?.prisma && env.CORE_SAAS_PERSISTENCE !== "prisma") return false;
    const at = deps?.now ?? new Date();
    const read = async (tx: ContractReader): Promise<boolean> => {
      const tenant = await tx.tenant.findUnique({ where: { id: tenantId }, select: { modules: true } });
      const modules = normalizeModuleKeys(tenant?.modules);
      const hasBoth = ["vehicles", "telemetry"].every((key) => modules.includes(key));
      if (!hasBoth) return false;
      const subscription = await tx.tenantSubscription.findFirst({
        where: { tenant_id: tenantId, valid_from: { lte: at }, OR: [{ valid_to: null }, { valid_to: { gt: at } }] },
        orderBy: { valid_from: "desc" },
        select: { addons: { where: { tenant_id: tenantId, valid_from: { lte: at }, OR: [{ valid_to: null }, { valid_to: { gt: at } }], plan: { kind: "addon_tracking" } }, select: { id: true }, take: 1 } },
      });
      const contract = { subscriptionInForce: subscription !== null, trackingAddonInForce: (subscription?.addons.length ?? 0) > 0 };
      if (contract.subscriptionInForce && !contract.trackingAddonInForce) return false;
      return true;
    };
    if (deps?.reader) return await read(deps.reader);
    const client = deps?.prisma ?? (await import("../../database/prisma.js")).prisma;
    return await withTenantRls(client, tenantId, read);
  } catch { return false; }
}
