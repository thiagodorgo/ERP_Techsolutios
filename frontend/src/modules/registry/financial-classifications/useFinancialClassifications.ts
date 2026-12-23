import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { getUsage, listClassifications } from "./financial-classifications.service";
import type { ClassificationQuery, ClassificationType, ClassificationItem, ClassificationPagination, ClassificationUsage } from "./financial-classifications.types";

export function useFinancialClassifications(type: ClassificationType, query: ClassificationQuery) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const sequence = useRef(0);
  const [items, setItems] = useState<ClassificationItem[]>([]);
  const [usageItems, setUsageItems] = useState<ClassificationUsage[]>([]);
  const [pagination, setPagination] = useState<ClassificationPagination>({ limit: query.limit, offset: 0, total: 0 });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const context = useMemo(() => ({ token: session?.accessToken, tenantId: activeContext?.tenantId, branchId: activeContext?.branchId, role: activeContext?.role, permissions: activeContext?.permissions }), [activeContext, session?.accessToken]);

  const refresh = useCallback(async (background = false) => {
    if (!activeContext) return;
    const current = ++sequence.current;
    if (background) setRefreshing(true); else setLoading(true);
    setError(null);
    try {
      const [list, usage] = await Promise.all([
        listClassifications(context, type, query),
        type === "history" ? Promise.resolve({ months: [], items: [] }) : getUsage(context, type),
      ]);
      if (current !== sequence.current) { setStale(true); return; }
      setItems(list.items);
      setPagination(list.pagination);
      setUsageItems(usage.items);
      setStale(false);
    } catch (cause) {
      if (current !== sequence.current) { setStale(true); return; }
      setError(cause instanceof Error ? cause.message : "Não foi possível carregar as classificações.");
    } finally {
      if (current === sequence.current) { setLoading(false); setRefreshing(false); }
    }
  }, [activeContext, context, query, type]);

  useEffect(() => { void refresh(); return () => { sequence.current += 1; }; }, [refresh]);
  return { items, usageItems, pagination, loading, refreshing, error, stale, refresh, context };
}
