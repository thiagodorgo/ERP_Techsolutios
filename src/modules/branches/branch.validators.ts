import { BRANCH_KINDS, BranchError, type BranchCompanyInput, type BranchKind } from "./branch.types.js";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function assertNonEmptyString(value: unknown, field: string, maxLength = 160): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) {
    throw new BranchError(400, "BRANCH_INVALID", "required_field", `${field} is required.`);
  }
  if (normalized.length > maxLength) {
    throw new BranchError(400, "BRANCH_INVALID", "field_too_long", `${field} must be at most ${maxLength} characters.`);
  }
  return normalized;
}

export function optionalString(value: unknown): string | undefined {
  const normalized = typeof value === "string" ? value.trim() : "";
  return normalized || undefined;
}

export function parseName(value: unknown): string {
  return assertNonEmptyString(value, "name", 160);
}

export function parseCode(value: unknown): string {
  return assertNonEmptyString(value, "code", 40);
}

// Status é texto livre curto (≤40); default "active". Soft-delete = status "inactive".
export function parseOptionalStatus(value: unknown): string | undefined {
  const normalized = optionalString(value);
  if (normalized === undefined) return undefined;
  if (normalized.length > 40) {
    throw new BranchError(400, "BRANCH_INVALID", "invalid_status", "status must be at most 40 characters.");
  }
  return normalized;
}

export function parseOptionalKind(value: unknown): BranchKind | undefined {
  const normalized = optionalString(value)?.toUpperCase();
  if (normalized === undefined) return undefined;
  if (!BRANCH_KINDS.includes(normalized as BranchKind)) {
    throw new BranchError(400, "BRANCH_INVALID", "invalid_kind", "kind must be FILIAL, SETOR or UOP.");
  }
  return normalized as BranchKind;
}

export function parseOptionalUuid(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return parseRequiredUuid(value, field);
}

export function parseNullableUuid(value: unknown, field: string): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  return parseRequiredUuid(value, field);
}

export function parseRequiredUuid(value: unknown, field: string): string {
  const normalized = assertNonEmptyString(value, field);
  if (!uuidPattern.test(normalized)) {
    throw new BranchError(400, "BRANCH_INVALID", "invalid_uuid", `${field} must be a valid UUID.`);
  }
  return normalized;
}

export function parseLimit(value: unknown): number {
  if (value === undefined || value === null || value === "") return 20;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new BranchError(400, "BRANCH_FILTER_INVALID", "invalid_limit", "limit must be between 1 and 100.");
  }
  return parsed;
}

export function parseOffset(value: unknown): number {
  if (value === undefined || value === null || value === "") return 0;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new BranchError(400, "BRANCH_FILTER_INVALID", "invalid_offset", "offset must be greater than or equal to zero.");
  }
  return parsed;
}

export function parseOptionalSearch(value: unknown): string | undefined {
  const search = optionalString(value);
  if (!search) return undefined;
  return search.slice(0, 120);
}


// ------------------------------------------------------------------------ B-LEG-M12-11 (dados da filial)

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UF = /^[A-Z]{2}$/;

/** Texto opcional: `undefined` = campo ausente (não mexe no PATCH), `null` = limpar, string = valor. */
export function parseOptionalCompanyText(value: unknown, field: string, max = 200): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") throw new BranchError(400, "BRANCH_INVALID", "invalid_field", `${field} must be text.`);
  const text = value.trim();
  if (text.length > max) throw new BranchError(400, "BRANCH_INVALID", "field_too_long", `${field} must be at most ${max} characters.`);
  return text === "" ? null : text;
}

export function parseOptionalCompanyEmail(value: unknown, field: string): string | null | undefined {
  const email = parseOptionalCompanyText(value, field, 254);
  if (email !== null && email !== undefined && !EMAIL.test(email)) {
    throw new BranchError(400, "BRANCH_INVALID", "invalid_field", `${field} is invalid.`);
  }
  return email;
}

export function parseOptionalPostalCode(value: unknown): string | null | undefined {
  const text = parseOptionalCompanyText(value, "postalCode", 9);
  if (text === null || text === undefined) return text;
  const digits = text.replace(/\D/g, "");
  if (digits.length !== 8) throw new BranchError(400, "BRANCH_INVALID", "invalid_field", "postalCode must have 8 digits.");
  return digits;
}

export function parseOptionalCityIbge(value: unknown): string | null | undefined {
  const text = parseOptionalCompanyText(value, "cityIbge", 7);
  if (text === null || text === undefined) return text;
  if (!/^\d{7}$/.test(text)) throw new BranchError(400, "BRANCH_INVALID", "invalid_field", "cityIbge must have 7 digits.");
  return text;
}

export function parseOptionalUf(value: unknown): string | null | undefined {
  const text = parseOptionalCompanyText(value, "state", 2);
  if (text === null || text === undefined) return text;
  const uf = text.toUpperCase();
  if (!UF.test(uf)) throw new BranchError(400, "BRANCH_INVALID", "invalid_field", "state must be a 2-letter UF.");
  return uf;
}

export function parseBranchCompanyInput(body: Record<string, unknown>): BranchCompanyInput {
  return {
    tradeName: parseOptionalCompanyText(body.tradeName, "tradeName", 200),
    stateRegistration: parseOptionalCompanyText(body.stateRegistration, "stateRegistration", 40),
    phone: parseOptionalCompanyText(body.phone, "phone", 30),
    postalCode: parseOptionalPostalCode(body.postalCode),
    street: parseOptionalCompanyText(body.street, "street", 200),
    number: parseOptionalCompanyText(body.number, "number", 20),
    complement: parseOptionalCompanyText(body.complement, "complement", 120),
    district: parseOptionalCompanyText(body.district, "district", 120),
    city: parseOptionalCompanyText(body.city, "city", 120),
    cityIbge: parseOptionalCityIbge(body.cityIbge),
    state: parseOptionalUf(body.state),
    contactName: parseOptionalCompanyText(body.contactName, "contactName", 200),
    contactEmail: parseOptionalCompanyEmail(body.contactEmail, "contactEmail"),
    contactPhone: parseOptionalCompanyText(body.contactPhone, "contactPhone", 30),
    accountantName: parseOptionalCompanyText(body.accountantName, "accountantName", 200),
    accountantEmail: parseOptionalCompanyEmail(body.accountantEmail, "accountantEmail"),
    accountantPhone: parseOptionalCompanyText(body.accountantPhone, "accountantPhone", 30),
  };
}
