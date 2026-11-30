import { Pencil, Plus, RefreshCw } from "lucide-react";
import type { CSSProperties } from "react";
import { useMemo, useState } from "react";

import type { DenseColumn } from "../../../../components/dense-list";
import { DenseListPagination, DenseTable, DENSE_LIST_FETCH_LIMIT, useDenseList } from "../../../../components/dense-list";
import { Alert, Button, Card, Chip, EmptyState, SearchBar, Skeleton } from "../../../../components/ui";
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
// Carrega a janela de trabalho (limit) uma vez; busca/ordenação/paginação são client-side.
const STABLE_FILTERS: VehicleTypesFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };

// Situação de cadastro (isActive) — MASCULINO (tipo de veículo), como fornecedor.
const ACTIVE_TABS: readonly { value: VehicleTypeActiveFilter; label: string }[] = [
  { value: "all", label: "Todos" },
  { value: "active", label: "Ativos" },
  { value: "inactive", label: "Inativos" },
];

const filterRowStyle: CSSProperties = { display: "flex", alignItems: "center", gap: "var(--space-8)", flexWrap: "wrap" };
const filterLabelStyle: CSSProperties = { fontSize: "var(--text-xs)", color: "var(--text-secondary)", fontWeight: 700, textTransform: "uppercase", letterSpacing: ".04em" };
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
    {
      key: "actions",
      header: "Ações",
      render: (vehicleType) =>
        canManage ? (
          <div className="work-orders-row-actions" onClick={(event) => event.stopPropagation()}>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              aria-label={`Editar tipo de veículo ${vehicleType.name}`}
              onClick={() => openEdit(vehicleType)}
            >
              <Pencil size={14} aria-hidden /> Editar
            </Button>
          </div>
        ) : (
          <span style={countStyle}>—</span>
        ),
    },
  ];

  const dense = useDenseList<VehicleTypeItem>({ items, columns, filter: filterVehicleTypes, defaultSort: { key: "name", dir: "asc" } });

  return (
    <section className="page-stack work-orders-page">
      <header className="page-heading page-heading--row">
        <div>
          <span>Cadastros</span>
          <h1>Tipos de Veículo</h1>
          <p>Tipos de veículo da organização — nome, categoria fixa e situação.</p>
        </div>
        <div className="work-orders-actions">
          <SearchBar value={dense.search} onChange={dense.setSearch} placeholder="Buscar por nome, categoria ou descrição…" />
          {canManage ? (
            <Button type="button" onClick={openCreate}>
              <Plus size={16} aria-hidden /> Novo tipo
            </Button>
          ) : null}
        </div>
      </header>

      {error ? (
        <Alert title="Não foi possível carregar os tipos de veículo" tone="warning">
          {error}
        </Alert>
      ) : null}

      <div style={filterRowStyle}>
        <span style={filterLabelStyle}>Situação</span>
        {ACTIVE_TABS.map((tab) => (
          <Button
            key={tab.value}
            type="button"
            size="sm"
            variant={dense.status === tab.value ? "primary" : "ghost"}
            aria-pressed={dense.status === tab.value}
            onClick={() => dense.setStatus(tab.value)}
          >
            {tab.label}
          </Button>
        ))}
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
            <DenseTable rows={dense.visibleItems} keyForRow={(vehicleType) => vehicleType.id} columns={columns} sort={dense.sort} onSort={dense.toggleSort} />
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