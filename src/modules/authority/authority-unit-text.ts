import { AuthorityCredentialError } from "./authority-credential.types.js";
import type { AuthorityUnit } from "./authority-unit.types.js";

export function normalizeUnitText(value: string): string {
  return value.normalize("NFC").trim().replace(/\s+/gu, " ").toLocaleLowerCase("pt-BR");
}

export type UnitTextPlan = {
  readonly agency: AuthorityUnit | undefined;
  readonly unit: AuthorityUnit | undefined;
  readonly mustCreateUnit: boolean;
  readonly mustFillYard: boolean;
};

// B-CRED-AUTORIDADE-LINK (P-CRED-1 = R1) — decide, sobre as unidades da organização lidas sob a trava, qual unidade o
// texto digitado aponta. A busca nunca sai do órgão digitado: a unidade é o que recorta o que a autoridade vê no portal.
export function planUnitText(
  units: readonly AuthorityUnit[],
  input: { readonly authorityName: string; readonly unitName: string; readonly yardId: string },
): UnitTextPlan {
  const agencyKey = normalizeUnitText(input.authorityName);
  const unitKey = normalizeUnitText(input.unitName);
  const agencies = units.filter(
    (unit) => unit.kind === "ORGAO" && unit.parentUnitId === null && unit.isActive && normalizeUnitText(unit.name) === agencyKey,
  );
  if (agencies.length > 1) throw agencyAmbiguous();
  const agency = agencies[0];
  if (!agency) return { agency: undefined, unit: undefined, mustCreateUnit: true, mustFillYard: false };

  const subtree = descendantsOf(units, agency.id);
  const unitMatches = units.filter((unit) => subtree.has(unit.id) && unit.isActive && normalizeUnitText(unit.name) === unitKey);
  if (unitMatches.length > 1) throw unitAmbiguous();
  const unit = unitMatches[0];
  if (!unit) return { agency, unit: undefined, mustCreateUnit: true, mustFillYard: false };
  if (unit.defaultYardId !== null && unit.defaultYardId !== input.yardId) throw unitYardConflict();
  return { agency, unit, mustCreateUnit: false, mustFillYard: unit.defaultYardId === null };
}

// As unidades abaixo do órgão, sem o próprio órgão. O conjunto de visitados é também a guarda de ciclo.
function descendantsOf(units: readonly AuthorityUnit[], rootId: string): ReadonlySet<string> {
  const found = new Set<string>();
  let frontier = [rootId];
  while (frontier.length > 0) {
    const next = units.filter((unit) => unit.parentUnitId !== null && frontier.includes(unit.parentUnitId) && unit.id !== rootId && !found.has(unit.id));
    next.forEach((unit) => found.add(unit.id));
    frontier = next.map((unit) => unit.id);
  }
  return found;
}

function agencyAmbiguous(): AuthorityCredentialError {
  return new AuthorityCredentialError(409, "AUTHORITY_UNIT_CONFLICT", "authority_agency_ambiguous", "More than one agency matches this name.");
}

function unitAmbiguous(): AuthorityCredentialError {
  return new AuthorityCredentialError(409, "AUTHORITY_UNIT_CONFLICT", "authority_unit_ambiguous", "More than one unit of this agency matches this name.");
}

export function unitYardConflict(): AuthorityCredentialError {
  return new AuthorityCredentialError(409, "AUTHORITY_UNIT_CONFLICT", "authority_unit_yard_conflict", "This unit is already served by another yard.");
}

export function unitCreateForbidden(): AuthorityCredentialError {
  return new AuthorityCredentialError(403, "FORBIDDEN", "authority_unit_create_forbidden", "The actor may not create authority units.");
}

export function unitUpdateForbidden(): AuthorityCredentialError {
  return new AuthorityCredentialError(403, "FORBIDDEN", "authority_unit_update_forbidden", "The actor may not update authority units.");
}

export function yardNotFound(): AuthorityCredentialError {
  return new AuthorityCredentialError(404, "YARD_NOT_FOUND", "yard_not_found", "Yard was not found.");
}

export function yardNotAvailable(): AuthorityCredentialError {
  return new AuthorityCredentialError(422, "AUTHORITY_INVALID", "yard_not_available", "Este pátio não está mais disponível. Escolha outro.");
}
