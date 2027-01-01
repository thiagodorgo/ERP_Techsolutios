import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { readAllPages } from "../../../services/api/read-all-pages";
import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { listOperatorProfilesFromApi } from "./operator-profiles.service";
import type { OperatorProfilesData, OperatorProfilesFilters } from "./operator-profiles.types";

// Hook de listagem de Profissionais. Aceita filtro server-side por consentimento (hasConsent):
// ao mudar, a janela é rebuscada; busca/situação/ordenação/paginação são client-side na dense-list.
export function useOperatorProfiles(filters: OperatorProfilesFilters) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const [data, setData] = useState<OperatorProfilesData>({ items: [], pagination: { limit: 20, offset: 0, total: 0 }, source: "api" });
  const [loading, setLoading] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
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

  // WS-UI-REFRESH — refresh(background): em segundo plano NÃO mostra o skeleton (mantém o dado atual
  // visível, sem flicker no auto-refresh); só a 1ª carga / refresh explícito usa `loading`.
  // Só a resposta do pedido mais recente vale.
  const latestRequest = useRef(0);
  const refresh = useCallback(async (background = false) => {
    const requestId = ++latestRequest.current;
    if (!activeContext) return;

    if (background) setIsRefreshing(true);
    else setLoading(true);
    setError(null);
    const nextData = await readAllPages((page) => listOperatorProfilesFromApi(context, { ...filters, ...page }));
    if (requestId !== latestRequest.current) return;
    setData(nextData);
    if (nextData.source === "fallback") setError(nextData.fallbackReason ?? "Fallback local ativo.");
    setLoading(false);
    setIsRefreshing(false);
  }, [activeContext, context, filters]);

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
    refresh,
  };
}
