import type { Prisma } from "@prisma/client";
import { acquireScopedTransactionLock } from "../../database/financial-period-lock.js";

export function cutoverLockKey(tenantId: string): string {
  return "legacy_cutover:" + tenantId.toLowerCase();
}

export function blocksSettlement(state: { phase: string; t0: string | null } | null): boolean {
  return state?.phase === "BEFORE_OPEN" && state.t0 != null;
}

export async function observeCutover(tx: Prisma.TransactionClient, tenantId: string): Promise<boolean> {
  await acquireScopedTransactionLock(tx, cutoverLockKey(tenantId), "shared");
  const state = await tx.legacyCutoverState.findFirst({
    where: { tenant_id: tenantId, is_current: true },
    select: { phase: true, t0: true },
  });
  return blocksSettlement(state);
}
