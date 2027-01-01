import { FINANCIAL_ARCHIVE_PERMISSIONS } from "./financial-archive/financial-archive.service";

export const FINANCE_TITLE_SCREENS = {
  receivable: { path: "/finance?aba=rec", permission: "screen:finance.receivables", read: "financial_receivables:read" },
  payable: { path: "/finance?aba=pag", permission: "screen:finance.payables", read: "financial_payables:read" },
} as const;

export function hasFinanceTitleScreen(
  permissions: readonly string[], _backendRoles: readonly string[] | undefined, side: keyof typeof FINANCE_TITLE_SCREENS,
): boolean {
  return permissions.includes(FINANCE_TITLE_SCREENS[side].permission);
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

// Mesma regra do servidor: no Financeiro do sistema antigo, as chaves de relatório em dinheiro valem só em Contas.
const MONEY_REPORT_ROLES = ["super_admin", "platform_admin", "tenant_admin", "manager", "finance", "auditor"];
export function holdsMoneyReportsOnlyForAccounts(backendRoles?: readonly string[]): boolean {
  return !!backendRoles?.includes("legacy_finance") && !backendRoles.some((role) => MONEY_REPORT_ROLES.includes(role));
}
