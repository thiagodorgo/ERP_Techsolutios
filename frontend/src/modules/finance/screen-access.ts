export const FINANCE_TITLE_SCREENS = {
  receivable: { path: "/finance?aba=rec", permission: "screen:finance.receivables", read: "financial_receivables:read" },
  payable: { path: "/finance?aba=pag", permission: "screen:finance.payables", read: "financial_payables:read" },
} as const;

export function hasFinanceTitleScreen(
  permissions: readonly string[], backendRoles: readonly string[] | undefined, side: keyof typeof FINANCE_TITLE_SCREENS,
): boolean {
  return !backendRoles?.some((role) => role.startsWith("legacy_")) || permissions.includes(FINANCE_TITLE_SCREENS[side].permission);
}
