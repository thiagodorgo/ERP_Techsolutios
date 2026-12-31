import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isMockMode } from "../../../config/env";
import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { listYardsFromApi } from "./yards.service";
import { readAllPages } from "../../../services/api/read-all-pages";
import type { YardsData, YardsFilters } from "./yards.types";

const emptyData = (): YardsData => ({ items: [], pagination: { limit: 20, offset: 0, total: 0 }, source: "api" });
type Snapshot = { scope: string; data: YardsData; loading: boolean; isRefreshing: boolean; error: string | null; denied: boolean; stale: boolean; at: Date | null };
const initial = (scope: string, loading = false): Snapshot => ({ scope, data: emptyData(), loading, isRefreshing: false, error: null, denied: false, stale: false, at: null });

// O catálogo vem inteiro: todo uso escolhe, dá nome ou filtra no navegador, e o 101º pátio não pode sumir.
// A última leitura pertence à sessão e ao contexto que a receberam. Recusa nunca conserva catálogo.
export function useYards(filters: YardsFilters) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const context = useMemo(() => ({ token: session?.accessToken, tenantId: activeContext?.tenantId, branchId: activeContext?.branchId, role: activeContext?.role, permissions: activeContext?.permissions }), [activeContext, session?.accessToken]);
  const scope = JSON.stringify([context.token, context.tenantId, context.branchId]);
  const latestScope = useRef(scope);
  latestScope.current = scope;
  const sequence = useRef(0);
  const good = useRef<{ scope: string; data: YardsData; at: Date } | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot>(() => initial(scope, Boolean(activeContext) && !isMockMode()));
  const refresh = useCallback(async (background = false) => {
    if (!activeContext) return;
    const request = ++sequence.current;
    setSnapshot((previous) => ({ ...(previous.scope === scope ? previous : initial(scope)), loading: !background, isRefreshing: background, error: null }));
    const next = await readAllPages((page) => listYardsFromApi(context, { ...filters, ...page }));
    if (latestScope.current !== scope || sequence.current !== request) return;
    if (next.source === "fallback") {
      if (next.failureKind === "forbidden") {
        good.current = null;
        setSnapshot({ ...initial(scope), denied: true });
      } else {
        const kept = good.current?.scope === scope ? good.current : null;
        setSnapshot({ ...initial(scope), data: kept?.data ?? next, error: next.fallbackReason ?? "Não foi possível consultar os pátios.", stale: kept !== null, at: kept?.at ?? null });
      }
    } else {
      const at = new Date();
      good.current = { scope, data: next, at };
      setSnapshot({ ...initial(scope), data: next, at });
    }
  }, [activeContext, context, filters, scope]);
  useEffect(() => {
    void refresh();
    return () => { sequence.current++; };
  }, [refresh]);
  const visible = snapshot.scope === scope ? snapshot : initial(scope, Boolean(activeContext) && !isMockMode());
  return { items: visible.data.items, pagination: visible.data.pagination, source: visible.data.source, loading: visible.loading, isRefreshing: visible.isRefreshing, error: visible.error, denied: visible.denied, stale: visible.stale, lastUpdatedAt: visible.at, refresh };
}
