import { Plus } from "lucide-react";
import { useMemo, useState } from "react";

import type { DenseColumn } from "../../../../components/dense-list";
import { DENSE_LIST_FETCH_LIMIT, DenseListPagination, DenseTable, useDenseList } from "../../../../components/dense-list";
import { PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Button, Card, Chip, SearchBar, Skeleton } from "../../../../components/ui";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { useSuppliers } from "../../../registry/suppliers/useSuppliers";
import type { SuppliersFilters } from "../../../registry/suppliers/suppliers.types";
import { formatReboqueDate, getReboqueStatusLabel, getReboqueStatusTone } from "../reboques.adapter";
import { getProviderVehicleKindLabel } from "../reboques.types";
import type { ReboqueItem, ReboquesFilters } from "../reboques.types";
import { ReboqueFormModal } from "../components/ReboqueFormModal";
import { useReboques } from "../useReboques";

// Filtros estáveis: a busca e a paginação client-side vivem na dense-list; o backend recebe só a
// janela (`limit`). Espelha o padrão dos Cadastros irmãos (Fornecedores / Credenciais).
const STABLE_FILTERS: ReboquesFilters = { search: "", limit: DENSE_LIST_FETCH_LIMIT };
const STABLE_SUPPLIER_FILTERS: SuppliersFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };

export function ReboquesPage() {
  const { can } = usePermissions();
  const canRead = can("provider_vehicles:read");
  const canCreate = can("provider_vehicles:create");
  const canUpdate = can("provider_vehicles:update");
  const { session } = useAuth();
  const { activeContext } = useTenantContext();

  const { items, pagination, loading, error, lastUpdatedAt, refresh } = useReboques(STABLE_FILTERS);
  const suppliers = useSuppliers(STABLE_SUPPLIER_FILTERS);

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ReboqueItem | null>(null);

  const supplierById = useMemo(() => new Map(suppliers.items.map((supplier) => [supplier.id, supplier.name])), [suppliers.items]);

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

  const columns: DenseColumn<ReboqueItem>[] = [
    { key: "plate", header: "Placa", width: "22%", sortable: true, sortValue: (item) => item.plate, render: (item) => <strong title={item.plate}>{item.plate}</strong> },
    { key: "kind", header: "Tipo", width: "26%", sortable: true, sortValue: (item) => getProviderVehicleKindLabel(item.kind), render: (item) => <span title={getProviderVehicleKindLabel(item.kind)}>{getProviderVehicleKindLabel(item.kind)}</span> },
    { key: "isActive", header: "Situação", width: "16%", sortable: true, sortValue: (item) => (item.isActive ? 1 : 0), render: (item) => <Chip tone={getReboqueStatusTone(item.isActive)}>{getReboqueStatusLabel(item.isActive)}</Chip> },
    { key: "supplier", header: "Fornecedor", width: "28%", sortable: true, sortValue: (item) => supplierById.get(item.supplierId ?? "") ?? "", render: (item) => <span title={supplierById.get(item.supplierId ?? "")}>{supplierById.get(item.supplierId ?? "") ?? "—"}</span> },
  ];

  const dense = useDenseList({
    items,
    columns,
    filter: (source, values) => {
      const query = values.search.toLocaleLowerCase("pt-BR").trim();
      return source.filter((item) =>
        [item.plate, getProviderVehicleKindLabel(item.kind), supplierById.get(item.supplierId ?? "") ?? ""]
          .filter(Boolean)
          .join(" ")
          .toLocaleLowerCase("pt-BR")
          .includes(query),
      );
    },
    defaultSort: { key: "plate", dir: "asc" },
  });

  const stale = Boolean(error && items.length > 0);

  function openCreate() {
    setEditing(null);
    setModalOpen(true);
  }

  function openEdit(item: ReboqueItem) {
    setEditing(item);
    setModalOpen(true);
  }

  if (!canRead) {
    return (
      <section className="page-stack work-orders-page">
        <PageHeader kicker="Cadastros" title="Reboques" subtitle="Frota de guinchos e reboques dos fornecedores." />
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode consultar reboques. Peça ao administrador da organização." />
      </section>
    );
  }

  return (
    <section className="page-stack work-orders-page">
      <PageHeader
        kicker="Cadastros"
        title="Reboques"
        subtitle="Frota de guinchos e reboques dos fornecedores."
        actions={
          <>
            <SearchBar value={dense.search} onChange={dense.setSearch} placeholder="Buscar placa, tipo ou fornecedor…" />
            {canCreate ? (
              <button type="button" className="pat-btn pat-btn--primary" onClick={openCreate}>
                <Plus size={15} aria-hidden /> Novo reboque
              </button>
            ) : null}
          </>
        }
      />
      {stale ? (
        <div aria-label="Dados desatualizados">
          <StaleDataBanner lastUpdatedAt={lastUpdatedAt} onRetry={() => void refresh()} />
        </div>
      ) : null}
      <Card title="Reboques cadastrados" action={<span>{dense.total} registro(s)</span>}>
        {loading && items.length === 0 ? (
          <>
            <span className="sr-only">Carregando</span>
            <Skeleton lines={7} />
          </>
        ) : null}
        {!loading && error && !stale ? (
          <StatePanel embedded tone="error" title="Não foi possível carregar os reboques" detail={error} actions={<StatePanelAction label="Tentar novamente" onClick={() => void refresh()} />} />
        ) : null}
        {!loading && !error && dense.total === 0 ? (
          <StatePanel embedded tone="empty" title={dense.search ? "Nenhum reboque nesta busca" : "Nenhum reboque cadastrado"} detail={dense.search ? "Ajuste a busca ou limpe o campo." : "Cadastre o primeiro reboque da frota."} />
        ) : null}
        {dense.total > 0 ? (
          <>
            <DenseTable
              rows={dense.visibleItems}
              keyForRow={(item) => item.id}
              columns={columns}
              sort={dense.sort}
              onSort={dense.toggleSort}
              onRowClick={(item) => setExpandedId((current) => (current === item.id ? null : item.id))}
              expandedKey={expandedId}
              renderDetail={(item) => <ReboqueDetail item={item} supplierName={supplierById.get(item.supplierId ?? "") ?? "—"} canUpdate={canUpdate} onEdit={() => openEdit(item)} />}
            />
            <DenseListPagination page={dense.page} pageSize={dense.pageSize} pageSizeOptions={dense.pageSizeOptions} total={dense.total} totalPages={dense.totalPages} pageStart={dense.pageStart} pageEnd={dense.pageEnd} onPageChange={dense.setPage} onPageSizeChange={dense.setPageSize} />
          </>
        ) : null}
      </Card>
      {modalOpen ? (
        <ReboqueFormModal
          reboque={editing}
          context={context}
          onClose={() => setModalOpen(false)}
          onSaved={() => {
            setModalOpen(false);
            setEditing(null);
            void refresh();
          }}
        />
      ) : null}
    </section>
  );
}

function ReboqueDetail({ item, supplierName, canUpdate, onEdit }: { readonly item: ReboqueItem; readonly supplierName: string; readonly canUpdate: boolean; readonly onEdit: () => void }) {
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <DetailField label="Placa">{item.plate}</DetailField>
          <DetailField label="Tipo">{getProviderVehicleKindLabel(item.kind)}</DetailField>
          <DetailField label="Situação">{getReboqueStatusLabel(item.isActive)}</DetailField>
        </div>
        <div className="pat-ab-detail-col">
          <DetailField label="Fornecedor">{supplierName}</DetailField>
          <DetailField label="Criado em">{formatReboqueDate(item.createdAt)}</DetailField>
        </div>
      </div>
      <div className="pat-ab-detail-actions">
        {canUpdate ? (
          <Button size="sm" variant="secondary" onClick={onEdit}>
            <Plus size={14} aria-hidden /> Editar
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function DetailField({ label, children }: { readonly label: string; readonly children: React.ReactNode }) {
  return (
    <div className="pat-ab-detail-field">
      <span className="pat-ab-detail-label">{label}</span>
      <span className="pat-ab-detail-val">{children}</span>
    </div>
  );
}

export default ReboquesPage;