import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { readAllPages } from "../../../services/api/read-all-pages";
import { createLatestRequestGate } from "../../../hooks/latestRequestGate";
import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { listGuincheirosFromApi } from "./guincheiros.service";
import type { GuincheirosData, GuincheirosFilters } from "./guincheiros.types";

// Hook de listagem de Guincheiros. Carrega a janela (limit) uma vez; busca/situação/ordenação/
// paginação são client-side na dense-list (mesmo padrão de useReboques, com identidade da organização).
export function useGuincheiros(filters: GuincheirosFilters, options: { readonly enabled?: boolean } = {}) {
  const enabled = options.enabled ?? true;
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  type Result = { readonly identity: string; readonly data: GuincheirosData; readonly error: string | null; readonly lastUpdatedAt: string | null };
  const [result, setResult] = useState<Result | null>(null);
  const [loadingFlag, setLoading] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const gate = useRef(createLatestRequestGate()).current;
  const identity = `${activeContext?.tenantId ?? ""}|${JSON.stringify(filters)}`;
  const current = result !== null && result.identity === identity ? result : null;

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
      if (!activeContext || !enabled) {
        gate.invalidate();
        setLoading(false);
        setIsRefreshing(false);
        return;
      }

      const ticket = gate.begin();
      if (background) setIsRefreshing(true);
      else setLoading(true);
      setResult((previous) => (previous !== null && previous.identity === identity ? { ...previous, error: null } : previous));
      const nextData = await readAllPages((page) => listGuincheirosFromApi(context, { ...filters, ...page }));
      if (!gate.isLatest(ticket)) return;
      setResult((previous) => ({
        identity,
        data: nextData,
        error: nextData.source === "fallback" ? (nextData.fallbackReason ?? "Fallback local ativo.") : null,
        lastUpdatedAt: nextData.source === "fallback" ? (previous !== null && previous.identity === identity ? previous.lastUpdatedAt : null) : new Date().toISOString(),
      }));
      setLoading(false);
      setIsRefreshing(false);
    },
    [activeContext, context, enabled, filters, gate, identity],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const data = current?.data ?? EMPTY_DATA;
  return {
    items: data.items,
    pagination: data.pagination,
    source: data.source,
    loading: loadingFlag || (enabled && activeContext !== null && current === null && result !== null),
    isRefreshing,
    error: current?.error ?? null,
    lastUpdatedAt: current?.lastUpdatedAt ?? null,
    refresh,
  };
}

const EMPTY_DATA: GuincheirosData = { items: [], pagination: { limit: 20, offset: 0, total: 0 }, source: "api" };