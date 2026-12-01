import type { IbgeMunicipality, MunicipalityMatch } from "./geographic-code.match.js";
import { matchMunicipalityByNameAndUf } from "./geographic-code.match.js";

export type IbgeUf = {
  readonly code: string;
  readonly name: string;
  readonly uf: string;
};

export type NewGeographicCodeRow = {
  readonly kind: "MUNICIPIO" | "UF";
  readonly code: string;
  readonly name: string;
  readonly uf?: string;
  readonly version: string;
  readonly isAttended: boolean;
  readonly tenantId?: string;
};

export type GeographicHeldReason = "empty_code" | "extra_uf" | "name_mismatch";

export type HeldGeographicEntry = {
  readonly reason: GeographicHeldReason;
  readonly source: "cidades" | "uf_atendida";
  readonly name?: string;
  readonly uf?: string;
  readonly legacyCode?: string;
  readonly suggestion?: { readonly code: string; readonly name: string; readonly uf: string };
};

export type GeographicImportInput = {
  readonly municipalities: readonly IbgeMunicipality[];
  readonly ufs: readonly IbgeUf[];
  readonly attendedCities: readonly { readonly name: string; readonly uf: string; readonly cidCod?: string }[];
  readonly attendedUfs: readonly { readonly uf: string }[];
  readonly version: string;
};

export type GeographicImportResult = {
  readonly global: readonly NewGeographicCodeRow[];
  readonly attended: readonly NewGeographicCodeRow[];
  readonly held: readonly HeldGeographicEntry[];
};

// B-LEG-M12-01 — conversor puro do cadastro velho (cidades, cidades_ibge, unid_fed, uf_atendida)
// para o catálogo geográfico do ERP. Nunca descarta: o que não casa vai para a área de espera.
// Áreas de espera cobertas: cid_cod vazio sem casamento, uf_atendida 28×27 e grafia divergente.
export function importGeographicCatalog(input: GeographicImportInput): GeographicImportResult {
  const global: NewGeographicCodeRow[] = [];
  const attended: NewGeographicCodeRow[] = [];
  const held: HeldGeographicEntry[] = [];

  for (const municipality of input.municipalities) {
    global.push({
      kind: "MUNICIPIO",
      code: municipality.code,
      name: municipality.name,
      uf: municipality.uf,
      version: input.version,
      isAttended: false,
    });
  }

  const ufBySigla = new Map(input.ufs.map((uf) => [uf.uf.trim().toUpperCase(), uf]));
  for (const uf of input.ufs) {
    global.push({ kind: "UF", code: uf.code, name: uf.name, uf: uf.uf, version: input.version, isAttended: false });
  }

  for (const city of input.attendedCities) {
    const match = matchMunicipalityByNameAndUf(city.name, city.uf, input.municipalities);
    if (match.status === "exact") {
      attended.push({
        kind: "MUNICIPIO",
        code: match.municipality.code,
        name: city.name,
        uf: city.uf,
        version: input.version,
        isAttended: true,
      });
      continue;
    }

    // Área de espera: sem casamento exato. cid_cod SEMPRE vazio nas 11 do velho → empty_code;
    // grafia divergente com código de origem → name_mismatch. Ambos levam a sugestão fuzzy.
    held.push({
      reason: city.cidCod ? "name_mismatch" : "empty_code",
      source: "cidades",
      name: city.name,
      uf: city.uf,
      legacyCode: city.cidCod,
      suggestion: toSuggestion(match),
    });
  }

  for (const attendedUf of input.attendedUfs) {
    const uf = ufBySigla.get(attendedUf.uf.trim().toUpperCase());
    if (!uf) {
      held.push({ reason: "extra_uf", source: "uf_atendida", uf: attendedUf.uf });
      continue;
    }
    attended.push({
      kind: "UF",
      code: uf.code,
      name: uf.name,
      uf: uf.uf,
      version: input.version,
      isAttended: true,
    });
  }

  return { global, attended, held };
}

function toSuggestion(match: MunicipalityMatch): HeldGeographicEntry["suggestion"] {
  if (match.status !== "suggestion" || !match.suggestion) return undefined;
  const municipality = match.suggestion;
  return { code: municipality.code, name: municipality.name, uf: municipality.uf };
}

// A normalização é exposta para o teste de grafia divergente (acento/caixa não casa por si só).
export { normalizeGeographicName } from "./geographic-code.match.js";