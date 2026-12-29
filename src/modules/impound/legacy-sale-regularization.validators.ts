// B-LEG-M06-08 08g (conserto d16leofix) — parse estrito dos DOIS corpos (pedido e aprovação).
// O corpo NÃO aceita `requested_by_user_id`: a identidade de quem pede vem do ator autenticado,
// gravada pelo servidor no evento da custódia. Campo fora da allowlist devolve 400 unknown_field.
import { ImpoundError } from "./impound.types.js";
import type { LegacySaleRegularizationAction } from "./legacy-sale-regularization.types.js";

export type RegularizeLegacySaleRequestBody = {
  readonly action: LegacySaleRegularizationAction;
  readonly reason: string;
  readonly documentReference: string | null;
};

export type ApproveLegacySaleRequestBody = {
  readonly action: LegacySaleRegularizationAction;
};

function rejectUnknownFields(body: Record<string, unknown>, allowed: ReadonlySet<string>): void {
  for (const key of Object.keys(body)) {
    if (!allowed.has(key)) {
      throw new ImpoundError(400, "IMPOUND_INVALID", "unknown_field", `O campo ${key} não é aceito neste acionamento.`);
    }
  }
}

function parseAction(value: unknown): LegacySaleRegularizationAction {
  if (value !== "undo" && value !== "close") {
    throw new ImpoundError(422, "IMPOUND_INVALID", "invalid_input", "action must be 'undo' or 'close'.");
  }
  return value;
}

function parseText(value: unknown, field: string, max = 400): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text || text.length > max) throw new ImpoundError(422, "IMPOUND_INVALID", "invalid_input", `${field} is invalid.`);
  return text;
}

function parseOptionalText(value: unknown, field: string, max = 400): string | null {
  if (value === undefined || value === null || value === "") return null;
  return parseText(value, field, max);
}

export function parseRegularizeLegacySaleRequestBody(body: Record<string, unknown>): RegularizeLegacySaleRequestBody {
  rejectUnknownFields(body, new Set(["action", "reason", "document_reference"]));
  return {
    action: parseAction(body.action),
    reason: parseText(body.reason, "reason"),
    documentReference: parseOptionalText(body.document_reference, "document_reference"),
  };
}

export function parseApproveLegacySaleRequestBody(body: Record<string, unknown>): ApproveLegacySaleRequestBody {
  rejectUnknownFields(body, new Set(["action"]));
  return { action: parseAction(body.action) };
}