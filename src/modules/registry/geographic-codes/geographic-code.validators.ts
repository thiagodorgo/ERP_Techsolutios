import { GEOGRAPHIC_KINDS, GeographicCodeError, type GeographicKind } from "./geographic-code.types.js";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ufPattern = /^[A-Z]{2}$/;
const municipalityCodePattern = /^[0-9]{7}$/;
const ufCodePattern = /^[0-9]{2}$/;

export function parseKind(value: unknown): GeographicKind {
  const normalized = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!GEOGRAPHIC_KINDS.includes(normalized as GeographicKind)) {
    throw new GeographicCodeError(400, "GEO_INVALID", "invalid_kind", "kind must be MUNICIPIO or UF.");
  }
  return normalized as GeographicKind;
}

export function parseCode(kind: GeographicKind, value: unknown): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  const valid = kind === "MUNICIPIO" ? municipalityCodePattern.test(normalized) : ufCodePattern.test(normalized);
  if (!valid) {
    const digits = kind === "MUNICIPIO" ? 7 : 2;
    throw new GeographicCodeError(400, "GEO_INVALID", "invalid_code", `code must have exactly ${digits} digits for ${kind}.`);
  }
  return normalized;
}

export function parseName(value: unknown): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) {
    throw new GeographicCodeError(400, "GEO_INVALID", "required_field", "name is required.");
  }
  if (normalized.length > 160) {
    throw new GeographicCodeError(400, "GEO_INVALID", "field_too_long", "name must be at most 160 characters.");
  }
  return normalized;
}

export function parseUf(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const normalized = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!normalized) return undefined;
  if (!ufPattern.test(normalized)) {
    throw new GeographicCodeError(400, "GEO_INVALID", "invalid_uf", "uf must be a 2-letter uppercase sigla.");
  }
  return normalized;
}

export function parseVersion(value: unknown): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) {
    throw new GeographicCodeError(400, "GEO_INVALID", "required_field", "version is required.");
  }
  if (normalized.length > 64) {
    throw new GeographicCodeError(400, "GEO_INVALID", "field_too_long", "version must be at most 64 characters.");
  }
  return normalized;
}

export function readOptionalBoolean(value: unknown): boolean | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new GeographicCodeError(400, "GEO_INVALID", "invalid_boolean", "isAttended must be a boolean.");
}

export function parseRequiredUuid(value: unknown, field: string): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!uuidPattern.test(normalized)) {
    throw new GeographicCodeError(400, "GEO_INVALID", "invalid_uuid", `${field} must be a valid UUID.`);
  }
  return normalized;
}

export function parseLimit(value: unknown): number {
  if (value === undefined || value === null || value === "") return 20;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new GeographicCodeError(400, "GEO_FILTER_INVALID", "invalid_limit", "limit must be between 1 and 100.");
  }
  return parsed;
}

export function parseOffset(value: unknown): number {
  if (value === undefined || value === null || value === "") return 0;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new GeographicCodeError(400, "GEO_FILTER_INVALID", "invalid_offset", "offset must be greater than or equal to zero.");
  }
  return parsed;
}

export function parseOptionalSearch(value: unknown): string | undefined {
  const search = typeof value === "string" ? value.trim() : "";
  return search ? search.slice(0, 120) : undefined;
}