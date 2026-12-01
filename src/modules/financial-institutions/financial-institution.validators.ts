import { FinancialInstitutionError } from "./financial-institution.types.js";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function normalizeFinancialInstitutionName(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function parseName(value: unknown): string {
  const normalized = normalizeFinancialInstitutionName(value);

  if (!normalized) {
    throw new FinancialInstitutionError(400, "FINANCIAL_INSTITUTION_INVALID", "required_field", "name is required.");
  }

  if (normalized.length > 160) {
    throw new FinancialInstitutionError(400, "FINANCIAL_INSTITUTION_INVALID", "field_too_long", "name must be at most 160 characters.");
  }

  return normalized;
}

export function parseOptionalAliases(value: unknown): readonly string[] | undefined {
  if (value === undefined || value === null) return undefined;

  if (!Array.isArray(value)) {
    throw new FinancialInstitutionError(400, "FINANCIAL_INSTITUTION_INVALID", "invalid_aliases", "aliases must be an array of names.");
  }

  const aliases = value.map((item, index) => {
    const normalized = normalizeFinancialInstitutionName(item);
    if (!normalized) {
      throw new FinancialInstitutionError(400, "FINANCIAL_INSTITUTION_INVALID", "invalid_alias", `aliases[${index}] must be a non-empty name.`);
    }
    if (normalized.length > 160) {
      throw new FinancialInstitutionError(400, "FINANCIAL_INSTITUTION_INVALID", "alias_too_long", `aliases[${index}] must be at most 160 characters.`);
    }
    return normalized;
  });

  return aliases.length > 0 ? aliases : undefined;
}

export function readOptionalBoolean(value: unknown): boolean | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;

  throw new FinancialInstitutionError(400, "FINANCIAL_INSTITUTION_INVALID", "invalid_boolean", "isActive must be a boolean.");
}

export function parseRequiredUuid(value: unknown, field: string): string {
  const normalized = typeof value === "string" ? value.trim() : "";

  if (!normalized) {
    throw new FinancialInstitutionError(400, "FINANCIAL_INSTITUTION_INVALID", "required_field", `${field} is required.`);
  }

  if (!uuidPattern.test(normalized)) {
    throw new FinancialInstitutionError(400, "FINANCIAL_INSTITUTION_INVALID", "invalid_uuid", `${field} must be a valid UUID.`);
  }

  return normalized;
}

export function parseLimit(value: unknown): number {
  if (value === undefined || value === null || value === "") return 20;
  const parsed = Number.parseInt(String(value), 10);

  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new FinancialInstitutionError(400, "FINANCIAL_INSTITUTION_FILTER_INVALID", "invalid_limit", "limit must be between 1 and 100.");
  }

  return parsed;
}

export function parseOffset(value: unknown): number {
  if (value === undefined || value === null || value === "") return 0;
  const parsed = Number.parseInt(String(value), 10);

  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new FinancialInstitutionError(400, "FINANCIAL_INSTITUTION_FILTER_INVALID", "invalid_offset", "offset must be greater than or equal to zero.");
  }

  return parsed;
}

export function parseOptionalSearch(value: unknown): string | undefined {
  const normalized = normalizeFinancialInstitutionName(value);
  if (!normalized) return undefined;

  return normalized.slice(0, 120);
}

