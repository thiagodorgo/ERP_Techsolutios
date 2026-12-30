import type { NavigationScreenRoute } from "./navigation.types";

import { canReadBillingReport } from "../../../../src/modules/reports/billing/billing.access";

export const BILLING_REPORT_NAVIGATION = {
  path: "/relatorios/faturamento",
  module: "finance",
  permissions: ["reports:read", "reports:money:read", "screen:reports.billing"],
  allowsRole: canReadBillingReport,
} as const;

export const STOCK_CUSTODY_NAVIGATION = {
  path: "/relatorios/estoque",
  module: "finance",
  permissions: ["reports:read", "reports:money:read", "screen:reports.stock"],
} as const;

// B-LEG-M05-07 (07b): a permissão da rota do servidor, a chave da tela e o módulo Pátios.
export const NOTICE_EDICT_NAVIGATION = {
  path: "/relatorios/edital-notificacao",
  module: "patios",
  permissions: ["impound:notice_edict", "screen:reports.noticeEdict"],
} as const;

export const REPORT_NAVIGATION_ITEMS = [BILLING_REPORT_NAVIGATION, STOCK_CUSTODY_NAVIGATION, NOTICE_EDICT_NAVIGATION] as const;

type ReportNavigationItem = {
  readonly path: string;
  readonly module: string;
  readonly permissions: readonly string[];
  readonly allowsRole?: (roles: readonly string[] | undefined) => boolean;
};

export function reportNavigationItem(path: string): ReportNavigationItem | undefined {
  return REPORT_NAVIGATION_ITEMS.find((item) => item.path === path);
}

export type ReportNavigationMenu = {
  readonly items: readonly { readonly path: string; readonly status?: string }[];
  readonly governedPaths: readonly string[];
  readonly enabledModules: readonly string[];
  readonly allowedScreenIds?: readonly string[];
  readonly screenRoutes?: readonly NavigationScreenRoute[];
  readonly hasMetadata?: boolean;
};

export function canAccessGovernedMenuPath(
  menu: Pick<ReportNavigationMenu, "items" | "governedPaths">,
  path: string,
): boolean {
  return menu.governedPaths.includes(path)
    && menu.items.some((item) => item.path === path && item.status !== "planned");
}

export type ReportNavigationSession = {
  readonly backendRoles?: readonly string[];
  readonly permissions: readonly string[];
  readonly menu: ReportNavigationMenu;
};

export type ReportNavigationOutletContext = {
  readonly reportSession: ReportNavigationSession;
  readonly navigationLoading: boolean;
  /** Organização e usuário da tela: a releitura do menu para os mesmos dois não derruba a tela aberta. */
  readonly identity?: string;
};

export function isReportNavigationVisible(
  session: ReportNavigationSession | undefined,
  item: ReportNavigationItem,
): boolean {
  if (!session) return false;
  const { backendRoles, permissions, menu } = session;
  return (item.allowsRole?.(backendRoles) ?? true)
    && item.permissions.every((permission) => permissions.includes(permission))
    && menu.enabledModules.includes(item.module)
    && menu.governedPaths.includes(item.path)
    && menu.items.some((entry) => entry.path === item.path && entry.status !== "planned");
}
