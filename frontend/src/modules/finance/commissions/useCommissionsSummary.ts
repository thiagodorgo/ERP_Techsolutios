import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { createLatestRequestGate } from "../../../hooks/latestRequestGate";
import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { fetchCommissionSummary } from "./commissions.service";
import type { CommissionSummaryData, CommissionSummaryScope } from "./commissions.types";

const EMPTY: CommissionSummaryData = { summary: { items: [], total: 0, from: "", to: "" }, source: "api" };

// Carrega o extrato agregado conforme o escopo permitido ao chamador. `scope=null`
// (sem permissão) não dispara requisição. Filtros de período/operador vêm da URL como
// primitivos — a dependência é por valor, evitando re-fetch em loop por identidade de objeto.
export function useCommissionsSummary(
  scope: CommissionSummaryScope | null,
  from: string,
  to: string,
  payeeId: string,
) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const [data, setData] = useState<CommissionSummaryData>(EMPTY);
  const [loading, setLoading] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A última leitura boa DESTE pedido (organização, filial, período e operador): a falha na recarga a mantém, com aviso.
  const [stale, setStale] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const loadedFor = useRef<string | null>(null);
  const loadedOrg = useRef<string | null>(null);
  const gate = useRef(createLatestRequestGate()).current;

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

  // WS-UI-REFRESH — refresh(background): em segundo plano NÃO mostra o skeleton (mantém o dado atual
  // visível, sem flicker no auto-refresh); só a 1ª carga / refresh explícito usa `loading`.
  const refresh = useCallback(async (background = false) => {
    if (!activeContext || !scope) return;

    const ticket = gate.begin();
    const org = `${activeContext.tenantId}|${activeContext.branchId ?? ""}`;
    const requested = [org, scope, from, to, payeeId].join("|");
    // Trocou a organização: o extrato da anterior sai antes de o novo chegar.
    if (loadedOrg.current !== null && loadedOrg.current !== org) {
      setData(EMPTY);
      setStale(false);
      loadedFor.current = null;
    }
    loadedOrg.current = org;
    if (background) setIsRefreshing(true);
    else setLoading(true);
    setError(null);
    const next = await fetchCommissionSummary(context, scope, {
      from: from || undefined,
      to: to || undefined,
      payeeId: payeeId || undefined,
    });
    // Resposta de um filtro anterior: descartada. O "carregando" só termina com a leitura atual.
    if (!gate.isLatest(ticket)) return;
    const failed = next.source === "fallback";
    const keep = failed && !next.refused && loadedFor.current === requested;
    // A recusa vale até uma leitura boa: a queda que vier depois dela não vira "sem comissões".
    if (!keep) setData((previous) => (failed && previous.refused ? { ...next, refused: true } : next));
    setStale(keep);
    if (!keep) loadedFor.current = failed ? null : requested;
    if (!failed) setUpdatedAt(new Date().toISOString());
    if (next.source === "fallback") setError(next.fallbackReason ?? "Fallback local ativo.");
    setLoading(false);
    setIsRefreshing(false);
  }, [activeContext, context, gate, scope, from, to, payeeId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return {
    summary: data.summary,
    source: data.source,
    refused: data.refused === true,
    stale,
    updatedAt,
    loading,
    isRefreshing,
    error,
    refresh,
  };
}
