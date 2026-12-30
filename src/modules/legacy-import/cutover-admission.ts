export type CutoverAdmissionEdge = "http" | "job" | "dispatch";

/** Todas as operações de uma instância usam o mesmo executor transacional. */
export interface CutoverAdmissionStore {
  readMode(tenantId: string, lock: "shared" | "exclusive"): Promise<string | undefined>;
  insert(tenantId: string, id: string, edge: CutoverAdmissionEdge): Promise<void>;
  count(tenantId: string): Promise<bigint>;
}

export async function admitCutoverWork(
  store: CutoverAdmissionStore,
  tenantId: string,
  id: string,
  edge: CutoverAdmissionEdge,
): Promise<string | null | undefined> {
  const mode = await store.readMode(tenantId, "shared");
  // null: fluxo normal sem baixa. undefined: recusa. Só PREPARING gera recibo.
  if (mode === undefined || mode === "PRE_FREEZE" || mode === "OPEN") return null;
  if (mode !== "PREPARING") return undefined;
  await store.insert(tenantId, id, edge);
  return id;
}

/** A carga consulta no mesmo executor que vai gravar e conserva a trava até o commit. */
export async function readCutoverDrain(
  store: CutoverAdmissionStore,
  tenantId: string,
  frozenMode: "FROZEN_FOR_LOAD" | "FROZEN_FOR_ROLLBACK" = "FROZEN_FOR_LOAD",
) {
  if (await store.readMode(tenantId, "exclusive") !== frozenMode) {
    return { ready: false } as const;
  }
  const active = await store.count(tenantId);
  return { ready: active === 0n, active };
}
/** Evidência do servidor, lida sob a trava exclusiva da organização. */
export type CutoverPreparation = {
  readonly mode: string;
  readonly preparedAtMs: number;
  readonly nowMs: number;
  readonly maximumLifetimeMs?: number;
  readonly previousJobs?: number;
  readonly previousDispatches?: number;
};

function validLifetime(value: number | undefined): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value > 0;
}

export function freezeBlocker(evidence: CutoverPreparation) {
  const { mode, preparedAtMs, nowMs, maximumLifetimeMs, previousJobs, previousDispatches } = evidence;
  if (mode !== "PREPARING") return "cutover_not_preparing";
  if (!validLifetime(maximumLifetimeMs)) return "cutover_lifetime_unverified";
  if (!Number.isSafeInteger(preparedAtMs) || !Number.isSafeInteger(nowMs) ||
      preparedAtMs < 0 || nowMs - preparedAtMs <= maximumLifetimeMs) return "cutover_preparation_pending";
  if (previousJobs === undefined || previousDispatches === undefined ||
      !Number.isSafeInteger(previousJobs) || !Number.isSafeInteger(previousDispatches) ||
      previousJobs < 0 || previousDispatches < 0) return "cutover_previous_work_unverified";
  if (previousJobs > 0 || previousDispatches > 0) return "cutover_previous_work_pending";
  return undefined;
}

export type CutoverWorkReference = {
  readonly id: string;
  readonly edge: CutoverAdmissionEdge;
  readonly admittedAtMs: number;
};

/** Identifica pendências para o técnico sem alterar a admissão ou liberar a carga. */
export function stuckCutoverWork(rows: readonly CutoverWorkReference[], nowMs: number, maximumLifetimeMs?: number) {
  if (!validLifetime(maximumLifetimeMs)) throw new Error("cutover_lifetime_unverified");
  if (!Number.isSafeInteger(nowMs) || rows.some(({ admittedAtMs }) =>
    !Number.isSafeInteger(admittedAtMs) || admittedAtMs < 0 || admittedAtMs > nowMs)) {
    throw new Error("cutover_admission_time_invalid");
  }
  return rows.filter(({ admittedAtMs }) => nowMs - admittedAtMs > maximumLifetimeMs);
}
