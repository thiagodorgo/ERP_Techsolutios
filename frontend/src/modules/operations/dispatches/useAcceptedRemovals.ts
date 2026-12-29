import { useCallback, useEffect, useRef, useState } from "react";

import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { ApiError } from "../../../services/api/client";
import { listRemovals } from "../../patios/requests/requests.service";
import type { RemovalItem } from "../../patios/requests/requests.types";
import { useRequestsContext } from "../../patios/requests/useRemovalRequests";

// Chamados das autoridades já aceitos e ainda sem guincho (status RECEIVED): atribuir o despacho é o que os tira daqui, e
// quem faz isso é o servidor. O aviso sonoro de chamado novo fica só no Console, para não tocar em duas telas.

export type AcceptedRemovalsState = {
  readonly items: readonly RemovalItem[];
  readonly total: number;
  readonly status: "loading" | "ready" | "error" | "forbidden";
  readonly stale: boolean;
  readonly lastUpdatedAt: string | null;
};

const INITIAL: AcceptedRemovalsState = { items: [], total: 0, status: "loading", stale: false, lastUpdatedAt: null };

export function useAcceptedRemovals(enabled: boolean) {
  const context = useRequestsContext();
  const [state, setState] = useState<AcceptedRemovalsState>(INITIAL);
  const inFlight = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    if (!enabled || !context.ready) return;
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    try {
      const page = await listRemovals(context, { status: "RECEIVED" }, undefined, controller.signal);
      if (controller.signal.aborted) return;
      setState({ items: page.items, total: page.total, status: "ready", stale: false, lastUpdatedAt: new Date().toISOString() });
    } catch (error) {
      if (controller.signal.aborted) return;
      const denied = error instanceof ApiError && (error.status === 401 || error.status === 403);
      // Falha de fundo mantém o que já está na tela e avisa que pode estar velho.
      setState((previous) => (!denied && previous.lastUpdatedAt ? { ...previous, stale: true } : { ...INITIAL, status: denied ? "forbidden" : "error" }));
    } finally {
      if (inFlight.current === controller) inFlight.current = null;
    }
  }, [context, enabled]);

  useEffect(() => {
    void refresh();
    return () => inFlight.current?.abort();
  }, [refresh]);

  const tick = useCallback(async () => {
    if (!inFlight.current) await refresh();
  }, [refresh]);
  useAutoRefresh(tick, { enabled: enabled && context.ready && state.status !== "forbidden" });

  return { ...state, context, refresh };
}
