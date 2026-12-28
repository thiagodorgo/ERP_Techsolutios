import { useCallback, useEffect, useRef, useState } from "react";

import { useFinanceApiContext } from "../accounts/useFinancialAccounts";
import { listStatementEntries } from "./financial-entries.service";
import type { FinancialEntriesFilters, FinancialEntry } from "./financial-entries.types";

// B-SAN3-12b — extrato (GET /financial-entries) com os filtros da tela, todos aplicados no servidor. Só o atalho
// para uma quitação pode pedir a leitura pontual. Atualização em 2º plano que falha com dado anterior → `stale` (o dado fica);
// `replaceItem` repinta UMA linha com o estado relido do servidor (F22: depois do 409 da conciliação).

const INITIAL: Awaited<ReturnType<typeof listStatementEntries>> = { items: [], pagination: { limit: 0, offset: 0, total: 0 }, source: "api" };

export function useFinancialEntries(filters: FinancialEntriesFilters, { enabled, focusId = null }: { readonly enabled: boolean; readonly focusId?: string | null }) {
  const { context, ready } = useFinanceApiContext();
  const [data, setData] = useState(INITIAL);
  const [loading, setLoading] = useState(true);
  const [stale, setStale] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const hasGood = useRef(false);
  const request = useRef(0);
  const key = JSON.stringify(filters);

  const refresh = useCallback(
    async (background = false) => {
      const current = ++request.current;
      if (!ready || !enabled) {
        setLoading(false);
        return;
      }
      if (!background) setLoading(true);
      const next = await listStatementEntries(context, JSON.parse(key) as FinancialEntriesFilters, focusId);
      if (current !== request.current) return;
      if (next.source === "fallback" && hasGood.current && background) {
        setStale(true);
      } else {
        setData(next);
        if (next.source !== "fallback") {
          hasGood.current = true;
          setStale(false);
          setLastUpdatedAt(new Date().toISOString());
        }
      }
      setLoading(false);
    },
    [context, ready, enabled, key, focusId],
  );

  useEffect(() => {
    void refresh();
    return () => { request.current++; };
  }, [refresh]);

  const replaceItem = useCallback((entry: FinancialEntry) => {
    setData((current) => ({ ...current, items: current.items.map((item) => (item.id === entry.id ? entry : item)) }));
  }, []);

  return { ...data, loading, stale, lastUpdatedAt, refresh, replaceItem, context };
}
