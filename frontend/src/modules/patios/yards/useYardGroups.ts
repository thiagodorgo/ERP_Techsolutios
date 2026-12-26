import { useCallback, useEffect, useMemo, useState } from "react";

import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { listYardGroups } from "./yards.service";
import type { YardGroup } from "./yards.types";

// B-CADASTROS-COMPLETOS (F4) — carrega os grupos de pátios da organização UMA vez (o formulário e o
// filtro "Sem grupo" consomem a mesma lista). Modo mock → lista vazia honesta (D-007); erro real → vazio
// com aviso, nunca fabrica grupo.
export function useYardGroups() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const [groups, setGroups] = useState<YardGroup[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
    if (!activeContext) return;
    setLoading(true);
    setError(null);
    try {
      setGroups(await listYardGroups(context));
    } catch {
      setError("Não foi possível carregar os grupos de pátios.");
    } finally {
      setLoading(false);
    }
  }, [activeContext, context]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { groups, loading, error, refresh };
}