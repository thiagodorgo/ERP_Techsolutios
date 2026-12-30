import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { filterDispatches } from "./dispatches.adapter";
import { listDispatchesFromApi } from "./dispatches.service";
import type { DispatchesData, DispatchesFilters } from "./dispatches.types";

const EMPTY: DispatchesData = { items: [], pagination: { limit: 20, offset: 0, total: 0 }, source: "api" };

type DispatchesState = {
  /** A última resposta boa. A recusa do servidor a apaga; queda de rede ou falha do servidor a mantém. */
  readonly data: DispatchesData;
  readonly failure: "refused" | "failed" | null;
  readonly lastUpdatedAt: string | null;
};

export function useOperationsDispatches(filters: DispatchesFilters, limit: number, offset: number) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const [state, setState] = useState<DispatchesState>({ data: EMPTY, failure: null, lastUpdatedAt: null });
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
    const next = await listDispatchesFromApi(context, filters, { pagination: { limit, offset } });
    // Só a consulta mais nova escreve: resposta atrasada de um filtro anterior não volta para a tela.
    if (mine !== turn.current) return;
    setState((prev) => {
      if (next.source !== "fallback") return { data: next, failure: null, lastUpdatedAt: new Date().toISOString() };
      return next.refused ? { data: EMPTY, failure: "refused", lastUpdatedAt: null } : { ...prev, failure: "failed" };
    });
    setLoading(false);
  }, [activeContext, context, filters, limit, offset]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const { data, failure, lastUpdatedAt } = state;
  return {
    items: useMemo(() => filterDispatches(data.items, filters), [data.items, filters]),
    allItems: data.items,
    pagination: data.pagination,
    context,
    loading,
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
