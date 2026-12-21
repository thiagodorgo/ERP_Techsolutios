import { Building2, CheckCircle2, List, PauseCircle, Pencil, Plus } from "lucide-react";
import { useMemo, useState } from "react";

import type { DenseColumn } from "../../../../components/dense-list";
import { DENSE_LIST_FETCH_LIMIT, DenseListPagination, DenseTable, useDenseList } from "../../../../components/dense-list";
import { KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Button, Card, Chip, SearchBar, Skeleton } from "../../../../components/ui";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { useSuppliers } from "../../../registry/suppliers/useSuppliers";
import type { SuppliersFilters } from "../../../registry/suppliers/suppliers.types";
import { formatReboqueDate, getReboqueStatusLabel, getReboqueStatusTone } from "../reboques.adapter";
import { getReboque } from "../reboques.service";
import { getProviderVehicleKindLabel } from "../reboques.types";
import type { ReboqueItem, ReboquesFilters } from "../reboques.types";
import { ReboqueFormModal } from "../components/ReboqueFormModal";
import { useReboques } from "../useReboques";

// Filtros estáveis: a busca e a paginação client-side vivem na dense-list; o backend recebe só a
// janela (`limit`). Espelha o padrão dos Cadastros irmãos (Fornecedores / Credenciais).
const STABLE_FILTERS: ReboquesFilters = { search: "", limit: DENSE_LIST_FETCH_LIMIT };
const STABLE_SUPPLIER_FILTERS: SuppliersFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };
type SummaryFilter = "all" | "active" | "inactive" | "withoutSupplier";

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
  const [summaryFilter, setSummaryFilter] = useState<SummaryFilter>("all");
  const [details, setDetails] = useState<Record<string, ReboqueItem>>({});

  const supplierById = useMemo(() => new Map(suppliers.items.map((supplier) => [supplier.id, supplier.name])), [suppliers.items]);
  const counts = useMemo(() => ({
    all: items.length,
    active: items.filter((item) => item.isActive).length,
    inactive: items.filter((item) => !item.isActive).length,
    withoutSupplier: items.filter((item) => !item.supplierId).length,
  }), [items]);
  const summarizedItems = useMemo(() => items.filter((item) => {
    if (summaryFilter === "active") return item.isActive;
    if (summaryFilter === "inactive") return !item.isActive;
    if (summaryFilter === "withoutSupplier") return !item.supplierId;
    return true;
  }), [items, summaryFilter]);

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
    items: summarizedItems,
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

  async function loadDetail(item: ReboqueItem): Promise<ReboqueItem> {
    const cached = details[item.id];
    if (cached) return cached;
    const detail = await getReboque(context, item.id);
    const resolved = detail ?? item;
    setDetails((current) => ({ ...current, [item.id]: resolved }));
    return resolved;
  }

  async function toggleDetail(item: ReboqueItem) {
    if (expandedId === item.id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(item.id);
    try {
      await loadDetail(item);
    } catch {
      // A linha continua utilizável; a validade sinaliza que o detalhe não foi carregado.
    }
  }

  async function openEdit(item: ReboqueItem) {
    try {
      setEditing(await loadDetail(item));
      setModalOpen(true);
    } catch {
      // Não abre o formulário com uma validade falsa quando o GET único falha.
    }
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
            <SearchBar value={dense.search} onChange={dense.setSearch} placeholder="Buscar reboques…" />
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
      <div className="pat-kpi-row pat-kpi-row--4" aria-busy={loading || undefined}>
        <KpiStatCard icon={List} iconBg="var(--surface-panel-muted)" iconColor="var(--color-status-info)" value={error && !items.length ? "—" : counts.all} label="Todos" hint="reboques cadastrados" pressed={summaryFilter === "all"} onClick={() => setSummaryFilter("all")} />
        <KpiStatCard icon={CheckCircle2} iconBg="var(--ps-ok-fundo)" iconColor="var(--ps-ok)" value={error && !items.length ? "—" : counts.active} label="Ativos" hint="aptos para operação" pressed={summaryFilter === "active"} onClick={() => setSummaryFilter(summaryFilter === "active" ? "all" : "active")} />
        <KpiStatCard icon={PauseCircle} iconBg="var(--ps-aviso-fundo)" iconColor="var(--ps-aviso)" value={error && !items.length ? "—" : counts.inactive} label="Inativos" hint="fora de operação" pressed={summaryFilter === "inactive"} onClick={() => setSummaryFilter(summaryFilter === "inactive" ? "all" : "inactive")} />
        <KpiStatCard icon={Building2} iconBg="var(--surface-panel-muted)" iconColor="var(--color-status-info)" value={error && !items.length ? "—" : counts.withoutSupplier} label="Sem fornecedor" hint="cadastro incompleto" pressed={summaryFilter === "withoutSupplier"} onClick={() => setSummaryFilter(summaryFilter === "withoutSupplier" ? "all" : "withoutSupplier")} />
      </div>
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
          <StatePanel embedded tone="empty" title={dense.search || summaryFilter !== "all" ? "Nenhum reboque neste filtro" : "Nenhum reboque cadastrado"} detail={dense.search || summaryFilter !== "all" ? "Ajuste a busca ou selecione outro resumo." : "Cadastre o primeiro reboque da frota."} />
        ) : null}
        {dense.total > 0 ? (
          <>
            <DenseTable
              rows={dense.visibleItems}
              keyForRow={(item) => item.id}
              columns={columns}
              sort={dense.sort}
              onSort={dense.toggleSort}
              onRowClick={(item) => void toggleDetail(item)}
              expandedKey={expandedId}
              renderDetail={(item) => <ReboqueDetail item={details[item.id] ?? item} supplierName={supplierById.get(item.supplierId ?? "") ?? "—"} canUpdate={canUpdate} onEdit={() => void openEdit(item)} />}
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
          <DetailField label="Autorizado até">{item.authorizedUntil === undefined ? "Carregando…" : formatReboqueDate(item.authorizedUntil)}</DetailField>
          <DetailField label="Criado em">{formatReboqueDate(item.createdAt)}</DetailField>
        </div>
      </div>
      <div className="pat-ab-detail-actions">
        {canUpdate ? (
          <Button size="sm" variant="secondary" onClick={onEdit}>
            <Pencil size={14} aria-hidden /> Editar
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
