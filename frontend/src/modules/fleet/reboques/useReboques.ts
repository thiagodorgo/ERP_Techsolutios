import { useCallback, useEffect, useMemo, useState } from "react";

import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { listReboquesFromApi, loadReboqueAuthorizationTotals } from "./reboques.service";
import type { ReboqueAuthorizationFilter, ReboqueAuthorizationTotals, ReboquesData, ReboquesFilters } from "./reboques.types";

// Hook de listagem de Reboques / frota de guinchos. Carrega a janela (limit) uma vez;
// busca/situação/ordenação/paginação são client-side na dense-list (mesmo padrão dos
// Cadastros irmãos). Espelha `useSuppliers`, acrescentando `lastUpdatedAt` para o selo
// "Dados desatualizados" (StaleDataBanner) quando o fallback local assume.
export function useReboques(filters: ReboquesFilters, options: { readonly enabled?: boolean } = {}) {
  const enabled = options.enabled ?? true;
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
      if (!activeContext || !enabled) return;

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
    [activeContext, context, enabled, filters],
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

const EMPTY_TOTALS: ReboqueAuthorizationTotals = { valid: null, expiring: null, expired: null, none: null };

// Os 4 blocos de validade: o número é o `total` do servidor para reboques ATIVOS (a lista da tela carrega no máximo
// 100 e contar nela esconderia gente). `null` = ainda não carregou ou a consulta falhou: a tela mostra "—", nunca zero.
export function useReboqueAuthorizationBlocks() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const [authorizationTotals, setTotals] = useState<ReboqueAuthorizationTotals>(EMPTY_TOTALS);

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
    setTotals(await loadReboqueAuthorizationTotals(context));
  }, [activeContext, context]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const blocks: readonly { readonly filter: ReboqueAuthorizationFilter; readonly value: number | null }[] = [
    { filter: "valid", value: authorizationTotals.valid },
    { filter: "expiring", value: authorizationTotals.expiring },
    { filter: "expired", value: authorizationTotals.expired },
    { filter: "none", value: authorizationTotals.none },
  ];
  return { blocks, refresh };
}
