import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "../../providers/AuthProvider";
import { useTenantContext } from "../../providers/TenantProvider";
import { listRoleDefinitions } from "./users.service";
import type { RoleDefinitionsData } from "./users.types";

// B-LEG-M11-06 — carrega a definição dos perfis (GET /roles) só para quem tem `roles.manage`; sem a permissão não
// chama a API e a tela diz que a matriz é de quem administra a organização.
// B-LEG-M11-06b — a tela Perfis de acesso reusa este hook (um só carregamento de GET /roles no módulo). Para ela o hook
// também devolve `refresh(background?)`, `stale` e `lastUpdatedAt`: uma atualização em SEGUNDO PLANO que falha por rede
// não apaga o que está na tela, só marca "dados desatualizados". A carga normal (a que Usuários usa) segue igual.
export function useRoleDefinitions(enabled: boolean) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const [data, setData] = useState<RoleDefinitionsData>({ roles: [], source: "api" });
  const [loading, setLoading] = useState(false);
  const [stale, setStale] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const current = useRef(data);
  current.current = data;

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

  const refresh = useCallback(
    async (background = false) => {
      if (!activeContext || !enabled) return;
      if (!background) setLoading(true);
      const result = await listRoleDefinitions(context);
      const keepOnScreen =
        background && result.source === "fallback" && current.current.source === "api" && current.current.roles.length > 0;
      if (keepOnScreen) {
        setStale(true);
      } else {
        setData(result);
        setStale(false);
        if (result.source === "api") setLastUpdatedAt(new Date().toISOString());
      }
      if (!background) setLoading(false);
    },
    [activeContext, context, enabled],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { data, loading, refresh, stale, lastUpdatedAt };
}
