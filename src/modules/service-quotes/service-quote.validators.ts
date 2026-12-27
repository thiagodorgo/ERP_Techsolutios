import { createFinancialItemParsers, roundMoney } from "../tariffs/financial-item.shape.js";
import { ServiceQuoteError, type QuoteCompletenessInput } from "./service-quote.types.js";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function optionalString(value: unknown): string | undefined {
  const normalized = typeof value === "string" ? value.trim() : "";
  return normalized || undefined;
}

// C3 (Ω3F-3a, junta J-Ω3F-0) — os helpers monetários (roundMoney/assertMoneyInRange/parseUnitPrice/
// parseQuantity/parsePriceSource/parseCurrency) agora vivem no shape COMPARTILHADO
// src/modules/tariffs/financial-item.shape.ts (A1/A3/A4 documentados lá), parametrizados pela
// error-factory deste módulo. Contrato INALTERADO: mesmos reasons/mensagens/status de antes —
// a suíte tests/service-quotes.test.ts prova a paridade.
const moneyParsers = createFinancialItemParsers(
  {
    invalid: (reason, message) => new ServiceQuoteError(400, "SERVICE_QUOTE_INVALID", reason, message),
    unprocessable: (reason, message) => new ServiceQuoteError(422, "SERVICE_QUOTE_UNPROCESSABLE", reason, message),
  },
  { overflowReason: "quote_total_overflow" },
);

export { roundMoney };
export const assertMoneyInRange = moneyParsers.assertMoneyInRange;
export const parseUnitPrice = moneyParsers.parseUnitPrice;
export const parseQuantity = moneyParsers.parseQuantity;
export const parsePriceSource = moneyParsers.parsePriceSource;
export const parseCurrency = moneyParsers.parseCurrency;

export function parseOptionalNotes(value: unknown): string | undefined {
  const normalized = optionalString(value);
  if (normalized === undefined) return undefined;
  if (normalized.length > 2000) {
    throw new ServiceQuoteError(400, "SERVICE_QUOTE_INVALID", "invalid_notes", "notes must be at most 2000 characters.");
  }
  return normalized;
}

// Ω3F-4a — número/identificador do cabeçalho do orçamento (editável em draft). String curta.
export function parseOptionalQuoteNumber(value: unknown): string | undefined {
  const normalized = optionalString(value);
  if (normalized === undefined) return undefined;
  if (normalized.length > 60) {
    throw new ServiceQuoteError(400, "SERVICE_QUOTE_INVALID", "invalid_number", "number must be at most 60 characters.");
  }
  return normalized;
}

// Ω3F-4a/4b — data opcional do cabeçalho (issued_at/valid_until). Aceita Date ou ISO string.
export function parseOptionalDate(value: unknown, field: string): Date | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) {
    throw new ServiceQuoteError(400, "SERVICE_QUOTE_INVALID", "invalid_date", `${field} must be a valid date.`);
  }
  return date;
}

export function parseStatus(value: unknown): string {
  const normalized = optionalString(value);
  if (normalized === undefined) {
    throw new ServiceQuoteError(400, "SERVICE_QUOTE_INVALID", "required_status", "status is required.");
  }
  if (!["approved", "rejected", "void", "draft"].includes(normalized)) {
    throw new ServiceQuoteError(400, "SERVICE_QUOTE_INVALID", "invalid_status", "status must be draft|approved|rejected|void.");
  }
  return normalized;
}

export function readOptionalBoolean(value: unknown): boolean | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new ServiceQuoteError(400, "SERVICE_QUOTE_INVALID", "invalid_boolean", "isActive must be a boolean.");
}

export function parseRequiredUuid(value: unknown, field: string): string {
  const normalized = optionalString(value);
  if (normalized === undefined) {
    throw new ServiceQuoteError(400, "SERVICE_QUOTE_INVALID", "required_field", `${field} is required.`);
  }
  if (!uuidPattern.test(normalized)) {
    throw new ServiceQuoteError(400, "SERVICE_QUOTE_INVALID", "invalid_uuid", `${field} must be a valid UUID.`);
  }
  return normalized;
}

export function parseOptionalUuid(value: unknown, field: string): string | undefined {
  const normalized = optionalString(value);
  if (normalized === undefined) return undefined;
  if (!uuidPattern.test(normalized)) {
    throw new ServiceQuoteError(400, "SERVICE_QUOTE_INVALID", "invalid_uuid", `${field} must be a valid UUID.`);
  }
  return normalized;
}

export function parseLimit(value: unknown): number {
  if (value === undefined || value === null || value === "") return 20;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new ServiceQuoteError(400, "SERVICE_QUOTE_FILTER_INVALID", "invalid_limit", "limit must be between 1 and 100.");
  }
  return parsed;
}

export function parseOffset(value: unknown): number {
  if (value === undefined || value === null || value === "") return 0;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new ServiceQuoteError(400, "SERVICE_QUOTE_FILTER_INVALID", "invalid_offset", "offset must be greater than or equal to zero.");
  }
  return parsed;
}

export function parseOptionalStatusFilter(value: unknown): string | undefined {
  const normalized = optionalString(value);
  if (normalized === undefined) return undefined;
  return normalized.slice(0, 40);
}

export function parseOptionalSearch(value: unknown): string | undefined {
  const search = optionalString(value);
  if (!search) return undefined;
  return search.slice(0, 120);
}

function parseQuoteText(value: unknown, field: string, max: number): string | undefined {
  if (value == null) return undefined;
  if (typeof value !== "string" || value.trim().length > max) {
    throw new ServiceQuoteError(400, "SERVICE_QUOTE_INVALID", 'invalid_' + field, field + " must be a string of at most " + max + " characters.");
  }
  return optionalString(value);
}

function parsePlate(value: unknown): string | undefined {
  const text = parseQuoteText(value, "vehicle_plate", 10);
  if (text === undefined) return undefined;
  return text.toUpperCase();
}

function parseQuoteCoordinate(value: unknown, field: string, max: number): number | undefined {
  if (value == null || value === "") return undefined;
  const number = typeof value === "number" || (typeof value === "string" && value.trim()) ? Number(value) : NaN;
  if (!Number.isFinite(number) || Math.abs(number) > max) {
    throw new ServiceQuoteError(400, "SERVICE_QUOTE_INVALID", 'invalid_' + field, field + " is not a valid coordinate.");
  }
  return Math.round(number * 10_000_000) / 10_000_000;
}

export function parseQuoteFields(
  body: Record<string, unknown>, current: QuoteCompletenessInput = {}, linkedCustomer = false,
): QuoteCompletenessInput {
  const read = <K extends keyof QuoteCompletenessInput>(
    key: K, field: string, parse: (value: unknown) => QuoteCompletenessInput[K],
  ): QuoteCompletenessInput[K] => Object.hasOwn(body, field) ? parse(body[field]) : current[key];

  return {
    vehiclePlate: read("vehiclePlate", "vehicle_plate", parsePlate),
    vehicleModel: read("vehicleModel", "vehicle_model", (value) => parseQuoteText(value, "vehicle_model", 120)),
    vehicleColor: read("vehicleColor", "vehicle_color", (value) => parseQuoteText(value, "vehicle_color", 40)),
    ownerName: linkedCustomer ? current.ownerName : read("ownerName", "owner_name", (value) => parseQuoteText(value, "owner_name", 120)),
    serviceAddress: read("serviceAddress", "service_address", (value) => parseQuoteText(value, "service_address", 500)),
    serviceCity: read("serviceCity", "service_city", (value) => parseQuoteText(value, "service_city", 120)),
    serviceState: read("serviceState", "service_state", (value) => parseQuoteText(value, "service_state", 40)),
    serviceZipCode: read("serviceZipCode", "service_zip_code", (value) => parseQuoteText(value, "service_zip_code", 20)),
    serviceLatitude: read("serviceLatitude", "service_latitude", (value) => parseQuoteCoordinate(value, "service_latitude", 90)),
    serviceLongitude: read("serviceLongitude", "service_longitude", (value) => parseQuoteCoordinate(value, "service_longitude", 180)),
    destinationAddress: read("destinationAddress", "destination_address", (value) => parseQuoteText(value, "destination_address", 500)),
    destinationCity: read("destinationCity", "destination_city", (value) => parseQuoteText(value, "destination_city", 120)),
    destinationState: read("destinationState", "destination_state", (value) => parseQuoteText(value, "destination_state", 40)),
    destinationZipCode: read("destinationZipCode", "destination_zip_code", (value) => parseQuoteText(value, "destination_zip_code", 20)),
    destinationLatitude: read("destinationLatitude", "destination_latitude", (value) => parseQuoteCoordinate(value, "destination_latitude", 90)),
    destinationLongitude: read("destinationLongitude", "destination_longitude", (value) => parseQuoteCoordinate(value, "destination_longitude", 180)),
    activationMode: read("activationMode", "activation_mode", (value) => parseQuoteText(value, "activation_mode", 120)),
  };
}

export function parseQuoteYardId(value: unknown): string | undefined {
  return parseOptionalUuid(parseQuoteText(value, "yard_id", 36), "yard_id")?.toLowerCase();
}

export function parseClientActionId(value: unknown): string | undefined {
  return parseQuoteText(value, "client_action_id", 100);
}

export function parseExpectedVersion(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 2_147_483_647) {
    throw new ServiceQuoteError(400, "SERVICE_QUOTE_INVALID", "expected_version_required", "A positive integer expected_version is required.");
  }
  return value;
}
