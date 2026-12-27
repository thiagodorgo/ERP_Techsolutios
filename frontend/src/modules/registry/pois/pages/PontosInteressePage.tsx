import { CheckCircle2, CircleOff, MapPinOff, Pencil, Plus, Tag } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { useMemo, useRef, useState } from "react";

import { ProportionBars } from "../../../../components/charts/ProportionBars";
import type { DenseColumn } from "../../../../components/dense-list";
import { DenseListPagination, DenseTable, DENSE_LIST_FETCH_LIMIT, useDenseList } from "../../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill } from "../../../../components/patterns";
import { Button, Card, SearchBar, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { PoiFormModal } from "../components/PoiFormModal";
import { filterPois, formatCoordinate, formatPoiDate, getPoiStatusLabel } from "../pois.adapter";
import type { PoiActiveFilter, PoiItem, PoisFilters } from "../pois.types";
import { usePois } from "../usePois";

// Lista de "Pontos de Interesse" (Ω2-d) — ligada ao endpoint real /api/v1/pois.
// Carrega a janela de trabalho (limit) uma vez; busca/ordenação/paginação são client-side.
// B-PADRAO-ONDAS-WEB 1A — cartões e barras por categoria que filtram, lista de uma linha por registro e detalhe abaixo.
const STABLE_FILTERS: PoisFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };

// Situação de cadastro (isActive) — MASCULINO (ponto), como cliente/fornecedor.
const ACTIVE_TABS: readonly { value: PoiActiveFilter; label: string }[] = [
  { value: "all", label: "Todos" },
  { value: "active", label: "Ativos" },
  { value: "inactive", label: "Inativos" },
];

type CardFilter = "active" | "inactive" | "noCategory" | "noAddress";
const CARD_FILTERS: Record<CardFilter, { readonly label: string; readonly test: (poi: PoiItem) => boolean }> = {
  active: { label: "Ativos", test: (poi) => poi.isActive },
  inactive: { label: "Inativos", test: (poi) => !poi.isActive },
  noCategory: { label: "Sem categoria", test: (poi) => !poi.category },
  noAddress: { label: "Sem endereço", test: (poi) => !poi.address },
};
// Um filtro por vez: o de um cartão ou o de uma barra ("category:Base").
type Filter = CardFilter | `category:${string}`;
const NO_CATEGORY = "Sem categoria";

const categoryOf = (poi: PoiItem) => poi.category ?? NO_CATEGORY;
const mutedStyle: CSSProperties = { color: "var(--text-secondary)" };
const coordStyle: CSSProperties = { fontVariantNumeric: "tabular-nums" };

export function PontosInteressePage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const { items, pagination, source, loading, error, refresh } = usePois(STABLE_FILTERS);
  // WS-UI-REFRESH — o sistema recarrega sozinho em segundo plano (sem botão "Atualizar").
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });

  const [editing, setEditing] = useState<PoiItem | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [filter, setFilter] = useState<Filter | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const canRead = can("pois:read");
  const canCreate = can("pois:create");
  const canUpdate = can("pois:update");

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

  // O hook troca a lista por vazia quando a consulta falha: a tela guarda a última resposta boa, presa à
  // organização e filial ativas, para mostrar "dados desatualizados" em vez de apagar o que o operador via.
  const scope = `${activeContext?.tenantId ?? ""}:${activeContext?.branchId ?? ""}`;
  const failed = source === "fallback";
  const lastGood = useRef<{ scope: string; items: readonly PoiItem[]; total: number; at: string } | null>(null);
  const seen = useRef<readonly PoiItem[]>(items);
  if (seen.current !== items) {
    seen.current = items;
    if (!failed) lastGood.current = { scope, items, total: pagination.total, at: new Date().toISOString() };
  }
  const kept = failed && lastGood.current?.scope === scope && lastGood.current.items.length > 0 ? lastGood.current : null;
  const rows = kept ? kept.items : items;
  const total = kept ? kept.total : pagination.total;
  const unavailable = failed && !kept;
  const windowNote = total > rows.length ? `nos primeiros ${rows.length}` : undefined;

  const baseItems = useMemo(() => {
    if (!filter) return rows;
    if (filter.startsWith("category:")) return rows.filter((poi) => categoryOf(poi) === filter.slice(9));
    return rows.filter(CARD_FILTERS[filter as CardFilter].test);
  }, [filter, rows]);
  // Sem dado (erro ou primeira carga) o cartão mostra "—", nunca um zero fingido.
  const count = (key: CardFilter) => ((unavailable || loading) && rows.length === 0 ? "—" : rows.filter(CARD_FILTERS[key].test).length);

  const byCategory = useMemo(() => {
    const totals = new Map<string, number>();
    for (const poi of rows) totals.set(categoryOf(poi), (totals.get(categoryOf(poi)) ?? 0) + 1);
    return [...totals].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [rows]);

  function openCreate() {
    setEditing(null);
    setModalOpen(true);
  }

  function openEdit(poi: PoiItem) {
    setEditing(poi);
    setModalOpen(true);
  }

  function closeModal() {
    setModalOpen(false);
    setEditing(null);
  }

  const columns: DenseColumn<PoiItem>[] = [
    { key: "name", header: "Ponto", width: "22%", sortable: true, sortValue: (poi) => poi.name, render: (poi) => <strong title={poi.name}>{poi.name}</strong> },
    {
      key: "category",
      header: "Categoria",
      width: "14%",
      sortable: true,
      sortValue: (poi) => poi.category ?? "",
      render: (poi) => poi.category ?? <span style={mutedStyle}>—</span>,
    },
    {
      key: "coordinate",
      header: "Coordenada",
      width: "20%",
      tabular: true,
      sortable: true,
      sortValue: (poi) => poi.latitude,
      render: (poi) => <span style={coordStyle}>{formatCoordinate(poi.latitude, poi.longitude)}</span>,
    },
    {
      key: "address",
      header: "Endereço",
      width: "27%",
      sortable: true,
      sortValue: (poi) => poi.address ?? "",
      render: (poi) => (poi.address ? <span title={poi.address}>{poi.address}</span> : <span style={mutedStyle}>—</span>),
    },
    {
      key: "status",
      header: "Situação",
      width: "17%",
      sortable: true,
      sortValue: (poi) => getPoiStatusLabel(poi.isActive),
      render: (poi) => <SituationPill active={poi.isActive} />,
    },
  ];

  const dense = useDenseList<PoiItem>({ items: baseItems, columns, filter: filterPois, defaultSort: { key: "name", dir: "asc" } });

  function toggleFilter(next: Filter) {
    setFilter((current) => (current === next ? null : next));
    setExpandedId(null);
    dense.setPage(1);
  }

  const header = (actions?: ReactNode) => (
    <PageHeader kicker="Cadastros" title="Pontos de Interesse" subtitle="Pontos de interesse da organização — categoria, coordenada, endereço e situação." actions={actions} />
  );

  if (!canRead) {
    return (
      <section className="page-stack work-orders-page">
        {header()}
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem acesso ao cadastro de pontos de interesse. Peça ao administrador da organização." />
      </section>
    );
  }

  const filtered = Boolean(filter) || dense.hasActiveFilters;
  const filterLabel = !filter
    ? null
    : filter.startsWith("category:")
      ? filter === `category:${NO_CATEGORY}`
        ? NO_CATEGORY
        : `Categoria ${filter.slice(9)}`
      : CARD_FILTERS[filter as CardFilter].label;

  return (
    <section className="page-stack work-orders-page">
      {header(
        <>
          <SearchBar value={dense.search} onChange={dense.setSearch} placeholder="Buscar por nome, categoria ou endereço…" />
          {canCreate ? (
            <button type="button" className="pat-btn pat-btn--primary" onClick={openCreate}>
              <Plus size={15} aria-hidden /> Novo ponto
            </button>
          ) : null}
        </>,
      )}

      {kept ? <StaleDataBanner lastUpdatedAt={kept.at} onRetry={() => void refresh()} /> : null}

      <div className="pat-kpi-row pat-kpi-row--4" aria-busy={loading || undefined}>
        <KpiStatCard icon={CheckCircle2} iconBg="var(--ps-ok-fundo)" iconColor="var(--ps-ok)" value={count("active")} label="Ativos" hint={windowNote} pressed={filter === "active"} onClick={() => toggleFilter("active")} />
        <KpiStatCard icon={CircleOff} iconBg="var(--ps-superficie-2)" iconColor="var(--text-secondary)" value={count("inactive")} label="Inativos" hint={windowNote} pressed={filter === "inactive"} onClick={() => toggleFilter("inactive")} />
        <KpiStatCard icon={Tag} iconBg="var(--ps-aviso-fundo)" iconColor="var(--ps-aviso)" value={count("noCategory")} label="Sem categoria" hint={windowNote} pressed={filter === "noCategory"} onClick={() => toggleFilter("noCategory")} />
        <KpiStatCard icon={MapPinOff} iconBg="var(--surface-panel-muted)" iconColor="var(--color-status-info)" value={count("noAddress")} label="Sem endereço" hint={windowNote} pressed={filter === "noAddress"} onClick={() => toggleFilter("noAddress")} />
      </div>

      {rows.length > 0 ? (
        <Card title="Pontos por categoria" action={windowNote ? <span style={mutedStyle}>{windowNote}</span> : undefined}>
          <ProportionBars
            ariaLabel="Pontos por categoria"
            pressedKey={filter?.startsWith("category:") ? filter.slice(9) : null}
            onSelect={(category) => toggleFilter(`category:${category}`)}
            items={byCategory.map(([category, value]) => ({ key: category, label: category, value, displayValue: String(value), color: "var(--color-status-info)" }))}
          />
        </Card>
      ) : null}

      <FilterChip label={filterLabel} onClear={() => setFilter(null)} />

      {unavailable && !loading ? (
        <StatePanel tone="error" title="Não foi possível carregar os pontos de interesse" detail={error ?? "Tente de novo em instantes."} actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />} />
      ) : (
        <Card title="Pontos de interesse cadastrados" action={<span style={mutedStyle}>{dense.total} registro(s){windowNote ? ` · ${windowNote} de ${total}` : ""}</span>}>
          <div className="pat-os-tabs" role="tablist" aria-label="Filtrar pontos por situação">
            {ACTIVE_TABS.map((tab) => (
              <button
                key={tab.value}
                type="button"
                role="tab"
                aria-selected={dense.status === tab.value}
                className={dense.status === tab.value ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"}
                onClick={() => {
                  setExpandedId(null);
                  dense.setStatus(tab.value);
                }}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {loading && rows.length === 0 ? <Skeleton lines={5} /> : null}

          {!loading && dense.total === 0 ? (
            <StatePanel
              embedded
              tone="empty"
              title={filtered ? "Nenhum ponto de interesse neste filtro" : "Nenhum ponto de interesse cadastrado"}
              detail={filtered ? "Ajuste a busca ou o filtro para encontrar pontos." : "Cadastre o primeiro ponto de interesse para apoiar a operação de campo."}
            />
          ) : null}

          {dense.total > 0 ? (
            <>
              <DenseTable
                rows={dense.visibleItems}
                keyForRow={(poi) => poi.id}
                columns={columns}
                sort={dense.sort}
                onSort={dense.toggleSort}
                onRowClick={(poi) => setExpandedId((current) => (current === poi.id ? null : poi.id))}
                expandedKey={expandedId}
                renderDetail={(poi) => <PoiDetail poi={poi} onEdit={canUpdate ? () => openEdit(poi) : undefined} />}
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
        <PoiFormModal
          key={editing?.id ?? "new"}
          poi={editing}
          context={context}
          onClose={closeModal}
          onSaved={() => {
            closeModal();
            void refresh();
          }}
        />
      ) : null}
    </section>
  );
}

function SituationPill({ active }: { readonly active: boolean }) {
  return active ? (
    <StatusPill sm label={getPoiStatusLabel(true)} bg="var(--ps-ok-fundo)" fg="var(--ps-ok)" dot="var(--ps-ok)" />
  ) : (
    <StatusPill sm label={getPoiStatusLabel(false)} bg="var(--ps-superficie-2)" fg="var(--ps-texto-mudo)" dot="var(--ps-texto-mudo)" />
  );
}

function PoiDetail({ poi, onEdit }: { readonly poi: PoiItem; readonly onEdit?: () => void }) {
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <DetailProp label="Nome">
            <strong>{poi.name}</strong>
          </DetailProp>
          <DetailProp label="Categoria">{poi.category ?? "Sem categoria"}</DetailProp>
          <DetailProp label="Coordenada">
            <span style={coordStyle}>{formatCoordinate(poi.latitude, poi.longitude)}</span>
          </DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Endereço">{poi.address ?? "Sem endereço"}</DetailProp>
          <DetailProp label="Situação">
            <SituationPill active={poi.isActive} />
          </DetailProp>
          <DetailProp label="Cadastrado em">{formatPoiDate(poi.createdAt)}</DetailProp>
        </div>
      </div>
      {onEdit ? (
        <div className="pat-ab-detail-actions">
          <Button type="button" size="sm" variant="secondary" aria-label={`Editar ponto de interesse ${poi.name}`} onClick={onEdit}>
            <Pencil size={14} aria-hidden /> Editar
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export default PontosInteressePage;
