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
  page: { readonly limit: number; readonly offset: number },
): Promise<AccountStatement> {
  const query = new URLSearchParams({ limit: String(page.limit), offset: String(page.offset) });
  if (filters.from) query.set("from", filters.from);
  if (filters.to) query.set("to", filters.to);
  if (filters.direction) query.set("direction", filters.direction);
  if (filters.reconciled !== undefined) query.set("reconciled", String(filters.reconciled));
  if (filters.paymentMethod) query.set("payment_method", filters.paymentMethod);
  return adaptAccountStatement(await apiRequest<unknown>(`/financial-accounts/${encodeURIComponent(accountId)}/statement?${query}`, context));
}

const PRINT_PAGE = 200;

export class StatementChangedError extends Error {}

/**
 * O recorte inteiro, para imprimir. Com mais de uma página, lê tudo duas vezes e só devolve se as duas leituras forem
 * iguais linha a linha: total e saldo podem continuar os mesmos com um lançamento a menos na folha.
 */
export async function getWholeStatement(context: FinancialAccountsApiContext, accountId: string, filters: StatementFilters): Promise<AccountStatement> {
  const { statement, pages } = await readAllPages(context, accountId, filters);
  if (pages === 1) return statement;
  const again = await readAllPages(context, accountId, filters);
  if (JSON.stringify(again.statement) !== JSON.stringify(statement)) throw new StatementChangedError();
  return statement;
}

async function readAllPages(context: FinancialAccountsApiContext, accountId: string, filters: StatementFilters): Promise<{ readonly statement: AccountStatement; readonly pages: number }> {
  const first = await getAccountStatement(context, accountId, filters, { limit: PRINT_PAGE, offset: 0 });
  const rows = [...first.rows];
  let pages = 1;
  while (rows.length < first.total) {
    const next = await getAccountStatement(context, accountId, filters, { limit: PRINT_PAGE, offset: rows.length });
    if (next.rows.length === 0 || next.total !== first.total || next.accountBalance !== first.accountBalance) throw new StatementChangedError();
    rows.push(...next.rows);
    pages++;
  }
  return { statement: { ...first, rows }, pages };
}
