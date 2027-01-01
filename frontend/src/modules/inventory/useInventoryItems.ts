import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { readAllPages } from "../../services/api/read-all-pages";
import { useAuth } from "../../providers/AuthProvider";
import { useTenantContext } from "../../providers/TenantProvider";
import { listInventoryItemsFromApi } from "./inventory.service";
import type { InventoryItemsData, InventoryItemsFilters } from "./inventory.types";

export function useInventoryItems(filters: InventoryItemsFilters) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const [data, setData] = useState<InventoryItemsData>({ items: [], pagination: { limit: 20, offset: 0, total: 0 }, source: "api", costsVisible: false });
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
    const nextData = await readAllPages((page) => listInventoryItemsFromApi(context, { ...filters, ...page }));
    if (requestId !== latestRequest.current) return;
    // Depois de uma recusa, uma queda não traz os dados de volta: só uma leitura boa.
    setData((previous) => (nextData.source === "fallback" && previous.refused ? { ...nextData, refused: true } : nextData));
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
    refused: data.refused === true,
    costsVisible: data.costsVisible && !loading && !isRefreshing && !error,
    loading,
    isRefreshing,
    error,
    refresh,
  };
}
