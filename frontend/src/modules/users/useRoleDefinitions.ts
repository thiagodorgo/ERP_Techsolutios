import { useCallback, useEffect, useMemo, useState } from "react";

import { useAuth } from "../../providers/AuthProvider";
import { useTenantContext } from "../../providers/TenantProvider";
import { listRoleDefinitions } from "./users.service";
import type { RoleDefinitionsData } from "./users.types";

// B-LEG-M11-06 — carrega a definição dos perfis (GET /roles) só para quem tem `roles.manage`; sem a permissão não
// chama a API e a tela diz que a matriz é de quem administra a organização.
export function useRoleDefinitions(enabled: boolean) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const [data, setData] = useState<RoleDefinitionsData>({ roles: [], source: "api" });
  const [loading, setLoading] = useState(false);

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

  const refresh = useCallback(async () => {
    if (!activeContext || !enabled) return;
    setLoading(true);
    setData(await listRoleDefinitions(context));
    setLoading(false);
  }, [activeContext, context, enabled]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { data, loading };
}
