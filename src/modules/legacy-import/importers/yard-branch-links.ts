// B-PATIO-FILIAL-OBRIGATORIA F2 — planejador puro: só o pátio cuja filial é a do de-para entra no mapa da carga.
export type LegacyYardBranchHeld = {
  readonly sourceKey: string;
  readonly reason: "patio_sem_correspondencia" | "filial_divergente";
};

export type LegacyMappedYard = { readonly yardId: string; readonly branchId: string | null };

export function planLegacyYardBranchLinks(input: {
  readonly patios: readonly Readonly<Record<string, unknown>>[];
  readonly sourceOrganizationMap: Readonly<Record<string, string>>;
  readonly mappedYards: ReadonlyMap<string, LegacyMappedYard>;
}): { readonly yardMap: ReadonlyMap<string, string>; readonly held: readonly LegacyYardBranchHeld[] } {
  const yardMap = new Map<string, string>();
  const held: LegacyYardBranchHeld[] = [];
  for (const row of input.patios) {
    const sourceKey = String(row.pa_id ?? "").trim();
    const found = input.mappedYards.get(sourceKey);
    if (!found) {
      held.push({ sourceKey, reason: "patio_sem_correspondencia" });
      continue;
    }
    // O identificador de filial compara sem diferença de maiúscula e minúscula.
    const mapped = { yardId: found.yardId, branchId: found.branchId?.toLowerCase() ?? null };
    const expected = input.sourceOrganizationMap[String(row.pa_empresa ?? "").trim()]?.toLowerCase();
    if (!mapped.branchId || mapped.branchId !== expected) {
      held.push({ sourceKey, reason: "filial_divergente" });
      continue;
    }
    yardMap.set(sourceKey, mapped.yardId);
  }
  return { yardMap, held };
}
