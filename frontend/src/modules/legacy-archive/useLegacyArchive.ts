import { useCallback, useEffect, useMemo, useState } from "react";

import { useAuth } from "../../providers/AuthProvider";
import { useTenantContext } from "../../providers/TenantProvider";
import { listLegacyArchiveRecords } from "./legacy-archive.service";
import { emptyLegacyArchiveData, type LegacyArchiveApiContext, type LegacyArchiveData, type LegacyArchiveFilters } from "./legacy-archive.types";

// B-LEG-M14-08 — leitura paginada do arquivo, sem reexecutar a query a cada render. A troca de tela (screen/tableo)
// repete a chamada; "carregar mais" reaproveita o cursor de `GET /legacy-archive/records`.
export function useLegacyArchive(filters: LegacyArchiveFilters) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const context = useMemo<LegacyArchiveApiContext>(
    () => ({
      token: session?.accessToken,
      tenantId: activeContext?.tenantId,
      branchId: activeContext?.branchId,
      role: activeContext?.role,
      permissions: activeContext?.permissions,
    }),
    [activeContext, session?.accessToken],
  );

  const [data, setData] = useState<LegacyArchiveData>(() => emptyLegacyArchiveData("mock"));
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);

  const refresh = useCallback(
    async (background = false) => {
      if (!context.tenantId) return;
      if (background) setLoadingMore(true);
      else setLoading(true);
      const next = await listLegacyArchiveRecords(context, filters);
      setData(next);
      if (!background) setLastUpdatedAt(new Date().toISOString());
      setLoading(false);
      setLoadingMore(false);
    },
    [context, filters],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const loadMore = useCallback(async () => {
    if (!data.nextCursor || loading || loadingMore || !context.tenantId) return;
    setLoadingMore(true);
    const page = await listLegacyArchiveRecords(context, filters, data.nextCursor);
    setData((current) => ({
      ...page,
      records: [...current.records, ...page.records],
      source: current.source,
      stale: false,
    }));
    setLoadingMore(false);
  }, [context, data.nextCursor, filters, loading, loadingMore]);

  return { data, loading, loadingMore, loadMore, refresh, context, lastUpdatedAt };
}
