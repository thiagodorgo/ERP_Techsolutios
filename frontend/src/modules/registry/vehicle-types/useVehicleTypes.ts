import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { readAllPages } from "../../../services/api/read-all-pages";
import { createLatestRequestGate } from "../../../hooks/latestRequestGate";
import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { listVehicleTypesFromApi } from "./vehicle-types.service";
import type { VehicleTypesData, VehicleTypesFilters } from "./vehicle-types.types";

// Hook de listagem de Tipos de Veículo. Carrega a janela (limit) uma vez; busca/situação/
// ordenação/paginação são client-side na dense-list (mesmo padrão dos Cadastros irmãos).
export function useVehicleTypes(filters: VehicleTypesFilters) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const [data, setData] = useState<VehicleTypesData>({ items: [], pagination: { limit: 20, offset: 0, total: 0 }, source: "api" });
  const [loading, setLoading] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const gate = useRef(createLatestRequestGate()).current;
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
  const refresh = useCallback(async (background = false) => {
    if (!activeContext) return;

    const ticket = gate.begin();
    if (background) setIsRefreshing(true);
    else setLoading(true);
    setError(null);
    const nextData = await readAllPages((page) => listVehicleTypesFromApi(context, { ...filters, ...page }));
    if (!gate.isLatest(ticket)) return;
    // A recusa vale até uma leitura boa: a queda que vier depois dela não devolve a lista à tela.
    setData((previous) => (nextData.source === "fallback" && previous.refused ? { ...nextData, refused: true } : nextData));
    if (nextData.source === "fallback") setError(nextData.fallbackReason ?? "Fallback local ativo.");
    setLoading(false);
    setIsRefreshing(false);
  }, [activeContext, context, filters, gate]);

  useEffect(() => {
    void refresh();
    return () => gate.invalidate();
  }, [gate, refresh]);

  return {
    items: data.items,
    pagination: data.pagination,
    source: data.source,
    refused: data.refused === true,
    loading,
    isRefreshing,
    error,
    refresh,
  };
}