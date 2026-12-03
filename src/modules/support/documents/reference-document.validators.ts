import { ReferenceDocumentError } from "./reference-document.types.js";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function parseOptionalSearch(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new ReferenceDocumentError(400, "REFERENCE_DOCUMENT_INVALID", "invalid_text", "search must be a string.");
  }
  const normalized = value.trim();
  return normalized.length === 0 ? undefined : normalized.slice(0, 120);
}

export function readOptionalBoolean(value: unknown): boolean | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  throw new ReferenceDocumentError(400, "REFERENCE_DOCUMENT_INVALID", "invalid_boolean", "is_active must be a boolean.");
}

export function parseLimit(value: unknown): number {
  if (value === undefined || value === null || value === "") return 20;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new ReferenceDocumentError(400, "REFERENCE_DOCUMENT_INVALID", "invalid_limit", "limit must be between 1 and 100.");
  }
  return parsed;
}

export function parseOffset(value: unknown): number {
  if (value === undefined || value === null || value === "") return 0;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new ReferenceDocumentError(400, "REFERENCE_DOCUMENT_INVALID", "invalid_offset", "offset must be greater than or equal to zero.");
  }
  return parsed;
}

export function parseRequiredUuid(value: unknown, field: string): string {
  if (typeof value !== "string" || !uuidPattern.test(value)) {
    throw new ReferenceDocumentError(400, "REFERENCE_DOCUMENT_INVALID", "invalid_uuid", `${field} must be a valid UUID.`);
  }
  return value;
}