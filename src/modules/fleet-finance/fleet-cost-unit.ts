import type { Prisma, PrismaClient } from "@prisma/client";

import type { EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { createFinancialUowContextForTx } from "../financial-uow/financial-uow-prisma.js";
import type { FinancialUowContext } from "../financial-uow/financial-uow.js";
import { normalizeModuleKeys } from "../platform/platform-modules.service.js";

export async function readFleetCostFinanceInTx(
  tx: Prisma.TransactionClient,
  prisma: PrismaClient,
  { tenantId, userId }: { tenantId: string; userId: string },
): Promise<{ finance?: FinancialUowContext; scope?: EffectiveUserAccessScope }> {
  const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { modules: true } });
  if (!normalizeModuleKeys(tenant.modules).includes("finance")) return {};
  const finance = createFinancialUowContextForTx(tx, tenantId, prisma);
  const scope = await finance.lockActorYardScope(userId);
  return { finance, scope };
}
