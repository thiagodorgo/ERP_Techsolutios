import { PayoutError, PAYOUT_RULE_SCOPES, type PayoutRuleScope } from "./payout.types.js";

function invalid(): never {
  throw new PayoutError(422, "invalid_request", "Invalid payout request.");
}

function validatedObject(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return invalid();
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => !allowed.includes(key))) return invalid();
  return record;
}

function text(value: unknown): string {
  if (typeof value !== "string") return invalid();
  return value;
}

function optionalText(value: unknown): string | undefined {
  return value === undefined ? undefined : text(value);
}

function ruleScope(value: unknown): PayoutRuleScope {
  if (typeof value !== "string" || !(PAYOUT_RULE_SCOPES as readonly string[]).includes(value)) return invalid();
  return value as PayoutRuleScope;
}

export function parseRecipientBody(body: unknown) {
  const value = validatedObject(body, ["displayName", "paymentAccountRef"]);
  return { displayName: text(value.displayName), paymentAccountRef: optionalText(value.paymentAccountRef) };
}

export function parseConfirmationBody(body: unknown) {
  const value = validatedObject(body, ["paymentAccountRef"]);
  return { paymentAccountRef: optionalText(value.paymentAccountRef) };
}

export function parseRuleBody(body: unknown) {
  const value = validatedObject(body, ["scope", "yardPriceSheetId", "priceSheetItemId", "recipientId", "percentage", "reason"]);
  return { scope: ruleScope(value.scope), yardPriceSheetId: optionalText(value.yardPriceSheetId),
    priceSheetItemId: optionalText(value.priceSheetItemId), recipientId: text(value.recipientId),
    percentage: text(value.percentage), reason: text(value.reason) };
}

export function parseRuleQuery(query: unknown) {
  const value = validatedObject(query, ["scope", "yardPriceSheetId", "priceSheetItemId"]);
  return { scope: ruleScope(value.scope), yardPriceSheetId: optionalText(value.yardPriceSheetId),
    priceSheetItemId: optionalText(value.priceSheetItemId) };
}

export function parseActivationBody(body: unknown) {
  const value = validatedObject(body, ["reason"]);
  return { reason: text(value.reason) };
}
