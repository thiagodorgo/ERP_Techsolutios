import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { readAllPages } from "../../../services/api/read-all-pages";
import { listBranchesFromApi } from "./branches.service";
import type { BranchKind, BranchesData, BranchesFilters } from "./branches.types";
import { BRANCH_KINDS } from "./branches.types";

// A lista de Filiais usa a janela do servidor para o tipo, a situação e a busca atuais.
// Ordenação e paginação usam essa janela na DenseTable.
type LoadedData = { readonly filters: BranchesFilters; readonly data: BranchesData };

const EMPTY_DATA: BranchesData = { items: [], pagination: { limit: 20, offset: 0, total: 0 }, source: "api" };

function useBranchesApiContext() {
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
  return { context, activeContext };
}

/** `allPages`: para a tela que escolhe filial; lê o cadastro inteiro. */
export function useBranches(filters: BranchesFilters, options: { readonly enabled?: boolean; readonly allPages?: boolean } = {}) {
  const enabled = options.enabled ?? true;
  const allPages = options.allPages ?? false;
  const { context, activeContext } = useBranchesApiContext();
  const [loaded, setLoaded] = useState<LoadedData>({ filters, data: EMPTY_DATA });
  const [loading, setLoading] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // WS-UI-REFRESH — refresh(background): em segundo plano NÃO mostra o skeleton (mantém o dado atual
  // visível, sem flicker no auto-refresh); só a 1ª carga / refresh explícito usa `loading`.
  // Só a resposta do pedido MAIS RECENTE vale: pedido antigo (outro tipo, outro filtro ou a atualização automática
  // sobreposta) que volta depois é descartado por inteiro — dados, erro e carregando — para não apagar a lista atual.
  const latestRequest = useRef(0);
  const refresh = useCallback(async (background = false) => {
    const requestId = ++latestRequest.current;
    if (!activeContext || !enabled) return;

    if (background) setIsRefreshing(true);
    else setLoading(true);
    setError(null);
    const nextData = allPages
      ? await readAllPages((page) => listBranchesFromApi(context, { ...filters, ...page }))
      : await listBranchesFromApi(context, filters);
    if (requestId !== latestRequest.current) return;
    // A recusa vale até uma leitura boa: a queda que vier depois dela não devolve a lista à tela.
    setLoaded((previous) => ({
      filters,
      data: nextData.source === "fallback" && previous.data.refused ? { ...nextData, refused: true } : nextData,
    }));
    if (nextData.source === "fallback") setError(nextData.fallbackReason ?? "Fallback local ativo.");
    setLoading(false);
    setIsRefreshing(false);
  }, [activeContext, allPages, context, enabled, filters]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const currentFilters = loaded.filters === filters;
  const data = currentFilters ? loaded.data : EMPTY_DATA;

  return {
    items: data.items,
    pagination: data.pagination,
    source: data.source,
    refused: loaded.data.refused === true,
    loading: loading || (enabled && !currentFilters),
    isRefreshing,
    error,
    refresh,
  };
}

/** Total de cada tipo, como o SERVIDOR conta (pedido por tipo com `limit: 1`); `null` = não consultado ou falhou. */
export type BranchKindTotals = Readonly<Record<BranchKind, number | null>>;

const NO_TOTALS: BranchKindTotals = { FILIAL: null, SETOR: null, UOP: null };

/**
 * F3 — totais dos blocos clicáveis (Filiais, Setores, UOPs). Cada total vem de `pagination.total` de um pedido por
 * tipo com `limit: 1`: nada é contado sobre a janela carregada nem fabricado (D-007). Falha de um tipo deixa só aquele
 * total em `null` (a tela mostra "—"). Com `enabled = false` (sem permissão de leitura) não faz pedido nenhum.
 */
export function useBranchKindTotals(options: { readonly enabled?: boolean } = {}) {
  const enabled = options.enabled ?? true;
  const { context, activeContext } = useBranchesApiContext();
  const [totals, setTotals] = useState<BranchKindTotals>(NO_TOTALS);
  const [loading, setLoading] = useState(false);

  const latestRequest = useRef(0);
  const refresh = useCallback(async () => {
    const requestId = ++latestRequest.current;
    if (!activeContext || !enabled) return;
    setLoading(true);
    const results = await Promise.all(
      BRANCH_KINDS.map(async (kind) => {
        const result = await listBranchesFromApi(context, { kind, limit: 1 });
        return [kind, result.source === "api" ? result.pagination.total : null] as const;
      }),
    );
    if (requestId !== latestRequest.current) return;
    setTotals(Object.fromEntries(results) as BranchKindTotals);
    setLoading(false);
  }, [activeContext, context, enabled]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { totals, loading, refresh };
}
