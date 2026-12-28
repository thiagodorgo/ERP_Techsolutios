import type { Appearance } from "../../appearance";

export function financeReadAccess(can: (permission: string) => boolean) {
  return {
    readEntries: can("financial_entries:read"),
    readAccounts: can("financial_accounts:read"),
    readTitles: can("financial_titles:read"),
  };
}

/** Permissões para abrir o extrato na aparência pessoal do Financeiro. */
export function canOpenFinanceStatement(appearance: Appearance, access: ReturnType<typeof financeReadAccess>): boolean {
  return access.readEntries && (appearance === "C" ? access.readTitles : access.readAccounts);
}
