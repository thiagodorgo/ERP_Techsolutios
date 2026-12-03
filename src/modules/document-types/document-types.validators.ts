import { DOCUMENT_TYPE_PAYMENT_METHODS, type DocumentTypePaymentMethod, DocumentTypeError } from "./document-types.types.js";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function assertNonEmptyString(value: unknown, field: string, maxLength = 80): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) {
    throw new DocumentTypeError(400, "DOCUMENT_TYPE_INVALID", "required_field", `${field} is required.`);
  }
  if (normalized.length > maxLength) {
    throw new DocumentTypeError(400, "DOCUMENT_TYPE_INVALID", "field_too_long", `${field} must be at most ${maxLength} characters.`);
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

// Sigla de 2 letras (char(2) no velho), chave natural [tenant_id, short_name]. Normalizada para
// maiúsculas (as siglas medidas no DIC são maiúsculas: PX, BL, CC, CH, …) — evita "px" ≠ "PX" na
// unicidade e no mapa.
export function parseShortName(value: unknown): string {
  return assertNonEmptyString(value, "shortName", 2).toUpperCase();
}

export function parsePaymentMethod(value: unknown): DocumentTypePaymentMethod {
  const normalized = optionalString(value)?.toLowerCase();
  if (!normalized || !(DOCUMENT_TYPE_PAYMENT_METHODS as readonly string[]).includes(normalized)) {
    throw new DocumentTypeError(400, "DOCUMENT_TYPE_INVALID", "invalid_payment_method", `paymentMethod must be one of: ${DOCUMENT_TYPE_PAYMENT_METHODS.join(", ")}.`);
  }
  return normalized as DocumentTypePaymentMethod;
}

export function parseOptionalPaymentMethod(value: unknown): DocumentTypePaymentMethod | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return parsePaymentMethod(value);
}

// dc_codigo é int > 0 no velho. Preservado como número; ausente para formas criadas no ERP.
export function parseOptionalCode(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const parsed = typeof value === "number" ? value : Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new DocumentTypeError(400, "DOCUMENT_TYPE_INVALID", "invalid_code", "code must be a positive integer.");
  }
  return parsed;
}

export function readOptionalBoolean(value: unknown): boolean | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new DocumentTypeError(400, "DOCUMENT_TYPE_INVALID", "invalid_boolean", "isActive must be a boolean.");
}

export function parseRequiredUuid(value: unknown, field: string): string {
  const normalized = assertNonEmptyString(value, field);
  if (!uuidPattern.test(normalized)) {
    throw new DocumentTypeError(400, "DOCUMENT_TYPE_INVALID", "invalid_uuid", `${field} must be a valid UUID.`);
  }
  return normalized;
}

export function parseLimit(value: unknown): number {
  if (value === undefined || value === null || value === "") return 20;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new DocumentTypeError(400, "DOCUMENT_TYPE_FILTER_INVALID", "invalid_limit", "limit must be between 1 and 100.");
  }
  return parsed;
}

export function parseOffset(value: unknown): number {
  if (value === undefined || value === null || value === "") return 0;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new DocumentTypeError(400, "DOCUMENT_TYPE_FILTER_INVALID", "invalid_offset", "offset must be greater than or equal to zero.");
  }
  return parsed;
}

export function parseOptionalSearch(value: unknown): string | undefined {
  const search = optionalString(value);
  if (!search) return undefined;
  return search.slice(0, 120);
}
