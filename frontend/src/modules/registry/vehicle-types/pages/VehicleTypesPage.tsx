import { Pencil, Plus, RefreshCw, Search } from "lucide-react";
import type { CSSProperties } from "react";
import { useMemo, useState } from "react";

import type { DenseColumn } from "../../../../components/dense-list";
import { DenseListPagination, DenseTable, DENSE_LIST_FETCH_LIMIT, useDenseList } from "../../../../components/dense-list";
import { PageHeader } from "../../../../components/patterns";
import { Alert, Button, Card, Chip, EmptyState, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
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

export function VehicleTypesPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const { items, pagination, loading, error, refresh } = useVehicleTypes(STABLE_FILTERS);
  // WS-UI-REFRESH — o sistema recarrega sozinho em segundo plano (sem botão "Atualizar").
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });

  const [editing, setEditing] = useState<VehicleTypeItem | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  // B-LEG-M12-06 — permissão própria: vehicle_types:manage cobre criar e editar.
  const canManage = can("vehicle_types:manage");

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

  function openCreate() {
    setEditing(null);
    setModalOpen(true);
  }

  function openEdit(vehicleType: VehicleTypeItem) {
    setEditing(vehicleType);
    setModalOpen(true);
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

  const dense = useDenseList<VehicleTypeItem>({ items, columns, filter: filterVehicleTypes, defaultSort: { key: "name", dir: "asc" } });

  function toggleRow(vehicleType: VehicleTypeItem) {
    setExpandedId((current) => (current === vehicleType.id ? null : vehicleType.id));
  }

  function renderDetail(vehicleType: VehicleTypeItem) {
    return (
      <div className="pat-ab-detail-content">
        <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
          <div className="pat-ab-detail-col">
            <span className="pat-ab-detail-field">
              <span className="pat-ab-detail-label">Categoria</span>
              <span className="pat-ab-detail-val">
                <Chip tone="info">{getVehicleCategoryLabel(vehicleType.category)}</Chip>
              </span>
            </span>
            <span className="pat-ab-detail-field">
              <span className="pat-ab-detail-label">Situação</span>
              <span className="pat-ab-detail-val">
                <Chip tone={getVehicleTypeStatusTone(vehicleType.isActive)}>{getVehicleTypeStatusLabel(vehicleType.isActive)}</Chip>
              </span>
            </span>
          </div>
          <div className="pat-ab-detail-col">
            <span className="pat-ab-detail-field">
              <span className="pat-ab-detail-label">Descrição</span>
              <span className="pat-ab-detail-val">{vehicleType.description ?? "—"}</span>
            </span>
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

  return (
    <section className="page-stack work-orders-page">
      <PageHeader
        kicker="Cadastros"
        title="Tipos de Veículo"
        subtitle="Tipos de veículo da organização — nome, categoria fixa e situação."
        actions={
          <>
            <div className="pat-header-search">
              <Search size={15} aria-hidden="true" style={{ flexShrink: 0 }} />
              <input
                value={dense.search}
                onChange={(event) => dense.setSearch(event.target.value)}
                placeholder="Buscar por nome, categoria ou descrição…"
                aria-label="Buscar tipos de veículo"
              />
            </div>
            {canManage ? (
              <button type="button" className="pat-btn pat-btn--primary" onClick={openCreate}>
                <Plus size={15} aria-hidden="true" /> Novo tipo
              </button>
            ) : null}
          </>
        }
      />

      {error ? (
        <Alert title="Não foi possível carregar os tipos de veículo" tone="warning">
          {error}
        </Alert>
      ) : null}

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
              <b style={{ marginLeft: 6 }}>{count}</b>
            </button>
          );
        })}
        {error ? (
          <Button type="button" size="sm" variant="secondary" onClick={() => void refresh()}>
            <RefreshCw size={14} aria-hidden /> Tentar novamente
          </Button>
        ) : null}
      </div>

      <Card
        title="Tipos de veículo cadastrados"
        action={
          <span style={countStyle}>
            {dense.total} registro(s)
            {pagination.total > items.length ? ` · janela: primeiras ${items.length} de ${pagination.total}` : ""}
          </span>
        }
      >
        {loading && items.length === 0 ? <Skeleton lines={5} /> : null}

        {!loading && !error && dense.total === 0 ? (
          <EmptyState
            title="Nenhum tipo de veículo cadastrado"
            detail={dense.hasActiveFilters ? "Ajuste a busca ou a situação para encontrar tipos de veículo." : "Cadastre o primeiro tipo de veículo da organização."}
          />
        ) : null}

        {!error && dense.total > 0 ? (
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

      {modalOpen ? (
        <VehicleTypeFormModal
          key={editing?.id ?? "new"}
          vehicleType={editing}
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