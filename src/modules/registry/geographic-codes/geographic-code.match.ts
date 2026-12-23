// B-LEG-M12-01 — casamento do sistema velho com o catálogo IBGE. A regra do velho é nome+UF EXATO
// (sem casar grafia diferente); grafia divergente vira sugestão para a área de espera, nunca código.
export type IbgeMunicipality = {
  readonly code: string;
  readonly name: string;
  readonly uf: string;
};

export type MunicipalityMatch =
  | { readonly status: "exact"; readonly municipality: IbgeMunicipality }
  | { readonly status: "suggestion"; readonly suggestion: IbgeMunicipality | null };

export function normalizeGeographicName(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();
}

// Nome EXATO do velho (usuarios-acesso-042): mesma UF e mesmo nome, insensível a caixa, mas
// SENSÍVEL a acento — grafia divergente ("Sao Paulo" ≠ "São Paulo") vai para a área de espera,
// nunca vira código. A normalização sem acento fica só para a sugestão fuzzy.
function exactName(value: string): string {
  return value.trim().toLowerCase();
}

export function matchMunicipalityByNameAndUf(
  name: string,
  uf: string,
  catalog: readonly IbgeMunicipality[],
): MunicipalityMatch {
  const normalizedUf = uf.trim().toUpperCase();
  const targetName = exactName(name);

  const exact = catalog.find(
    (municipality) => municipality.uf === normalizedUf && exactName(municipality.name) === targetName,
  );
  if (exact) return { status: "exact", municipality: exact };

  const normalizedName = normalizeGeographicName(name);

  // Sugestão fuzzy: mesma UF e maior sobreposição de prefixo com o nome digitado (ordem estável do catálogo).
  const sameUf = catalog.filter((municipality) => municipality.uf === normalizedUf);
  let suggestion: IbgeMunicipality | null = null;
  let bestScore = 0;
  for (const municipality of sameUf) {
    const score = commonPrefixLength(normalizedName, normalizeGeographicName(municipality.name));
    if (score > bestScore) {
      bestScore = score;
      suggestion = municipality;
    }
  }
  return { status: "suggestion", suggestion };
}

function commonPrefixLength(left: string, right: string): number {
  const max = Math.min(left.length, right.length);
  let count = 0;
  while (count < max && left[count] === right[count]) count += 1;
  return count;
}