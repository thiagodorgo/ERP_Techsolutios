import { useCallback, useEffect, useState } from "react";

import { listExternalLookupLimits, setExternalLookupDailyLimit } from "./external-lookup.service";
import type { ExternalLookupApiContext, ExternalLookupLimitItem, ExternalLookupLimitPage } from "./external-lookup.types";

const SAFE_ERROR = "Não foi possível consultar os tetos de consulta externa.";

export function useExternalLookupLimits(enabled: boolean, context: ExternalLookupApiContext) {
  const [page, setPage] = useState<ExternalLookupLimitPage | null>(null);
  const [items, setItems] = useState<readonly ExternalLookupLimitItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (cursor?: string, background = false) => {
    if (!enabled) return;
    if (background) setIsRefreshing(true);
    else setLoading(true);
    if (!cursor) setItems((current) => background ? current : []);
    setError(null);
    try {
      const next = await listExternalLookupLimits(context, { limit: 50, cursor });
      let merged: readonly ExternalLookupLimitItem[] = next.items;
      setItems((current) => {
        merged = cursor ? [...current, ...next.items.filter((item) => !current.some((entry) => entry.userId === item.userId))] : next.items;
        return merged;
      });
      setPage({ ...next, items: merged });
    } catch {
      setError(SAFE_ERROR);
    } finally {
      setLoading(false);
      setIsRefreshing(false);
    }
  }, [context, enabled]);

  useEffect(() => {
    if (enabled) void load();
  }, [enabled, load]);

  const save = useCallback(async (userId: string, dailyLimit: number | null) => {
    await setExternalLookupDailyLimit(context, userId, dailyLimit);
    await load(undefined, true);
  }, [context, load]);

  return {
    page: page ? { ...page, items } : null,
    loading,
    isRefreshing,
    error,
    retry: () => load(),
    refresh: () => load(undefined, true),
    loadMore: () => page?.nextCursor ? load(page.nextCursor, true) : Promise.resolve(),
    save,
  };
}
