import type { PrismaClient } from "@prisma/client";
import { z } from "zod";

import { withTenantRls } from "../../database/rls.js";
import type { PayoutPlatformMarginRuleView } from "./payout-platform-margin.service.js";

const organizationIdSchema = z.string().uuid();

export async function readPublishedPlatformMarginRules(
  organizationId: string,
  client?: PrismaClient,
): Promise<readonly PayoutPlatformMarginRuleView[] | null> {
  if (!organizationIdSchema.safeParse(organizationId).success) return null;

  const db = client ?? (await import("../../database/prisma.js")).prisma;
  return withTenantRls(db, organizationId, async (tx) => {
    const organization = await tx.tenant.findUnique({
      where: { id: organizationId },
      select: { id: true },
    });
    if (!organization) return null;

    const rows = await tx.payoutPlatformMarginRule.findMany({
      where: { tenant_id: organizationId, status: "ACTIVE" },
      select: {
        id: true,
        version: true,
        percentage: true,
        effective_from: true,
        effective_to: true,
        reason: true,
        contract_approved_at: true,
      },
    });
    return rows.map((row) => ({
      id: row.id,
      version: row.version,
      status: "ACTIVE" as const,
      percentage: row.percentage.toFixed(6),
      effectiveFrom: row.effective_from,
      effectiveTo: row.effective_to,
      reason: row.reason,
      contractApprovedAt: row.contract_approved_at,
    }));
  });
}
