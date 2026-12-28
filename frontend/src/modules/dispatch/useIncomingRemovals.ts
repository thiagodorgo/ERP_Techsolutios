import { useCallback, useEffect, useRef, useState } from "react";

import { useAutoRefresh } from "../../hooks/useAutoRefresh";
import { ApiError } from "../../services/api/client";
import { listRemovals } from "../patios/requests/requests.service";
import type { RemovalItem } from "../patios/requests/requests.types";
import { useRequestsContext } from "../patios/requests/useRemovalRequests";

// Chamados das autoridades no Console de Despachos: só a fila em aberto (status OPEN), no alcance que o servidor devolve.
// Atualiza a cada 10 s, também com a aba em segundo plano (é quando o som avisa), sem sobrepor leituras.

export const INCOMING_REFRESH_MS = 10_000;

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

/** `onNewCalls` recebe quantos chamados apareceram; a primeira leitura é a linha de base e não conta. */
export function useIncomingRemovals(onNewCalls?: (count: number) => void) {
  const context = useRequestsContext();
  const [state, setState] = useState<IncomingRemovalsState>(INITIAL);
  const inFlight = useRef<AbortController | null>(null);

  const known = useRef<Set<string> | null>(null);
  const announce = useRef(onNewCalls);
  announce.current = onNewCalls;

  /** Leitura pedida por ação (abertura, nova tentativa, depois de gravar): cancela a anterior. */
  const refresh = useCallback(async () => {
    if (!context.ready) return;
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    try {
      const page = await listRemovals(context, { status: "OPEN" }, undefined, controller.signal);
      if (controller.signal.aborted) return;
      const fresh = known.current ? page.items.filter((item) => !known.current!.has(item.id)).length : 0;
      known.current = new Set([...(known.current ?? []), ...page.items.map((item) => item.id)]);
      if (fresh > 0) announce.current?.(fresh);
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

  // A batida do relógio não atropela a leitura que ainda não voltou.
  const tick = useCallback(async () => {
    if (!inFlight.current) await refresh();
  }, [refresh]);
  useAutoRefresh(tick, { intervalMs: INCOMING_REFRESH_MS, pauseWhenHidden: false, enabled: context.ready && !state.denied });

  return { ...state, context, refresh };
}
