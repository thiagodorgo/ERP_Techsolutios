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
export async function readCutoverDrain(store: CutoverAdmissionStore, tenantId: string) {
  if (await store.readMode(tenantId, "exclusive") !== "FROZEN_FOR_LOAD") {
    return { ready: false } as const;
  }
  const active = await store.count(tenantId);
  return { ready: active === 0n, active };
}
