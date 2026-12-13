import { useCallback, useEffect, useMemo, useState } from "react";

import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { listHistoryCategories } from "./financial-categories.service";
import type { FinancialCategoriesApiContext, HistoryCategory } from "./financial-categories.types";

// B-LEG-M12-08H — estado da lista fechada de históricos: carregando, itens, erro, proibido e refresh.
// Falha 403 vira `forbidden`; as demais viram `error` sem fabricar opção.

export function useFinanceApiContext(): { readonly context: FinancialCategoriesApiContext; readonly ready: boolean } {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const context = useMemo(
    () => ({
      token: session?.accessToken,
      tenantId: activeContext?.tenantId,
      branchId: activeContext?.branchId,
      role: activeContext?.role,
      permissions: activeContext?.permissions,
    }),
    [activeContext, session?.accessToken],
  );
  return { context, ready: Boolean(activeContext) };
}

export function useFinancialCategories(options: { readonly enabled: boolean }) {
  const { context, ready } = useFinanceApiContext();
  const [items, setItems] = useState<readonly HistoryCategory[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);

  const refresh = useCallback(async () => {
    if (!ready || !options.enabled) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    setForbidden(false);
    try {
      const data = await listHistoryCategories(context);
      setItems(data.items);
    } catch (caught) {
      const status = typeof caught === "object" && caught !== null && "status" in caught ? (caught as { status?: unknown }).status : null;
      if (status === 403) setForbidden(true);
      else setError("Não foi possível carregar os históricos bancários.");
    } finally {
      setLoading(false);
    }
  }, [context, ready, options.enabled]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { items, loading, error, forbidden, refresh, context };
}