// B-LEG-M06-08 08g — parse do corpo da regularização. Sem segredo, sem payload além da allowlist.
import { ImpoundError } from "./impound.types.js";
import type { LegacySaleRegularizationAction } from "./legacy-sale-regularization.types.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type RegularizeLegacySaleBody = {
  readonly action: LegacySaleRegularizationAction;
  readonly requestedByUserId: string;
  readonly reason: string;
  readonly documentReference: string | null;
};

function invalid(message: string): ImpoundError {
  return new ImpoundError(422, "IMPOUND_INVALID", "invalid_input", message);
}

function parseUuid(value: unknown, field: string): string {
  if (typeof value !== "string" || !UUID.test(value)) throw invalid(`${field} must be a valid UUID.`);
  return value;
}

function parseText(value: unknown, field: string, max = 400): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text || text.length > max) throw invalid(`${field} is invalid.`);
  return text;
}

function parseOptionalText(value: unknown, field: string, max = 400): string | null {
  if (value === undefined || value === null || value === "") return null;
  return parseText(value, field, max);
}

export function parseRegularizeLegacySaleBody(body: Record<string, unknown>): RegularizeLegacySaleBody {
  const { action } = body;
  if (action !== "undo" && action !== "close") {
    throw invalid("action must be 'undo' or 'close'.");
  }
  return {
    action,
    requestedByUserId: parseUuid(body.requested_by_user_id, "requested_by_user_id"),
    reason: parseText(body.reason, "reason"),
    documentReference: parseOptionalText(body.document_reference, "document_reference"),
  };
}