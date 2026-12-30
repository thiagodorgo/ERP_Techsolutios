import { usePaletteSource } from "../../../../components/command-palette/sources";
import type { LucideIcon } from "lucide-react";
import { useCallback, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";

import { DENSE_LIST_PARAM, DenseListPagination, DenseTable, useDenseList, type DenseColumn } from "../../../../components/dense-list";
import { FilterChip, KpiStatCard, StaleDataBanner, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Card, SearchBar, Skeleton } from "../../../../components/ui";
import { normalizeText } from "../authority-units.adapter";
import type { RegistryList } from "../useRegistryList";

export type ListFilter<T> = { readonly label: string; readonly test: (item: T) => boolean };
export type ListCard = { readonly filter: string; readonly label: string; readonly icon: LucideIcon; readonly iconBg: string; readonly iconColor: string };
export type ListControls<T> = { readonly rows: readonly T[]; readonly pressed: (prefix: string) => string | null; readonly toggle: (key: string) => void };

const toolbar: CSSProperties = { display: "flex", flexWrap: "wrap", gap: "var(--space-10)", alignItems: "center", justifyContent: "space-between" };
const chartRow: CSSProperties = { display: "flex", flexWrap: "wrap", gap: "var(--space-16)", alignItems: "stretch" };

/** O corpo comum das duas visões: cartões e gráficos que filtram, busca, lista e o detalhe logo abaixo da linha. */
export function RegistryListView<T extends { readonly id: string }>({
  source,
  rows,
  columns,
  searchText,
  searchPlaceholder,
  sidebarSearch,
  filters,
  cards,
  charts,
  title,
  naturalOrder,
  empty,
  action,
  notice,
  expandedId,
  onExpand,
  renderDetail,
}: {
  readonly source: Omit<RegistryList<unknown>, "applySaved">;
  readonly rows: readonly T[];
  /** `flat` = há busca, filtro ou outra ordem: a lista deixa de seguir a ordem em que veio. */
  readonly columns: (flat: boolean) => DenseColumn<T>[];
  readonly searchText: (item: T) => string;
  readonly searchPlaceholder?: string;
  readonly sidebarSearch?: boolean;
  readonly filters: (key: string) => ListFilter<T>;
  readonly cards: readonly ListCard[];
  readonly charts: (controls: ListControls<T>) => readonly ReactNode[];
  readonly title: string;
  /** Nome da ordem em que a lista veio, para voltar a ela depois de ordenar por uma coluna. */
  readonly naturalOrder?: string;
  readonly empty: { readonly title: string; readonly detail: string };
  readonly action?: ReactNode;
  /** Aviso acima da lista; recebe os controles quando também filtra. */
  readonly notice?: (controls: ListControls<T>) => ReactNode;
  readonly expandedId: string | null;
  readonly onExpand: (id: string | null) => void;
  readonly renderDetail: (item: T) => ReactNode;
}) {
  const [, setSearchParams] = useSearchParams();
  const [filter, setFilter] = useState<string | null>(null);
  const [foundId, setFoundId] = useState<string | null>(null);
  const known = source.items !== null;
  const visible = useMemo(() => (filter ? rows.filter(filters(filter).test) : rows), [filter, filters, rows]);
  const sortable = useMemo(() => columns(false), [columns]);
  const dense = useDenseList<T>({
    items: foundId ? visible.filter((item) => item.id === foundId) : visible,
    columns: sortable,
    filter: (items, { search }) => {
      const wanted = normalizeText(search);
      return wanted ? items.filter((item) => normalizeText(searchText(item)).includes(wanted)) : [...items];
    },
  });
  const found = rows.find((item) => item.id === foundId);
  const flat = Boolean(filter || found || dense.search.trim() || dense.sort);
  const selectSearchResult = useCallback(async (term: string) => {
    const wanted = normalizeText(term);
    if (!wanted) return [];
    return visible.filter((item) => normalizeText(searchText(item)).includes(wanted)).slice(0, 8).map((item) => ({
      id: item.id,
      label: searchText(item),
      open: () => {
        setFoundId(item.id);
        dense.setSearch("");
        onExpand(item.id);
      },
    }));
  }, [visible, searchText, dense.setSearch, onExpand]);
  usePaletteSource(sidebarSearch && known && !source.loading && !source.error && !source.denied ? selectSearchResult : null);

  function toggle(key: string) {
    setFilter((current) => (current === key ? null : key));
    onExpand(null);
    setFoundId(null);
    dense.setPage(1);
  }
  function restoreOrder() {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      for (const key of [DENSE_LIST_PARAM.sort, DENSE_LIST_PARAM.dir, DENSE_LIST_PARAM.page]) next.delete(key);
      return next;
    }, { replace: true });
  }
  const pressed = (prefix: string) => (filter?.startsWith(prefix) ? filter.slice(prefix.length) : null);

  if (source.denied) {
    return <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem mais acesso a este cadastro. Peça ao administrador da organização." />;
  }
  if (source.error && !known) {
    return <StatePanel tone="error" title="Não foi possível carregar a lista" detail={source.error} actions={<StatePanelAction label="Tentar de novo" onClick={() => void source.refresh()} />} />;
  }

  return (
    <>
      {source.error ? <StaleDataBanner lastUpdatedAt={source.lastUpdatedAt} onRetry={() => void source.refresh()} /> : null}
      {notice?.({ rows, pressed, toggle })}
      {searchPlaceholder || action ? (
        <div style={{ ...toolbar, justifyContent: searchPlaceholder ? "space-between" : "flex-end" }}>
          {searchPlaceholder ? <SearchBar value={dense.search} onChange={(value) => { onExpand(null); dense.setSearch(value); }} placeholder={searchPlaceholder} /> : null}
          {action}
        </div>
      ) : null}
      <div className="pat-kpi-row pat-kpi-row--4" aria-busy={source.loading || undefined}>
        {cards.map((card) => (
          <KpiStatCard key={card.filter} icon={card.icon} iconBg={card.iconBg} iconColor={card.iconColor} label={card.label} value={known ? rows.filter(filters(card.filter).test).length : "—"} pressed={filter === card.filter} onClick={() => toggle(card.filter)} />
        ))}
      </div>
      {known && rows.length ? (
        <div style={chartRow}>
          {charts({ rows, pressed, toggle }).map((chart, index) => (
            <div key={index} style={{ flex: "1 1 300px", minWidth: 0 }}>
              {chart}
            </div>
          ))}
        </div>
      ) : null}
      {sidebarSearch ? <FilterChip label={found ? searchText(found) : dense.search || null} onClear={() => {
        setFoundId(null);
        dense.setSearch("");
        onExpand(null);
      }} /> : null}
      <FilterChip label={filter ? filters(filter).label : null} onClear={() => { setFilter(null); onExpand(null); }} />
      <Card title={title} action={known ? <span style={{ color: "var(--text-secondary)" }}>{naturalOrder && dense.sort ? <button type="button" className="pat-link" onClick={restoreOrder}>{naturalOrder}</button> : null} {dense.total} registro(s)</span> : undefined}>
        {!known ? (
          <>
            <span className="sr-only">Carregando</span>
            <Skeleton lines={6} />
          </>
        ) : dense.total === 0 ? (
          <StatePanel embedded tone="empty" title={flat && rows.length ? "Nada encontrado" : empty.title} detail={flat && rows.length ? "Tire o filtro ou ajuste a busca." : empty.detail} />
        ) : (
          <>
            <DenseTable rows={dense.visibleItems} keyForRow={(item) => item.id} columns={columns(flat)} sort={dense.sort} onSort={dense.toggleSort} onRowClick={(item) => onExpand(expandedId === item.id ? null : item.id)} expandedKey={expandedId} renderDetail={renderDetail} />
            <DenseListPagination page={dense.page} pageSize={dense.pageSize} pageSizeOptions={dense.pageSizeOptions} total={dense.total} totalPages={dense.totalPages} pageStart={dense.pageStart} pageEnd={dense.pageEnd} onPageChange={dense.setPage} onPageSizeChange={dense.setPageSize} />
          </>
        )}
      </Card>
    </>
  );
}
