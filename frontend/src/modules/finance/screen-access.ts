import { FINANCIAL_ARCHIVE_PERMISSIONS } from "./financial-archive/financial-archive.service";

export const FINANCE_TITLE_SCREENS = {
  receivable: { path: "/finance?aba=rec", permission: "screen:finance.receivables", read: "financial_receivables:read" },
  payable: { path: "/finance?aba=pag", permission: "screen:finance.payables", read: "financial_payables:read" },
} as const;

export function hasFinanceTitleScreen(
  permissions: readonly string[], backendRoles: readonly string[] | undefined, side: keyof typeof FINANCE_TITLE_SCREENS,
): boolean {
  return !backendRoles?.some((role) => role.startsWith("legacy_")) || permissions.includes(FINANCE_TITLE_SCREENS[side].permission);
}

export const FINANCE_SUBSCREENS = {
  accounts: { tab: "contas", permission: "screen:finance.accounts", read: ["financial_accounts:read"] },
  statement: { tab: "extrato", permission: "screen:finance.statement", read: ["financial_entries:read"] },
  reconciliation: { tab: "conc", permission: "screen:finance.reconciliation", read: ["financial_entries:read"] },
  archive: { tab: "arquivo", permission: "screen:finance.archive", read: FINANCIAL_ARCHIVE_PERMISSIONS },
} as const;

export function canOpenFinanceSubscreen(permissions: readonly string[], screen: keyof typeof FINANCE_SUBSCREENS): boolean {
  const { permission, read } = FINANCE_SUBSCREENS[screen];
  return permissions.includes(permission) && read.every((action) => permissions.includes(action));
}
