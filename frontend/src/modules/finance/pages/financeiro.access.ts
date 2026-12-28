import { usePermissions } from "../../../providers/PermissionProvider";
import { useScreenAppearanceValue, type Appearance } from "../../appearance";

const FINANCE_SCREEN_KEY = "financeiro";

export function financeReadAccess(can: (permission: string) => boolean) {
  return {
    readEntries: can("financial_entries:read"),
    readAccounts: can("financial_accounts:read"),
    readTitles: can("financial_titles:read"),
  };
}

export function useFinanceStatementAccess(): boolean {
  const { can } = usePermissions();
  const appearance = useScreenAppearanceValue(FINANCE_SCREEN_KEY);
  return canOpenFinanceStatement(appearance, financeReadAccess(can));
}

/** Permissões para abrir o extrato na aparência pessoal do Financeiro. */
export function canOpenFinanceStatement(appearance: Appearance, access: ReturnType<typeof financeReadAccess>): boolean {
  return access.readEntries && (appearance === "C" ? access.readTitles : access.readAccounts);
}
