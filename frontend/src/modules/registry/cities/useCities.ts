import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { listCitiesFromApi } from "./cities.service";
import type { CitiesData, CitiesFilters } from "./cities.types";

// Hook de listagem de Cidades. Carrega a janela (limit) uma vez; busca/tipo/ordenação/
// paginação são client-side na dense-list (mesmo padrão dos Cadastros irmãos).
export function useCities(filters: CitiesFilters) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const [data, setData] = useState<CitiesData>({ items: [], pagination: { limit: 20, offset: 0, total: 0 }, source: "api" });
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

  // Só a última consulta vale: resposta atrasada (ou de uma tela já desmontada) não escreve por cima.
  const sequence = useRef(0);
  useEffect(() => () => { sequence.current += 1; }, []);

  // WS-UI-REFRESH — refresh(background): em segundo plano NÃO mostra o skeleton (mantém o dado atual
  // visível, sem flicker no auto-refresh); só a 1ª carga / refresh explícito usa `loading`.
  const refresh = useCallback(async (background = false) => {
    if (!activeContext) return;

    if (background) setIsRefreshing(true);
    else setLoading(true);
    setError(null);
    const mine = ++sequence.current;
    const nextData = await listCitiesFromApi(context, filters, { allPages: true });
    if (mine !== sequence.current) return;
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
    forbidden: data.forbidden === true,
    loading,
    isRefreshing,
    error,
    refresh,
  };
}