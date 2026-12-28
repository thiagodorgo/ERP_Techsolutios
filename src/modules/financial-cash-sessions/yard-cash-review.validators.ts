import { FinancialCashSessionError } from "./financial-cash-session.service.js";

export function parseCashReview(body: unknown): { note: string } {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new FinancialCashSessionError(422, "cash_session_review_note_invalid", "Informe uma nota de 3 a 500 caracteres.");
  }
  const input = body as Record<string, unknown>;
  if (Object.keys(input).some((key) => key !== "note")) {
    throw new FinancialCashSessionError(400, "invalid_body_field", "Campo não reconhecido no corpo.");
  }
  const note = typeof input.note === "string" ? input.note.trim() : "";
  if (note.length < 3 || note.length > 500) {
    throw new FinancialCashSessionError(422, "cash_session_review_note_invalid", "Informe uma nota de 3 a 500 caracteres.");
  }
  return { note };
}
