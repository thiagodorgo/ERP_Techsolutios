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
import { SupplierFormModal } from "../components/SupplierFormModal";
import { filterSuppliers, formatSupplierContact, getSupplierStatusLabel, getSupplierStatusTone, supplierMissingListFields } from "../suppliers.adapter";
import { getSupplier } from "../suppliers.service";
import type { SupplierActiveFilter, SupplierItem, SuppliersFilters } from "../suppliers.types";
import { useSuppliers } from "../useSuppliers";

// Lista de "Fornecedores" (Ω2-b) — ligada ao endpoint real /api/v1/suppliers.
// Carrega a janela de trabalho (limit) uma vez; busca/ordenação/paginação são client-side.
const STABLE_FILTERS: SuppliersFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };

// Situação de cadastro (isActive) — MASCULINO (fornecedor), como cliente/serviço.
const ACTIVE_TABS: readonly { value: SupplierActiveFilter; label: string }[] = [
  { value: "all", label: "Todos" },
  { value: "active", label: "Ativos" },
  { value: "inactive", label: "Inativos" },
];

const filterRowStyle: CSSProperties = { display: "flex", alignItems: "center", gap: "var(--space-8)", flexWrap: "wrap" };
const filterLabelStyle: CSSProperties = { fontSize: "var(--text-xs)", color: "var(--text-secondary)", fontWeight: 700, textTransform: "uppercase", letterSpacing: ".04em" };
const countStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };
const mutedStyle: CSSProperties = { color: "var(--text-secondary)" };

export function FornecedoresPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const { items, pagination, loading, error, refresh } = useSuppliers(STABLE_FILTERS);
  // WS-UI-REFRESH — o sistema recarrega sozinho em segundo plano (sem botão "Atualizar").
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });

  const [editing, setEditing] = useState<SupplierItem | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  // Detalhe único antes de editar: a LISTA não expõe accessScopes; o modal precisa dos vínculos para
  // pré-marcar os pátios/filiais e para não reenviar array vazio no PATCH.
  const [openingId, setOpeningId] = useState<string | null>(null);
  // #1182 (GRAVE): sem o detalhe carregado a tela NÃO edita — mostra o erro e "Tentar de novo".
  // Abrir com a linha da lista apagaria os vínculos que já existiam ao salvar.
  const [editError, setEditError] = useState<{ readonly supplier: SupplierItem; readonly message: string } | null>(null);

  const canCreate = can("suppliers:create");
  const canUpdate = can("suppliers:update");
  const canManageWorkshop = can("suppliers:workshop");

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
    setEditError(null);
    setEditing(null);
    setModalOpen(true);
  }

  async function openEdit(supplier: SupplierItem) {
    if (openingId) return;
    setOpeningId(supplier.id);
    setEditError(null);
    try {
      // Só abre a edição com o DETALHE completo (a lista não expõe accessScopes): sem ele, o modal
      // começaria com [] e um PATCH reenviaria a lista, apagando vínculos existentes.
      const detail = await getSupplier(context, supplier.id);
      if (!detail) throw new Error("Detalhe vazio");
      setEditing(detail);
      setModalOpen(true);
    } catch {
      setEditError({
        supplier,
        message: "Não foi possível carregar os vínculos deste fornecedor. A edição só abre com os vínculos completos.",
      });
    } finally {
      setOpeningId(null);
    }
  }

  function closeModal() {
    setModalOpen(false);
    setEditing(null);
  }

  const columns: DenseColumn<SupplierItem>[] = [
    {
      key: "name",
      header: "Nome",
      sortable: true,
      sortValue: (supplier) => supplier.name,
      render: (supplier) => {
        const missing = supplierMissingListFields(supplier);
        return (
          <span style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)", alignItems: "flex-start" }}>
            <strong>{supplier.name}</strong>
            {missing.length > 0 ? (
              <span title={`Falta: ${missing.join(", ")}`}>
                <Chip tone="warning">Falta completar</Chip>
              </span>
            ) : null}
          </span>
        );
      },
    },
    {
      key: "document",
      header: "CNPJ/CPF",
      tabular: true,
      render: (supplier) => supplier.document ?? <span style={mutedStyle}>—</span>,
    },
    { key: "contact", header: "Contato", render: (supplier) => formatSupplierContact(supplier) },
    {
      key: "category",
      header: "Categoria",
      sortable: true,
      sortValue: (supplier) => supplier.category ?? "",
      render: (supplier) =>
        supplier.isWorkshop ? (
          <span
            style={{ display: "inline-flex", alignItems: "center", gap: "var(--space-6)" }}
            title={supplier.workshopSpecialties.length > 0 ? `Especialidades: ${supplier.workshopSpecialties.join(", ")}` : undefined}
          >
            <Chip tone="info">Oficina</Chip>
            {supplier.category ?? null}
          </span>
        ) : (
          supplier.category ?? <span style={mutedStyle}>—</span>
        ),
    },
    {
      key: "status",
      header: "Situação",
      sortable: true,
      sortValue: (supplier) => getSupplierStatusLabel(supplier.isActive),
      render: (supplier) => <Chip tone={getSupplierStatusTone(supplier.isActive)}>{getSupplierStatusLabel(supplier.isActive)}</Chip>,
    },
    {
      key: "actions",
      header: "Ações",
      render: (supplier) =>
        canUpdate ? (
          <div className="work-orders-row-actions" onClick={(event) => event.stopPropagation()}>
            <Button type="button" size="sm" variant="secondary" disabled={openingId === supplier.id} aria-label={`Editar fornecedor ${supplier.name}`} onClick={() => void openEdit(supplier)}>
              <Pencil size={14} aria-hidden /> {openingId === supplier.id ? "Carregando…" : "Editar"}
            </Button>
          </div>
        ) : (
          <span style={countStyle}>—</span>
        ),
    },
  ];

  const dense = useDenseList<SupplierItem>({ items, columns, filter: filterSuppliers, defaultSort: { key: "name", dir: "asc" } });

  return (
    <section className="page-stack work-orders-page">
      <header className="page-heading page-heading--row">
        <div>
          <span>Cadastros</span>
          <h1>Fornecedores</h1>
          <p>Fornecedores da organização — documento, contato, categoria e situação.</p>
        </div>
        <div className="work-orders-actions">
          <SearchBar value={dense.search} onChange={dense.setSearch} placeholder="Buscar por nome, documento, contato ou categoria…" />
          {canCreate ? (
            <Button type="button" onClick={openCreate}>
              <Plus size={16} aria-hidden /> Novo fornecedor
            </Button>
          ) : null}
        </div>
      </header>

      {error ? (
        <Alert title="Não foi possível carregar os fornecedores" tone="warning">
          {error}
        </Alert>
      ) : null}

      {editError ? (
        <Alert title="Não foi possível abrir a edição" tone="warning">
          <div style={{ display: "flex", alignItems: "center", gap: "var(--space-8)", flexWrap: "wrap" }}>
            <span>{editError.message}</span>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => {
                const supplier = editError.supplier;
                setEditError(null);
                void openEdit(supplier);
              }}
            >
              <RefreshCw size={14} aria-hidden /> Tentar de novo
            </Button>
          </div>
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
        title="Fornecedores cadastrados"
        action={
          <span style={countStyle}>
            {dense.total} registro(s)
            {pagination.total > items.length ? ` · janela: primeiros ${items.length} de ${pagination.total}` : ""}
          </span>
        }
      >
        {loading && items.length === 0 ? <Skeleton lines={5} /> : null}

        {!loading && !error && dense.total === 0 ? (
          <EmptyState
            title="Nenhum fornecedor cadastrado"
            detail={dense.hasActiveFilters ? "Ajuste a busca ou a situação para encontrar fornecedores." : "Cadastre o primeiro fornecedor para abastecer compras e estoque."}
          />
        ) : null}

        {!error && dense.total > 0 ? (
          <>
            <DenseTable rows={dense.visibleItems} keyForRow={(supplier) => supplier.id} columns={columns} sort={dense.sort} onSort={dense.toggleSort} />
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
        <SupplierFormModal
          key={editing?.id ?? "new"}
          supplier={editing}
          context={context}
          canManageWorkshop={canManageWorkshop}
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

export default FornecedoresPage;
