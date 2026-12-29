import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { ApiError } from "../../../services/api/client";
import { buildPayoutsPath, fetchPayoutDetail, fetchPayouts, fetchPayoutSummary } from "./payouts.service";
import type { PayoutDetailState, PayoutFilters, PayoutList, PayoutsStatus, PayoutSummary } from "./payouts.types";

type Loaded = { readonly key: string; readonly scope: string; readonly list: PayoutList; readonly summary: PayoutSummary; readonly at: string };

/**
 * Lista e somas dos repasses. A resposta só vale para os filtros (e a organização) que a pediram. Falha ao atualizar os
 * MESMOS filtros mantém o que está na tela, com aviso; recusa do servidor apaga.
 */
export function usePayouts(filters: PayoutFilters) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const sequence = useRef(0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failure, setFailure] = useState<{ readonly key: string; readonly forbidden: boolean } | null>(null);

  const context = useMemo(
    () => ({ token: session?.accessToken, tenantId: activeContext?.tenantId, branchId: activeContext?.branchId, role: activeContext?.role, permissions: activeContext?.permissions }),
    [activeContext, session?.accessToken],
  );
  const scope = `${activeContext?.tenantId ?? ""}|${activeContext?.branchId ?? ""}`;
  const key = `${scope}|${buildPayoutsPath(filters)}`;

  const refresh = useCallback(async () => {
    const current = ++sequence.current;
    try {
      const [list, summary] = await Promise.all([fetchPayouts(filters, context), fetchPayoutSummary(context)]);
      if (current !== sequence.current) return;
      setLoaded({ key, scope, list, summary, at: new Date().toISOString() });
      setFailure(null);
    } catch (cause) {
      if (current !== sequence.current) return;
      setFailure({ key, forbidden: cause instanceof ApiError && cause.status === 403 });
    }
    // `key` resume os filtros e a organização.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, context]);
  useEffect(() => { void refresh(); return () => { sequence.current += 1; }; }, [refresh]);

  const failed = failure?.key === key ? failure : null;
  const list = loaded?.key === key ? loaded.list : null;
  const status: PayoutsStatus = failed?.forbidden ? "forbidden" : list ? (list.items.length === 0 ? "empty" : "ready") : failed ? "error" : "loading";
  // As somas não dependem do filtro: seguem na tela enquanto a lista recarrega.
  const summary = status !== "forbidden" && loaded?.scope === scope ? loaded.summary : null;
  return { status, list, summary, stale: Boolean(list && failed && !failed.forbidden), updatedAt: loaded?.at ?? null, refresh, context };
}

/** A memória do pagamento da linha aberta, pedida só quando ela abre. */
export function usePayoutDetail(payoutId: string | null, context: Parameters<typeof fetchPayoutDetail>[1]) {
  const [state, setState] = useState<{ readonly id: string; readonly value: PayoutDetailState } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!payoutId) return undefined;
    let alive = true;
    setState({ id: payoutId, value: { status: "loading" } });
    fetchPayoutDetail(payoutId, context).then(
      (detail) => { if (alive) setState({ id: payoutId, value: { status: "ready", detail } }); },
      () => { if (alive) setState({ id: payoutId, value: { status: "error" } }); },
    );
    return () => { alive = false; };
  }, [payoutId, context, attempt]);
  const detail: PayoutDetailState = !payoutId ? null : state?.id === payoutId ? state.value : { status: "loading" };
  return { detail, retry: () => setAttempt((value) => value + 1) };
}
