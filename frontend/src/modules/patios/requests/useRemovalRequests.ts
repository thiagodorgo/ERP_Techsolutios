import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ApiError } from "../../../services/api/client";
import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { indicatorCounts } from "./requests.logic";
import type { IndicatorCounts } from "./requests.logic";
import { listRemovals } from "./requests.service";
import type { RemovalItem, RemovalListQuery, RequestsApiContext } from "./requests.types";

export function useRequestsContext(): RequestsApiContext & { readonly ready: boolean } {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  return useMemo(
    () => ({
      ready: Boolean(activeContext),
      token: session?.accessToken,
      tenantId: activeContext?.tenantId,
      branchId: activeContext?.branchId,
      role: activeContext?.role,
      permissions: activeContext?.permissions,
    }),
    [activeContext, session?.accessToken],
  );
}

export type RemovalsState = {
  readonly items: readonly RemovalItem[];
  readonly total: number;
  readonly counts: IndicatorCounts | null;
  readonly loading: boolean;
  readonly error: boolean;
  readonly denied: boolean;
  readonly stale: boolean;
  readonly lastUpdatedAt: string | null;
};

const EMPTY: RemovalsState = { items: [], total: 0, counts: null, loading: true, error: false, denied: false, stale: false, lastUpdatedAt: null };

/** A lista pedida e, junto, as três consultas que dão os números dos indicadores. */
export function useRemovalRequests(query: RemovalListQuery) {
  const context = useRequestsContext();
  const [state, setState] = useState<RemovalsState>(EMPTY);
  const request = useRef(0);
  const shown = useRef<string | null>(null);
  const { status, pending } = query;
  const key = `${status ?? ""}|${pending ?? ""}`;

  const refresh = useCallback(
    async (background = false) => {
      if (!context.ready) return;
      const current = ++request.current;
      if (!background) setState((previous) => ({ ...previous, loading: true, error: false }));
      try {
        const [open, all, incomplete, chosen] = await Promise.all([
          listRemovals(context, { status: "OPEN" }),
          listRemovals(context, {}),
          listRemovals(context, { pending: true }, 1),
          status || pending !== undefined ? listRemovals(context, { status, pending }) : Promise.resolve(null),
        ]);
        if (current !== request.current) return;
        const page = chosen ?? all;
        shown.current = key;
        setState({
          items: page.items,
          total: page.total,
          counts: indicatorCounts(open, all, incomplete),
          loading: false,
          error: false,
          denied: false,
          stale: false,
          lastUpdatedAt: new Date().toISOString(),
        });
      } catch (error) {
        if (current !== request.current) return;
        const denied = error instanceof ApiError && (error.status === 401 || error.status === 403);
        // Atualização em segundo plano que falha mantém o que já está na tela e avisa.
        if (!denied && shown.current === key) setState((previous) => ({ ...previous, loading: false, stale: true }));
        else setState({ ...EMPTY, loading: false, error: !denied, denied });
      }
    },
    [context, status, pending, key],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { ...state, context, refresh };
}
