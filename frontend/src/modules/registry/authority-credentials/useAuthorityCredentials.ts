import { useCallback, useEffect, useMemo, useState } from "react";

import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { describeAuthorityCredentialError } from "./authority-credentials.errors";
import { listAuthorityCredentials } from "./authority-credentials.service";
import type { AuthorityCredentialItem } from "./authority-credentials.types";

export function useAuthorityCredentials(options: { readonly enabled?: boolean } = {}) {
  const enabled = options.enabled ?? true;
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const [items, setItems] = useState<AuthorityCredentialItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const context = useMemo(() => ({ token: session?.accessToken, tenantId: activeContext?.tenantId, branchId: activeContext?.branchId, role: activeContext?.role, permissions: activeContext?.permissions }), [activeContext, session?.accessToken]);
  const refresh = useCallback(async () => {
    if (!activeContext || !enabled) { setItems([]); setLoading(false); return; }
    setLoading(true);
    try {
      setItems(await listAuthorityCredentials(context)); setError(null); setLastUpdatedAt(new Date().toISOString());
    } catch (cause) {
      setError(describeAuthorityCredentialError(cause, "Verifique a conexão e tente novamente."));
    } finally { setLoading(false); }
  }, [activeContext, context, enabled]);
  useEffect(() => { void refresh(); }, [refresh]);
  return { items, loading, error, stale: Boolean(error && items.length), lastUpdatedAt, refresh, context };
}
