import { usePermissions } from "../../../providers/PermissionProvider";
import type { Appearance } from "../../appearance";
import { canOpenFinanceSubscreen } from "../screen-access";

export function financeReadAccess(can: (permission: string) => boolean) {
  return {
    readEntries: can("financial_entries:read"),
    readAccounts: can("financial_accounts:read"),
    readTitles: can("financial_titles:read"),
  };
}

export function useFinanceStatementAccess(): boolean {
  const { can, permissions } = usePermissions();
  return canOpenFinanceSubscreen(permissions, "statement") && canOpenFinanceStatement("A", financeReadAccess(can));
}

/** Permissões para abrir o extrato na aparência pessoal do Financeiro. */
export function canOpenFinanceStatement(appearance: Appearance, access: ReturnType<typeof financeReadAccess>): boolean {
  return access.readEntries && (appearance === "C" ? access.readTitles : access.readAccounts);
}
