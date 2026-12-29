import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { emptyLedger } from "./statement.adapter";
import { getProfessionalStatement } from "./statement.service";
import type { ProfessionalStatementLedger, StatementQuery } from "./statement.types";

type LedgerState = {
  /** Organização, filial e profissional de quem é este extrato: o de outra pessoa nunca aparece no lugar. */
  readonly scope: string;
  readonly ledger: ProfessionalStatementLedger;
  /** Hora da última leitura boa quando a mais recente falhou (dados desatualizados). */
  readonly staleSince: string | null;
};

// Extrato do profissional. Só busca quando há um profissional selecionado (operatorProfileId) e contexto
// ativo — sem profissional, o razão fica vazio (a tela mostra o prompt de seleção). Espelha useFuelLogs.
export function useStatement(operatorProfileId: string | null, filters: StatementQuery) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const scope = `${activeContext?.tenantId ?? ""}|${activeContext?.branchId ?? ""}|${operatorProfileId ?? ""}`;
  const [state, setState] = useState<LedgerState>(() => ({ scope, ledger: emptyLedger(operatorProfileId, "api"), staleSince: null }));
  const [loading, setLoading] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const lastGood = useRef<{ readonly scope: string; readonly ledger: ProfessionalStatementLedger; readonly at: string } | null>(null);
  const refusedScope = useRef<string | null>(null);
  // Resposta mais velha que a última aplicada é descartada: ela não desfaz o que já está na tela.
  const issued = useRef(0);
  const settled = useRef(0);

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

  // WS-UI-REFRESH — refresh(background): em segundo plano NÃO mostra o skeleton (mantém o dado visível,
  // sem flicker no auto-refresh); só a 1ª carga / refresh explícito usa `loading`.
  const refresh = useCallback(
    async (background = false) => {
      const turn = ++issued.current;
      if (!activeContext || !operatorProfileId) {
        settled.current = turn;
        setState({ scope, ledger: emptyLedger(operatorProfileId, "api"), staleSince: null });
        setError(null);
        setLoading(false);
        setIsRefreshing(false);
        return;
      }

      if (background) setIsRefreshing(true);
      else setLoading(true);
      setError(null);
      const next = await getProfessionalStatement(context, operatorProfileId, filters);
      if (turn < settled.current) return;
      settled.current = turn;

      if (next.source === "forbidden") {
        // O servidor recusou: a última leitura boa não volta mais à tela.
        lastGood.current = null;
        refusedScope.current = scope;
        setState({ scope, ledger: next, staleSince: null });
      } else if (next.source === "fallback") {
        const good = lastGood.current?.scope === scope ? lastGood.current : null;
        if (refusedScope.current === scope) {
          // A recusa vale até uma leitura boa: uma queda depois dela não muda nada.
          setState({ scope, ledger: emptyLedger(operatorProfileId, "forbidden"), staleSince: null });
        } else {
          setState({ scope, ledger: good?.ledger ?? next, staleSince: good?.at ?? null });
          setError(next.fallbackReason ?? "Fallback local ativo.");
        }
      } else {
        refusedScope.current = null;
        lastGood.current = { scope, ledger: next, at: new Date().toISOString() };
        setState({ scope, ledger: next, staleSince: null });
      }
      setLoading(false);
      setIsRefreshing(false);
    },
    [activeContext, context, operatorProfileId, filters, scope],
  );

  // Depois de gravar, o extrato anterior (saldo, totais e linhas) deixou de valer: nem uma leitura que já estava a
  // caminho nem a cópia guardada voltam à tela. Quem chama recarrega em seguida.
  const discardPrevious = useCallback(() => {
    lastGood.current = null;
    settled.current = issued.current + 1;
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const current = state.scope === scope ? state : null;
  const blank = useMemo(() => emptyLedger(operatorProfileId, "api"), [operatorProfileId]);
  const ledger = current?.ledger ?? blank;

  return {
    ledger,
    items: ledger.items,
    summary: ledger.summary,
    pagination: ledger.pagination,
    source: ledger.source,
    forbidden: ledger.source === "forbidden",
    /** A leitura falhou e não há extrato anterior para mostrar. */
    unavailable: ledger.source === "fallback",
    staleSince: current?.staleSince ?? null,
    loading,
    isRefreshing,
    error,
    refresh,
    discardPrevious,
  };
}
