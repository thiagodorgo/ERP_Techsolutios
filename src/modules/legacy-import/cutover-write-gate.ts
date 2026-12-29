import { CutoverInProgress } from "./cutover-work.js";
import type { CutoverIdentity } from "./cutover-origins.js";
import type { Prisma } from "@prisma/client";
import { acquireScopedTransactionLock } from "../../database/financial-period-lock.js";

export function cutoverLockKey(tenantId: string): string {
  return "legacy_cutover:" + tenantId.toLowerCase();
}

type CutoverWritePolicy = CutoverIdentity & {
  readonly import_batch_id: string;
  readonly t0: string | null;
  readonly prepared_at: Date | null;
  readonly observed_at: Date;
  readonly policy_version: number;
  readonly operational_mode: string;
  readonly phase: string;
};

export function blocksSettlement(state: Pick<CutoverWritePolicy, "phase" | "operational_mode"> | null): boolean {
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
    SELECT operational_mode, phase, t0, prepared_at, clock_timestamp() AS observed_at, policy_version,
           import_batch_id, batch_ref, snapshot_sha256, manifest_sha256,
           approved_head, contract_version, transformer_version
    FROM public.legacy_cutover_states
    WHERE tenant_id = ${tenantId}::uuid AND is_current
  `;
  if (!state) return null;
  const beforeFreeze = state.operational_mode === "PRE_FREEZE" || state.operational_mode === "PREPARING";
  if (beforeFreeze ? state.t0 !== null : !state.t0 || !Number.isFinite(Date.parse(state.t0))) {
    throw new CutoverInProgress();
  }
  return state;
}

export async function observeCutover(tx: Prisma.TransactionClient, tenantId: string): Promise<boolean> {
  return blocksSettlement(await readCutoverPolicy(tx, tenantId, "shared"));
}
