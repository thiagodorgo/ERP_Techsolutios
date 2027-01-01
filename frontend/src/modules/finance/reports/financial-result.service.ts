import { apiData } from "../../../services/api/client";
import { formatMoney } from "../../../lib/format-money";
import type { FinancialAccountsApiContext } from "../accounts/financial-accounts.types";
import type { FinancialResult, FinancialResultFilters } from "./financial-result.types";

export const FINANCIAL_RESULT_PERMISSIONS = ["reports:read", "reports:money:read"] as const;
const MONEY = /^-?\d+\.\d{2}$/;

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("financial_result_invalid_response");
  return value as Record<string, unknown>;
}
function text(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("financial_result_invalid_response");
  return value;
}
function amount(value: unknown): string {
  if (typeof value !== "string" || !MONEY.test(value)) throw new Error("financial_result_invalid_response");
  return value;
}
function count(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new Error("financial_result_invalid_response");
  return value;
}
function oneOf<const T extends string>(value: unknown, values: readonly T[]): T {
  if (!values.includes(value as T)) throw new Error("financial_result_invalid_response");
  return value as T;
}

/** Copia somente o contrato público e conserva o decimal como texto, mesmo acima do limite de Number. */
export function adaptFinancialResult(value: unknown): FinancialResult {
  const data = object(value), totals = object(data.totals), close = object(data.close);
  const held = object(data.held), lineage = object(data.lineage);
  if (!Array.isArray(data.rows)) throw new Error("financial_result_invalid_response");
  const rows = data.rows.map((value) => {
    const row = object(value);
    return { code: text(row.code), group: oneOf(row.group, ["revenue", "variable_cost", "gross_result", "fixed_cost", "net_result"]), label: text(row.label), amount: amount(row.amount) };
  });
  const codes = rows.map(({ code }) => code);
  if (new Set(codes).size !== codes.length || codes.slice(0, 5).join("|") !== "revenue.removal|revenue.daily|revenue.auction|variable_costs.total|gross_result"
    || codes.slice(-2).join("|") !== "fixed_costs.total|net_result"
    || codes.slice(5, -2).some((code) => !/^fixed_costs\.by_class\.[a-z][a-z0-9_-]{0,47}$/.test(code))) throw new Error("financial_result_invalid_response");
  const status = oneOf(data.status, ["complete", "classification_pending", "close_mismatch"]);
  const closeStatus = oneOf(close.status, ["open", "closed"]);
  const matches = close.matches;
  if (matches !== null && typeof matches !== "boolean") throw new Error("financial_result_invalid_response");
  const expectedNet = close.expectedNet === null ? null : amount(close.expectedNet);
  const difference = close.difference === null ? null : amount(close.difference);
  const heldCount = count(held.count);
  if (closeStatus === "closed" && (expectedNet === null || difference === null || matches === null)) throw new Error("financial_result_invalid_response");
  if (status === "complete" && (heldCount !== 0 || (closeStatus === "closed" && (matches !== true || difference !== "0.00")))) throw new Error("financial_result_invalid_response");
  const competence = text(data.competence), currency = text(data.currency);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(competence) || !/^[A-Z]{3}$/.test(currency)) throw new Error("financial_result_invalid_response");
  return {
    competence, currency, status, rows,
    totals: { revenue: amount(totals.revenue), variableCosts: amount(totals.variableCosts), grossResult: amount(totals.grossResult), fixedCosts: amount(totals.fixedCosts), netResult: amount(totals.netResult) },
    close: { status: closeStatus, expectedNet, reportNet: amount(close.reportNet), difference, matches },
    held: { count: heldCount, amount: amount(held.amount) },
    lineage: { liveRows: count(lineage.liveRows), historicalRows: count(lineage.historicalRows), reportVersion: text(lineage.reportVersion) },
  };
}

export const FINANCIAL_RESULT_API = { result: "/reports/financial-result", scopes: "/reports/scopes" } as const;

export function financialResultPath(filters: FinancialResultFilters): string {
  const query = new URLSearchParams({ competencia: filters.competence });
  if (filters.yardId) query.set("yard_id", filters.yardId);
  if (filters.branchId) query.set("branch_id", filters.branchId);
  return `${FINANCIAL_RESULT_API.result}?${query}`;
}

export type FinancialResultScopeOption = { readonly id: string; readonly label: string };
export type FinancialResultScopes = { readonly yards: readonly FinancialResultScopeOption[]; readonly branches: readonly FinancialResultScopeOption[] };

export async function getFinancialResultScopes(context: FinancialAccountsApiContext): Promise<FinancialResultScopes> {
  const data = object(await apiData<unknown>(FINANCIAL_RESULT_API.scopes, context));
  const options = (value: unknown) => {
    if (!Array.isArray(value)) throw new Error("financial_result_invalid_response");
    return value.map((item) => { const option = object(item); return { id: text(option.id), label: text(option.label) }; });
  };
  return { yards: options(data.yards), branches: options(data.branches) };
}

export async function getFinancialResult(context: FinancialAccountsApiContext, filters: FinancialResultFilters): Promise<FinancialResult> {
  const result = adaptFinancialResult(await apiData<unknown>(financialResultPath(filters), context));
  if (result.competence !== filters.competence) throw new Error("financial_result_invalid_response");
  return result;
}

export function financialResultAmount(value: string, currency: string): string {
  const canonical = amount(value);
  if (currency === "BRL") return formatMoney(canonical, currency);
  const [whole, fraction] = canonical.split(".");
  return `${currency} ${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ".")},${fraction}`;
}
