import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { readAllPages } from "../../../services/api/read-all-pages";
import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { listVehiclesFromApi } from "./vehicles.service";
import type { VehiclesData, VehiclesFilters } from "./vehicles.types";

const EMPTY_VEHICLES: VehiclesData = { items: [], pagination: { limit: 20, offset: 0, total: 0 }, source: "api" };

export function useVehicles(filters: VehiclesFilters, enabled = true, purpose: "registry" | "fleet" = "registry") {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const [data, setData] = useState(EMPTY_VEHICLES);
  const request = useRef(0);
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
  const refresh = useCallback(async (background = false) => {
    if (!activeContext || !enabled) return;
    const current = ++request.current;

    if (background) setIsRefreshing(true);
    else setLoading(true);
    setError(null);
    const nextData = await readAllPages((page) => listVehiclesFromApi(context, { ...filters, ...page }, purpose));
    if (current !== request.current) return;
    setData(nextData);
    if (nextData.source === "fallback") setError(nextData.fallbackReason ?? "Fallback local ativo.");
    setLoading(false);
    setIsRefreshing(false);
  }, [activeContext, context, enabled, filters, purpose]);

  useEffect(() => {
    if (enabled) {
      void refresh();
    } else {
      setData(EMPTY_VEHICLES);
      setError(null);
      setLoading(false);
      setIsRefreshing(false);
    }
    return () => { request.current += 1; };
  }, [enabled, refresh]);

  return {
    items: enabled ? data.items : EMPTY_VEHICLES.items,
    pagination: enabled ? data.pagination : EMPTY_VEHICLES.pagination,
    source: enabled ? data.source : EMPTY_VEHICLES.source,
    loading: enabled && loading,
    isRefreshing: enabled && isRefreshing,
    error: enabled ? error : null,
    refresh,
  };
}
