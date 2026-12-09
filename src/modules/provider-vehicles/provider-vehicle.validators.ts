import { PROVIDER_VEHICLE_KINDS, ProviderVehicleError } from "./provider-vehicle.types.js";
import type { ProviderVehicleKind } from "./provider-vehicle.types.js";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// Placa normalizada: maiúsculas, apenas letras e dígitos, 7 caracteres (padrão brasileiro Mercosul/antigo).
const platePattern = /^[A-Z0-9]{7}$/;

export function assertNonEmptyString(value: unknown, field: string, maxLength = 160): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) {
    throw new ProviderVehicleError(400, "PROVIDER_VEHICLE_INVALID", "required_field", `${field} is required.`);
  }
  if (normalized.length > maxLength) {
    throw new ProviderVehicleError(400, "PROVIDER_VEHICLE_INVALID", "field_too_long", `${field} must be at most ${maxLength} characters.`);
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
    throw new ProviderVehicleError(400, "PROVIDER_VEHICLE_INVALID", `invalid_${field}`, `${field} must be at most ${maxLength} characters.`);
  }
  return normalized;
}

export function parsePlate(value: unknown): string {
  const raw = assertNonEmptyString(value, "plate", 20);
  const normalized = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!platePattern.test(normalized)) {
    throw new ProviderVehicleError(400, "PROVIDER_VEHICLE_INVALID", "invalid_plate", "plate must be 7 alphanumeric characters (Brazilian plate format).");
  }
  return normalized;
}

export function parseKind(value: unknown): ProviderVehicleKind {
  const raw = assertNonEmptyString(value, "kind", 40);
  const normalized = raw.toUpperCase().replace(/[^A-Z0-9_]/g, "");
  if (!(PROVIDER_VEHICLE_KINDS as readonly string[]).includes(normalized)) {
    throw new ProviderVehicleError(400, "PROVIDER_VEHICLE_INVALID", "invalid_kind", `kind must be one of: ${PROVIDER_VEHICLE_KINDS.join(", ")}.`);
  }
  return normalized as ProviderVehicleKind;
}

export function parseRequiredUuid(value: unknown, field: string): string {
  const normalized = assertNonEmptyString(value, field);
  if (!uuidPattern.test(normalized)) {
    throw new ProviderVehicleError(400, "PROVIDER_VEHICLE_INVALID", "invalid_uuid", `${field} must be a valid UUID.`);
  }
  return normalized;
}

export function parseOptionalUuid(value: unknown, field: string): string | undefined {
  const normalized = optionalString(value);
  if (!normalized) return undefined;
  if (!uuidPattern.test(normalized)) {
    throw new ProviderVehicleError(400, "PROVIDER_VEHICLE_INVALID", "invalid_uuid", `${field} must be a valid UUID.`);
  }
  return normalized;
}

export function parseOptionalAuthorizedUntil(value: unknown): Date | undefined {
  const normalized = optionalString(value);
  if (!normalized) return undefined;
  const date = new Date(normalized);
  if (isNaN(date.getTime())) {
    throw new ProviderVehicleError(400, "PROVIDER_VEHICLE_INVALID", "invalid_date", "authorizedUntil must be a valid ISO 8601 date.");
  }
  return date;
}

export function readOptionalBoolean(value: unknown): boolean | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new ProviderVehicleError(400, "PROVIDER_VEHICLE_INVALID", "invalid_boolean", "isActive must be a boolean.");
}

export function parseLimit(value: unknown): number {
  if (value === undefined || value === null || value === "") return 20;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new ProviderVehicleError(400, "PROVIDER_VEHICLE_FILTER_INVALID", "invalid_limit", "limit must be between 1 and 100.");
  }
  return parsed;
}

export function parseOffset(value: unknown): number {
  if (value === undefined || value === null || value === "") return 0;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new ProviderVehicleError(400, "PROVIDER_VEHICLE_FILTER_INVALID", "invalid_offset", "offset must be greater than or equal to zero.");
  }
  return parsed;
}

export function parseOptionalSearch(value: unknown): string | undefined {
  const search = optionalString(value);
  if (!search) return undefined;
  return search.slice(0, 120);
}
