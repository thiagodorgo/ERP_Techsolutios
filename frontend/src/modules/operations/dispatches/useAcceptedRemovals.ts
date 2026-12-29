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

const PAGE_SIZE = 20;
const INITIAL: AcceptedRemovalsState = { items: [], total: 0, status: "loading", stale: false, lastUpdatedAt: null };

export function useAcceptedRemovals(enabled: boolean) {
  const context = useRequestsContext();
  const [state, setState] = useState<AcceptedRemovalsState>(INITIAL);
  const [offset, setOffset] = useState(0);
  const currentOffset = useRef(0);
  const inFlight = useRef<AbortController | null>(null);

  const changePage = useCallback((nextOffset: number) => {
    inFlight.current?.abort();
    currentOffset.current = nextOffset;
    setState(INITIAL);
    setOffset(nextOffset);
  }, []);

  const refresh = useCallback(async () => {
    if (!enabled || !context.ready) return;
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    // Uma atribuição pode terminar depois de a pessoa navegar para outra página.
    const requestedOffset = currentOffset.current;
    try {
      const page = await listRemovals(context, { status: "RECEIVED" }, PAGE_SIZE, controller.signal, requestedOffset);
      if (controller.signal.aborted) return;
      if (requestedOffset > 0 && requestedOffset >= page.total) {
        changePage(Math.max(0, Math.ceil(page.total / PAGE_SIZE) - 1) * PAGE_SIZE);
        return;
      }
      setState({ items: page.items, total: page.total, status: "ready", stale: false, lastUpdatedAt: new Date().toISOString() });
    } catch (error) {
      if (controller.signal.aborted) return;
      const denied = error instanceof ApiError && (error.status === 401 || error.status === 403);
      // Falha de fundo mantém o que já está na tela e avisa que pode estar velho.
      setState((previous) => (!denied && previous.lastUpdatedAt ? { ...previous, stale: true } : { ...INITIAL, status: denied ? "forbidden" : "error" }));
    } finally {
      if (inFlight.current === controller) inFlight.current = null;
    }
  }, [changePage, context, enabled]);

  useEffect(() => {
    void refresh();
    return () => inFlight.current?.abort();
  }, [offset, refresh]);

  const tick = useCallback(async () => {
    if (!inFlight.current) await refresh();
  }, [refresh]);
  useAutoRefresh(tick, { enabled: enabled && context.ready && state.status !== "forbidden" });

  return { ...state, context, refresh, offset, pageSize: PAGE_SIZE, changePage };
}
