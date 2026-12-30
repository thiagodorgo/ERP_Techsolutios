import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";

import { useAuth } from "../../providers/AuthProvider";
import { useTenantContext } from "../../providers/TenantProvider";
import { listLegacyArchiveRecords } from "./legacy-archive.service";
import { emptyLegacyArchiveData, type LegacyArchiveApiContext, type LegacyArchiveData, type LegacyArchiveFilters } from "./legacy-archive.types";

// B-LEG-M14-08 / B-LEG-M11-08b — leitura paginada do acervo. Uma página por vez (25 ou 50 linhas), com a pilha dos
// cursores já usados: "Próxima" segue o `next_cursor` do servidor e "Anterior" volta pelo cursor guardado. Falha em
// segundo plano com a lista já carregada MANTÉM a lista e acende `stale` (molde `useWorkOrders`); nada é fabricado.

export const LEGACY_ARCHIVE_PAGE_SIZES = [25, 50] as const;

export function useLegacyArchiveContext(): LegacyArchiveApiContext {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  return useMemo<LegacyArchiveApiContext>(
    () => ({
      token: session?.accessToken,
      tenantId: activeContext?.tenantId,
      branchId: activeContext?.branchId,
      role: activeContext?.role,
      permissions: activeContext?.permissions,
    }),
    [activeContext, session?.accessToken],
  );
}

export type LegacyArchiveListState = {
  readonly data: LegacyArchiveData;
  /** O cursor que abriu cada página já vista (`cursors[0] = null`, a primeira). */
  readonly cursors: readonly (string | null)[];
  readonly page: number;
  readonly loading: boolean;
  readonly lastUpdatedAt: string | null;
};

export type LegacyArchiveListAction =
  | { readonly type: "reset" }
  | { readonly type: "request" }
  | { readonly type: "loaded"; readonly data: LegacyArchiveData; readonly page: number; readonly cursor: string | null; readonly at: string }
  | { readonly type: "failed"; readonly source: "forbidden" | "fallback" };

export const INITIAL_LEGACY_ARCHIVE_LIST: LegacyArchiveListState = {
  data: emptyLegacyArchiveData("mock"),
  cursors: [null],
  page: 0,
  loading: false,
  lastUpdatedAt: null,
};

export function legacyArchiveListReducer(state: LegacyArchiveListState, action: LegacyArchiveListAction): LegacyArchiveListState {
  switch (action.type) {
    case "reset":
      return { ...INITIAL_LEGACY_ARCHIVE_LIST, loading: true, lastUpdatedAt: state.lastUpdatedAt };
    case "request":
      return { ...state, loading: true };
    case "loaded":
      return {
        data: action.data,
        cursors: [...state.cursors.slice(0, action.page), action.cursor],
        page: action.page,
        loading: false,
        lastUpdatedAt: action.at,
      };
    case "failed":
      // Falha de rede/servidor com a lista já mostrada: a lista fica e a faixa de desatualizado acende.
      if (action.source === "fallback" && state.data.records.length > 0) return { ...state, data: { ...state.data, stale: true }, loading: false };
      return { ...state, data: emptyLegacyArchiveData(action.source), loading: false };
    default:
      return state;
  }
}

/** O cursor da página anterior (o guardado na pilha) e o da próxima (o que o servidor devolveu). */
export function legacyArchivePageCursor(state: LegacyArchiveListState, direction: "prev" | "next"): { readonly page: number; readonly cursor: string | null } | null {
  if (direction === "prev") return state.page > 0 ? { page: state.page - 1, cursor: state.cursors[state.page - 1] ?? null } : null;
  return state.data.nextCursor ? { page: state.page + 1, cursor: state.data.nextCursor } : null;
}

export function useLegacyArchive(filters: LegacyArchiveFilters, options: { readonly enabled?: boolean } = {}) {
  const enabled = options.enabled ?? true;
  const context = useLegacyArchiveContext();
  const [pageSize, setPageSize] = useState<number>(LEGACY_ARCHIVE_PAGE_SIZES[0]);
  const [state, dispatch] = useReducer(legacyArchiveListReducer, INITIAL_LEGACY_ARCHIVE_LIST);
  const requestId = useRef(0);
  // A chave estabiliza o objeto de filtros: a mesma consulta não repete a chamada a cada render.
  const filtersKey = JSON.stringify(filters);
  const stableFilters = useMemo<LegacyArchiveFilters>(() => JSON.parse(filtersKey) as LegacyArchiveFilters, [filtersKey]);

  const load = useCallback(
    async (page: number, cursor: string | null) => {
      if (!context.tenantId) return;
      const id = ++requestId.current;
      dispatch({ type: "request" });
      const next = await listLegacyArchiveRecords(context, stableFilters, cursor, pageSize);
      if (id !== requestId.current) return;
      if (next.source === "forbidden" || next.source === "fallback") dispatch({ type: "failed", source: next.source });
      else dispatch({ type: "loaded", data: next, page, cursor, at: new Date().toISOString() });
    },
    [context, stableFilters, pageSize],
  );

  useEffect(() => {
    if (!enabled) return;
    dispatch({ type: "reset" });
    void load(0, null);
  }, [enabled, load]);

  const refresh = useCallback(async () => {
    if (!enabled) return;
    await load(state.page, state.cursors[state.page] ?? null);
  }, [enabled, load, state.cursors, state.page]);

  const first = useCallback(() => {
    if (enabled && state.page > 0) void load(0, null);
  }, [enabled, load, state.page]);

  const goto = useCallback(
    (direction: "prev" | "next") => {
      const target = legacyArchivePageCursor(state, direction);
      if (target && !state.loading) void load(target.page, target.cursor);
    },
    [load, state],
  );

  return {
    data: state.data,
    loading: state.loading,
    page: state.page,
    pageSize,
    setPageSize,
    canPrev: state.page > 0,
    canNext: Boolean(state.data.nextCursor),
    prev: () => goto("prev"),
    next: () => goto("next"),
    refresh,
    first,
    context,
    lastUpdatedAt: state.lastUpdatedAt,
  };
}
