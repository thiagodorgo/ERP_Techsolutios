import { LetterCadastrosError, type SignatoryRole } from "./letter-cadastros.types.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function parseUuid(value: unknown, field: string): string {
  if (typeof value !== "string" || !UUID.test(value)) throw invalid(`${field} must be a valid UUID.`);
  return value;
}
export function parseOptionalUuid(value: unknown, field: string): string | null {
  return value === undefined || value === null || value === "" ? null : parseUuid(value, field);
}
export function parseText(value: unknown, field: string, max = 200): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text || text.length > max) throw invalid(`${field} is invalid.`);
  return text;
}
export function parseOptionalText(value: unknown, field: string, max = 200): string | null {
  if (value === undefined || value === null || value === "") return null;
  return parseText(value, field, max);
}
export function parseSignatoryRole(value: unknown): SignatoryRole {
  if (value !== "AUTHORITY" && value !== "REPRESENTATIVE") throw invalid("signatory_role is invalid.");
  return value;
}
export function parseDate(value: unknown, field: string): Date {
  const date = new Date(typeof value === "string" ? value : "");
  if (!Number.isFinite(date.getTime())) throw invalid(`${field} is invalid.`);
  return date;
}
export function parseDateWindow(from: unknown, until: unknown): readonly [Date, Date] {
  const start = parseDate(from, "valid_from"); const end = parseDate(until, "valid_until");
  if (start > end) throw invalid("valid_from must not be after valid_until."); return [start, end];
}
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export function parseOptionalEmail(value: unknown, field: string, max = 320): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw invalid(`${field} is invalid.`);
  const email = value.trim().toLowerCase();
  if (!email || email.length > max || !EMAIL.test(email)) throw invalid(`${field} is invalid.`);
  return email;
}
function invalid(message: string): LetterCadastrosError { return new LetterCadastrosError(422, "LETTER_CADASTROS_INVALID", "invalid_input", message); }
