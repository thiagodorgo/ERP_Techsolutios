import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { ApiError } from "../../../services/api/client";
import type { AuctionApiContext } from "./auction.types";
import type { ReturnPage, ReturnSituation } from "./auction-return.adapter";
import { getAuctionReturn } from "./auction-return.service";

// B-LEG-M06-07 — os lotes enviados de UM leilão. O estado pertence à consulta (leilão, organização, filtro e página):
// trocar qualquer um recomeça, e resposta atrasada é descartada. Falha de leitura é erro, nunca "nenhum lote".

export type AuctionReturnStatus = "loading" | "ready" | "error" | "forbidden" | "missing";

type Owned = { readonly key: string; readonly context: AuctionApiContext | null; readonly status: AuctionReturnStatus; readonly data: ReturnPage | null; readonly stale: boolean; readonly updatedAt: string | null };

export type UseAuctionReturnResult = Omit<Owned, "key" | "context"> & { readonly context: AuctionApiContext; readonly refresh: (background?: boolean) => Promise<void> };

export function useAuctionReturn(eventId: string, situation: ReturnSituation | null, page: number): UseAuctionReturnResult {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const context = useMemo<AuctionApiContext>(
    () => ({ token: session?.accessToken, tenantId: activeContext?.tenantId, branchId: activeContext?.branchId, role: activeContext?.role, permissions: activeContext?.permissions }),
    [session?.accessToken, activeContext],
  );
  const key = JSON.stringify([eventId, situation, page]);
  const [state, setState] = useState<Owned>({ key: "", context: null, status: "loading", data: null, stale: false, updatedAt: null });
  const sequence = useRef(0);

  const refresh = useCallback(
    async (background = false) => {
      const ticket = ++sequence.current;
      const blank: Owned = { key, context, status: "loading", data: null, stale: false, updatedAt: null };
      if (!background) setState(blank);
      try {
        const data = await getAuctionReturn(context, eventId, situation, page);
        if (ticket === sequence.current) setState({ ...blank, status: "ready", data, updatedAt: new Date().toISOString() });
      } catch (error) {
        if (ticket !== sequence.current) return;
        const code = error instanceof ApiError ? error.status : null;
        const denied = code === 403 ? "forbidden" : code === 404 ? "missing" : null;
        setState((current) => (background && !denied && current.status === "ready" ? { ...current, stale: true } : { ...blank, status: denied ?? "error" }));
      }
    },
    [context, eventId, key, page, situation],
  );

  useEffect(() => {
    void refresh();
    return () => {
      sequence.current += 1;
    };
  }, [refresh]);

  const owned = state.key === key && state.context === context;
  const status = owned ? state.status : "loading";
  useAutoRefresh(refresh, { enabled: status === "ready" || status === "error" });
  return { status, data: owned ? state.data : null, stale: owned && state.stale, updatedAt: owned ? state.updatedAt : null, context, refresh };
}
