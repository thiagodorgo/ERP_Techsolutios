import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { readAllPages } from "../../../services/api/read-all-pages";
import { createLatestRequestGate } from "../../../hooks/latestRequestGate";
import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { listReboquesFromApi, loadReboqueAuthorizationTotals } from "./reboques.service";
import type { ReboqueAuthorizationFilter, ReboqueAuthorizationTotals, ReboquesData, ReboquesFilters } from "./reboques.types";

// Hook de listagem de Reboques / frota de guinchos. Carrega a janela (limit) uma vez;
// busca/situação/ordenação/paginação são client-side na dense-list (mesmo padrão dos
// Cadastros irmãos). Espelha `useSuppliers`, acrescentando `lastUpdatedAt` para o selo
// "Dados desatualizados" (StaleDataBanner) quando o fallback local assume.
export function useReboques(filters: ReboquesFilters, options: { readonly enabled?: boolean } = {}) {
  const enabled = options.enabled ?? true;
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  // O resultado carrega a identidade completa (organização + filtro) de quem o pediu: resultado de outra identidade
  // nunca é devolvido à tela, e só a leitura mais nova de cada pedido vale (mesmo padrão de patios/charges/useStatement).
  type Result = { readonly identity: string; readonly data: ReboquesData; readonly error: string | null; readonly lastUpdatedAt: string | null };
  const [result, setResult] = useState<Result | null>(null);
  const [loadingFlag, setLoading] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const gate = useRef(createLatestRequestGate()).current;
  const identity = JSON.stringify([session?.user.id, session?.user.permissions, activeContext, filters]);
  const current = result !== null && result.identity === identity ? result : null;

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

  const refresh = useCallback(
    async (background = false) => {
      if (!activeContext || !enabled) {
        gate.invalidate();
        setLoading(false);
        setIsRefreshing(false);
        return;
      }

      const ticket = gate.begin();
      if (background) setIsRefreshing(true);
      else setLoading(true);
      setResult((previous) => (previous !== null && previous.identity === identity ? { ...previous, error: null } : previous));
      const nextData = await readAllPages((page) => listReboquesFromApi(context, { ...filters, ...page }));
      if (!gate.isLatest(ticket)) return;
      setResult((previous) => ({
        identity,
        data: nextData.source === "fallback" && nextData.retryable === true && previous?.identity === identity
          ? { ...previous.data, source: nextData.source, fallbackReason: nextData.fallbackReason }
          : nextData,
        error: nextData.source === "fallback" ? (nextData.fallbackReason ?? "Fallback local ativo.") : null,
        lastUpdatedAt: nextData.source === "fallback" ? (previous !== null && previous.identity === identity ? previous.lastUpdatedAt : null) : new Date().toISOString(),
      }));
      setLoading(false);
      setIsRefreshing(false);
    },
    [activeContext, context, enabled, filters, gate, identity],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const data = current?.data ?? EMPTY_DATA;
  return {
    items: data.items,
    pagination: data.pagination,
    source: data.source,
    // Depois da primeira carga, sem resposta da identidade de agora (troca de organização ou de filtro) a lista está carregando.
    loading: loadingFlag || (enabled && activeContext !== null && current === null && result !== null),
    isRefreshing,
    error: current?.error ?? null,
    lastUpdatedAt: current?.lastUpdatedAt ?? null,
    refresh,
  };
}

const EMPTY_DATA: ReboquesData = { items: [], pagination: { limit: 20, offset: 0, total: 0 }, source: "api" };

const EMPTY_TOTALS: ReboqueAuthorizationTotals = { valid: null, expiring: null, expired: null, none: null };

// Os 4 blocos de validade: o número é o `total` do servidor para reboques ATIVOS (a lista da tela carrega no máximo
// 100 e contar nela esconderia gente). `null` = ainda não carregou ou a consulta falhou: a tela mostra "—", nunca zero.
export function useReboqueAuthorizationBlocks() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  // Os totais carregam a organização que os pediu; total de outra organização nunca aparece, e resposta atrasada é descartada.
  const [loaded, setLoaded] = useState<{ readonly tenantId: string; readonly totals: ReboqueAuthorizationTotals } | null>(null);
  const gate = useRef(createLatestRequestGate()).current;
  const tenantId = activeContext?.tenantId ?? "";
  const authorizationTotals = loaded !== null && loaded.tenantId === tenantId ? loaded.totals : EMPTY_TOTALS;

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

  const refresh = useCallback(async () => {
    if (!activeContext) {
      gate.invalidate();
      return;
    }
    const ticket = gate.begin();
    const totals = await loadReboqueAuthorizationTotals(context);
    if (!gate.isLatest(ticket)) return;
    setLoaded({ tenantId: activeContext.tenantId, totals });
  }, [activeContext, context, gate]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const blocks: readonly { readonly filter: ReboqueAuthorizationFilter; readonly value: number | null }[] = [
    { filter: "valid", value: authorizationTotals.valid },
    { filter: "expiring", value: authorizationTotals.expiring },
    { filter: "expired", value: authorizationTotals.expired },
    { filter: "none", value: authorizationTotals.none },
  ];
  return { blocks, refresh };
}
