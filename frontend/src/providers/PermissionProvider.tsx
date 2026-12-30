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
  & Partial<Pick<NavigationMenuState, "items" | "governedPaths" | "enabledModules" | "allowedScreenIds" | "screenRoutes" | "hasMetadata">>;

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
  const allowedScreenSet = useMemo(() => new Set(allowedScreenPermissions), [allowedScreenPermissions]);

  const value = useMemo<PermissionContextValue>(
    () => {
      const roles = [...new Set([...(session?.user.roles ?? []), ...(activeContext ? [activeContext.role] : [])])];
      // As chaves de tela do login são trocadas pelo conjunto efetivo: `deny` some, derivação entra, `allow` não
      // concede ação. As chaves de ação continuam vindo da sessão. Assim TODOS os consumidores de
      // `permissions.includes("screen:X")` (menu, atalhos, abas, botões, guardas de rota) usam o mesmo predicado.
      const permissions = [
        ...new Set((session?.user.permissions ?? []).filter((permission) => !permission.startsWith("screen:"))),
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
        screenAccessLoading,
        screenAccessError,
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