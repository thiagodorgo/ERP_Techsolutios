import { parseMoneyCents } from "../financial-entries/financial-settlement-batch.service.js";
import { FinancialCashSessionError } from "./financial-cash-session.service.js";

const fields = new Set(["amount", "reason", "brought_by", "client_action_id"]);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type CashInInput = {
  readonly amountCents: number;
  readonly reason: string;
  readonly broughtBy: string;
  readonly clientActionId: string;
};

function invalid(): never {
  throw new FinancialCashSessionError(422, "cash_in_invalid", "Informe valor, motivo, quem trouxe o dinheiro e o código da operação.");
}

function requiredText(value: unknown, maxLength: number): string {
  if (typeof value !== "string") return invalid();
  const text = value.trim().replace(/\s+/gu, " ");
  if (text.length < 3 || text.length > maxLength) return invalid();
  return text;
}

export function parseCashIn(body: Record<string, unknown>): CashInInput {
  if (Object.keys(body).some((key) => !fields.has(key))) {
    throw new FinancialCashSessionError(400, "invalid_body_field", "Campo não reconhecido no corpo.");
  }
  let amountCents: number;
  try {
    amountCents = parseMoneyCents(body.amount, "amount");
  } catch {
    return invalid();
  }
  const actionId = body.client_action_id;
  if (amountCents <= 0 || typeof actionId !== "string" || !uuid.test(actionId)) return invalid();
  return {
    amountCents,
    reason: requiredText(body.reason, 200),
    broughtBy: requiredText(body.brought_by, 120),
    clientActionId: actionId.toLowerCase(),
  };
}
