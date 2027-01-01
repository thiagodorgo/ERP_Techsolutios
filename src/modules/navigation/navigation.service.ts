import { canReadBillingReport } from "../reports/billing/billing.access.js";
import { dossierMenuItemAllowed } from "../core-saas/permissions/finance-dossier-reader.js";
import { reportMenuItemAllowed } from "../core-saas/permissions/legacy-finance-reports.js";
import { normalizeModuleKeys } from "../platform/platform-modules.service.js";
import { NAVIGATION_REGISTRY } from "./navigation.registry.js";
import type { NavigationItem, NavigationMenuContext, NavigationScope } from "./navigation.types.js";
import { NUCLEO_MENU_PATHS } from "./nucleo.js";

const platformRoles = new Set(["super_admin", "platform_admin"]);
const sensitiveMetadataKeys = new Set(["secret", "token", "password", "authorization", "credential", "storageKey"]);

export function getMenuForCurrentUser(context: NavigationMenuContext): NavigationItem[] {
  return filterNavigationByScope(
    filterNavigationByTenantModules(
      filterNavigationByPermissions(
        filterNavigationByActorBoundary(NAVIGATION_REGISTRY, context),
        context.permissions,
        context.roles,
        context.deniedPermissions,
      ),
      context.enabledModules,
    ),
    context.scope,
  );
}

export function filterNavigationByPermissions(
  items: readonly NavigationItem[],
  permissions: readonly string[],
  roles: readonly string[] = [],
  deniedPermissions: readonly string[] = [],
): NavigationItem[] {
  const permissionSet = new Set(permissions);
  const denied = new Set(deniedPermissions);
  const roleSet = new Set(roles.map((role) => role.trim().toLowerCase()));

  return sortItems(items)
    .map((item) => filterItemChildren(item, (child) => hasPermission(child, permissionSet, roleSet, roles, denied)))
    .filter((item): item is NavigationItem => item !== null)
    .filter((item) => hasPermission(item, permissionSet, roleSet, roles, denied) || Boolean(item.children?.length))
    .map(sanitizeNavigationItem);
}

// B-SAN3-18 (P3) — o menu por módulo é FAIL-CLOSED: lista de módulos não resolvida (`undefined`) conta como VAZIA,
// e nunca mais libera todos os itens (`P-NAV-MODULOS-NAO-RESOLVIDOS-LIBERA-MENU`). As chaves da organização passam
// por `normalizeModuleKeys` (apelido → canônica), a mesma leitura que o gate de módulo faz.
export function filterNavigationByTenantModules(
  items: readonly NavigationItem[],
  enabledModules?: readonly string[],
): NavigationItem[] {
  const moduleSet = new Set(normalizeModuleKeys(enabledModules ?? []));

  return sortItems(items)
    .map((item) => filterItemChildren(item, (child) => hasModule(child, moduleSet)))
    .filter((item): item is NavigationItem => item !== null)
    .filter((item) => hasModule(item, moduleSet) || Boolean(item.children?.length))
    .map(sanitizeNavigationItem);
}

export function filterNavigationByScope(
  items: readonly NavigationItem[],
  scope?: NavigationScope,
): NavigationItem[] {
  if (!scope) {
    return items.map(sanitizeNavigationItem);
  }

  return sortItems(items)
    .map((item) => filterItemChildren(item, (child) => child.group === scope))
    .filter((item): item is NavigationItem => item !== null)
    .filter((item) => item.group === scope || Boolean(item.children?.length))
    .map(sanitizeNavigationItem);
}

export function isNavigationScope(value: string): value is NavigationScope {
  return value === "platform" || value === "tenant" || value === "operations" || value === "logistics" || value === "finance";
}

// Ω-ACESSO — todos os paths GOVERNADOS pelo registry (recursivo). O frontend usa este conjunto para
// gating dinâmico: um item cujo path é governado mas NÃO veio no menu do tenant (feature/permissão não
// provisionada) é escondido do sidebar. Paths fora deste conjunto seguem a regra de papel do frontend.
export function getGovernedNavigationPaths(): string[] {
  const paths = new Set<string>();
  const walk = (items: readonly NavigationItem[]): void => {
    for (const item of items) {
      paths.add(item.path);
      if (item.children?.length) walk(item.children);
    }
  };
  walk(NAVIGATION_REGISTRY);
  return [...paths];
}

function filterNavigationByActorBoundary(
  items: readonly NavigationItem[],
  context: NavigationMenuContext,
): NavigationItem[] {
  const platformActor = isPlatformActor(context);
  const visible = (item: NavigationItem) =>
    (!item.platformOnly || platformActor) && (!item.tenantOnly || Boolean(context.tenantId)) &&
    (item.requiredAccessScope !== "ORGANIZATION" || context.organizationWide === true);

  return sortItems(items)
    .filter(visible)
    .map((item) => filterItemChildren(item, visible))
    .filter((item): item is NavigationItem => item !== null);
}

function isPlatformActor(context: NavigationMenuContext): boolean {
  return context.roles.map((role) => role.trim().toLowerCase()).some((role) => platformRoles.has(role));
}

function hasPermission(
  item: NavigationItem,
  permissions: ReadonlySet<string>,
  roles: ReadonlySet<string>,
  actorRoles: readonly string[],
  denied: ReadonlySet<string>,
): boolean {
  if (!item.platformOnly && !item.requiredScreenPermissions?.length && denied.has(`screen:${item.id}`)) return false;
  if (!dossierMenuItemAllowed([...roles], item)) return false;
  if (!reportMenuItemAllowed({ roles: [...roles], permissions: [...permissions] }, item)) return false;
  if (item.id === "reports.billing" && !canReadBillingReport(actorRoles)) return false;
  if (item.id === "tenant.legacyArchive") {
    if ([...roles].some((role) => platformRoles.has(role))) return false;
    return permissions.has("legacy_archive:read_yard") || (
      permissions.has("legacy_archive:read")
      && permissions.has("legacy_archive:read_people")
      && permissions.has("users.read")
    );
  }
  if ((item.id === "finance.receivables" || item.id === "finance.payables" || item.id === "finance.period_closes")
      && actorRoles.some((role) => role.startsWith("legacy_"))
      && !permissions.has(`screen:${item.id}`)) return false;
  const hasPower = item.requiredPermissions.length === 0 || item.requiredPermissions.some((permission) => permissions.has(permission));
  const hasScreen = !item.requiredScreenPermissions?.length
    || item.requiredScreenPermissions.some((permission) => permissions.has(permission));
  const hasAll = (item.requiredAllPermissions ?? []).every((permission) => permissions.has(permission));
  return hasPower && hasScreen && hasAll;
}

// B-SAN3-18 (P3, R-A4/R-A8) — uma entrada aparece quando: é de plataforma; ou está no núcleo (`NUCLEO_MENU_PATHS`);
// ou a organização tem TODOS os seus `requiredModules` (todos-de: a entrada visível tem todo módulo que as rotas dela
// exigem, P5). Entrada de organização sem módulo e fora do núcleo NÃO aparece (default negar; o guard do registro em
// tests/san3-18-menu-modules.test.ts impede que ela exista).
function hasModule(item: NavigationItem, enabledModules: ReadonlySet<string>): boolean {
  if (item.platformOnly) return true;
  if (NUCLEO_MENU_PATHS.includes(item.path)) return true;
  if (!item.requiredModules?.length) return false;
  return item.requiredModules.every((moduleKey) => enabledModules.has(moduleKey));
}

function filterItemChildren(
  item: NavigationItem,
  predicate: (item: NavigationItem) => boolean,
): NavigationItem | null {
  const children = item.children
    ?.map((child) => filterItemChildren(child, predicate))
    .filter((child): child is NavigationItem => child !== null);

  if (!predicate(item) && (!children || children.length === 0)) {
    return null;
  }

  return {
    ...item,
    ...(children ? { children } : {}),
  };
}

function sortItems(items: readonly NavigationItem[]): NavigationItem[] {
  return [...items].sort((left, right) => left.order - right.order || left.id.localeCompare(right.id));
}

function sanitizeNavigationItem(item: NavigationItem): NavigationItem {
  const metadata = sanitizeMetadata(item.metadata);
  const children = item.children?.map(sanitizeNavigationItem);

  return {
    id: item.id,
    label: item.label,
    ...(item.description ? { description: item.description } : {}),
    path: item.path,
    icon: item.icon,
    group: item.group,
    order: item.order,
    status: item.status,
    requiredPermissions: [...item.requiredPermissions],
    ...(item.requiredScreenPermissions ? { requiredScreenPermissions: [...item.requiredScreenPermissions] } : {}),
    ...(item.requiredAllPermissions ? { requiredAllPermissions: [...item.requiredAllPermissions] } : {}),
    ...(item.requiredModules ? { requiredModules: [...item.requiredModules] } : {}),
    ...(item.platformOnly ? { platformOnly: true } : {}),
    ...(item.tenantOnly ? { tenantOnly: true } : {}),
    ...(children?.length ? { children } : {}),
    ...(item.relatedEndpoints ? { relatedEndpoints: [...item.relatedEndpoints] } : {}),
    ...(metadata ? { metadata } : {}),
  };
}

function sanitizeMetadata(metadata: Readonly<Record<string, unknown>> | undefined): Record<string, unknown> | undefined {
  if (!metadata) {
    return undefined;
  }

  const sanitized = Object.fromEntries(
    Object.entries(metadata).filter(([key]) => !sensitiveMetadataKeys.has(key.trim().toLowerCase())),
  );

  return Object.keys(sanitized).length ? sanitized : undefined;
}
