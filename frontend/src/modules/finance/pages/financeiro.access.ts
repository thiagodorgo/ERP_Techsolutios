import { usePermissions } from "../../../providers/PermissionProvider";
import { useScreenAppearanceValue, type Appearance } from "../../appearance";
import { canOpenFinanceSubscreen } from "../screen-access";

const FINANCE_SCREEN_KEY = "financeiro";

export function financeReadAccess(can: (permission: string) => boolean) {
  return {
    readEntries: can("financial_entries:read"),
    readAccounts: can("financial_accounts:read"),
    readTitles: can("financial_titles:read"),
  };
}

export function useFinanceStatementAccess(): boolean {
  const { can, permissions } = usePermissions();
  const preferred = useScreenAppearanceValue(FINANCE_SCREEN_KEY);
  const appearance = canOpenFinanceSubscreen(permissions, "reconciliation") ? preferred : "A";
  return canOpenFinanceSubscreen(permissions, "statement") && canOpenFinanceStatement(appearance, financeReadAccess(can));
}

/** Permissões para abrir o extrato na aparência pessoal do Financeiro. */
export function canOpenFinanceStatement(appearance: Appearance, access: ReturnType<typeof financeReadAccess>): boolean {
  return access.readEntries && (appearance === "C" ? access.readTitles : access.readAccounts);
}
