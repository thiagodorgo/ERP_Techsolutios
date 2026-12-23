import { Activity, Boxes, ClipboardList, Cloud, LayoutDashboard, Receipt, Server, Settings } from "lucide-react";

import type { NavigationItem } from "./types";

export const platformNavigation: NavigationItem[] = [
  {
    id: "platform-overview",
    label: "Visão Geral",
    path: "/platform/overview",
    scope: "platform",
    mode: "platform",
    requiredPermissions: ["platform:health:read"],
    allowedRoles: ["Super Admin"],
    icon: "platform-overview",
    groupLabel: "PRINCIPAL",
    iconComponent: LayoutDashboard,
  },
  {
    id: "platform-tenants",
    label: "Organizações",
    path: "/platform/tenants",
    scope: "platform",
    mode: "platform",
    requiredPermissions: ["platform:tenants:read"],
    allowedRoles: ["Super Admin"],
    icon: "platform-tenants",
    groupLabel: "PRINCIPAL",
    iconComponent: Server,
  },
  {
    id: "platform-modules",
    label: "Planos e Módulos",
    path: "/platform/plans-modules",
    scope: "platform",
    mode: "platform",
    requiredPermissions: ["platform:billing:read"], // B-PLAT-MENU-UNICO F2: leitura de cobrança
    allowedRoles: ["Super Admin"],
    status: "planned",
    icon: "platform-modules",
    groupLabel: "PRINCIPAL",
    iconComponent: Boxes,
  },
  {
    id: "platform-cloud-billing",
    label: "Custo da nuvem",
    path: "/platform/cloud-billing",
    scope: "platform",
    mode: "platform",
    requiredPermissions: ["platform:cloud-cost-allocation:read", "platform:billing:read"],
    allowedRoles: ["Super Admin"],
    icon: "platform-cloud-billing",
    groupLabel: "PRINCIPAL",
    iconComponent: Cloud,
  },
  // B-ASS-10c-OPERACAO — a cobrança das organizações (o ícone de recibo é o do mapa de ícones de hoje, o mesmo do Cloud Billing).
  {
    id: "platform-billing",
    label: "Cobrança",
    path: "/platform/billing",
    scope: "platform",
    mode: "platform",
    requiredPermissions: ["platform:billing:read"],
    allowedRoles: ["Super Admin"],
    icon: "platform-cloud-billing",
    groupLabel: "PRINCIPAL",
    iconComponent: Receipt,
  },
  {
    id: "platform-audit",
    label: "Auditoria Global",
    path: "/platform/audit",
    scope: "platform",
    mode: "platform",
    requiredPermissions: ["platform:audit:read"],
    allowedRoles: ["Super Admin"],
    status: "planned",
    icon: "platform-audit",
    groupLabel: "PLATAFORMA",
    iconComponent: ClipboardList,
  },
  {
    id: "platform-health",
    label: "Saúde do Sistema",
    path: "/platform/health",
    scope: "platform",
    mode: "platform",
    requiredPermissions: ["platform:health:read"],
    allowedRoles: ["Super Admin"],
    icon: "platform-health",
    groupLabel: "PLATAFORMA",
    iconComponent: Activity,
  },
  {
    id: "platform-settings",
    label: "Configurações",
    path: "/platform/settings",
    scope: "platform",
    mode: "platform",
    requiredPermissions: ["platform:tenants:update"],
    allowedRoles: ["Super Admin"],
    status: "planned",
    icon: "platform-settings",
    groupLabel: "PLATAFORMA",
    iconComponent: Settings,
  },
];

export type PlatformAccess = { readonly roles: readonly string[]; readonly permissions: readonly string[] };

// B-PLAT-MENU-UNICO (errata A-01) — o predicado do servidor (requirePlatformPermission): papel de plataforma E a chave no
// efetivo que veio no login. Sem o atalho de isPlatformAdmin (D-DONO 13/12, "SEM PERMISSÃO, NÃO APARECE").
export function platformAccessAllows(access: PlatformAccess, requiredPermissions: readonly string[]): boolean {
  const hasPlatformRole = access.roles.includes("Super Admin");
  const hasEveryPermission = requiredPermissions.length > 0 && requiredPermissions.every((permission) => access.permissions.includes(permission));
  return hasPlatformRole && hasEveryPermission;
}

export type PlatformMenuGroup = { readonly label: string; readonly items: readonly NavigationItem[] };

export function platformMenuGroups(
  access: PlatformAccess,
  items: readonly NavigationItem[] = platformNavigation,
): readonly PlatformMenuGroup[] {
  const groups = new Map<string, NavigationItem[]>();
  for (const item of items) {
    if (item.status === "planned" || !platformAccessAllows(access, item.requiredPermissions)) continue;
    if (!item.groupLabel) throw new Error(`item de menu da plataforma sem groupLabel: ${item.id}`);
    const group = groups.get(item.groupLabel) ?? [];
    group.push(item);
    groups.set(item.groupLabel, group);
  }
  return [...groups].map(([label, groupItems]) => ({ label, items: groupItems }));
}
