import { TowDriverError } from "./tow-driver.types.js";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function assertNonEmptyString(value: unknown, field: string, maxLength = 160): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) {
    throw new TowDriverError(400, "TOW_DRIVER_INVALID", "required_field", `${field} is required.`);
  }
  if (normalized.length > maxLength) {
    throw new TowDriverError(400, "TOW_DRIVER_INVALID", "field_too_long", `${field} must be at most ${maxLength} characters.`);
  }
  return normalized;
}

export function optionalString(value: unknown): string | undefined {
  const normalized = typeof value === "string" ? value.trim() : "";
  return normalized || undefined;
}

function parseOptionalBounded(value: unknown, field: string, maxLength: number): string | undefined {
  const normalized = optionalString(value);
  if (normalized === undefined) return undefined;
  if (normalized.length > maxLength) {
    throw new TowDriverError(400, "TOW_DRIVER_INVALID", `invalid_${field}`, `${field} must be at most ${maxLength} characters.`);
  }
  return normalized;
}

export function parseOptionalFullName(value: unknown): string | undefined {
  return parseOptionalBounded(value, "fullName", 160);
}

export function parseRequiredFullName(value: unknown): string {
  return assertNonEmptyString(value, "fullName");
}

// B-CADASTROS-COMPLETOS (F7): guincheiro só nasce com nome, prestador e pátio (D-DONO-2212-NADA-NASCE-INCOMPLETO).
// Falta algum → 422 `tow_driver_incomplete` com a lista dos campos que faltam. O pátio é de lotação (não limita entrega).
export function assertTowDriverComplete(
  fullName: unknown,
  supplierId: unknown,
  yardId: unknown,
): { readonly fullName: string; readonly supplierId: string; readonly yardId: string } {
  const missing: string[] = [];
  if (!optionalString(fullName)) missing.push("full_name");
  if (!optionalString(supplierId)) missing.push("supplier_id");
  if (!optionalString(yardId)) missing.push("yard_id");
  if (missing.length > 0) {
    throw new TowDriverError(422, "tow_driver_incomplete", "missing_required_fields", `tow driver requires: ${missing.join(", ")}.`);
  }
  return {
    fullName: parseRequiredFullName(fullName),
    supplierId: parseRequiredUuid(supplierId, "supplierId"),
    yardId: parseRequiredUuid(yardId, "yardId"),
  };
}

export function parseRequiredUuid(value: unknown, field: string): string {
  const normalized = assertNonEmptyString(value, field);
  if (!uuidPattern.test(normalized)) {
    throw new TowDriverError(400, "TOW_DRIVER_INVALID", "invalid_uuid", `${field} must be a valid UUID.`);
  }
  return normalized;
}

export function parseOptionalUuid(value: unknown, field: string): string | undefined {
  const normalized = optionalString(value);
  if (!normalized) return undefined;
  if (!uuidPattern.test(normalized)) {
    throw new TowDriverError(400, "TOW_DRIVER_INVALID", "invalid_uuid", `${field} must be a valid UUID.`);
  }
  return normalized;
}

export function readOptionalBoolean(value: unknown): boolean | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new TowDriverError(400, "TOW_DRIVER_INVALID", "invalid_boolean", "isActive must be a boolean.");
}

export function parseLimit(value: unknown): number {
  if (value === undefined || value === null || value === "") return 20;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new TowDriverError(400, "TOW_DRIVER_FILTER_INVALID", "invalid_limit", "limit must be between 1 and 100.");
  }
  return parsed;
}

export function parseOffset(value: unknown): number {
  if (value === undefined || value === null || value === "") return 0;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new TowDriverError(400, "TOW_DRIVER_FILTER_INVALID", "invalid_offset", "offset must be greater than or equal to zero.");
  }
  return parsed;
}

export function parseOptionalSearch(value: unknown): string | undefined {
  const search = optionalString(value);
  if (!search) return undefined;
  return search.slice(0, 120);
}
