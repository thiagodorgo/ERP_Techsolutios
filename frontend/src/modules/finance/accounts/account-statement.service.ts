import { apiRequest } from "../../../services/api/client";
import { adaptFinancialEntryResponse } from "../entries/financial-entries.adapter";
import type { FinancialEntry } from "../entries/financial-entries.types";
import type { FinancialAccountsApiContext } from "./financial-accounts.types";

// B-LEG-M04-07 (07d) — extrato da conta: `GET /financial-accounts/:id/statement`. O saldo depois de cada linha, os totais
// do recorte e o saldo da conta vêm somados do servidor. Quem só alcança parte dos pátios da conta recebe as linhas sem
// saldo e sem total (`consolidated: false`).

export type StatementFilters = {
  readonly from?: string;
  readonly to?: string;
  readonly direction?: "in" | "out";
  readonly reconciled?: boolean;
  readonly paymentMethod?: string;
};

export type StatementRow = { readonly entry: FinancialEntry; readonly balanceAfter: number | null };

export type AccountStatement = {
  readonly snapshot?: string;
  readonly consolidated: boolean;
  readonly account: { readonly id: string; readonly name: string; readonly active: boolean };
  readonly rows: readonly StatementRow[];
  readonly totals: { readonly inflow: number; readonly outflow: number; readonly net: number } | null;
  readonly accountBalance: number | null;
  readonly total: number;
};

type Raw = Record<string, unknown>;
const record = (value: unknown): Raw | null => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Raw) : null);
const invalid = () => new Error("invalid_account_statement_response");

function cents(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) throw invalid();
  return value / 100;
}

export function adaptAccountStatement(response: unknown): AccountStatement {
  const data = record(record(response)?.data);
  const account = record(data?.account);
  if (!data || typeof data.consolidated !== "boolean" || !account || typeof account.id !== "string" || typeof account.name !== "string") throw invalid();
  if (!Array.isArray(data.items) || typeof data.total !== "number") throw invalid();
  const consolidated = data.consolidated;
  const totals = record(data.totals);
  if (consolidated && !totals) throw invalid();
  return {
    consolidated,
    snapshot: typeof data.snapshot === "string" ? data.snapshot : undefined,
    account: { id: account.id, name: account.name, active: account.isActive !== false },
    rows: data.items.map((value) => {
      const item = record(value);
      const entry = adaptFinancialEntryResponse(item?.entry);
      if (!item || !entry) throw invalid();
      return { entry, balanceAfter: consolidated ? cents(item.saldoCorrenteCents) : null };
    }),
    totals: consolidated && totals ? { inflow: cents(totals.inflowCents), outflow: cents(totals.outflowCents), net: cents(totals.netCents) } : null,
    accountBalance: consolidated ? cents(data.accountBalanceCents) : null,
    total: data.total,
  };
}

export async function getAccountStatement(
  context: FinancialAccountsApiContext,
  accountId: string,
  filters: StatementFilters,
  page: { readonly limit: number; readonly offset: number; readonly snapshot?: string } | "print",
): Promise<AccountStatement> {
  const query = new URLSearchParams(page === "print" ? { print: "true" } : { limit: String(page.limit), offset: String(page.offset) });
  if (page !== "print" && page.snapshot) query.set("snapshot", page.snapshot);
  if (filters.from) query.set("from", filters.from);
  if (filters.to) query.set("to", filters.to);
  if (filters.direction) query.set("direction", filters.direction);
  if (filters.reconciled !== undefined) query.set("reconciled", String(filters.reconciled));
  if (filters.paymentMethod) query.set("payment_method", filters.paymentMethod);
  return adaptAccountStatement(await apiRequest<unknown>(`/financial-accounts/${encodeURIComponent(accountId)}/statement?${query}`, context));
}

export class StatementChangedError extends Error {}

/** Recorte inteiro no mesmo retrato do saldo. */
export async function getWholeStatement(context: FinancialAccountsApiContext, accountId: string, filters: StatementFilters): Promise<AccountStatement> {
  const statement = await getAccountStatement(context, accountId, filters, "print");
  if (statement.rows.length !== statement.total) throw new StatementChangedError();
  return statement;
}
