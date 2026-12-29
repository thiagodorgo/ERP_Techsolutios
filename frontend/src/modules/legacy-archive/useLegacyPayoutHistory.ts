import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "../../providers/AuthProvider";
import { useTenantContext } from "../../providers/TenantProvider";
import { ApiError } from "../../services/api/client";
import { buildLegacyPayoutsPath, fetchLegacyPayouts } from "./legacy-payout-history.service";
import type { LegacyPayoutFilters, LegacyPayoutPage, LegacyPayoutStatusView } from "./legacy-payout-history.types";

type Loaded = { readonly key: string; readonly page: LegacyPayoutPage; readonly at: string };

/** O histórico antigo dos filtros de agora. A resposta só vale para a organização e os filtros que a pediram. */
export function useLegacyPayoutHistory(filters: LegacyPayoutFilters, enabled: boolean) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const sequence = useRef(0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failure, setFailure] = useState<{ readonly key: string; readonly forbidden: boolean } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const context = useMemo(
    () => ({ token: session?.accessToken, tenantId: activeContext?.tenantId, branchId: activeContext?.branchId, role: activeContext?.role, permissions: activeContext?.permissions }),
    [activeContext, session?.accessToken],
  );
  const key = `${activeContext?.tenantId ?? ""}|${activeContext?.branchId ?? ""}|${buildLegacyPayoutsPath(filters)}`;

  const refresh = useCallback(async () => {
    if (!enabled) return;
    const current = ++sequence.current;
    setLoadingMore(false);
    try {
      const page = await fetchLegacyPayouts(context, filters);
      if (current !== sequence.current) return;
      setLoaded({ key, page, at: new Date().toISOString() });
      setFailure(null);
    } catch (cause) {
      if (current !== sequence.current) return;
      setFailure({ key, forbidden: cause instanceof ApiError && cause.status === 403 });
    }
    // `key` resume os filtros e a organização.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, context, enabled]);
  useEffect(() => { void refresh(); return () => { sequence.current += 1; }; }, [refresh]);

  const page = loaded?.key === key ? loaded.page : null;
  const failed = failure?.key === key ? failure : null;

  const loadMore = useCallback(async () => {
    if (!page?.nextCursor) return;
    const current = sequence.current;
    setLoadingMore(true);
    try {
      const next = await fetchLegacyPayouts(context, filters, page.nextCursor);
      if (current !== sequence.current) return;
      setLoaded((previous) => (previous?.key === key ? { ...previous, page: { ...next, groups: [...previous.page.groups, ...next.groups] } } : previous));
      setFailure(null);
    } catch (cause) {
      if (current !== sequence.current) return;
      setFailure({ key, forbidden: cause instanceof ApiError && cause.status === 403 });
    } finally {
      if (current === sequence.current) setLoadingMore(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, context, page]);

  const status: LegacyPayoutStatusView = !enabled || failed?.forbidden ? "forbidden" : page ? (page.groups.length === 0 ? "empty" : "ready") : failed ? "error" : "loading";
  return { status, page: status === "forbidden" ? null : page, stale: Boolean(page && failed && !failed.forbidden), updatedAt: loaded?.at ?? null, loadingMore, refresh, loadMore };
}
