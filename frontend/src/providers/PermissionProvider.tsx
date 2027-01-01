import { createContext, useContext, useMemo, type ReactNode } from "react";

import type { UserRole } from "../modules/auth/types";
import type { TenantContext } from "../modules/context/types";
import type { NavigationMenuState } from "../modules/navigation/navigation.types";
import { useNavigationMenu } from "../modules/navigation/useNavigationMenu";
import { platformAccessAllows } from "../navigation/platformNavigation";
import { useAuth } from "./AuthProvider";
import { useTenantContext } from "./TenantProvider";
import { canPermission, hasAnyPermission } from "./permission-logic";

type PermissionContextValue = {
  can: (permission: string) => boolean;
  hasAny: (permissions: readonly string[]) => boolean;
  permissions: string[];
  roles: UserRole[];
  activeContext: TenantContext | null;
  navigation: PermissionNavigation;
  /** B-TELAS-PERMISSAO-POR-USUARIO-b — enquanto o menu carrega, a decisão de `screen:*` é fail-closed. */
  screenAccessLoading: boolean;
  screenAccessError: Error | null;
  retryScreenAccess: () => Promise<void>;
};

const PermissionContext = createContext<PermissionContextValue | null>(null);

export function PermissionProvider({ children }: { children: ReactNode }) {
  const navigation = useNavigationMenu();
  return <PermissionSnapshotProvider navigation={navigation}>{children}</PermissionSnapshotProvider>;
}

type PermissionNavigation = Pick<NavigationMenuState, "allowedScreenPermissions" | "loading" | "error" | "refetch">
  & Partial<Pick<NavigationMenuState, "items" | "governedPaths" | "enabledModules" | "allowedScreenIds" | "screenRoutes" | "hasMetadata" | "effectivePermissions">>;

export function PermissionSnapshotProvider({ children, navigation }: { children: ReactNode; navigation: PermissionNavigation }) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  // A fonte do conjunto efetivo de telas é o MESMO cálculo do servidor (GET /api/v1/navigation/menu → metadata),
  // não as permissões do login: elas não trazem a derivação por módulo+ação nem o `deny` individual.
  // O menu é a autoridade; enquanto não carrega (ou se falhar), o conjunto fica vazio → nada de tela é liberado.
  const {
    allowedScreenPermissions,
    loading: screenAccessLoading,
    error: screenAccessError,
    refetch: retryScreenAccess,
  } = navigation;
  const allowedScreenSet = useMemo(() => new Set(screenAccessLoading || screenAccessError ? [] : allowedScreenPermissions), [allowedScreenPermissions, screenAccessLoading, screenAccessError]);

  const value = useMemo<PermissionContextValue>(
    () => {
      const roles = [...new Set([...(session?.user.roles ?? []), ...(activeContext ? [activeContext.role] : [])])];
      // Ações e telas usam a decisão efetiva do servidor, incluindo Ver, Usar e negações.
      // Resposta com metadados incompletos fecha as ações. Sem metadados, o shell não abre navegação da organização.
      const platformActor = session?.user.backendRoles?.some((role) => role === "platform_admin" || role === "super_admin") || session?.user.roles.includes("Super Admin");
      const source = platformActor ? session?.user.permissions ?? [] : navigation.effectivePermissions ?? (navigation.hasMetadata ? [] : session?.user.permissions ?? []);
      const permissions = !platformActor && (screenAccessLoading || screenAccessError) ? [] : [
        ...new Set(source.filter((permission) => !permission.startsWith("screen:"))),
        ...allowedScreenPermissions,
      ];
      const decision = { roles, permissions, allowedScreenPermissions: allowedScreenSet };

      return {
        permissions,
        roles,
        activeContext,
        navigation,
        can(permission) {
          return canPermission(permission, decision);
        },
        hasAny(requiredPermissions) {
          return hasAnyPermission(requiredPermissions, decision);
        },
        screenAccessLoading: platformActor ? false : screenAccessLoading,
        screenAccessError: platformActor ? null : screenAccessError,
        retryScreenAccess,
      };
    },
    [activeContext, allowedScreenPermissions, allowedScreenSet, navigation, retryScreenAccess, screenAccessError, screenAccessLoading, session],
  );

  return <PermissionContext.Provider value={value}>{children}</PermissionContext.Provider>;
}

// B-PLAT-MENU-UNICO (errata A-01) — dentro do console da plataforma, can/hasAny seguem o predicado do servidor, sem o atalho de isPlatformAdmin.
export function PlatformPermissionScope({ children }: { children: ReactNode }) {
  const parent = usePermissions();
  const value = useMemo<PermissionContextValue>(() => ({
    ...parent,
    can: (permission) => platformAccessAllows(parent, [permission]),
    hasAny: (requiredPermissions) => requiredPermissions.some((permission) => platformAccessAllows(parent, [permission])),
  }), [parent]);
  return <PermissionContext.Provider value={value}>{children}</PermissionContext.Provider>;
}

export function usePermissions() {
  const context = useContext(PermissionContext);
  if (!context) throw new Error("usePermissions must be used within PermissionProvider");
  return context;
}
