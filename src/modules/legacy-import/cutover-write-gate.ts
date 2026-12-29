import type { Prisma } from "@prisma/client";
import { acquireScopedTransactionLock } from "../../database/financial-period-lock.js";

export function cutoverLockKey(tenantId: string): string {
  return "legacy_cutover:" + tenantId.toLowerCase();
}

type CutoverWritePolicy = {
  readonly operational_mode: string;
  readonly phase: string;
};

export function blocksSettlement(state: CutoverWritePolicy | null): boolean {
  return state !== null
    && !((state.operational_mode === "PRE_FREEZE" || state.operational_mode === "PREPARING")
      && state.phase === "BEFORE_OPEN")
    && !(state.operational_mode === "OPEN" && state.phase === "AFTER_OPEN");
}

export async function readCutoverPolicy(
  tx: Prisma.TransactionClient,
  tenantId: string,
  lock: "shared" | "exclusive",
): Promise<CutoverWritePolicy | null> {
  await acquireScopedTransactionLock(tx, cutoverLockKey(tenantId), lock);
  const [state] = await tx.$queryRaw<CutoverWritePolicy[]>`
    SELECT operational_mode, phase
    FROM public.legacy_cutover_states
    WHERE tenant_id = ${tenantId}::uuid AND is_current
  `;
  return state ?? null;
}

export async function observeCutover(tx: Prisma.TransactionClient, tenantId: string): Promise<boolean> {
  return blocksSettlement(await readCutoverPolicy(tx, tenantId, "shared"));
}
