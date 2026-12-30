import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { createLatestRequestGate } from "../../../hooks/latestRequestGate";
import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { ApiError } from "../../../services/api/client";
import { listFinancialInstitutions } from "./financial-institutions.service";
import type { FinancialInstitutionItem } from "./financial-institutions.types";

export function useFinancialInstitutions(options: { readonly enabled?: boolean } = {}) {
  const enabled = options.enabled ?? true;
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const [items, setItems] = useState<FinancialInstitutionItem[]>([]);
  const gate = useRef(createLatestRequestGate()).current;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // 401/403 é recusa do servidor, não queda: vale até uma leitura boa.
  const [refused, setRefused] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);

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
    const ticket = gate.begin();
    setLoading(true);
    try {
      const next = await listFinancialInstitutions(context);
      if (!gate.isLatest(ticket)) return;
      setItems(next);
      setError(null);
      setRefused(false);
      setLastUpdatedAt(new Date().toISOString());
    } catch (cause) {
      if (!gate.isLatest(ticket)) return;
      if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) {
        setRefused(true);
        setItems([]);
        setLastUpdatedAt(null);
      }
      setError(cause instanceof Error ? cause.message : "Não foi possível carregar as financeiras.");
    } finally {
      if (gate.isLatest(ticket)) setLoading(false);
    }
  }, [activeContext, context, enabled, gate]);

  useEffect(() => {
    void refresh();
    return () => gate.invalidate();
  }, [gate, refresh]);
  return { items, refused, lastUpdatedAt, loading, error, stale: Boolean(error && items.length), refresh, context };
}
