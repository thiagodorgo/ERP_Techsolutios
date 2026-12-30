import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "../../providers/AuthProvider";
import { useTenantContext } from "../../providers/TenantProvider";
import { adaptBackendNavigationMenu } from "./navigation.adapter";
import { getLocalNavigationMenu } from "./navigation.local";
import { getNavigationMenu } from "./navigation.service";
import type { NavigationMenuState, NavigationScope } from "./navigation.types";

type UseNavigationMenuOptions = {
  scope?: NavigationScope;
  enabled?: boolean;
};

type MenuSnapshot = Omit<NavigationMenuState, "refetch">;

const emptyMenu: MenuSnapshot = {
  items: [],
  loading: false,
  error: null,
  isFallback: true,
  hasMetadata: false,
  governedPaths: [],
  enabledModules: [],
  allowedScreenIds: [],
  screenRoutes: [],
  allowedScreenPermissions: [],
};

const loadingMenu: MenuSnapshot = { ...emptyMenu, loading: true };

export function useNavigationMenu(options: UseNavigationMenuOptions = {}): NavigationMenuState {
  const { scope, enabled = true } = options;
  const { session, isAuthenticated } = useAuth();
  const { activeContext } = useTenantContext();
  const tenantId = activeContext?.tenantId;
  const sessionTenantId = session?.tenant?.id;
  const userId = session?.user.id;
  const sessionId = session?.sessionId;
  const token = session?.accessToken;
  const waitingForContext = !!sessionTenantId && sessionTenantId !== tenantId;
  const request = useMemo(
    () => ({ scope, enabled, tenantId, sessionTenantId, userId, sessionId, token, isAuthenticated }),
    [scope, enabled, tenantId, sessionTenantId, userId, sessionId, token, isAuthenticated],
  );
  const fallback = useMemo<MenuSnapshot>(() => ({
    ...emptyMenu,
    // O menu local só é usado quando o consumidor desliga a consulta.
    items: adaptBackendNavigationMenu(getLocalNavigationMenu(scope)),
  }), [scope]);
  const [result, setResult] = useState<{ request: typeof request; menu: MenuSnapshot }>();
  const active = useRef<{ request: typeof request; controller?: AbortController } | null>(null);
  const canFetch = enabled && isAuthenticated && !!tenantId && !waitingForContext;

  useLayoutEffect(() => {
    const current: NonNullable<typeof active.current> = { request };
    active.current = current;
    return () => {
      active.current = null;
      current.controller?.abort();
    };
  }, [request]);

  const refetch = useCallback(async () => {
    const current = active.current;
    if (!canFetch || !current || current.request !== request) return;

    current.controller?.abort();
    const controller = new AbortController();
    current.controller = controller;
    setResult({ request, menu: loadingMenu });

    try {
      const response = await getNavigationMenu(request.scope, {
        tenantId: request.tenantId,
        token: request.token,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;

      const items = adaptBackendNavigationMenu(response);
      const menu = {
        ...emptyMenu,
        items,
        isFallback: false,
        hasMetadata: Object.keys(response.metadata ?? {}).length > 0,
        governedPaths: response.metadata?.governedPaths ?? [],
        enabledModules: response.metadata?.enabledModules ?? [],
        allowedScreenPermissions: response.metadata?.allowedScreenPermissions ?? [],
        allowedScreenIds: response.metadata?.allowedScreenIds ?? [],
        screenRoutes: response.metadata?.screenRoutes ?? [],
      };
      setResult({ request, menu });
    } catch (caughtError) {
      if (controller.signal.aborted) return;

      const error = caughtError instanceof Error ? caughtError : new Error("Navigation menu unavailable.");
      setResult({ request, menu: { ...emptyMenu, error } });
    }
  }, [canFetch, request]);

  useEffect(() => {
    void refetch();
  }, [refetch]);

  // No primeiro render da troca, o resultado anterior já não pertence a esta sessão.
  if (!enabled) return { ...fallback, refetch };
  if (!isAuthenticated) return { ...emptyMenu, refetch };
  const menu = canFetch && result?.request === request ? result.menu : loadingMenu;
  return { ...menu, refetch };
}
