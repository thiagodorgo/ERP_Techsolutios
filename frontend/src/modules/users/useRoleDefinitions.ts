import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "../../providers/AuthProvider";
import { useTenantContext } from "../../providers/TenantProvider";
import { listRoleDefinitions } from "./users.service";
import type { RoleDefinitionsData, UsersApiContext } from "./users.types";

const INITIAL_ROLES: RoleDefinitionsData = { roles: [], source: "api" };

type RoleLoad = {
  readonly context: UsersApiContext;
  readonly data: RoleDefinitionsData;
  readonly stale: boolean;
  readonly lastUpdatedAt: string | null;
};

// B-LEG-M11-06 — carrega a definição dos perfis (GET /roles) só para quem tem `roles.manage`; sem a permissão não
// chama a API e a tela diz que a matriz é de quem administra a organização.
// B-LEG-M11-06b — a tela Perfis de acesso reusa este hook (um só carregamento de GET /roles no módulo). Para ela o hook
// também devolve `refresh(background?)`, `stale` e `lastUpdatedAt`: uma atualização em SEGUNDO PLANO que falha por rede
// não apaga o que está na tela, só marca "dados desatualizados". A carga normal (a que Usuários usa) segue igual.
export function useRoleDefinitions(enabled: boolean, withUserCounts = false) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const [load, setLoad] = useState<RoleLoad>();
  const [loadingContext, setLoadingContext] = useState<UsersApiContext>();

  const context = useMemo(
    () => ({
      token: session?.accessToken,
      tenantId: activeContext?.tenantId,
      branchId: activeContext?.branchId,
      role: activeContext?.role,
      permissions: activeContext?.permissions,
    }),
    [activeContext, session?.accessToken],
  );

  const activeRequest = useRef({ context, enabled, withUserCounts });
  activeRequest.current = { context, enabled, withUserCounts };
  const requestSequence = useRef(0);

  const refresh = useCallback(
    async (background = false) => {
      if (!activeContext || !enabled) return;
      const sequence = ++requestSequence.current;
      if (!background) setLoadingContext(context);
      const result = await listRoleDefinitions(context, withUserCounts);
      const current = activeRequest.current;
      if (current.context !== context || !current.enabled || current.withUserCounts !== withUserCounts || sequence !== requestSequence.current) {
        return;
      }

      setLoad((previous) => {
        const sameContext = previous?.context === context ? previous : undefined;
        if (background && result.source === "fallback" && sameContext?.data.source === "api" && sameContext.data.roles.length > 0) {
          return { ...sameContext, stale: true };
        }
        return {
          context,
          data: result,
          stale: false,
          lastUpdatedAt: result.source === "api" ? new Date().toISOString() : sameContext?.lastUpdatedAt ?? null,
        };
      });
      setLoadingContext(undefined);
    },
    [activeContext, context, enabled, withUserCounts],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const own = enabled && load?.context === context ? load : undefined;
  return {
    data: own?.data ?? INITIAL_ROLES,
    loading: enabled && loadingContext === context,
    stale: own?.stale ?? false,
    lastUpdatedAt: own?.lastUpdatedAt ?? null,
    refresh,
  };
}
