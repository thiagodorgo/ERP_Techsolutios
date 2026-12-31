import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { ApiError } from "../../../services/api/client";
import { getUsage, listClassifications } from "./financial-classifications.service";
import type { ClassificationQuery, ClassificationType, ClassificationItem, ClassificationPagination, ClassificationUsage } from "./financial-classifications.types";

type Snapshot = {
  readonly key: string;
  readonly items: ClassificationItem[];
  readonly usageItems: ClassificationUsage[];
  readonly pagination: ClassificationPagination;
  readonly error: string | null;
  readonly denied: boolean;
  readonly stale: boolean;
};

function emptySnapshot(key: string, limit: number): Snapshot {
  return { key, items: [], usageItems: [], pagination: { limit, offset: 0, total: 0 }, error: null, denied: false, stale: false };
}

export function useFinancialClassifications(type: ClassificationType, query: ClassificationQuery) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const sequence = useRef(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const context = useMemo(() => ({ token: session?.accessToken, tenantId: activeContext?.tenantId, branchId: activeContext?.branchId, role: activeContext?.role, permissions: activeContext?.permissions }), [activeContext, session?.accessToken]);
  const scopeKey = JSON.stringify([context, type, query]);
  const [snapshot, setSnapshot] = useState<Snapshot>(() => emptySnapshot(scopeKey, query.limit));
  const currentScope = snapshot.key === scopeKey;
  const visible = currentScope ? snapshot : emptySnapshot(scopeKey, query.limit);

  const refresh = useCallback(async (background = false) => {
    if (!activeContext) return;
    const current = ++sequence.current;
    if (background) setRefreshing(true); else setLoading(true);
    setSnapshot((previous) => previous.key === scopeKey ? { ...previous, error: null } : previous);
    try {
      const [list, usage] = await Promise.all([
        listClassifications(context, type, query),
        type === "history" ? Promise.resolve({ months: [], items: [] }) : getUsage(context, type),
      ]);
      if (current !== sequence.current) return;
      setSnapshot({ key: scopeKey, items: list.items, pagination: list.pagination, usageItems: usage.items, error: null, denied: false, stale: false });
    } catch (cause) {
      if (current !== sequence.current) return;
      const denied = cause instanceof ApiError && cause.status === 403;
      setSnapshot((previous) => ({
        ...(previous.key === scopeKey && !denied ? previous : emptySnapshot(scopeKey, query.limit)),
        error: cause instanceof Error ? cause.message : "Não foi possível carregar as classificações.",
        denied,
        stale: !denied && previous.key === scopeKey && previous.items.length > 0,
      }));
    } finally {
      if (current === sequence.current) { setLoading(false); setRefreshing(false); }
    }
  }, [activeContext, context, query, scopeKey, type]);

  useEffect(() => { void refresh(); return () => { sequence.current += 1; }; }, [refresh]);
  return { ...visible, loading: loading || !currentScope, refreshing: refreshing && currentScope, refresh, context };
}
