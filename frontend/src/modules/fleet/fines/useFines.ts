import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { listFinesFromApi } from "./fines.service";
import type { FinesData, FinesFilters } from "./fines.types";

export function useFines(filters: FinesFilters) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const sequence = useRef(0);
  const [loaded, setLoaded] = useState<{ readonly key: string; readonly data: FinesData } | null>(null);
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

  const key = JSON.stringify([context, filters]);
  const data: FinesData = loaded?.key === key ? loaded.data : { items: [], pagination: { limit: filters.limit ?? 20, offset: 0, total: 0 }, source: "api" };

  // WS-UI-REFRESH — refresh(background): em segundo plano NÃO mostra o skeleton (mantém o dado atual
  // visível, sem flicker no auto-refresh); só a 1ª carga / refresh explícito usa `loading`.
  const refresh = useCallback(async (background = false) => {
    if (!activeContext) return;
    const current = ++sequence.current;

    if (background) setIsRefreshing(true);
    else setLoading(true);
    setError(null);
    const nextData = await listFinesFromApi(context, filters, { allPages: true });
    // A recusa vale até uma leitura boa: a queda que vier depois dela não devolve a lista antiga à tela.
    if (current !== sequence.current) return;
    setLoaded((previous) => {
      if (nextData.source !== "fallback" || previous?.key !== key) return { key, data: nextData };
      if (previous.data.refused || nextData.refused) return { key, data: { ...nextData, refused: true } };
      return { key, data: { ...nextData, summary: previous.data.summary } };
    });
    if (nextData.source === "fallback") setError(nextData.fallbackReason ?? "Fallback local ativo.");
    setLoading(false);
    setIsRefreshing(false);
  }, [activeContext, context, filters, key]);

  useEffect(() => {
    void refresh();
    return () => { sequence.current += 1; };
  }, [refresh]);

  return {
    items: data.items,
    summary: data.summary,
    pagination: data.pagination,
    source: data.source,
    refused: data.refused === true,
    loading,
    isRefreshing,
    error,
    refresh,
  };
}
