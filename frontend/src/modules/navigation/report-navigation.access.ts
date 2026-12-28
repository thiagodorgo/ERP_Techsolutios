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

export const REPORT_NAVIGATION_ITEMS = [BILLING_REPORT_NAVIGATION, STOCK_CUSTODY_NAVIGATION] as const;

// B-LEG-M05-07 (07b): a rota do servidor pede a permissão e o módulo Pátios, mas o menu do servidor ainda não traz esta tela.
export const NOTICE_EDICT_NAVIGATION = {
  path: "/relatorios/edital-notificacao",
  module: "patios",
  permissions: ["impound:notice_edict"],
  outsideServerMenu: true,
} as const;

type ReportNavigationItem = {
  readonly path: string;
  readonly module: string;
  readonly permissions: readonly string[];
  readonly allowsRole?: (roles: readonly string[] | undefined) => boolean;
  /** Tela que o menu do servidor não lista: decidem a permissão e o módulo ligado. */
  readonly outsideServerMenu?: boolean;
};

export function reportNavigationItem(path: string): ReportNavigationItem | undefined {
  return [...REPORT_NAVIGATION_ITEMS, NOTICE_EDICT_NAVIGATION].find((item) => item.path === path);
}

export type ReportNavigationMenu = {
  readonly items: readonly { readonly path: string; readonly status?: string }[];
  readonly governedPaths: readonly string[];
  readonly enabledModules: readonly string[];
};

export type ReportNavigationSession = {
  readonly backendRoles?: readonly string[];
  readonly permissions: readonly string[];
  readonly menu: ReportNavigationMenu;
};

export type ReportNavigationOutletContext = {
  readonly reportSession: ReportNavigationSession;
  readonly navigationLoading: boolean;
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
    && (item.outsideServerMenu === true || (menu.governedPaths.includes(item.path)
      && menu.items.some((entry) => entry.path === item.path && entry.status !== "planned")));
}
