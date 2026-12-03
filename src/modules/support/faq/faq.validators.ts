import { FaqError } from "./faq.types.js";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requiredText(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new FaqError(400, "FAQ_INVALID", "required_field", `${field} is required.`);
  }
  const normalized = value.trim();
  if (normalized.length > maxLength) {
    throw new FaqError(400, "FAQ_INVALID", "invalid_length", `${field} must be at most ${maxLength} characters.`);
  }
  return normalized;
}

function optionalText(value: unknown, field: string, maxLength: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new FaqError(400, "FAQ_INVALID", "invalid_text", `${field} must be a string.`);
  }
  const normalized = value.trim();
  if (normalized.length === 0) return undefined;
  if (normalized.length > maxLength) {
    throw new FaqError(400, "FAQ_INVALID", "invalid_length", `${field} must be at most ${maxLength} characters.`);
  }
  return normalized;
}

export function parseTopic(value: unknown): string {
  return requiredText(value, "topic", 120);
}

export function parseSubject(value: unknown): string {
  return requiredText(value, "subject", 200);
}

export function parseAnswer(value: unknown): string {
  return requiredText(value, "answer", 20000);
}

export function parseOptionalTopic(value: unknown): string | undefined {
  return optionalText(value, "topic", 120);
}

export function parseOptionalSubject(value: unknown): string | undefined {
  return optionalText(value, "subject", 200);
}

export function parseOptionalAnswer(value: unknown): string | undefined {
  return optionalText(value, "answer", 20000);
}

export function parseOptionalSearch(value: unknown): string | undefined {
  return optionalText(value, "search", 120);
}

export function readOptionalBoolean(value: unknown): boolean | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  throw new FaqError(400, "FAQ_FILTER_INVALID", "invalid_boolean", "is_active must be a boolean.");
}

export function readIsGlobal(value: unknown): boolean {
  if (value === undefined || value === null || value === "" || value === false || value === "false") return false;
  if (value === true || value === "true") return true;
  throw new FaqError(400, "FAQ_INVALID", "invalid_boolean", "is_global must be a boolean.");
}

export function parseLimit(value: unknown): number {
  if (value === undefined || value === null || value === "") return 20;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new FaqError(400, "FAQ_FILTER_INVALID", "invalid_limit", "limit must be between 1 and 100.");
  }
  return parsed;
}

export function parseOffset(value: unknown): number {
  if (value === undefined || value === null || value === "") return 0;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new FaqError(400, "FAQ_FILTER_INVALID", "invalid_offset", "offset must be greater than or equal to zero.");
  }
  return parsed;
}

export function parseRequiredUuid(value: unknown, field: string): string {
  if (typeof value !== "string" || !uuidPattern.test(value)) {
    throw new FaqError(400, "FAQ_INVALID", "invalid_uuid", `${field} must be a valid UUID.`);
  }
  return value;
}