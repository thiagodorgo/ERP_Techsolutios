import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { saoPauloDay, saoPauloDayBoundary } from "../../../lib/sao-paulo-day";
import { isMockMode } from "../../../config/env";
import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { isAccessRefusal, presentationCountQuery, presentationsQuery } from "./presentations.adapter";
import { fetchPresentations } from "./presentations.service";
import type { LoadStatus, PresentationCounts, PresentationList, PresentationsApiContext, PresentationTarget } from "./presentations.types";

const EMPTY_LIST: PresentationList = { items: [], total: 0 };
const EMPTY_COUNTS: PresentationCounts = { vencidas: 0, "no-prazo": 0, "sem-notificacao": 0, apresentados: 0, anuladas: 0 };
const TARGETS = ["vencidas", "no-prazo", "sem-notificacao", "apresentados", "anuladas"] as const;

export function usePresentations(target: PresentationTarget | null, page: number, pageSize: number) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const context = useMemo<PresentationsApiContext>(() => ({ token: session?.accessToken, tenantId: activeContext?.tenantId, branchId: activeContext?.branchId, role: activeContext?.role, permissions: activeContext?.permissions }), [activeContext, session?.accessToken]);
  const [list, setList] = useState<PresentationList>(EMPTY_LIST);
  const [counts, setCounts] = useState<PresentationCounts>(EMPTY_COUNTS);
  const [status, setStatus] = useState<LoadStatus>("loading");
  const [stale, setStale] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const loadedOnce = useRef(false);
  const requestId = useRef(0);

  const refresh = useCallback(async () => {
    if (!activeContext) return;
    const current = ++requestId.current;
    if (isMockMode()) { setList(EMPTY_LIST); setCounts(EMPTY_COUNTS); setStatus("ready"); return; }
    try {
      const [nextList, ...totals] = await Promise.all([fetchPresentations(context, presentationsQuery(target, page, pageSize)), ...TARGETS.map((item) => fetchPresentations(context, presentationCountQuery(item)))]);
      if (current !== requestId.current) return;
      setList(nextList);
      setCounts(Object.fromEntries(TARGETS.map((item, index) => [item, totals[index]?.total ?? 0])) as PresentationCounts);
      setStatus("ready"); setStale(false); setLastUpdatedAt(new Date().toISOString()); loadedOnce.current = true;
    } catch (error) {
      if (current !== requestId.current) return;
      // Perdeu o acesso: nada do que já foi lido fica na memória nem volta à tela numa queda posterior.
      if (isAccessRefusal(error)) { loadedOnce.current = false; setList(EMPTY_LIST); setCounts(EMPTY_COUNTS); setStale(false); setLastUpdatedAt(null); setStatus("forbidden"); return; }
      if (loadedOnce.current) { setStale(true); return; }
      setStatus((previous) => previous === "forbidden" ? previous : "error");
    }
  }, [activeContext, context, page, pageSize, target]);
  useEffect(() => {
    void refresh();
    return () => { requestId.current += 1; };
  }, [refresh]);

  // A lista e os totais mudam juntos quando vira o dia em São Paulo. A hora informada pelo servidor
  // define o intervalo até a próxima leitura, sem depender do relógio de quem está usando a tela.
  useEffect(() => {
    const day = saoPauloDay(list.serverNow ?? undefined);
    const endOfDay = saoPauloDayBoundary(day, "end");
    if (!endOfDay || !list.serverNow) return;
    const inMs = Date.parse(endOfDay) + 1 - Date.parse(list.serverNow);
    const timer = setTimeout(() => void refresh(), inMs);
    return () => clearTimeout(timer);
  }, [list, refresh]);

  return { list, counts, status, stale, lastUpdatedAt, refresh, context };
}
