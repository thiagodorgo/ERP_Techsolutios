import { useCallback, useEffect, useMemo, useState } from "react";

import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { listAuthorityCredentials, listAuthorityUnits } from "./authority-credentials.service";
import type { AuthorityCredentialItem, AuthorityUnitOption } from "./authority-credentials.types";

export function useAuthorityCredentials(options: { readonly enabled?: boolean } = {}) {
  const enabled = options.enabled ?? true;
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const [items, setItems] = useState<AuthorityCredentialItem[]>([]);
  const [units, setUnits] = useState<AuthorityUnitOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const context = useMemo(() => ({ token: session?.accessToken, tenantId: activeContext?.tenantId, branchId: activeContext?.branchId, role: activeContext?.role, permissions: activeContext?.permissions }), [activeContext, session?.accessToken]);
  const refresh = useCallback(async () => {
    if (!activeContext || !enabled) { setItems([]); setUnits([]); setLoading(false); return; }
    setLoading(true);
    try {
      const [credentials, authorityUnits] = await Promise.all([listAuthorityCredentials(context), listAuthorityUnits(context)]);
      setItems(credentials); setUnits(authorityUnits); setError(null); setLastUpdatedAt(new Date().toISOString());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível carregar as credenciais.");
    } finally { setLoading(false); }
  }, [activeContext, context, enabled]);
  useEffect(() => { void refresh(); }, [refresh]);
  return { items, units, loading, error, stale: Boolean(error && items.length), lastUpdatedAt, refresh, context };
}
