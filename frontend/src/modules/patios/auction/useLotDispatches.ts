import { useCallback, useEffect, useRef, useState } from "react";

import { DEFAULT_AUTO_REFRESH_MS, useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { ApiError } from "../../../services/api/client";
import type { AuctionApiContext } from "./auction.types";
import { isLotDispatchWorking } from "./lot-dispatch.adapter";
import { listAuctioneers, listLotDispatches } from "./lot-dispatch.service";
import type { AuctioneerOption, LotDispatch } from "./lot-dispatch.types";

// B-LEG-M06-LOTE-ENVIO (F6) — os envios do leilão ABERTO. O estado pertence a um leilão de uma organização: trocar
// qualquer um recomeça, e resposta atrasada é descartada. Falha de leitura é erro, nunca "nenhum lote".

const WORKING_REFRESH_MS = 10_000;

export type LotDispatchesStatus = "loading" | "ready" | "error" | "forbidden";

export type LotDispatchesState = {
  readonly eventId: string | null;
  readonly status: LotDispatchesStatus;
  readonly dispatches: readonly LotDispatch[];
  /** null = a lista de leiloeiros não carregou. */
  readonly auctioneers: readonly AuctioneerOption[] | null;
  readonly stale: boolean;
};

export type UseLotDispatchesResult = LotDispatchesState & { readonly refresh: (background?: boolean) => Promise<void> };

type Owned = LotDispatchesState & { readonly context: AuctionApiContext | null };

const initial = (eventId: string | null, context: AuctionApiContext | null): Owned => ({ eventId, context, status: "loading", dispatches: [], auctioneers: null, stale: false });

export function useLotDispatches(context: AuctionApiContext, eventId: string | null): UseLotDispatchesResult {
  const [state, setState] = useState<Owned>(() => initial(null, null));
  const sequence = useRef(0);

  const refresh = useCallback(
    async (background = false) => {
      if (!eventId) return;
      const ticket = ++sequence.current;
      if (!background) setState(initial(eventId, context));
      const [dispatches, auctioneers] = await Promise.allSettled([listLotDispatches(context, eventId), listAuctioneers(context)]);
      if (ticket !== sequence.current) return; // resposta de outro leilão, de outra organização ou mais velha
      setState((current) => {
        const names = auctioneers.status === "fulfilled" ? auctioneers.value : current.auctioneers;
        if (dispatches.status === "fulfilled") return { eventId, context, status: "ready", dispatches: dispatches.value, auctioneers: names, stale: false };
        if (background && current.status === "ready") return { ...current, auctioneers: names, stale: true };
        const forbidden = dispatches.reason instanceof ApiError && dispatches.reason.status === 403;
        return { ...initial(eventId, context), auctioneers: names, status: forbidden ? "forbidden" : "error" };
      });
    },
    [context, eventId],
  );

  useEffect(() => {
    void refresh();
    return () => {
      sequence.current += 1;
    };
  }, [refresh]);

  const owned = state.eventId === eventId && state.context === context;
  const visible = owned ? state : initial(eventId, context);
  useAutoRefresh(refresh, {
    enabled: Boolean(eventId) && visible.status !== "forbidden",
    intervalMs: isLotDispatchWorking(visible.dispatches) ? WORKING_REFRESH_MS : DEFAULT_AUTO_REFRESH_MS,
  });

  return { eventId: visible.eventId, status: visible.status, dispatches: visible.dispatches, auctioneers: visible.auctioneers, stale: visible.stale, refresh };
}
