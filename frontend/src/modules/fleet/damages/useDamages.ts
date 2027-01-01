import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { listDamagesFromApi } from "./damages.service";
import type { DamageData, DamageFilters } from "./damages.types";

export function useDamages(filters: DamageFilters) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const [data, setData] = useState<DamageData>({ items: [], pagination: { limit: 20, offset: 0, total: 0 }, source: "api" });
  const [loading, setLoading] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // B-FROTA-DANO-APROVACAO F2 (§7) — acesso não permitido (403) e dado desatualizado (a consulta falhou depois
  // de uma carga boa: a lista anterior fica visível, com o aviso e a hora da última atualização).
  const [forbidden, setForbidden] = useState(false);
  const [stale, setStale] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const lastGoodRef = useRef<DamageData | null>(null);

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
  const refresh = useCallback(async (background = false) => {
    if (!activeContext) return;

    if (background) setIsRefreshing(true);
    else setLoading(true);
    setError(null);
    const nextData = await listDamagesFromApi(context, filters, { allPages: true });
    if (nextData.source === "fallback") {
      setForbidden(nextData.forbidden === true);
      setError(nextData.forbidden ? null : nextData.fallbackReason ?? "Fallback local ativo.");
      // Já havia dado bom: mantém a lista e marca desatualizado, em vez de apagar o que o usuário via.
      const keep = !nextData.forbidden && lastGoodRef.current !== null && lastGoodRef.current.items.length > 0;
      setStale(keep);
      if (!keep) setData(nextData);
    } else {
      lastGoodRef.current = nextData;
      setData(nextData);
      setForbidden(false);
      setStale(false);
      setLastUpdatedAt(new Date().toISOString());
    }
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
    forbidden,
    stale,
    lastUpdatedAt,
    refresh,
  };
}
