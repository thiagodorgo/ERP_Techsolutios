import { useCallback, useEffect, useRef, useState } from "react";

import { useAutoRefresh } from "../../hooks/useAutoRefresh";
import { ApiError } from "../../services/api/client";
import { listRemovals } from "../patios/requests/requests.service";
import type { RemovalItem } from "../patios/requests/requests.types";
import { useRequestsContext } from "../patios/requests/useRemovalRequests";

// Chamados das autoridades no Console de Despachos: só a fila em aberto (status OPEN), no alcance que o servidor devolve.

export type IncomingRemovalsState = {
  readonly items: readonly RemovalItem[];
  readonly total: number;
  readonly loading: boolean;
  readonly error: boolean;
  readonly denied: boolean;
  readonly stale: boolean;
  readonly lastUpdatedAt: string | null;
};

const INITIAL: IncomingRemovalsState = { items: [], total: 0, loading: true, error: false, denied: false, stale: false, lastUpdatedAt: null };

export function useIncomingRemovals() {
  const context = useRequestsContext();
  const [state, setState] = useState<IncomingRemovalsState>(INITIAL);
  const inFlight = useRef<AbortController | null>(null);

  /** Leitura pedida por ação (abertura, nova tentativa, depois de gravar): cancela a anterior. */
  const refresh = useCallback(async () => {
    if (!context.ready) return;
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    try {
      const page = await listRemovals(context, { status: "OPEN" }, undefined, controller.signal);
      if (controller.signal.aborted) return;
      setState({ items: page.items, total: page.total, loading: false, error: false, denied: false, stale: false, lastUpdatedAt: new Date().toISOString() });
    } catch (error) {
      if (controller.signal.aborted) return;
      const denied = error instanceof ApiError && (error.status === 401 || error.status === 403);
      // Falha de fundo mantém o que já está na tela e avisa que pode estar velho.
      setState((previous) =>
        !denied && previous.lastUpdatedAt
          ? { ...previous, loading: false, stale: true }
          : { ...INITIAL, loading: false, denied, error: !denied },
      );
    } finally {
      if (inFlight.current === controller) inFlight.current = null;
    }
  }, [context]);

  useEffect(() => {
    void refresh();
    return () => inFlight.current?.abort();
  }, [refresh]);

  return { ...state, context, refresh };
}
