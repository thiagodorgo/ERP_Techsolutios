import { useCallback, useEffect, useRef, useState } from "react";

import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { ApiError } from "../../../services/api/client";
import { getYardCashBoard } from "../release/cash/yard-cash-session.service";
import type { ReleaseApiContext } from "../release/release.types";
import { buildCashDayPath, buildCashReviewPath, buildPendingCashOutsPath, fetchCashDay, fetchCashOutLimit, fetchCashToReview, fetchPendingCashOuts } from "./cash-page.service";
import type { CashDayTotals, CashFilters, CashSource } from "./cash-page.types";

type Loaded<T> = { readonly key: string; readonly data: T; readonly at: string };

/**
 * Uma leitura da tela. A resposta só vale para a chave (filtros) que a pediu; ao trocar o filtro ela volta a carregar, em
 * vez de mostrar valores de um filtro com o nome de outro. Se a atualização dos MESMOS filtros falha, o dado de antes
 * fica, com a hora dele, e quem mostra diz que está desatualizado.
 */
function useSource<T>(key: string, read: () => Promise<T>, enabled = true) {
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
      setLoaded({ key, data, at: new Date().toISOString() });
      setFailure(null);
    } catch (cause) {
      if (mine !== sequence.current) return;
      setFailure({ key, forbidden: cause instanceof ApiError && cause.status === 403 });
    }
  }, [key, enabled]);
  useEffect(() => {
    void refresh();
    return () => {
      sequence.current += 1;
    };
  }, [refresh]);

  const current = loaded?.key === key ? loaded : null;
  const failed = failure?.key === key ? failure : null;
  const source: CashSource<T> = { data: current?.data ?? null, failed: failed !== null, forbidden: failed?.forbidden ?? false, updatedAt: current?.at ?? null };
  return { source, refresh };
}

/** `context` é de UMA organização: quem usa remonta a tela ao trocar (a chave do componente é a organização). */
export function useCashPage(context: ReleaseApiContext, filters: CashFilters, canApprove: boolean) {
  const { source: board, refresh: refreshBoard } = useSource("board", () => getYardCashBoard(context));
  const dayPath = buildCashDayPath(filters);
  const { source: day, refresh: refreshDay } = useSource(dayPath, () => fetchCashDay(context, filters));
  const { source: review, refresh: refreshReview } = useSource(buildCashReviewPath(filters.yardId), () => fetchCashToReview(context, filters.yardId));
  // Só quem autoriza lê os pedidos em espera e o limite; para os outros, nem a consulta sai.
  const { source: pending, refresh: refreshPending } = useSource(buildPendingCashOutsPath(filters.yardId), () => fetchPendingCashOuts(context, filters.yardId), canApprove);
  const { source: limit, refresh: refreshLimit } = useSource("limit", () => fetchCashOutLimit(context), canApprove);

  // Os totais são do dia inteiro do pátio escolhido e não mudam com forma, placa ou página: ao filtrar, eles ficam.
  const totalsKey = filters.yardId ?? "";
  const [kept, setKept] = useState<{ readonly key: string; readonly totals: CashDayTotals } | null>(null);
  const fresh = day.data?.totals ?? null;
  useEffect(() => {
    if (fresh) setKept({ key: totalsKey, totals: fresh });
  }, [fresh, totalsKey]);
  const totals = fresh ?? (kept?.key === totalsKey ? kept.totals : null);

  const refresh = useCallback(async () => {
    await Promise.all([refreshBoard(), refreshDay(), refreshReview(), refreshPending(), refreshLimit()]);
  }, [refreshBoard, refreshDay, refreshReview, refreshPending, refreshLimit]);
  useAutoRefresh(refresh);

  return { board, day, review, pending, limit, totals, refresh };
}
