import { CheckCircle2, CircleOff, Pencil, Plus, Truck } from "lucide-react";
import type { CSSProperties } from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { ProportionBars } from "../../../../components/charts/ProportionBars";

import { usePaletteSource } from "../../../../components/command-palette/sources";
import type { DenseColumn } from "../../../../components/dense-list";
import { DenseListPagination, DenseTable, DENSE_LIST_FETCH_LIMIT, useDenseList } from "../../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Alert, Card, Chip, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useKeptList } from "../../../../hooks/useKeptList";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { VehicleTypeFormModal } from "../components/VehicleTypeFormModal";
import {
  filterVehicleTypes,
  getVehicleCategoryLabel,
  getVehicleTypeStatusLabel,
  getVehicleTypeStatusTone,
  truncateText,
} from "../vehicle-types.adapter";
import { getVehicleType } from "../vehicle-types.service";
import type { VehicleTypeActiveFilter, VehicleTypeItem, VehicleTypesFilters } from "../vehicle-types.types";
import { useVehicleTypes } from "../useVehicleTypes";

// Lista de "Tipos de Veículo" (B-LEG-M12-06) — ligada ao endpoint real /api/v1/vehicle-types.
// Padrão D-PADRAO-BLOCOS-CLICAVEIS (tela-modelo WorkOrdersPage/Financeiro): PageHeader, blocos de
// situação clicáveis que filtram e a linha da lista abre o detalhe embaixo, sem botão de ação na linha.
const STABLE_FILTERS: VehicleTypesFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };

// Situação de cadastro (isActive) — MASCULINO (tipo de veículo), como fornecedor.
const ACTIVE_TABS: readonly { value: VehicleTypeActiveFilter; label: string }[] = [
  { value: "all", label: "Todos" },
  { value: "active", label: "Ativos" },
  { value: "inactive", label: "Inativos" },
];

const countStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };
const mutedStyle: CSSProperties = { color: "var(--text-secondary)" };
const descriptionCellStyle: CSSProperties = { maxWidth: 320, display: "inline-block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", verticalAlign: "bottom" };

// Trocar de organização (ou de filial) remonta a página: filtro, detalhe e janela da anterior não aparecem na nova.
export function VehicleTypesPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  return <VehicleTypesContent key={`${session?.user.id ?? ""}:${activeContext?.tenantId ?? ""}:${activeContext?.branchId ?? ""}`} />;
}

function VehicleTypesContent() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const { items: fetched, pagination, source, refused, loading, refresh } = useVehicleTypes(STABLE_FILTERS);
  // WS-UI-REFRESH — o sistema recarrega sozinho em segundo plano (sem botão "Atualizar").
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });
  // Se uma atualização falha, a tela mantém a última leitura boa (a falha devolve lista vazia).
  const scope = `${activeContext?.tenantId ?? ""}:${activeContext?.branchId ?? ""}`;
  const { rows: items, total, kept, unavailable } = useKeptList({ items: fetched, total: pagination.total, failed: source === "fallback", scope });

  const [editing, setEditing] = useState<VehicleTypeItem | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const openRequest = useRef<AbortController | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<string | null>(null);

  // Na recusa, o detalhe da lista fecha. A janela continua montada para mostrar só o rascunho.
  useEffect(() => {
    if (refused) setExpandedId(null);
  }, [refused]);

  const canRead = can("vehicle_types:read") && !refused;

  // B-LEG-M12-06 — permissão própria: vehicle_types:manage cobre criar e editar.
  const canManage = can("vehicle_types:manage");

  useLayoutEffect(() => {
    if (!canRead || !canManage) openRequest.current?.abort();
    return () => openRequest.current?.abort();
  }, [canRead, canManage]);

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

  // Contagens dos blocos de situação, derivadas da janela REAL carregada (D-007 — nada fabricado).
  const statusCounts = useMemo(() => {
    let active = 0;
    let inactive = 0;
    for (const vehicleType of items) {
      if (vehicleType.isActive) active += 1;
      else inactive += 1;
    }
    return { all: items.length, active, inactive };
  }, [items]);
  // Sem dado (erro ou primeira carga) o cartão mostra "—", nunca um zero fingido.
  const noData = unavailable || (loading && items.length === 0);
  const windowNote = total > items.length ? `nos primeiros ${items.length} de ${total}` : null;
  const byCategory = useMemo(() => {
    const counts = new Map<string, number>();
    for (const vehicleType of items) counts.set(vehicleType.category, (counts.get(vehicleType.category) ?? 0) + 1);
    return [...counts].map(([category, value]) => ({ category, label: getVehicleCategoryLabel(category as VehicleTypeItem["category"]), value })).sort((a, b) => b.value - a.value);
  }, [items]);
  const listed = useMemo(() => (categoryFilter ? items.filter((item) => item.category === categoryFilter) : items), [items, categoryFilter]);

  function openCreate() {
    openRequest.current?.abort();
    setOpenError(null);
    setEditing(null);
    setModalOpen(true);
  }

  async function openEdit(vehicleType: VehicleTypeItem) {
    openRequest.current?.abort();
    const request = new AbortController();
    openRequest.current = request;
    setOpenError(null);
    try {
      const fresh = await getVehicleType(context, vehicleType.id, request.signal);
      if (request.signal.aborted) return;
      if (!fresh) throw new Error("Tipo de veículo indisponível");
      setEditing(fresh);
      setModalOpen(true);
    } catch {
      if (!request.signal.aborted) setOpenError("Não foi possível abrir a edição. Confira seu acesso e tente novamente.");
    }
  }

  function closeModal() {
    setModalOpen(false);
    setEditing(null);
  }

  const columns: DenseColumn<VehicleTypeItem>[] = [
    {
      key: "name",
      header: "Tipo de veículo",
      sortable: true,
      sortValue: (vehicleType) => vehicleType.name,
      render: (vehicleType) => <strong>{vehicleType.name}</strong>,
    },
    {
      key: "category",
      header: "Categoria",
      sortable: true,
      sortValue: (vehicleType) => vehicleType.categoryLabel,
      render: (vehicleType) => <Chip tone="info">{getVehicleCategoryLabel(vehicleType.category)}</Chip>,
    },
    {
      key: "description",
      header: "Descrição",
      sortable: true,
      sortValue: (vehicleType) => vehicleType.description ?? "",
      render: (vehicleType) =>
        vehicleType.description ? (
          <span style={descriptionCellStyle} title={vehicleType.description}>
            {truncateText(vehicleType.description)}
          </span>
        ) : (
          <span style={mutedStyle}>—</span>
        ),
    },
    {
      key: "status",
      header: "Situação",
      sortable: true,
      sortValue: (vehicleType) => getVehicleTypeStatusLabel(vehicleType.isActive),
      render: (vehicleType) => <Chip tone={getVehicleTypeStatusTone(vehicleType.isActive)}>{getVehicleTypeStatusLabel(vehicleType.isActive)}</Chip>,
    },
  ];

  const dense = useDenseList<VehicleTypeItem>({ items: listed, columns, filter: filterVehicleTypes, defaultSort: { key: "name", dir: "asc" } });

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

  function toggleRow(vehicleType: VehicleTypeItem) {
    setExpandedId((current) => (current === vehicleType.id ? null : vehicleType.id));
  }

  function toggleStatus(status: "active" | "inactive") {
    setExpandedId(null);
    dense.setStatus(dense.status === status ? "all" : status);
  }

  function toggleCategory(category: string) {
    setCategoryFilter((current) => (current === category ? null : category));
    setExpandedId(null);
    dense.setPage(1);
  }

  function renderDetail(vehicleType: VehicleTypeItem) {
    return (
      <div className="pat-ab-detail-content">
        <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
          <div className="pat-ab-detail-col">
            <DetailProp label="Nome"><strong>{vehicleType.name}</strong></DetailProp>
            <DetailProp label="Categoria"><Chip tone="info">{getVehicleCategoryLabel(vehicleType.category)}</Chip></DetailProp>
            <DetailProp label="Situação"><Chip tone={getVehicleTypeStatusTone(vehicleType.isActive)}>{getVehicleTypeStatusLabel(vehicleType.isActive)}</Chip></DetailProp>
          </div>
          <div className="pat-ab-detail-col">
            <DetailProp label="Descrição">{vehicleType.description ?? "—"}</DetailProp>
          </div>
        </div>
        {canManage ? (
          <div className="pat-ab-detail-actions">
            <button type="button" className="pat-btn" onClick={() => openEdit(vehicleType)}>
              <Pencil size={15} aria-hidden="true" /> Editar tipo
            </button>
          </div>
        ) : null}
      </div>
    );
  }

  const header = (
    <PageHeader
      kicker="Cadastros"
      title="Tipos de Veículo"
      subtitle="Tipos de veículo da organização — nome, categoria fixa e situação."
      actions={
        canRead ? (
        <>
          {canManage ? (
            <button type="button" className="pat-btn pat-btn--primary" onClick={openCreate}>
              <Plus size={15} aria-hidden="true" /> Novo tipo
            </button>
          ) : null}
        </>
        ) : undefined
      }
    />
  );

  const cards = [
    { label: "Total de tipos", value: statusCounts.all, icon: Truck, bg: "var(--surface-panel-muted)", fg: "var(--color-status-info)", pressed: dense.status === "all" && !categoryFilter, onClick: () => { dense.setStatus("all"); setCategoryFilter(null); setExpandedId(null); } },
    { label: "Tipos ativos", value: statusCounts.active, icon: CheckCircle2, bg: "var(--ps-ok-fundo)", fg: "var(--ps-ok)", pressed: dense.status === "active", onClick: () => toggleStatus("active") },
    { label: "Tipos inativos", value: statusCounts.inactive, icon: CircleOff, bg: "var(--ps-aviso-fundo)", fg: "var(--ps-aviso)", pressed: dense.status === "inactive", onClick: () => toggleStatus("inactive") },
  ];

  return (
    <section className="page-stack work-orders-page">
      {header}
      {!canRead ? (
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem acesso aos tipos de veículo. Peça ao administrador da organização." />
      ) : null}

      {canRead ? <>
      {openError ? <div role="alert"><Alert title="Edição indisponível" tone="warning">{openError}</Alert></div> : null}
      {kept ? <StaleDataBanner lastUpdatedAt={kept.at} onRetry={() => void refresh()} /> : null}

      <div className="pat-kpi-row pat-kpi-row--auto" aria-busy={loading || undefined}>
        {cards.map((card) => (
          <KpiStatCard
            key={card.label}
            icon={card.icon}
            iconBg={card.bg}
            iconColor={card.fg}
            value={noData ? "—" : card.value}
            label={card.label}
            hint={noData ? "sem dado agora" : windowNote ? `nos primeiros ${items.length}` : undefined}
            pressed={card.pressed}
            onClick={card.onClick}
          />
        ))}
      </div>

      {byCategory.length > 0 ? (
        <Card title="Tipos por categoria" action={windowNote ? <span style={countStyle}>{windowNote}</span> : undefined}>
          <ProportionBars
            ariaLabel="Tipos por categoria"
            pressedKey={categoryFilter}
            onSelect={toggleCategory}
            items={byCategory.map((entry) => ({ key: entry.category, label: entry.label, value: entry.value, displayValue: String(entry.value), color: "var(--color-status-info)" }))}
          />
        </Card>
      ) : null}

      <FilterChip label={dense.status === "all" ? null : dense.status === "active" ? "Tipos ativos" : "Tipos inativos"} onClear={() => dense.setStatus("all")} />
      <FilterChip label={dense.search.trim() ? `Busca: ${dense.search.trim()}` : null} onClear={() => { dense.setSearch(""); setExpandedId(null); }} />
      <FilterChip label={categoryFilter ? `categoria ${getVehicleCategoryLabel(categoryFilter as VehicleTypeItem["category"])}` : null} onClear={() => toggleCategory(categoryFilter!)} />

      <div className="pat-os-tabs" role="group" aria-label="Situação" style={{ flexWrap: "wrap" }}>
        {ACTIVE_TABS.map((tab) => {
          const count = tab.value === "all" ? statusCounts.all : tab.value === "active" ? statusCounts.active : statusCounts.inactive;
          return (
            <button
              key={tab.value}
              type="button"
              className={dense.status === tab.value ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"}
              aria-pressed={dense.status === tab.value}
              onClick={() => dense.setStatus(tab.value)}
            >
              {tab.label}
              <b style={{ marginLeft: 6 }}>{noData ? "—" : count}</b>
            </button>
          );
        })}
      </div>

      <Card
        title="Tipos de veículo cadastrados"
        action={
          <span style={countStyle}>
            {noData ? "—" : `${dense.total} registro(s)`}
            {windowNote ? ` · ${windowNote}` : ""}
          </span>
        }
      >
        {loading && items.length === 0 ? <Skeleton lines={5} /> : null}

        {!loading && unavailable ? (
          <StatePanel
            embedded
            tone="error"
            title="Não foi possível carregar os tipos de veículo"
            detail="Verifique a conexão e tente de novo."
            actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />}
          />
        ) : null}

        {!loading && !unavailable && dense.total === 0 ? (
          <StatePanel
            embedded
            tone="empty"
            title="Nenhum tipo de veículo cadastrado"
            detail={dense.hasActiveFilters ? "Ajuste a busca ou a situação para encontrar tipos de veículo." : "Cadastre o primeiro tipo de veículo da organização."}
          />
        ) : null}

        {!unavailable && dense.total > 0 ? (
          <>
            <div className="ui-table-wrap">
              <DenseTable
                rows={dense.visibleItems}
                keyForRow={(vehicleType) => vehicleType.id}
                columns={columns}
                sort={dense.sort}
                onSort={dense.toggleSort}
                onRowClick={toggleRow}
                expandedKey={expandedId}
                renderDetail={renderDetail}
                cellTitle={(vehicleType, columnKey) =>
                  columnKey === "name" ? vehicleType.name : columnKey === "description" ? vehicleType.description ?? undefined : undefined
                }
              />
            </div>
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
      </> : null}

      {modalOpen ? (
        <VehicleTypeFormModal
          key={editing?.id ?? "new"}
          vehicleType={editing}
          accessRefused={!canRead || !canManage}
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

export default VehicleTypesPage;