import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import type { DispatchGroup } from "./dispatches-view.logic";
import { listDispatchesFromApi } from "./dispatches.service";
import type { DispatchesData, DispatchesFilters } from "./dispatches.types";

const EMPTY: DispatchesData = { items: [], pagination: { limit: 20, offset: 0, total: 0 }, source: "api" };

type DispatchesState = {
  /** A última resposta boa. A recusa do servidor a apaga; queda de rede ou falha do servidor a mantém. */
  readonly data: DispatchesData;
  readonly queryKey: string;
  readonly failure: "refused" | "failed" | null;
  readonly lastUpdatedAt: string | null;
};

export function useOperationsDispatches(filters: DispatchesFilters, group: DispatchGroup, limit: number, offset: number) {
  const queryKey = JSON.stringify([filters, group, limit, offset]);
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const [state, setState] = useState<DispatchesState>({ data: EMPTY, queryKey: "", failure: null, lastUpdatedAt: null });
  const [loading, setLoading] = useState(true);
  const turn = useRef(0);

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

  // WS-UI-REFRESH — refresh(background): em segundo plano NÃO mostra o esqueleto (mantém o dado atual visível).
  const refresh = useCallback(async (background = false) => {
    if (!activeContext) return;
    const mine = ++turn.current;
    if (!background) setLoading(true);
    const next = await listDispatchesFromApi(context, { ...filters, group }, {
      pagination: { limit, offset }, includeSummary: true, enrich: false,
    });
    // Só a consulta mais nova escreve: resposta atrasada de um filtro anterior não volta para a tela.
    if (mine !== turn.current) return;
    setState((prev) => {
      if (next.source !== "fallback") return { data: next, queryKey, failure: null, lastUpdatedAt: new Date().toISOString() };
      if (!next.refused && prev.queryKey === queryKey) return { ...prev, failure: "failed" };
      return { data: EMPTY, queryKey, failure: next.refused ? "refused" : "failed", lastUpdatedAt: null };
    });
    setLoading(false);
  }, [activeContext, context, filters, group, limit, offset, queryKey]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const { data, failure, lastUpdatedAt } = state;
  const current = state.queryKey === queryKey ? data : EMPTY;
  return {
    items: current.items,
    summary: current.summary,
    pagination: current.pagination,
    context,
    loading: loading || state.queryKey !== queryKey,
    // Sem sessão (o servidor respondeu 401 e ela foi encerrada) também não há acesso.
    denied: failure === "refused" || !session,
    /** Falhou sem nenhuma leitura boa: a tela mostra o erro. */
    failed: failure === "failed" && lastUpdatedAt === null,
    /** Falhou com leitura boa na tela: ela fica, com o aviso. */
    stale: failure === "failed" && lastUpdatedAt !== null,
    lastUpdatedAt,
    refresh,
  };
}
