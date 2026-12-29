import { PAYOUT_LEDGER_VIEWS, type PayoutLedgerFilter, type PayoutLedgerView } from "./payout-ledger.types.js";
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
  const value = validatedObject(body, ["displayName", "paymentAccountRef", "effectiveFrom"]);
  return {
    displayName: text(value.displayName),
    paymentAccountRef: optionalText(value.paymentAccountRef ?? undefined),
    effectiveFrom: optionalText(value.effectiveFrom),
  };
}

export function parseConfirmationBody(body: unknown) {
  const value = validatedObject(body, ["paymentAccountRef", "effectiveFrom"]);
  return { paymentAccountRef: optionalText(value.paymentAccountRef), effectiveFrom: optionalText(value.effectiveFrom) };
}

export function parseRecipientQuery(query: Readonly<Record<string, unknown>>) {
  const { duplicates, missingVigency } = query;
  if (duplicates === undefined && missingVigency === undefined) return undefined;
  if (duplicates === "true" && missingVigency === undefined) return "duplicates" as const;
  if (missingVigency === "true" && duplicates === undefined) return "missingVigency" as const;
  return invalid();
}

/** Leitura sem filtro: parâmetro desconhecido é recusado, nunca ignorado em silêncio. */
export function parseEmptyQuery(query: unknown): void {
  validatedObject(query, []);
}

export function parseYardTaxProfileBody(body: unknown) {
  const value = validatedObject(body, ["taxCode", "ratePercent", "regime", "source", "incidenceMunicipalityCode", "supersedesRuleId"]);
  return {
    taxCode: text(value.taxCode),
    ratePercent: text(value.ratePercent),
    regime: text(value.regime),
    source: text(value.source),
    incidenceMunicipalityCode: optionalText(value.incidenceMunicipalityCode),
    supersedesRuleId: optionalText(value.supersedesRuleId),
  };
}

export function parseRuleBody(body: unknown) {
  const value = validatedObject(body, ["scope", "yardPriceSheetId", "priceSheetItemId", "recipientId", "percentage", "profileId", "reason", "effectiveFrom"]);
  const common = { reason: text(value.reason), effectiveFrom: optionalText(value.effectiveFrom) };
  const scope = ruleScope(value.scope);
  if (value.profileId !== undefined) {
    if (scope !== "YARD" || ["recipientId", "percentage", "yardPriceSheetId", "priceSheetItemId"].some((key) => key in value)) return invalid();
    return { ...common, scope, profileId: text(value.profileId) };
  }
  return { ...common, scope, yardPriceSheetId: optionalText(value.yardPriceSheetId),
    priceSheetItemId: optionalText(value.priceSheetItemId), recipientId: text(value.recipientId),
    percentage: text(value.percentage) };
}

export function parseRuleQuery(query: unknown) {
  const value = validatedObject(query, ["scope", "yardPriceSheetId", "priceSheetItemId", "missingVigency"]);
  if (value.missingVigency !== undefined) {
    if (value.missingVigency !== "true" || Object.keys(value).length !== 1) return invalid();
    return { missingVigency: true as const };
  }
  return { missingVigency: false as const, scope: ruleScope(value.scope),
    yardPriceSheetId: optionalText(value.yardPriceSheetId), priceSheetItemId: optionalText(value.priceSheetItemId) };
}

export function parseActivationBody(body: unknown) {
  const value = validatedObject(body, ["reason", "effectiveFrom", "expectedActiveRuleId", "yardPercentage"]);
  return { reason: text(value.reason), effectiveFrom: optionalText(value.effectiveFrom),
    yardPercentage: optionalText(value.yardPercentage),
    expectedActiveRuleId: value.expectedActiveRuleId === null ? null : optionalText(value.expectedActiveRuleId) };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function positiveInteger(value: unknown, fallback: number, max: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || !/^[1-9]\d{0,6}$/.test(value) || Number(value) > max) return invalid();
  return Number(value);
}

export function parseLedgerQuery(query: unknown): PayoutLedgerFilter {
  const value = validatedObject(query, ["view", "yardId", "plate", "month", "page", "pageSize"]);
  const view = optionalText(value.view);
  if (view !== undefined && !(PAYOUT_LEDGER_VIEWS as readonly string[]).includes(view)) return invalid();
  const yardId = optionalText(value.yardId);
  if (yardId !== undefined && !UUID.test(yardId)) return invalid();
  const plate = optionalText(value.plate)?.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (plate !== undefined && (plate.length === 0 || plate.length > 10)) return invalid();
  const month = optionalText(value.month);
  if (month !== undefined && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return invalid();
  return { view: view as PayoutLedgerView | undefined, yardId, plate, month, page: positiveInteger(value.page, 1, 100_000), pageSize: positiveInteger(value.pageSize, 25, 100) };
}

/** Identificador fora do formato responde como repasse inexistente. */
export function parsePayoutId(value: string): string {
  if (!UUID.test(value)) throw new PayoutError(404, "not_found", "Payout resource was not found.");
  return value;
}
