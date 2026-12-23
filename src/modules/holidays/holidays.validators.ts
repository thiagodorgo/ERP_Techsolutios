import { isValidMonthDay } from "./holidays-calendar.js";
import { HolidayError, HOLIDAY_SCOPES, type HolidayScope } from "./holidays.types.js";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function assertNonEmptyString(value: unknown, field: string, maxLength = 120): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) {
    throw new HolidayError(400, "HOLIDAY_INVALID", "required_field", `${field} is required.`);
  }
  if (normalized.length > maxLength) {
    throw new HolidayError(400, "HOLIDAY_INVALID", "field_too_long", `${field} must be at most ${maxLength} characters.`);
  }
  return normalized;
}

export function optionalString(value: unknown): string | undefined {
  const normalized = typeof value === "string" ? value.trim() : "";
  return normalized || undefined;
}

export function parseName(value: unknown): string {
  return assertNonEmptyString(value, "name", 120);
}

export function parseMonth(value: unknown): number {
  if (typeof value === "number" && Number.isInteger(value)) return value;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed)) {
    throw new HolidayError(400, "HOLIDAY_INVALID", "invalid_month", "month must be an integer.");
  }
  return parsed;
}

export function parseDay(value: unknown): number {
  if (typeof value === "number" && Number.isInteger(value)) return value;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed)) {
    throw new HolidayError(400, "HOLIDAY_INVALID", "invalid_day", "day must be an integer.");
  }
  return parsed;
}

// Recorrência DD/MM válida (29/02 é aceito; 30/02 e 31/04 não).
export function parseMonthDay(month: unknown, day: unknown): { readonly month: number; readonly day: number } {
  const parsedMonth = parseMonth(month);
  const parsedDay = parseDay(day);
  if (!isValidMonthDay(parsedMonth, parsedDay)) {
    throw new HolidayError(400, "HOLIDAY_INVALID", "invalid_month_day", "month/day is not a valid calendar recurrence.");
  }
  return { month: parsedMonth, day: parsedDay };
}

export function parseScope(value: unknown): HolidayScope {
  const normalized = optionalString(value)?.toUpperCase();
  if (!normalized || !(HOLIDAY_SCOPES as readonly string[]).includes(normalized)) {
    throw new HolidayError(400, "HOLIDAY_INVALID", "invalid_scope", `scope must be one of: ${HOLIDAY_SCOPES.join(", ")}.`);
  }
  return normalized as HolidayScope;
}

// Feriado do tenant é SEMPRE municipal: NATIONAL é catálogo global (tenant_id NULL), escrito só pelo
// importador M14. O ator de organização não pode criar/editar feriado nacional.
export function parseTenantScope(value: unknown): HolidayScope {
  if (value === undefined || value === null || value === "") return "MUNICIPAL";
  const scope = parseScope(value);
  if (scope === "NATIONAL") {
    throw new HolidayError(400, "HOLIDAY_INVALID", "national_not_tenant_managed", "National holidays are global and cannot be created or edited by an organization.");
  }
  return scope;
}

export function parseOptionalScope(value: unknown): HolidayScope | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return parseScope(value);
}

export function readOptionalBoolean(value: unknown): boolean | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new HolidayError(400, "HOLIDAY_INVALID", "invalid_boolean", "isActive must be a boolean.");
}

export function parseRequiredUuid(value: unknown, field: string): string {
  const normalized = assertNonEmptyString(value, field);
  if (!uuidPattern.test(normalized)) {
    throw new HolidayError(400, "HOLIDAY_INVALID", "invalid_uuid", `${field} must be a valid UUID.`);
  }
  return normalized;
}

export function parseLimit(value: unknown): number {
  if (value === undefined || value === null || value === "") return 20;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new HolidayError(400, "HOLIDAY_FILTER_INVALID", "invalid_limit", "limit must be between 1 and 100.");
  }
  return parsed;
}

export function parseOffset(value: unknown): number {
  if (value === undefined || value === null || value === "") return 0;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new HolidayError(400, "HOLIDAY_FILTER_INVALID", "invalid_offset", "offset must be greater than or equal to zero.");
  }
  return parsed;
}