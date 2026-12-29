import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { listClassifications } from "../../registry/financial-classifications/financial-classifications.service";
import type { ClassificationApiContext } from "../../registry/financial-classifications/financial-classifications.types";
import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { getFinancialTitle, listFinancialTitlesFromApi } from "./financial-titles.service";
import type { FinancialTitle, FinancialTitleDirection, FinancialTitlesData } from "./financial-titles.types";

const PAGE_LIMIT = 100;

export type TitleClassificationFilters = { readonly costCenterId?: string; readonly originCategoryId?: string; readonly withoutCostCenter?: boolean; readonly sourceGroup?: "fleet" };

export type TitleClassificationOption = { readonly id: string; readonly name: string; readonly isActive: boolean };

export type TitleClassificationOptions = {
  readonly costCenters: readonly TitleClassificationOption[];
  readonly origins: readonly TitleClassificationOption[];
  readonly loading: boolean;
  readonly failed: boolean;
  readonly forbidden: boolean;
  readonly refresh: () => void;
};

const NO_OPTIONS = { costCenters: [], origins: [], loading: false, failed: false, forbidden: false } as const;

async function listAll(context: ClassificationApiContext, type: "costCenter" | "origin") {
  const items: TitleClassificationOption[] = [];
  for (;;) {
    const page = await listClassifications(context, type, { search: "", status: "all", limit: PAGE_LIMIT, offset: items.length });
    items.push(...page.items);
    if (page.items.length === 0 || items.length >= page.pagination.total) return items;
  }
}

// B-LEG-M12-08bc — centros de custo e origens da organização. Traz também os inativos (para dar nome ao filtro e ao
// vínculo antigo); o seletor só oferece os ativos.
export function useTitleClassificationOptions(context: ClassificationApiContext, enabled: boolean): TitleClassificationOptions {
  const [state, setState] = useState<{ readonly scope: ClassificationApiContext | null; readonly value: Omit<TitleClassificationOptions, "refresh"> }>({ scope: null, value: NO_OPTIONS });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled || !context.tenantId) return;
    let current = true;
    setState({ scope: context, value: { ...NO_OPTIONS, loading: true } });
    void Promise.all([listAll(context, "costCenter"), listAll(context, "origin")]).then(
      ([costCenters, origins]) => {
        if (current) setState({ scope: context, value: { ...NO_OPTIONS, costCenters, origins } });
      },
      (error: unknown) => {
        const forbidden = (error as { status?: unknown } | null)?.status === 403;
        if (current) setState({ scope: context, value: { ...NO_OPTIONS, forbidden, failed: !forbidden } });
      },
    );
    return () => {
      current = false;
    };
  }, [context, enabled, attempt]);
  const refresh = useCallback(() => setAttempt((value) => value + 1), []);
  const value = state.scope === context ? state.value : { ...NO_OPTIONS, loading: enabled };
  return { ...value, refresh };
}

function mergePages(pages: readonly FinancialTitlesData[]) {
  const byId = new Map(pages.flatMap((page) => page.items).map((item) => [item.id, item]));
  return [...byId.values()];
}

// Hook parametrizado por direction — a MESMA lógica alimenta Cobranças (receivable) e Pagamentos
// (payable). O contexto (token/tenant/permissões) vem da sessão/organização ativa e serve tanto ao
// carregamento da lista quanto às ações de escrita (criar/transição de status).
//
// B-LEG-M04-10 — `focusTitleId`: o título que o endereço indica (`?filtro=titulo:<UUID>`, o recebimento que a quitação do
// pátio criou) pode estar além das páginas carregadas. O hook o lê pela rota de detalhe, na mesma rodada da lista, e o
// devolve junto dos itens (sem duplicar). Ele fica FORA da paginação: `loadMore` continua avançando pelo que o servidor
// paginou, e o total continua o do servidor. Se a leitura pontual falhar (404 de outra organização, rede, 5xx),
// `focusFailed` liga e a tela mostra o erro — nunca uma lista vazia nem outro título no lugar dele.
export function useFinancialTitles(direction: FinancialTitleDirection, options: {
  readonly focusTitleId?: string | null;
  readonly filters?: TitleClassificationFilters;
  readonly enabled?: boolean;
  readonly screenPath?: import("../../../services/api/client").FinanceScreenPath;
} = {}) {
  const { enabled = true, screenPath } = options;
  const focusTitleId = options.focusTitleId ?? null;
  const costCenterId = options.filters?.costCenterId;
  const originCategoryId = options.filters?.originCategoryId;
  const withoutCostCenter = options.filters?.withoutCostCenter;
  const sourceGroup = options.filters?.sourceGroup;
  const filterKey = `${costCenterId ?? ""}|${originCategoryId ?? ""}|${withoutCostCenter ? "1" : ""}${sourceGroup ? "|frota" : ""}`;
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const [data, setData] = useState<FinancialTitlesData>({
    items: [],
    pagination: { limit: 20, offset: 0, total: 0 },
    source: "api",
  });
  const [loading, setLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [focused, setFocused] = useState<FinancialTitle | null>(null);
  const [focusFailed, setFocusFailed] = useState(false);
  const loadingMoreRef = useRef(false);
  const dataRef = useRef(data);
  const requestRound = useRef(0);
  const scopeRef = useRef("");
  // B-LEG-M12-08bc — a que recorte pertence o que está na memória: a lista de outro filtro nunca é mostrada como deste.
  const [dataFilterKey, setDataFilterKey] = useState(filterKey);

  const commitData = useCallback((nextData: FinancialTitlesData) => {
    dataRef.current = nextData;
    setData(nextData);
  }, []);

  const context = useMemo(
    () => ({
      token: session?.accessToken,
      screenPath,
      tenantId: activeContext?.tenantId,
      branchId: activeContext?.branchId,
      role: activeContext?.role,
      permissions: activeContext?.permissions,
    }),
    [activeContext, session?.accessToken, screenPath],
  );

  // WS-UI-REFRESH — refresh(background): em segundo plano NÃO mostra o skeleton (mantém o dado atual
  // visível, sem flicker no auto-refresh); só a 1ª carga / refresh explícito usa `loading`.
  const refresh = useCallback(async (background = false) => {
    if (!activeContext || !enabled) return;
    const scope = `${activeContext.tenantId}:${activeContext.branchId ?? ""}:${direction}:${filterKey}`;
    if (scopeRef.current !== scope) {
      scopeRef.current = scope;
      dataRef.current = { items: [], pagination: { limit: PAGE_LIMIT, offset: 0, total: 0 }, source: "api" };
    }
    const round = ++requestRound.current;
    // Uma releitura substitui qualquer paginação em voo; o resultado antigo será ignorado pelo `round`.
    loadingMoreRef.current = false;
    setLoadingMore(false);
    if (background) setIsRefreshing(true);
    else setLoading(true);
    const reached = Math.max(PAGE_LIMIT, dataRef.current.items.length);
    const offsets = Array.from({ length: Math.max(1, Math.ceil(reached / PAGE_LIMIT)) }, (_, index) => index * PAGE_LIMIT);
    const [pages, focus] = await Promise.all([
      Promise.all(offsets.map((offset) => listFinancialTitlesFromApi(context, { direction, costCenterId, originCategoryId, withoutCostCenter, sourceGroup, limit: PAGE_LIMIT, offset }))),
      focusTitleId
        ? getFinancialTitle(context, focusTitleId).then(
            (title) => ({ title, failed: false }),
            () => ({ title: null, failed: true }),
          )
        : Promise.resolve({ title: null, failed: false }),
    ]);
    if (round === requestRound.current) {
      // Uma negativa em qualquer página prevalece sobre falhas transitórias de outras páginas.
      const forbidden = pages.find((page) => page.directionForbidden);
      const failed = pages.find((page) => page.source === "fallback");
      const denied = forbidden ?? (failed && dataRef.current.directionForbidden ? dataRef.current : undefined);
      // Título de outra direção não entra nesta lista (o recebível nunca aparece em "a pagar").
      setFocused(!denied && focus.title && focus.title.direction === direction ? focus.title : null);
      setFocusFailed(!denied && focus.failed);
      if (denied) {
        commitData(denied);
      } else if (failed) {
        // Mesma forma de antes da paginação: a falha devolve o fallback vazio; quem mostra o último dado bom
        // é a tela (`useLastGood` na página; banner na lista legada).
        commitData(failed);
      } else {
        const items = mergePages(pages);
        const first = pages[0];
        commitData({
          items,
          pagination: { limit: PAGE_LIMIT, offset: 0, total: first.pagination.total },
          source: first.source,
        });
      }
      setDataFilterKey(filterKey);
      setLoading(false);
      setIsRefreshing(false);
    }
  }, [activeContext, commitData, context, direction, enabled, focusTitleId, costCenterId, originCategoryId, withoutCostCenter, sourceGroup, filterKey]);

  const loadMore = useCallback(async () => {
    if (!activeContext || !enabled || loadingMoreRef.current) return;
    const current = dataRef.current;
    if (current.items.length >= current.pagination.total) return;
    const round = ++requestRound.current;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    const page = await listFinancialTitlesFromApi(context, {
      direction,
      costCenterId,
      originCategoryId,
      withoutCostCenter,
      sourceGroup,
      limit: PAGE_LIMIT,
      offset: current.items.length,
    });
    if (round === requestRound.current) {
      if (page.directionForbidden) {
        setFocused(null);
        setFocusFailed(false);
        commitData(page);
      } else if (page.source === "fallback") {
        commitData({ ...current, source: "fallback", fallbackReason: page.fallbackReason });
      } else {
        const items = mergePages([current, page]);
        commitData({
          items,
          pagination: { limit: PAGE_LIMIT, offset: 0, total: page.pagination.total },
          source: page.source,
        });
      }
      loadingMoreRef.current = false;
      setLoadingMore(false);
      // `loadMore` pode ter substituído um refresh automático em voo. A lista já tem dado válido e não
      // pode deixar a faixa/skeleton presos quando o refresh superado finalmente retornar.
      setLoading(false);
      setIsRefreshing(false);
    }
  }, [activeContext, commitData, context, direction, enabled, costCenterId, originCategoryId, withoutCostCenter, sourceGroup]);

  useEffect(() => {
    void refresh();
    return () => { requestRound.current += 1; };
  }, [refresh]);

  const items = useMemo(
    () => (focused && !data.items.some((item) => item.id === focused.id) ? [...data.items, focused] : data.items),
    [data.items, focused],
  );

  return {
    items: enabled ? items : [],
    pagination: data.pagination,
    total: data.pagination.total,
    hasMore: data.items.length < data.pagination.total,
    loadingMore,
    loadMore,
    source: data.source,
    fallbackReason: data.fallbackReason,
    directionForbidden: data.directionForbidden === true,
    loading: loading || dataFilterKey !== filterKey,
    filterKey,
    isRefreshing,
    focusFailed,
    refresh,
    context,
  };
}
