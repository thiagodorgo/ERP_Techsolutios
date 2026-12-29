import type { PrismaClient } from "@prisma/client";

const planCodes = (tenantId: string) => ({
  base: `field-location-base-${tenantId}`,
  addon: `field-location-tracking-${tenantId}`,
});

/** Contrato real para os testes de leitura que semeiam posições do rastreador. */
export async function seedFleetTrackingFixture(admin: PrismaClient, tenantId: string): Promise<void> {
  const codes = planCodes(tenantId);
  const validFrom = new Date("2026-01-01T00:00:00Z");
  await admin.$transaction(async (tx) => {
    const { modules } = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { modules: true } });
    await tx.tenant.update({
      where: { id: tenantId },
      data: { modules: [...new Set([...modules, "vehicles", "telemetry"])] },
    });
    const base = await tx.subscriptionPlan.create({
      data: { code: codes.base, kind: "base", name: "Plano de teste de localização" },
    });
    const addon = await tx.subscriptionPlan.create({
      data: { code: codes.addon, kind: "addon_tracking", name: "Rastreamento de teste de localização" },
    });
    const subscription = await tx.tenantSubscription.create({
      data: { tenant_id: tenantId, plan_id: base.id, valid_from: validFrom },
    });
    await tx.tenantSubscriptionAddon.create({
      data: { tenant_id: tenantId, subscription_id: subscription.id, plan_id: addon.id, valid_from: validFrom },
    });
  });
}

export async function clearFleetTrackingFixture(admin: PrismaClient, tenantId: string): Promise<void> {
  const codes = planCodes(tenantId);
  await admin.$transaction(async (tx) => {
    await tx.tenantSubscriptionAddon.deleteMany({ where: { tenant_id: tenantId, plan: { code: codes.addon } } });
    await tx.tenantSubscription.deleteMany({ where: { tenant_id: tenantId, plan: { code: codes.base } } });
    await tx.subscriptionPlan.deleteMany({ where: { code: { in: [codes.addon, codes.base] } } });
  });
}
