import { useCallback, useEffect, useRef, useState } from "react";

import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { ApiError } from "../../../services/api/client";
import { getYardCashBoard } from "../release/cash/yard-cash-session.service";
import type { ReleaseApiContext } from "../release/release.types";
import { buildCashDayPath, buildCashHistoryPath, buildPendingCashOutsPath, fetchCashDay, fetchCashOutLimit, fetchCashHistory, fetchClosedCashMovements, fetchPendingCashOuts } from "./cash-page.service";
import type { CashDayTotals, CashFilters, CashHistoryFilters, CashSource } from "./cash-page.types";

type Loaded<T> = { readonly key: string; readonly scope: string | undefined; readonly data: T; readonly at: string };

/**
 * Uma leitura da tela. A resposta só vale para a chave (filtros) que a pediu; ao trocar o filtro ela volta a carregar, em
 * vez de mostrar valores de um filtro com o nome de outro. Se a atualização dos MESMOS filtros falha, o dado de antes
 * fica, com a hora dele, e quem mostra diz que está desatualizado.
 * O resumo do histórico pode usar a última leitura do mesmo pátio. Uma recusa apaga essa leitura e persiste até uma resposta boa.
 */
function useSource<T>(key: string, read: () => Promise<T>, enabled = true, retainFor?: string) {
  const sequence = useRef(0);
  const reader = useRef(read);
  reader.current = read;
  const [loaded, setLoaded] = useState<Loaded<T> | null>(null);
  const [failure, setFailure] = useState<{ readonly key: string; readonly forbidden: boolean } | null>(null);

  const refresh = useCallback(async () => {
    if (!enabled) return;
    const mine = ++sequence.current;
    try {
      const data = await reader.current();
      if (mine !== sequence.current) return;
      setLoaded({ key, scope: retainFor, data, at: new Date().toISOString() });
      setFailure(null);
    } catch (cause) {
      if (mine !== sequence.current) return;
      const forbidden = cause instanceof ApiError && (cause.status === 401 || cause.status === 403);
      if (forbidden && retainFor !== undefined) setLoaded(null);
      setFailure((previous) => ({ key, forbidden: forbidden || (retainFor !== undefined && previous?.forbidden === true) }));
    }
  }, [key, enabled, retainFor]);
  useEffect(() => {
    void refresh();
    return () => {
      sequence.current += 1;
    };
  }, [refresh]);

  const current = loaded?.key === key ? loaded : null;
  const failed = failure?.key === key || (retainFor !== undefined && failure?.forbidden) ? failure : null;
  const source: CashSource<T> = { data: current?.data ?? null, failed: failed !== null, forbidden: failed?.forbidden ?? false, updatedAt: current?.at ?? null };
  const retained = retainFor !== undefined && loaded?.scope === retainFor ? loaded : null;
  return { source, refresh, retained };
}

/** `context` é de UMA organização: quem usa remonta a tela ao trocar (a chave do componente é a organização). */
export function useCashPage(context: ReleaseApiContext, filters: CashFilters, historyFilters: CashHistoryFilters, canApprove: boolean) {
  const { source: board, refresh: refreshBoard } = useSource("board", () => getYardCashBoard(context));
  const dayPath = buildCashDayPath(filters);
  const { source: day, refresh: refreshDay } = useSource(dayPath, () => fetchCashDay(context, filters));
  const totalsKey = filters.yardId ?? "";
  const historyPath = buildCashHistoryPath(filters.yardId, historyFilters);
  const { source: history, refresh: refreshHistory, retained } = useSource(historyPath, () => fetchCashHistory(context, historyPath), true, totalsKey);
  const review = history.forbidden ? null : retained?.data.toReview ?? null;
  const reviewUpdatedAt = retained?.at ?? null;
  // Só quem autoriza lê os pedidos em espera e o limite; para os outros, nem a consulta sai.
  const { source: pending, refresh: refreshPending } = useSource(buildPendingCashOutsPath(filters.yardId), () => fetchPendingCashOuts(context, filters.yardId), canApprove);
  const { source: limit, refresh: refreshLimit } = useSource("limit", () => fetchCashOutLimit(context), canApprove);

  // Os totais são do dia inteiro do pátio escolhido e não mudam com forma, placa ou página: ao filtrar, eles ficam.
  const [kept, setKept] = useState<{ readonly key: string; readonly totals: CashDayTotals } | null>(null);

  const fresh = day.data?.totals ?? null;
  useEffect(() => {
    if (fresh) setKept({ key: totalsKey, totals: fresh });
  }, [fresh, totalsKey]);
  const totals = fresh ?? (kept?.key === totalsKey ? kept.totals : null);

  const refresh = useCallback(async () => {
    await Promise.all([refreshBoard(), refreshDay(), refreshHistory(), refreshPending(), refreshLimit()]);
  }, [refreshBoard, refreshDay, refreshHistory, refreshPending, refreshLimit]);
  useAutoRefresh(refresh);

  return { board, day, history, review, reviewUpdatedAt, pending, limit, totals, refresh, refreshBoard, refreshDay, refreshHistory };
}

export function useCashHistoryDetail(context: ReleaseApiContext, id: string, limit: number, offset: number) {
  return useSource(`${id}:${limit}:${offset}`, () => fetchClosedCashMovements(context, id, limit, offset));
}

export function useCashYardTotals(context: ReleaseApiContext, yardIds: readonly string[]) {
  const { source, refresh } = useSource(JSON.stringify(yardIds), async () => {
    // O quadro já tem a gaveta. O movimento por pátio fornece os totais do dia, mesmo com o caixa fechado.
    const results = await Promise.allSettled(yardIds.map(async (yardId) => {
      const report = await fetchCashDay(context, { yardId, limit: 1, offset: 0 });
      return [yardId, report.totals] as const;
    }));
    return new Map(results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []));
  });
  useAutoRefresh(refresh);
  return { source, refresh };
}
