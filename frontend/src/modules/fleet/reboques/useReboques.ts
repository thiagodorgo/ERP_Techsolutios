import { useCallback, useEffect, useMemo, useState } from "react";

import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { listReboquesFromApi } from "./reboques.service";
import type { ReboquesData, ReboquesFilters } from "./reboques.types";

// Hook de listagem de Reboques / frota de guinchos. Carrega a janela (limit) uma vez;
// busca/situação/ordenação/paginação são client-side na dense-list (mesmo padrão dos
// Cadastros irmãos). Espelha `useSuppliers`, acrescentando `lastUpdatedAt` para o selo
// "Dados desatualizados" (StaleDataBanner) quando o fallback local assume.
export function useReboques(filters: ReboquesFilters) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const [data, setData] = useState<ReboquesData>({ items: [], pagination: { limit: 20, offset: 0, total: 0 }, source: "api" });
  const [loading, setLoading] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);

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
      if (!activeContext) return;

      if (background) setIsRefreshing(true);
      else setLoading(true);
      setError(null);
      const nextData = await listReboquesFromApi(context, filters);
      setData(nextData);
      if (nextData.source === "fallback") setError(nextData.fallbackReason ?? "Fallback local ativo.");
      else setLastUpdatedAt(new Date().toISOString());
      setLoading(false);
      setIsRefreshing(false);
    },
    [activeContext, context, filters],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return {
    items: data.items,
    pagination: data.pagination,
    source: data.source,
    loading,
    isRefreshing,
    error,
    lastUpdatedAt,
    refresh,
  };
}