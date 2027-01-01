import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { readAllPages } from "../../services/api/read-all-pages";
import { useAuth } from "../../providers/AuthProvider";
import { useTenantContext } from "../../providers/TenantProvider";
import { listUsersFromApi } from "./users.service";
import { initialUsersState, nextUsersState } from "./users.state";
import type { UsersFilters } from "./users.types";

export function useUsers(filters: UsersFilters) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  // B-LEG-M11-06 (VOLTA A2) — o estado (vazio ≠ erro ≠ sem permissão ≠ desatualizado) é decidido pelo reducer puro
  // `nextUsersState` (users.state.ts), no desenho de `useWorkOrders` (tela-modelo). Nada aqui fabrica usuário.
  const [state, setState] = useState(() => initialUsersState());
  const [loading, setLoading] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const requestSeq = useRef(0);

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
  // Organização · filial · usuário: o que torna uma carga anterior válida (ou não) para o contexto atual.
  const contextKey = `${activeContext?.tenantId ?? ""}|${activeContext?.branchId ?? ""}|${session?.user?.id ?? ""}`;

  // WS-UI-REFRESH — refresh(background): em segundo plano NÃO mostra o skeleton (mantém a lista atual
  // visível, sem flicker no auto-refresh); só a 1ª carga / refresh explícito usa `loading`.
  // VOLTA A2 — falha em segundo plano com dado já carregado mantém a lista e marca `stale`; a resposta de um pedido
  // superado (pedido mais novo, inclusive de outro contexto) é descartada.
  const refresh = useCallback(async (background = false) => {
    if (!activeContext) return;

    const seq = ++requestSeq.current;
    if (background) setIsRefreshing(true);
    else setLoading(true);
    const result = await readAllPages((page) => listUsersFromApi(context, { ...filters, ...page }));
    if (seq !== requestSeq.current) return;
    setState((prev) => nextUsersState(prev, result, background, contextKey));
    setLoading(false);
    setIsRefreshing(false);
  }, [activeContext, context, contextKey, filters]);

  // Contexto novo: o que estava na tela era de outro contexto e sai antes da nova carga.
  useEffect(() => {
    setState((prev) => (prev.contextKey === contextKey ? prev : initialUsersState(contextKey)));
  }, [contextKey]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return {
    items: state.data.items,
    pagination: state.data.pagination,
    source: state.data.source,
    viewer: state.data.viewer,
    loading,
    isRefreshing,
    error: state.error,
    forbidden: state.forbidden,
    stale: state.stale,
    readyForContext: state.contextKey === contextKey && state.lastUpdatedAt !== null,
    lastUpdatedAt: state.lastUpdatedAt,
    refresh,
  };
}
