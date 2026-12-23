import { VEHICLE_CATEGORIES, type VehicleCategory, VehicleTypeError } from "./vehicle-types.types.js";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function assertNonEmptyString(value: unknown, field: string, maxLength = 80): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) {
    throw new VehicleTypeError(400, "VEHICLE_TYPE_INVALID", "required_field", `${field} is required.`);
  }
  if (normalized.length > maxLength) {
    throw new VehicleTypeError(400, "VEHICLE_TYPE_INVALID", "field_too_long", `${field} must be at most ${maxLength} characters.`);
  }
  return normalized;
}

export function optionalString(value: unknown): string | undefined {
  const normalized = typeof value === "string" ? value.trim() : "";
  return normalized || undefined;
}

export function parseName(value: unknown): string {
  return assertNonEmptyString(value, "name", 80);
}

// Categoria FIXA (D-MIG-TIPOS-VEICULO-A-E-B). Normaliza para o app-code em maiúsculas e valida
// contra a fonte única VEHICLE_CATEGORIES — nada de string livre no cadastro de tipos.
export function parseCategory(value: unknown): VehicleCategory {
  const normalized = optionalString(value)?.toUpperCase();
  if (!normalized || !(VEHICLE_CATEGORIES as readonly string[]).includes(normalized)) {
    throw new VehicleTypeError(400, "VEHICLE_TYPE_INVALID", "invalid_category", `category must be one of: ${VEHICLE_CATEGORIES.join(", ")}.`);
  }
  return normalized as VehicleCategory;
}

export function parseOptionalCategory(value: unknown): VehicleCategory | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return parseCategory(value);
}

export function parseOptionalDescription(value: unknown): string | undefined {
  const normalized = optionalString(value);
  if (normalized === undefined) return undefined;
  if (normalized.length > 500) {
    throw new VehicleTypeError(400, "VEHICLE_TYPE_INVALID", "invalid_description", "description must be at most 500 characters.");
  }
  return normalized;
}

export function readOptionalBoolean(value: unknown): boolean | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new VehicleTypeError(400, "VEHICLE_TYPE_INVALID", "invalid_boolean", "isActive must be a boolean.");
}

export function parseRequiredUuid(value: unknown, field: string): string {
  const normalized = assertNonEmptyString(value, field);
  if (!uuidPattern.test(normalized)) {
    throw new VehicleTypeError(400, "VEHICLE_TYPE_INVALID", "invalid_uuid", `${field} must be a valid UUID.`);
  }
  return normalized;
}

export function parseLimit(value: unknown): number {
  if (value === undefined || value === null || value === "") return 20;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new VehicleTypeError(400, "VEHICLE_TYPE_FILTER_INVALID", "invalid_limit", "limit must be between 1 and 100.");
  }
  return parsed;
}

export function parseOffset(value: unknown): number {
  if (value === undefined || value === null || value === "") return 0;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new VehicleTypeError(400, "VEHICLE_TYPE_FILTER_INVALID", "invalid_offset", "offset must be greater than or equal to zero.");
  }
  return parsed;
}

export function parseOptionalSearch(value: unknown): string | undefined {
  const search = optionalString(value);
  if (!search) return undefined;
  return search.slice(0, 120);
}