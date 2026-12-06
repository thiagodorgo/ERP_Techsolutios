import { ImpoundError, LEGAL_RESTRICTION_ORIGINS, LEGAL_RESTRICTION_TYPES,
  type LegalRestrictionOrigin, type LegalRestrictionType } from "./impound.types.js";

export function legalRestrictionType(value: unknown): LegalRestrictionType {
  if (typeof value !== "string" || !(LEGAL_RESTRICTION_TYPES as readonly string[]).includes(value)) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_restriction_type", "Invalid restriction type.");
  }
  return value as LegalRestrictionType;
}

export function publicRestrictionOrigin(value: unknown): LegalRestrictionOrigin {
  const origin = value === undefined ? "MANUAL" : value;
  if (typeof origin !== "string" || !(LEGAL_RESTRICTION_ORIGINS as readonly string[]).includes(origin)
    || origin === "EXTERNAL_LOOKUP") {
    throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_restriction_origin", "Invalid restriction origin.");
  }
  return origin as LegalRestrictionOrigin;
}

export function requiredRestrictedText(value: unknown, field: string, limit: number): string {
  if (typeof value !== "string" || value.trim().length < 1 || value.length > limit) {
    throw new ImpoundError(400, "IMPOUND_INVALID", `invalid_${field}`, `Invalid ${field}.`);
  }
  return value.trim();
}

export function optionalRestrictedText(value: unknown, field: string, limit: number): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return requiredRestrictedText(value, field, limit);
}

export function requiredRestrictionDate(value: unknown, field: string): Date {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(value)) {
    throw new ImpoundError(400, "IMPOUND_INVALID", `invalid_${field}`, `Invalid ${field}.`);
  }
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new ImpoundError(400, "IMPOUND_INVALID", `invalid_${field}`, `Invalid ${field}.`);
  }
  return date;
}

export function optionalNonnegativeDecimal(value: unknown, field: string, scale: number): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const text = String(value);
  if (!new RegExp(`^\\d{1,9}(?:\\.\\d{1,${scale}})?$`).test(text)) {
    throw new ImpoundError(400, "IMPOUND_INVALID", `invalid_${field}`, `Invalid ${field}.`);
  }
  return text;
}
