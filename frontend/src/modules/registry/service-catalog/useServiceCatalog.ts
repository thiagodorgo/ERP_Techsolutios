import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { readAllPages } from "../../../services/api/read-all-pages";
import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { listServiceCatalogFromApi } from "./service-catalog.service";
import type { ServiceCatalogData, ServiceCatalogFilters } from "./service-catalog.types";

const EMPTY_DATA: ServiceCatalogData = { items: [], pagination: { limit: 20, offset: 0, total: 0 }, hasActiveCustodyLink: false, source: "api" };

export function useServiceCatalog(filters: ServiceCatalogFilters) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  // A lista fica presa à organização e filial em que foi lida: a de outra nunca aparece no lugar.
  const scope = `${activeContext?.tenantId ?? ""}|${activeContext?.branchId ?? ""}`;
  const [state, setState] = useState<{ readonly scope: string; readonly data: ServiceCatalogData }>({ scope, data: EMPTY_DATA });
  const [loading, setLoading] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Resposta mais velha que a última aplicada é descartada: ela não desfaz o que já está na tela.
  const issued = useRef(0);
  const settled = useRef(0);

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

    const turn = ++issued.current;
    if (background) setIsRefreshing(true);
    else setLoading(true);
    setError(null);
    const nextData = await readAllPages((page) => listServiceCatalogFromApi(context, { ...filters, ...page }));
    if (turn < settled.current) return;
    settled.current = turn;
    // A recusa vale até uma leitura boa: a queda que vier depois dela não devolve a lista antiga à tela.
    setState((previous) => ({
      scope,
      data: nextData.source === "fallback" && previous.scope === scope && previous.data.refused ? { ...nextData, refused: true } : nextData,
    }));
    if (nextData.source === "fallback") setError(nextData.fallbackReason ?? "Fallback local ativo.");
    setLoading(false);
    setIsRefreshing(false);
  }, [activeContext, context, filters, scope]);

  // Ao gravar, uma lista pedida antes e ainda a caminho não vale mais. Quem chama recarrega em seguida.
  const discardPending = useCallback(() => {
    settled.current = issued.current + 1;
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const data = state.scope === scope ? state.data : EMPTY_DATA;

  return {
    items: data.items,
    pagination: data.pagination,
    hasActiveCustodyLink: data.hasActiveCustodyLink,
    source: data.source,
    refused: data.refused === true,
    loading,
    isRefreshing,
    error,
    refresh,
    discardPending,
  };
}
