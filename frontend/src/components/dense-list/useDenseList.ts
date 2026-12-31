import { useCallback, useMemo } from "react";
import { useSearchParams } from "react-router-dom";

import { usePreferredPageSize } from "../../modules/account/page-size";

import {
  DEFAULT_PAGE_SIZE,
  DENSE_LIST_PARAM,
  PAGE_SIZE_OPTIONS,
  buildDenseListSearchParams,
  isWindowTruncated,
  paginate,
  parseDenseListSearchParams,
  sortItems,
} from "./logic";
import type { DenseColumn, DenseListConfig, DenseListSort, DenseListState, DenseListStatusFilter } from "./types";

// Assinatura compatível com os `filter<Entity>` já existentes em cada módulo de Cadastro.
type DenseListFilter<T> = (items: readonly T[], filters: { search: string; isActive: DenseListStatusFilter }) => T[];

export type UseDenseListOptions<T> = {
  readonly items: readonly T[];
  readonly columns: readonly DenseColumn<T>[];
  readonly filter: DenseListFilter<T>;
  readonly defaultSort?: DenseListSort | null;
  readonly defaultPageSize?: number;
  readonly pageSizeOptions?: readonly number[];
  /** Total verdadeiro do servidor (pagination.total). Quando maior que `items.length`, a janela veio cortada. */
  readonly sourceTotal?: number | null;
};

type DenseListControlsOptions = Pick<UseDenseListOptions<never>, "defaultSort" | "defaultPageSize" | "pageSizeOptions"> & {
  readonly sortableKeys: readonly string[];
};

// Os controles de URL são os mesmos para listas locais e listas paginadas no servidor.
export function useDenseListControls(options: DenseListControlsOptions) {
  const [searchParams, setSearchParams] = useSearchParams();
  const { sortableKeys } = options;

  // "Itens por página" de Minhas configurações; o que a tela pedir continua mandando.
  const preferredPageSize = usePreferredPageSize();

  const config = useMemo<DenseListConfig>(
    () => ({
      sortableKeys,
      defaultSort: options.defaultSort ?? null,
      defaultPageSize: options.defaultPageSize ?? preferredPageSize ?? DEFAULT_PAGE_SIZE,
      pageSizeOptions: options.pageSizeOptions ? [...options.pageSizeOptions] : [...PAGE_SIZE_OPTIONS],
    }),
    [sortableKeys, options.defaultSort, options.defaultPageSize, options.pageSizeOptions, preferredPageSize],
  );

  const state = useMemo(() => parseDenseListSearchParams(searchParams, config), [searchParams, config]);

  const update = useCallback(
    (patch: Partial<DenseListState>) => {
      const next = { ...state, ...patch };
      // Preserva parâmetros de URL alheios à dense-list (ex.: filtros de viatura/período do F1),
      // reescrevendo apenas as chaves próprias. replace: não polui o histórico a cada tecla.
      const merged = new URLSearchParams(searchParams);
      for (const key of Object.values(DENSE_LIST_PARAM)) merged.delete(key);
      buildDenseListSearchParams(next, config).forEach((value, key) => merged.set(key, value));
      setSearchParams(merged, { replace: true });
    },
    [state, config, searchParams, setSearchParams],
  );

  const setSearch = useCallback((value: string) => update({ search: value, page: 1 }), [update]);
  const setStatus = useCallback((value: DenseListStatusFilter) => update({ status: value, page: 1 }), [update]);
  const setPage = useCallback((page: number) => update({ page }), [update]);
  const setPageSize = useCallback((pageSize: number) => update({ pageSize, page: 1 }), [update]);
  const toggleSort = useCallback(
    (key: string) => {
      const dir = state.sort && state.sort.key === key && state.sort.dir === "asc" ? "desc" : "asc";
      update({ sort: { key, dir }, page: 1 });
    },
    [state.sort, update],
  );

  const searchAcrossStatuses = useCallback((search: string) => update({ search, status: "all", page: 1 }), [update]);

  return {
    ...state,
    pageSizeOptions: config.pageSizeOptions,
    hasActiveFilters: state.search.trim().length > 0 || state.status !== "all",
    setSearch, setStatus, setPage, setPageSize, toggleSort,
    searchAcrossStatuses,
  };
}

export function useDenseList<T>(options: UseDenseListOptions<T>) {
  const { items, columns, filter } = options;
  const keyList = useMemo(() => columns.filter((col) => col.sortable).map((col) => col.key).join("|"), [columns]);
  const sortableKeys = useMemo(() => keyList ? keyList.split("|") : [], [keyList]);
  const state = useDenseListControls({ sortableKeys, defaultSort: options.defaultSort, defaultPageSize: options.defaultPageSize, pageSizeOptions: options.pageSizeOptions });
  const filtered = useMemo(
    () => filter(items, { search: state.search, isActive: state.status }),
    [filter, items, state.search, state.status],
  );
  const sorted = useMemo(() => sortItems(filtered, columns, state.sort), [filtered, columns, state.sort]);
  const pageResult = useMemo(() => paginate(sorted, state.page, state.pageSize), [sorted, state.page, state.pageSize]);
  const truncated = useMemo(() => isWindowTruncated(items.length, options.sourceTotal), [items.length, options.sourceTotal]);

  const firstSearchPage = useCallback(
    (search: string) => sortItems(filter(items, { search, isActive: state.status }), columns, state.sort).slice(0, state.pageSize),
    [columns, filter, items, state.pageSize, state.sort, state.status],
  );

  return {
    ...state,
    page: pageResult.page,
    pageSize: state.pageSize,
    visibleItems: pageResult.slice,
    total: pageResult.total,
    totalPages: pageResult.totalPages,
    pageStart: pageResult.pageStart,
    pageEnd: pageResult.pageEnd,
    truncated,
    sourceTotal: options.sourceTotal ?? null,
    firstSearchPage,
  };
}
