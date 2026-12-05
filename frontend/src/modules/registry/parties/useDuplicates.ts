// B-LEG-M08-04 — dados da tela de pessoas possivelmente duplicadas: a fila de sugestões e as fusões
// recentes. O contexto (organização, papel, permissões) vem da sessão, como no `useParties`.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { listActivePartyMerges, listPartyDuplicates } from "./parties.service";
import type { PartyActiveMerge, PartyDuplicateQueue } from "./parties.types";

const EMPTY_QUEUE: PartyDuplicateQueue = { rows: [], total: 0, page: 1, pageSize: 25, pending: 0, truncated: false };

export function useDuplicates(query: { readonly page: number; readonly pageSize: number; readonly partyId?: string }) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const [queue, setQueue] = useState(EMPTY_QUEUE);
  const [merges, setMerges] = useState<readonly PartyActiveMerge[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);
  const context = useMemo(
    () => ({ token: session?.accessToken, tenantId: activeContext?.tenantId, branchId: activeContext?.branchId, role: activeContext?.role, permissions: activeContext?.permissions }),
    [activeContext, session?.accessToken],
  );
  const refresh = useCallback(async () => {
    if (!activeContext) return;
    const current = ++request.current;
    setLoading(true);
    setError(null);
    try {
      const [nextQueue, nextMerges] = await Promise.all([listPartyDuplicates(context, query), listActivePartyMerges(context, 20)]);
      if (current !== request.current) return;
      setQueue(nextQueue);
      setMerges(nextMerges);
    } catch {
      if (current === request.current) setError("Não foi possível carregar as pessoas parecidas.");
    } finally {
      if (current === request.current) setLoading(false);
    }
  }, [activeContext, context, query]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  return { queue, merges, loading, error, refresh, context };
}
