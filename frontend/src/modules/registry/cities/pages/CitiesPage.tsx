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
import { CityFormModal } from "../components/CityFormModal";
import { filterCities, getCityKindLabel } from "../cities.adapter";
import type { CitiesFilters, CityItem } from "../cities.types";
import { useCities } from "../useCities";

// Lista de "Cidades" (B-LEG-M12-01) — ligada ao endpoint real /api/v1/geographic-codes.
// Mostra as cidades ATENDIDAS da organização; busca/ordenação/paginação são client-side.
const STABLE_FILTERS: CitiesFilters = { search: "", kind: "all", limit: DENSE_LIST_FETCH_LIMIT };

const filterRowStyle: CSSProperties = { display: "flex", alignItems: "center", gap: "var(--space-8)", flexWrap: "wrap" };
const countStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };
const mutedStyle: CSSProperties = { color: "var(--text-secondary)" };
const nameCellStyle: CSSProperties = { display: "inline-flex", alignItems: "center", gap: "var(--space-8)" };

// A dense-list exige o vocabulário {search, isActive}; a tela de cidades não tem situação
// (todas as linhas listadas são atendidas), então o filtro de tipo é fixo em "all".
function filterCitiesForList(items: readonly CityItem[], filters: { search: string; isActive: string }): CityItem[] {
  return filterCities(items, { search: filters.search, kind: "all" });
}

export function CitiesPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const { items, pagination, loading, error, refresh } = useCities(STABLE_FILTERS);
  // WS-UI-REFRESH — o sistema recarrega sozinho em segundo plano (sem botão "Atualizar").
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });

  const [editing, setEditing] = useState<CityItem | null>(null);
  const [modalOpen, setModalOpen] = useState(false);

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
      sortable: true,
      sortValue: (city) => city.name,
      render: (city) => (
        <span style={nameCellStyle}>
          <strong>{city.name}</strong>
          <Chip tone="default">{getCityKindLabel(city.kind)}</Chip>
        </span>
      ),
    },
    {
      key: "uf",
      header: "UF",
      sortable: true,
      tabular: true,
      sortValue: (city) => city.uf ?? "",
      render: (city) => (city.uf ? city.uf : <span style={mutedStyle}>—</span>),
    },
    {
      key: "code",
      header: "Código IBGE",
      sortable: true,
      tabular: true,
      sortValue: (city) => city.code,
      render: (city) => city.code,
    },
    {
      key: "version",
      header: "Versão",
      sortable: true,
      sortValue: (city) => city.version,
      render: (city) => city.version,
    },
    {
      key: "actions",
      header: "Ações",
      render: (city) =>
        canManage ? (
          <div className="work-orders-row-actions" onClick={(event) => event.stopPropagation()}>
            <Button type="button" size="sm" variant="secondary" aria-label={`Editar cidade ${city.name}`} onClick={() => openEdit(city)}>
              <Pencil size={14} aria-hidden /> Editar
            </Button>
          </div>
        ) : (
          <span style={countStyle}>—</span>
        ),
    },
  ];

  const dense = useDenseList<CityItem>({ items, columns, filter: filterCitiesForList, defaultSort: { key: "name", dir: "asc" } });

  return (
    <section className="page-stack work-orders-page">
      <header className="page-heading page-heading--row">
        <div>
          <span>Cadastros</span>
          <h1>Cidades</h1>
          <p>Cidades atendidas da organização — municípios e UFs com código IBGE.</p>
        </div>
        <div className="work-orders-actions">
          <SearchBar value={dense.search} onChange={dense.setSearch} placeholder="Buscar por nome, UF ou código…" />
          {canManage ? (
            <Button type="button" onClick={openCreate}>
              <Plus size={16} aria-hidden /> Nova cidade
            </Button>
          ) : null}
        </div>
      </header>

      {error ? (
        <Alert title="Não foi possível carregar as cidades" tone="warning">
          {error}
        </Alert>
      ) : null}

      {error ? (
        <div style={filterRowStyle}>
          <Button type="button" size="sm" variant="secondary" onClick={() => void refresh()}>
            <RefreshCw size={14} aria-hidden /> Tentar novamente
          </Button>
        </div>
      ) : null}

      <Card
        title="Cidades atendidas"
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
            title="Nenhuma cidade atendida"
            detail={dense.hasActiveFilters ? "Ajuste a busca para encontrar cidades." : "Cadastre a primeira cidade atendida pela organização."}
          />
        ) : null}

        {!error && dense.total > 0 ? (
          <>
            <DenseTable rows={dense.visibleItems} keyForRow={(city) => city.id} columns={columns} sort={dense.sort} onSort={dense.toggleSort} />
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
        <CityFormModal
          key={editing?.id ?? "new"}
          city={editing}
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

export default CitiesPage;