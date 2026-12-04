import { useCallback, useEffect, useMemo, useState } from "react";

import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { listFinancialInstitutions } from "./financial-institutions.service";
import type { FinancialInstitutionItem } from "./financial-institutions.types";

export function useFinancialInstitutions(options: { readonly enabled?: boolean } = {}) {
  const enabled = options.enabled ?? true;
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const [items, setItems] = useState<FinancialInstitutionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const context = useMemo(() => ({
    token: session?.accessToken,
    tenantId: activeContext?.tenantId,
    branchId: activeContext?.branchId,
    role: activeContext?.role,
    permissions: activeContext?.permissions,
  }), [activeContext, session?.accessToken]);

  const refresh = useCallback(async () => {
    if (!activeContext || !enabled) {
      setItems([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      setItems(await listFinancialInstitutions(context));
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível carregar as financeiras.");
    } finally {
      setLoading(false);
    }
  }, [activeContext, context, enabled]);

  useEffect(() => { void refresh(); }, [refresh]);
  return { items, loading, error, stale: Boolean(error && items.length), refresh, context };
}
