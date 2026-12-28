import { canReadBillingReport } from "../../../../src/modules/reports/billing/billing.access";

export const BILLING_REPORT_NAVIGATION = {
  path: "/relatorios/faturamento",
  module: "finance",
  permissions: ["reports:read", "reports:money:read", "screen:reports.billing"],
} as const;

export type BillingReportMenu = {
  readonly items: readonly { readonly path: string; readonly status?: string }[];
  readonly governedPaths: readonly string[];
  readonly enabledModules: readonly string[];
};

export type BillingReportSession = {
  readonly backendRoles?: readonly string[];
  readonly permissions: readonly string[];
  readonly menu: BillingReportMenu;
};

export type BillingReportOutletContext = {
  readonly billingSession: BillingReportSession;
  readonly navigationLoading: boolean;
};

export function isBillingReportVisible(
  session: BillingReportSession | undefined,
  item: typeof BILLING_REPORT_NAVIGATION,
): boolean {
  if (!session) return false;
  const { backendRoles, permissions, menu } = session;
  return canReadBillingReport(backendRoles)
    && item.permissions.every((permission) => permissions.includes(permission))
    && menu.enabledModules.includes(item.module)
    && menu.governedPaths.includes(item.path)
    && menu.items.some((entry) => entry.path === item.path && entry.status !== "planned");
}
