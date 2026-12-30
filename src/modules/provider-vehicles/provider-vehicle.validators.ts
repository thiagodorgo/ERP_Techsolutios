import { parseBusinessDate } from "../../config/business-time.js";
import { authorizationDayOf } from "./provider-vehicle-authorization-day.js";
import { PROVIDER_VEHICLE_KINDS, ProviderVehicleError, authorizationUntilOf, isAuthorizationUntilInRange } from "./provider-vehicle.types.js";
import type { ProviderVehicleAuthorizationStatus, ProviderVehicleKind } from "./provider-vehicle.types.js";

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

// Ausente não mexe; vazio ou nulo limpa.
export function parseTextChange(value: unknown, field: string, maxLength = 80): string | null | undefined {
  if (value === undefined) return undefined;
  return parseOptionalBounded(value, field, maxLength) ?? null;
}

export function parseTrailerPlateChange(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (optionalString(value) === undefined) return null;
  const normalized = String(value).toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!platePattern.test(normalized)) {
    throw new ProviderVehicleError(400, "PROVIDER_VEHICLE_INVALID", "invalid_trailer_plate", "A placa do reboque deve ter 7 letras e números.");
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

// A validade é um DIA: qualquer data válida vira o FIM do dia de negócio daquele dia (a hora enviada é ignorada).
export function parseOptionalAuthorizedUntil(value: unknown): Date | undefined {
  if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) return undefined;
  if (typeof value !== "string") {
    throw new ProviderVehicleError(400, "PROVIDER_VEHICLE_INVALID", "invalid_date", "authorizedUntil must be a valid ISO 8601 date.");
  }
  const normalized = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}(?:T23:59:59\.999-03:00)?$/.test(normalized)) {
    throw new ProviderVehicleError(400, "PROVIDER_VEHICLE_INVALID", "invalid_date", "authorizedUntil must be a valid ISO 8601 date.");
  }
  const parsed = parseBusinessDate(normalized.slice(0, 10));
  if (Number.isNaN(parsed.getTime())) {
    throw new ProviderVehicleError(400, "PROVIDER_VEHICLE_INVALID", "invalid_date", "authorizedUntil must be a valid ISO 8601 date.");
  }
  const until = authorizationUntilOf(authorizationDayOf(parsed));
  assertAuthorizationUntilInRange(until);
  return until;
}

/** Recusa (400, nada gravado) a data cujo fim do dia não cabe em ano de 4 dígitos. */
export function assertAuthorizationUntilInRange(until: Date): void {
  if (!isAuthorizationUntilInRange(until)) throw authorizationOutOfRangeError();
}

export function authorizationOutOfRangeError(): ProviderVehicleError {
  return new ProviderVehicleError(400, "PROVIDER_VEHICLE_INVALID", "invalid_date", "A data de autorização é grande demais: o último dia aceito é 30/12/9999.");
}

/** Chave ausente: não mexe. Nula ou em branco: tira a autorização. O resto passa pela mesma validação do cadastro. */
export function parseAuthorizedUntilChange(body: Record<string, unknown>): Date | null | undefined {
  const raw = body.authorized_until !== undefined ? body.authorized_until : body.authorizedUntil;
  if (raw === undefined) return undefined;
  if (raw === null || (typeof raw === "string" && raw.trim() === "")) return null;
  const parsed = parseOptionalAuthorizedUntil(raw);
  if (!parsed) throw new ProviderVehicleError(400, "PROVIDER_VEHICLE_INVALID", "invalid_date", "authorizedUntil must be a valid ISO 8601 date.");
  return parsed;
}

export function hasAuthorizedUntilField(body: Record<string, unknown>): boolean {
  return body.authorized_until !== undefined || body.authorizedUntil !== undefined;
}

/** B-LIBERACAO-VERSAO (F2) — a validade que a tela leu (`expected_authorized_until`, data ou `null` = "sem data").
 *  Ausente: sem comparação. Presente: nulo = "sem data"; data = fim do dia de negócio da data lida. */
export function parseExpectedAuthorizedUntil(body: Record<string, unknown>): Date | null | undefined {
  const raw = body.expected_authorized_until !== undefined ? body.expected_authorized_until : body.expectedAuthorizedUntil;
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  const parsed = parseOptionalAuthorizedUntil(raw);
  if (!parsed) throw new ProviderVehicleError(400, "PROVIDER_VEHICLE_INVALID", "invalid_date", "expectedAuthorizedUntil must be a valid ISO 8601 date or null.");
  return parsed;
}

export function hasExpectedAuthorizedUntilField(body: Record<string, unknown>): boolean {
  return body.expected_authorized_until !== undefined || body.expectedAuthorizedUntil !== undefined;
}

/** `renewAuthorization: true` renova por 7 dias. Ausente, nulo ou falso: não renova. Outro tipo: 400. */
export function parseRenewAuthorization(body: Record<string, unknown>): boolean {
  const raw = body.renew_authorization !== undefined ? body.renew_authorization : body.renewAuthorization;
  if (raw === undefined || raw === null || raw === false) return false;
  if (raw === true) return true;
  throw new ProviderVehicleError(400, "PROVIDER_VEHICLE_INVALID", "invalid_boolean", "renewAuthorization must be a boolean.");
}

const AUTHORIZATION_FILTERS: ReadonlyMap<string, ProviderVehicleAuthorizationStatus> = new Map([
  ["valid", "VALID"],
  ["expiring", "EXPIRING"],
  ["expired", "EXPIRED"],
  ["none", "NONE"],
]);

export function parseAuthorizationFilter(value: unknown): ProviderVehicleAuthorizationStatus | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const status = typeof value === "string" ? AUTHORIZATION_FILTERS.get(value.trim().toLowerCase()) : undefined;
  if (!status) {
    throw new ProviderVehicleError(400, "PROVIDER_VEHICLE_FILTER_INVALID", "invalid_authorization_filter", "authorization must be one of: valid, expiring, expired, none.");
  }
  return status;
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
