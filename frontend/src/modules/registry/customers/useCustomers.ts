import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { listCustomersFromApi } from "./customers.service";
import type { CustomersData, CustomersFilters } from "./customers.types";

const EMPTY: CustomersData = { items: [], pagination: { limit: 20, offset: 0, total: 0 }, source: "api" };

export function useCustomers(filters: CustomersFilters, enabled = true) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const [response, setResponse] = useState<{ key: string; data: CustomersData } | null>(null);
  const [pending, setPending] = useState<{ key: string; background: boolean } | null>(null);
  const request = useRef(0);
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
  const key = JSON.stringify([session?.sessionId, session?.user.id, context.tenantId, context.branchId, context.role, context.permissions, filters]);
  const canLoad = enabled && Boolean(activeContext);
  const refresh = useCallback(async (background = false) => {
    if (!canLoad) return;
    const current = ++request.current;
    setPending({ key, background });
    const data = await listCustomersFromApi(context, filters);
    if (request.current !== current) return;
    setResponse({ key, data });
    setPending(null);
  }, [canLoad, context, filters, key]);

  useEffect(() => {
    void refresh();
    return () => { request.current += 1; };
  }, [refresh]);

  const matching = canLoad && response?.key === key;
  const data = matching ? response.data : EMPTY;
  return {
    ...data,
    loading: canLoad && (!matching || (pending?.key === key && !pending.background)),
    isRefreshing: pending?.key === key && pending.background,
    error: data.fallbackReason ?? null,
    refresh,
  };
}
