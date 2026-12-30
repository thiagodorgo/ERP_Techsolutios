import { CheckCircle2, Map as MapIcon, MapPin, Pencil, Plus, WifiOff } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ProportionBars } from "../../../../components/charts/ProportionBars";
import { usePaletteSource } from "../../../../components/command-palette/sources";
import type { DenseColumn } from "../../../../components/dense-list";
import { DenseListPagination, DenseTable, DENSE_LIST_FETCH_LIMIT, useDenseList } from "../../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill } from "../../../../components/patterns";
import { Button, Card, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useKeptList } from "../../../../hooks/useKeptList";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { CityFormModal } from "../components/CityFormModal";
import { filterCities, getCityKindLabel } from "../cities.adapter";
import type { CitiesFilters, CityItem } from "../cities.types";
import { useCities } from "../useCities";

// Lista de "Cidades" (B-LEG-M12-01) — ligada ao endpoint real /api/v1/geographic-codes.
// Mostra as cidades ATENDIDAS da organização; busca/ordenação/paginação são client-side.
// B-PADRAO-ONDAS-WEB 1A — cartões e barras por UF que filtram, lista de uma linha por registro e detalhe logo abaixo.
const STABLE_FILTERS: CitiesFilters = { search: "", kind: "all", limit: DENSE_LIST_FETCH_LIMIT };

type CardFilter = "cities" | "attended";
const CARD_FILTERS: Record<CardFilter, { readonly label: string; readonly test: (city: CityItem) => boolean }> = {
  cities: { label: "Cidades", test: (city) => city.kind === "MUNICIPIO" },
  attended: { label: "Atendidas", test: (city) => city.isAttended },
};
// Um filtro por vez: o de um cartão ou o de uma barra ("uf:SP").
type Filter = CardFilter | `uf:${string}`;
const NO_UF = "Sem UF";

const ufOf = (city: CityItem) => city.uf ?? NO_UF;
const mutedStyle: CSSProperties = { color: "var(--text-secondary)" };

// A dense-list exige o vocabulário {search, isActive}; a tela de cidades não tem situação
// (todas as linhas listadas são atendidas), então o filtro de tipo é fixo em "all".
function filterCitiesForList(items: readonly CityItem[], filters: { search: string; isActive: string }): CityItem[] {
  return filterCities(items, { search: filters.search, kind: "all" });
}

// Trocar de organização, filial ou pessoa remonta a tela: nada do contexto anterior (lista, filtro, janela) sobra.
export function CitiesPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  return <CitiesView key={`${activeContext?.tenantId ?? ""}|${activeContext?.branchId ?? ""}|${session?.user.id ?? ""}`} />;
}

function useOnline(onBack: () => void): boolean {
  const [online, setOnline] = useState(() => typeof navigator === "undefined" || navigator.onLine !== false);
  useEffect(() => {
    const up = () => {
      setOnline(true);
      onBack();
    };
    const down = () => setOnline(false);
    window.addEventListener?.("online", up);
    window.addEventListener?.("offline", down);
    return () => {
      window.removeEventListener?.("online", up);
      window.removeEventListener?.("offline", down);
    };
  }, [onBack]);
  return online;
}

function CitiesView() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const { items, pagination, source, forbidden, loading, error, refresh } = useCities(STABLE_FILTERS);
  // WS-UI-REFRESH — o sistema recarrega sozinho em segundo plano (sem botão "Atualizar").
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });
  const online = useOnline(refresh);

  const [editing, setEditing] = useState<CityItem | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [filter, setFilter] = useState<Filter | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const canRead = can("geographic:read");
  const canManage = can("geographic:manage");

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

  const scope = `${activeContext?.tenantId ?? ""}:${activeContext?.branchId ?? ""}`;
  // Última resposta boa + registro recém-salvo, para mostrar "dados desatualizados" sem voltar ao valor velho.
  const { rows, total, kept, unavailable, applySaved } = useKeptList<CityItem>({
    items,
    total: pagination.total,
    failed: source === "fallback",
    scope,
    belongs: (city) => city.isAttended,
  });
  const windowNote = total > rows.length ? `nos primeiros ${rows.length}` : undefined;

  const baseItems = useMemo(() => {
    if (!filter) return rows;
    if (filter.startsWith("uf:")) return rows.filter((city) => ufOf(city) === filter.slice(3));
    return rows.filter(CARD_FILTERS[filter as CardFilter].test);
  }, [filter, rows]);
  // Sem dado (erro ou primeira carga) o cartão mostra "—", nunca um zero fingido.
  const count = (key: CardFilter) => ((unavailable || loading) && rows.length === 0 ? "—" : rows.filter(CARD_FILTERS[key].test).length);

  // "Estados" conta as UFs atendidas. O servidor não devolve esse total: só há número quando a lista veio inteira.
  const ufsReady = !((unavailable || loading) && rows.length === 0) && total <= rows.length;
  const ufCount = ufsReady ? new Set(rows.map((city) => city.uf).filter(Boolean)).size : "—";
  const chartRef = useRef<HTMLDivElement>(null);
  function showUfChart() {
    chartRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    chartRef.current?.focus?.();
  }

  const byUf = useMemo(() => {
    const totals = new Map<string, number>();
    for (const city of rows) totals.set(ufOf(city), (totals.get(ufOf(city)) ?? 0) + 1);
    return [...totals].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [rows]);

  function openCreate() {
    setEditing(null);
    setModalOpen(true);
  }

  function openEdit(city: CityItem) {
    setEditing(city);
    setModalOpen(true);
  }

  function closeModal() {
    setModalOpen(false);
    setEditing(null);
  }

  const columns: DenseColumn<CityItem>[] = [
    {
      key: "name",
      header: "Cidade",
      width: "40%",
      sortable: true,
      sortValue: (city) => city.name,
      render: (city) => <strong title={city.name}>{city.name}</strong>,
    },
    {
      key: "kind",
      header: "Tipo",
      width: "15%",
      sortable: true,
      sortValue: (city) => getCityKindLabel(city.kind),
      render: (city) => getCityKindLabel(city.kind),
    },
    {
      key: "uf",
      header: "UF",
      width: 64,
      sortable: true,
      tabular: true,
      sortValue: (city) => city.uf ?? "",
      render: (city) => (city.uf ? city.uf : <span style={mutedStyle}>—</span>),
    },
    {
      key: "code",
      header: "Código IBGE",
      width: "18%",
      sortable: true,
      tabular: true,
      sortValue: (city) => city.code,
      render: (city) => city.code,
    },
    {
      key: "version",
      header: "Versão",
      width: "17%",
      sortable: true,
      sortValue: (city) => city.version,
      render: (city) => city.version,
    },
  ];

  const dense = useDenseList<CityItem>({ items: baseItems, columns, filter: filterCitiesForList, defaultSort: { key: "name", dir: "asc" } });

  // A busca da sidebar usa a mesma janela, ordenação e filtros da lista; a escolha abre o detalhe.
  const { firstSearchPage, setSearch } = dense;
  const findInSidebar = useCallback((search: string) => firstSearchPage(search).map((item) => ({
    id: item.id,
    label: item.name,
    open: () => {
      setSearch(search);
      setExpandedId(item.id);
    },
  })), [firstSearchPage, setSearch]);
  usePaletteSource(canRead && source === "api" && !loading ? findInSidebar : null);

  function toggleFilter(next: Filter) {
    setFilter((current) => (current === next ? null : next));
    setExpandedId(null);
    dense.setPage(1);
  }

  const header = (actions?: ReactNode) => (
    <PageHeader kicker="Cadastros" title="Cidades" subtitle="Cidades atendidas da organização — municípios e UFs com código IBGE." actions={actions} />
  );

  if (!canRead || forbidden) {
    return (
      <section className="page-stack work-orders-page">
        {header()}
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem acesso ao cadastro de cidades. Peça ao administrador da organização." />
      </section>
    );
  }

  const filtered = Boolean(filter) || dense.hasActiveFilters;
  const searching = dense.search.trim();
  const filterLabel = !filter ? null : filter.startsWith("uf:") ? (filter === `uf:${NO_UF}` ? NO_UF : `UF ${filter.slice(3)}`) : CARD_FILTERS[filter as CardFilter].label;

  return (
    <section className="page-stack work-orders-page">
      {header(
        <>
          {canManage ? (
            <button type="button" className="pat-btn pat-btn--primary" onClick={openCreate}>
              <Plus size={15} aria-hidden /> Nova cidade
            </button>
          ) : null}
        </>,
      )}

      {!online && rows.length > 0 ? (
        <div role="status" data-state="offline" className="pat-banner pat-banner--warning">
          <WifiOff size={14} aria-hidden="true" />
          <span>Sem conexão — a lista mostrada é a última carregada.</span>
        </div>
      ) : kept ? (
        <StaleDataBanner lastUpdatedAt={kept.at} onRetry={() => void refresh()} />
      ) : null}

      <div className="pat-kpi-row pat-kpi-row--auto" aria-busy={loading || undefined}>
        <KpiStatCard icon={MapPin} iconBg="var(--surface-panel-muted)" iconColor="var(--color-status-info)" value={count("cities")} label="Cidades" hint={windowNote} pressed={filter === "cities"} onClick={() => toggleFilter("cities")} />
        <KpiStatCard icon={MapIcon} iconBg="var(--ps-superficie-2)" iconColor="var(--text-secondary)" value={ufCount} label="Estados" hint={total > rows.length ? "lista parcial" : "atendidos, no gráfico"} pressed={Boolean(filter?.startsWith("uf:"))} onClick={showUfChart} />
        <KpiStatCard icon={CheckCircle2} iconBg="var(--ps-ok-fundo)" iconColor="var(--ps-ok)" value={count("attended") === "—" ? "—" : total} label="Atendidas" pressed={filter === "attended"} onClick={() => toggleFilter("attended")} />
      </div>

      {rows.length > 0 ? (
        <div ref={chartRef} tabIndex={-1} data-testid="cidades-por-uf">
        <Card title="Atendidas por UF" action={windowNote ? <span style={mutedStyle}>{windowNote}</span> : undefined}>
          <ProportionBars
            ariaLabel="Atendidas por UF"
            pressedKey={filter?.startsWith("uf:") ? filter.slice(3) : null}
            onSelect={(uf) => toggleFilter(`uf:${uf}`)}
            items={byUf.map(([uf, value]) => ({ key: uf, label: uf, value, displayValue: String(value), color: "var(--color-status-info)" }))}
          />
        </Card>
        </div>
      ) : null}

      <FilterChip label={filterLabel} onClear={() => setFilter(null)} />
      <FilterChip label={searching ? `Busca: ${searching}` : null} onClear={() => dense.setSearch("")} />

      {!online && rows.length === 0 ? (
        <StatePanel tone="error" title="Sem conexão" detail="Verifique a internet. A lista volta sozinha quando a conexão voltar." actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />} />
      ) : unavailable && !loading ? (
        <StatePanel tone="error" title="Não foi possível carregar as cidades" detail={error ?? "Tente de novo em instantes."} actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />} />
      ) : (
        <Card title="Cidades atendidas" action={<span style={mutedStyle}>{dense.total} registro(s){windowNote ? ` · ${windowNote} de ${total}` : ""}</span>}>
          {loading && rows.length === 0 ? <Skeleton lines={5} /> : null}

          {!loading && dense.total === 0 ? (
            <StatePanel
              embedded
              tone="empty"
              title={filtered ? "Nenhuma cidade neste filtro" : "Nenhuma cidade atendida"}
              detail={filtered ? "Ajuste a busca ou o filtro para encontrar cidades." : "Cadastre a primeira cidade atendida pela organização."}
            />
          ) : null}

          {dense.total > 0 ? (
            <>
              <DenseTable
                rows={dense.visibleItems}
                keyForRow={(city) => city.id}
                columns={columns}
                sort={dense.sort}
                onSort={dense.toggleSort}
                onRowClick={(city) => setExpandedId((current) => (current === city.id ? null : city.id))}
                expandedKey={expandedId}
                renderDetail={(city) => <CityDetail city={city} onEdit={canManage ? () => openEdit(city) : undefined} />}
              />
              <DenseListPagination
                page={dense.page}
                pageSize={dense.pageSize}
                pageSizeOptions={dense.pageSizeOptions}
                total={dense.total}
                totalPages={dense.totalPages}
                pageStart={dense.pageStart}
                pageEnd={dense.pageEnd}
                onPageChange={dense.setPage}
                onPageSizeChange={dense.setPageSize}
              />
            </>
          ) : null}
        </Card>
      )}

      {modalOpen ? (
        <CityFormModal
          key={editing?.id ?? "new"}
          city={editing}
          context={context}
          onClose={closeModal}
          onSaved={(saved) => {
            applySaved(saved);
            closeModal();
            void refresh();
          }}
        />
      ) : null}
    </section>
  );
}

function CityDetail({ city, onEdit }: { readonly city: CityItem; readonly onEdit?: () => void }) {
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <DetailProp label="Nome">
            <strong>{city.name}</strong>
          </DetailProp>
          <DetailProp label="Tipo">{getCityKindLabel(city.kind)}</DetailProp>
          <DetailProp label="UF">{city.uf ?? "—"}</DetailProp>
          <DetailProp label="Código do IBGE">{city.code}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Versão da tabela">{city.version || "—"}</DetailProp>
          <DetailProp label="Atendida">
            {city.isAttended ? (
              <StatusPill sm label="Sim" bg="var(--ps-ok-fundo)" fg="var(--ps-ok)" dot="var(--ps-ok)" />
            ) : (
              <StatusPill sm label="Não" bg="var(--ps-superficie-2)" fg="var(--ps-texto-mudo)" dot="var(--ps-texto-mudo)" />
            )}
          </DetailProp>
          <DetailProp label="Cadastrada em">{formatDate(city.createdAt)}</DetailProp>
        </div>
      </div>
      {onEdit ? (
        <div className="pat-ab-detail-actions">
          <Button type="button" size="sm" variant="secondary" aria-label={`Editar cidade ${city.name}`} onClick={onEdit}>
            <Pencil size={14} aria-hidden /> Editar
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function formatDate(value: string): string {
  const date = new Date(value);
  return value && !Number.isNaN(date.getTime()) ? new Intl.DateTimeFormat("pt-BR").format(date) : "—";
}

export default CitiesPage;
