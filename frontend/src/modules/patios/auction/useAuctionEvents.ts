import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { ApiError } from "../../../services/api/client";
import { getAuctionEventSummary, getAuctionFunnel, listAuctionEvents, listAuctionFunnelProcesses } from "./auction.service";
import type {
  AuctionApiContext,
  AuctionEventFilters,
  AuctionEventListItem,
  AuctionEventSummary,
  AuctionFunnelProcessRow,
  AuctionFunnelSummary,
} from "./auction.types";

// B-LEG-M06-01 (01c) — hook da tela de Leilões. UMA busca por filtro (resumo + lista + funil + processos do funil),
// com auto-atualização em segundo plano (a diária corre e o estado muda por ação de outro operador). Classifica o
// erro: 403 → "acesso não permitido" (a tela some com as ações e mostra os indicadores em "—"); qualquer outro →
// erro (com "tentar de novo"). Falha SÓ em segundo plano não troca a tela: acende "dados desatualizados" (stale) e
// mantém o que está à vista. D-007: modo mock devolve vazio honesto (os serviços já o fazem) — a tela nunca inventa.

const EMPTY_FUNNEL: AuctionFunnelSummary = { stages: [], total: null, eligibleWithoutLot: { total: null, byVehicleType: [] } };

export type AuctionEventsStatus = "ready" | "error" | "forbidden";

export type AuctionEventsState = {
  readonly summary: AuctionEventSummary | null;
  readonly events: readonly AuctionEventListItem[];
  readonly eventsTotal: number;
  readonly funnel: AuctionFunnelSummary;
  readonly funnelProcesses: readonly AuctionFunnelProcessRow[];
  readonly funnelProcessesTotal: number;
  readonly status: AuctionEventsStatus;
};

const EMPTY_STATE: AuctionEventsState = {
  summary: null,
  events: [],
  eventsTotal: 0,
  funnel: EMPTY_FUNNEL,
  funnelProcesses: [],
  funnelProcessesTotal: 0,
  status: "ready",
};

export type UseAuctionEventsResult = AuctionEventsState & {
  readonly loading: boolean;
  readonly stale: boolean;
  readonly lastUpdatedAt: string | null;
  readonly canManage: boolean;
  readonly canSendLot: boolean;
  readonly canRecordResult: boolean;
  readonly canWithdrawLot: boolean;
  readonly context: AuctionApiContext;
  readonly refresh: (background?: boolean) => Promise<void>;
};

export type FunnelQuery = { readonly stage?: string; readonly withoutLot?: boolean };

export function useAuctionEvents(filters: AuctionEventFilters, funnel: FunnelQuery): UseAuctionEventsResult {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const canRead = can("impound:read");
  const canManage = can("auction:manage");
  const canSendLot = can("auction:send_lot");
  // Os mesmos pares das rotas do servidor.
  const canRecordResult = can("auction:record_result") && can("impound:transition");
  const canWithdrawLot = can("auction:manage") && can("impound:transition");

  const context = useMemo<AuctionApiContext>(
    () => ({
      token: session?.accessToken,
      tenantId: activeContext?.tenantId,
      branchId: activeContext?.branchId,
      role: activeContext?.role,
      permissions: activeContext?.permissions,
    }),
    [session?.accessToken, activeContext],
  );

  // Chave estável da consulta: trocar de APARÊNCIA não muda isto, então não refaz a requisição (só filtro/aba/etapa).
  const queryKey = JSON.stringify([filters, funnel]);

  const [state, setState] = useState<AuctionEventsState>(EMPTY_STATE);
  const [loading, setLoading] = useState(false);
  const [stale, setStale] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);

  const currentRead = useRef<AbortController | undefined>(undefined);
  const committedReload = useRef<UseAuctionEventsResult["refresh"] | undefined>(undefined);

  useLayoutEffect(() => {
    setState(EMPTY_STATE);
    setStale(false);
    setLastUpdatedAt(null);
  }, [activeContext, canRead]);

  const reload = useCallback(
    async (background = false) => {
      currentRead.current?.abort();
      if (!activeContext || !canRead) {
        setState({ ...EMPTY_STATE, status: canRead ? "ready" : "forbidden" });
        setLoading(false);
        return;
      }
      const read = new AbortController();
      currentRead.current = read;
      const { signal } = read;
      if (!background) setLoading(true);
      try {
        const [summary, events, funnelSummary, funnelProcesses] = await Promise.all([
          getAuctionEventSummary(context, signal),
          listAuctionEvents(context, filters, signal),
          getAuctionFunnel(context, signal),
          listAuctionFunnelProcesses(context, { status: funnel.stage, withoutAuctionLot: funnel.withoutLot }, signal),
        ]);
        if (signal.aborted) return;
        setState({
          summary,
          events: events.items,
          eventsTotal: events.total,
          funnel: funnelSummary,
          funnelProcesses: funnelProcesses.items,
          funnelProcessesTotal: funnelProcesses.total,
          status: "ready",
        });
        setStale(false);
        setLastUpdatedAt(new Date().toISOString());
      } catch (error) {
        if (signal.aborted || (error instanceof Error && error.name === "AbortError")) return;
        const outcome = classifyAuctionLoad(error);
        if (background) {
          // Falha em segundo plano: mantém o que está à vista e acende "dados desatualizados".
          setStale(true);
        } else {
          setState((current) => ({ ...current, status: outcome.kind }));
        }
      } finally {
        if (!signal.aborted) {
          currentRead.current = undefined;
          // Uma falha em uma das consultas também encerra as outras da mesma leitura.
          read.abort();
          setLoading(false);
        }
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [context, canRead, activeContext, queryKey],
  );

  useLayoutEffect(() => {
    committedReload.current = reload;
    return () => {
      committedReload.current = undefined;
      currentRead.current?.abort();
      currentRead.current = undefined;
    };
  }, [reload]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // Uma ação iniciada antes de trocar o filtro pede a leitura do filtro atual.
  const refresh = useCallback((background?: boolean) =>
    committedReload.current?.(background) ?? Promise.resolve(), []);
  // LeiloesPage já agenda esta recarga periódica.

  return { ...state, loading, stale, lastUpdatedAt, canManage, canSendLot, canRecordResult, canWithdrawLot, context, refresh };
}

// Classificação do erro de carga: 403 → "acesso não permitido"; qualquer outro → erro. (Âncora da mutação M-01c-05.)
function classifyAuctionLoad(error: unknown): { readonly kind: AuctionEventsStatus } {
  if (error instanceof ApiError && error.status === 403) return { kind: "forbidden" } as const;
  return { kind: "error" } as const;
}
