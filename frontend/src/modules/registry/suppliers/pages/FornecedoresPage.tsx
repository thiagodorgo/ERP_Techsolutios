import { AlertCircle, Archive, CheckCircle2, Pencil, Plus, RefreshCw, Wrench } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { ProportionBars } from "../../../../components/charts/ProportionBars";
import { usePaletteSource } from "../../../../components/command-palette/sources";
import type { DenseColumn } from "../../../../components/dense-list";
import { DenseListPagination, DenseTable, DENSE_LIST_FETCH_LIMIT, useDenseList } from "../../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill } from "../../../../components/patterns";
import { Alert, Button, Card, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useKeptList } from "../../../../hooks/useKeptList";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { PartyFinance } from "../../../finance/linked-records/PartyFinance";
import { SupplierFormModal } from "../components/SupplierFormModal";
import { filterSuppliers, formatSupplierContact, getSupplierStatusLabel, supplierMissingListFields } from "../suppliers.adapter";
import { getSupplier } from "../suppliers.service";
import type { SupplierActiveFilter, SupplierItem, SuppliersApiContext, SuppliersFilters } from "../suppliers.types";
import { useSuppliers } from "../useSuppliers";

// Lista de "Fornecedores" (Ω2-b) — ligada ao endpoint real /api/v1/suppliers.
// Carrega a janela de trabalho (limit) uma vez; busca/ordenação/paginação são client-side.
// Tela-modelo: FinancialInstitutionsPage (cartões que filtram, gráfico que filtra, linha que abre o detalhe).
const STABLE_FILTERS: SuppliersFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };

// Situação de cadastro (isActive) — MASCULINO (fornecedor), como cliente/serviço.
const ACTIVE_TABS: readonly { value: SupplierActiveFilter; label: string }[] = [
  { value: "all", label: "Todos" },
  { value: "active", label: "Ativos" },
  { value: "inactive", label: "Inativos" },
];

type CardFilter = "active" | "inactive" | "workshop" | "incomplete";
type ListFilter = { readonly kind: "card"; readonly value: CardFilter } | { readonly kind: "category"; readonly value: string };

const CARD_LABELS: Record<CardFilter, string> = { active: "Ativos", inactive: "Inativos", workshop: "Oficinas", incomplete: "Falta completar" };
const CARD_MATCHES: Record<CardFilter, (supplier: SupplierItem) => boolean> = {
  active: (supplier) => supplier.isActive,
  inactive: (supplier) => !supplier.isActive,
  workshop: (supplier) => supplier.isWorkshop,
  incomplete: (supplier) => supplierMissingListFields(supplier).length > 0,
};
/** A chave vazia é "Sem categoria" (não se confunde com uma categoria digitada com esse nome). */
const categoryKey = (supplier: SupplierItem) => supplier.category?.trim() ?? "";
const categoryName = (key: string) => key || "Sem categoria";

/** Trocar de organização recomeça a tela: nada da anterior fica na lista, no filtro ou na janela aberta. */
export function FornecedoresPage() {
  const { activeContext } = useTenantContext();
  return <FornecedoresScreen key={activeContext?.tenantId ?? ""} />;
}

function FornecedoresScreen() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { permissions } = usePermissions();
  const { items: fetched, pagination, loading, error, source, refresh } = useSuppliers(STABLE_FILTERS, { allPages: true });
  // WS-UI-REFRESH — o sistema recarrega sozinho em segundo plano (sem botão "Atualizar").
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });

  const [filter, setFilter] = useState<ListFilter | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [editing, setEditing] = useState<SupplierItem | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  // Detalhe único antes de editar: a LISTA não expõe accessScopes; o modal precisa dos vínculos para
  // pré-marcar os pátios/filiais e para não reenviar array vazio no PATCH.
  const [openingId, setOpeningId] = useState<string | null>(null);
  // #1182 (GRAVE): sem o detalhe carregado a tela NÃO edita — mostra o erro e "Tentar de novo".
  // Abrir com a linha da lista apagaria os vínculos que já existiam ao salvar.
  const [editError, setEditError] = useState<{ readonly supplier: SupplierItem; readonly message: string } | null>(null);
  // Última leitura boa: se a atualização falhar, a lista continua na tela com a faixa de dados desatualizados.
  // O registro salvo entra nela na hora, para a próxima edição não partir do valor velho.
  const failed = source === "fallback";
  const { rows: items, total, kept, applySaved } = useKeptList<SupplierItem>({
    items: fetched,
    total: pagination.total,
    failed,
    scope: `${activeContext?.tenantId ?? ""}:${activeContext?.branchId ?? ""}`,
  });

  // O servidor confere a chave literal; a tela usa a mesma lista da sessão.
  const canRead = permissions.includes("suppliers:read");
  const canCreate = permissions.includes("suppliers:create");
  const canUpdate = permissions.includes("suppliers:update");
  const canManageWorkshop = permissions.includes("suppliers:workshop");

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

  const noData = failed && items.length === 0;
  const truncatedHint = total > items.length ? `nos primeiros ${items.length}` : undefined;
  // Sem dado (erro na leitura) o bloco mostra "—", nunca um zero fingido.
  const shown = (card: CardFilter) => (noData ? "—" : items.filter(CARD_MATCHES[card]).length);

  const categories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const supplier of items) counts.set(categoryKey(supplier), (counts.get(categoryKey(supplier)) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1] || categoryName(a[0]).localeCompare(categoryName(b[0]), "pt-BR"));
  }, [items]);

  const baseItems = useMemo(() => {
    if (!filter) return items;
    if (filter.kind === "card") return items.filter(CARD_MATCHES[filter.value]);
    return items.filter((supplier) => categoryKey(supplier) === filter.value);
  }, [filter, items]);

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
      width: "33%",
      sortable: true,
      sortValue: (supplier) => supplier.name,
      render: (supplier) => {
        const missing = supplierMissingListFields(supplier);
        return (
          <span style={{ display: "flex", alignItems: "center", gap: "var(--space-6)", minWidth: 0 }}>
            <strong title={supplier.name} style={{ overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 }}>{supplier.name}</strong>
            {missing.length > 0 ? (
              <span title={`Falta: ${missing.join(", ")}`} style={{ flexShrink: 0 }}>
                <StatusPill sm label="Falta completar" bg="var(--ps-aviso-fundo)" fg="var(--ps-aviso)" />
              </span>
            ) : null}
          </span>
        );
      },
    },
    { key: "document", header: "CNPJ/CPF", width: "23%", tabular: true, render: (supplier) => supplier.document ?? "—" },
    { key: "contact", header: "Contato", width: "23%", render: (supplier) => formatSupplierContact(supplier) },
    {
      key: "category",
      header: "Categoria",
      width: "21%",
      sortable: true,
      sortValue: (supplier) => supplier.category ?? "",
      render: (supplier) =>
        supplier.isWorkshop ? (
          <span
            style={{ display: "inline-flex", alignItems: "center", gap: "var(--space-6)" }}
            title={supplier.workshopSpecialties.length > 0 ? `Especialidades: ${supplier.workshopSpecialties.join(", ")}` : undefined}
          >
            <StatusPill sm label="Oficina" bg="var(--surface-panel-muted)" fg="var(--color-status-info)" />
            {supplier.category ?? null}
          </span>
        ) : (
          (supplier.category ?? "—")
        ),
    },
    {
      key: "status",
      header: "Situação",
      width: "104px",
      sortable: true,
      sortValue: (supplier) => getSupplierStatusLabel(supplier.isActive),
      render: (supplier) =>
        supplier.isActive ? (
          <StatusPill sm label={getSupplierStatusLabel(true)} bg="var(--ps-ok-fundo)" fg="var(--ps-ok)" dot="var(--ps-ok)" />
        ) : (
          <StatusPill sm label={getSupplierStatusLabel(false)} bg="var(--ps-superficie-2)" fg="var(--ps-texto-mudo)" dot="var(--ps-texto-mudo)" />
        ),
    },
  ];

  const dense = useDenseList<SupplierItem>({ items: baseItems, columns, filter: filterSuppliers, defaultSort: { key: "name", dir: "asc" } });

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

  function applyFilter(next: ListFilter | null) {
    setFilter((current) => (current && next && current.kind === next.kind && current.value === next.value ? null : next));
    setExpandedId(null);
    dense.setPage(1);
  }
  const pressed = (card: CardFilter) => filter?.kind === "card" && filter.value === card;

  const header = (
    <PageHeader
      kicker="Cadastros"
      title="Fornecedores"
      subtitle="Fornecedores da organização — documento, contato, categoria e situação."
      actions={
        canRead ? (
          <>
            {canCreate ? (
              <button type="button" className="pat-btn pat-btn--primary" onClick={openCreate}>
                <Plus size={15} aria-hidden /> Novo fornecedor
              </button>
            ) : null}
          </>
        ) : null
      }
    />
  );

  if (!canRead) {
    return (
      <section className="page-stack work-orders-page">
        {header}
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem acesso ao cadastro de fornecedores. Peça ao administrador da organização." />
      </section>
    );
  }

  return (
    <section className="page-stack work-orders-page">
      {header}

      {failed && !noData ? <StaleDataBanner lastUpdatedAt={kept?.at ?? null} onRetry={() => void refresh()} /> : null}

      {editError ? (
        <Alert title="Não foi possível abrir a edição" tone="warning">
          <span style={{ display: "flex", alignItems: "center", gap: "var(--space-8)", flexWrap: "wrap" }}>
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
          </span>
        </Alert>
      ) : null}

      <div className="pat-kpi-row pat-kpi-row--4" aria-busy={loading || undefined}>
        <KpiStatCard icon={CheckCircle2} iconBg="var(--ps-ok-fundo)" iconColor="var(--ps-ok)" value={shown("active")} label="Ativos" hint={truncatedHint} pressed={pressed("active")} onClick={() => applyFilter({ kind: "card", value: "active" })} />
        <KpiStatCard icon={Archive} iconBg="var(--ps-superficie-2)" iconColor="var(--text-secondary)" value={shown("inactive")} label="Inativos" hint={truncatedHint} pressed={pressed("inactive")} onClick={() => applyFilter({ kind: "card", value: "inactive" })} />
        <KpiStatCard icon={Wrench} iconBg="var(--surface-panel-muted)" iconColor="var(--color-status-info)" value={shown("workshop")} label="Oficinas" hint={truncatedHint} pressed={pressed("workshop")} onClick={() => applyFilter({ kind: "card", value: "workshop" })} />
        <KpiStatCard icon={AlertCircle} iconBg="var(--ps-aviso-fundo)" iconColor="var(--ps-aviso)" value={shown("incomplete")} label="Falta completar" hint={truncatedHint} pressed={pressed("incomplete")} onClick={() => applyFilter({ kind: "card", value: "incomplete" })} />
      </div>

      {categories.length > 0 ? (
        <Card title="Fornecedores por categoria" action={truncatedHint ? <span>{truncatedHint}</span> : undefined}>
          <ProportionBars
            ariaLabel="Fornecedores por categoria"
            pressedKey={filter?.kind === "category" ? filter.value : null}
            onSelect={(category) => applyFilter({ kind: "category", value: category })}
            items={categories.map(([key, count]) => ({ key, label: categoryName(key), value: count, displayValue: String(count), color: "var(--color-status-info)" }))}
          />
        </Card>
      ) : null}

      <FilterChip label={filter ? (filter.kind === "card" ? CARD_LABELS[filter.value] : `Categoria: ${categoryName(filter.value)}`) : null} onClear={() => applyFilter(null)} />
      <FilterChip label={dense.search.trim() ? `Busca: ${dense.search.trim()}` : null} onClear={() => { dense.setSearch(""); setExpandedId(null); }} />

      <Card title="Fornecedores cadastrados" action={<span>{noData ? "—" : `${dense.total} registro(s)${truncatedHint ? ` · ${truncatedHint} de ${total}` : ""}`}</span>}>
        <div className="pat-os-tabs" role="tablist" aria-label="Filtrar fornecedores por situação">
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

        {loading && items.length === 0 ? <Skeleton lines={5} /> : null}
        {!loading && noData ? (
          <StatePanel
            embedded
            tone="error"
            title="Não foi possível carregar os fornecedores"
            detail={error ?? "Tente novamente em instantes."}
            actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />}
          />
        ) : null}
        {!loading && !failed && dense.total === 0 ? (
          <StatePanel
            embedded
            tone="empty"
            title={filter || dense.hasActiveFilters ? "Nenhum fornecedor neste filtro" : "Nenhum fornecedor cadastrado"}
            detail={filter || dense.hasActiveFilters ? "Tire o filtro ou ajuste a busca para encontrar fornecedores." : "Cadastre o primeiro fornecedor para abastecer compras e estoque."}
          />
        ) : null}

        {dense.total > 0 ? (
          <>
            <DenseTable
              rows={dense.visibleItems}
              keyForRow={(supplier) => supplier.id}
              columns={columns}
              sort={dense.sort}
              onSort={dense.toggleSort}
              cellTitle={(supplier, key) => ({ document: supplier.document ?? undefined, contact: formatSupplierContact(supplier), category: supplier.category ?? undefined })[key]}
              onRowClick={(supplier) => setExpandedId((current) => (current === supplier.id ? null : supplier.id))}
              expandedKey={expandedId}
              renderDetail={(supplier) => <SupplierDetail supplier={supplier} context={context} canUpdate={canUpdate} opening={openingId === supplier.id} onEdit={() => void openEdit(supplier)} />}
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

      {modalOpen ? (
        <SupplierFormModal
          key={editing?.id ?? "new"}
          supplier={editing}
          context={context}
          canManageWorkshop={canManageWorkshop}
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

// Endereço e observações não vêm na lista: o detalhe aberto lê o cadastro completo.
function SupplierDetail({
  supplier,
  context,
  canUpdate,
  opening,
  onEdit,
}: {
  readonly supplier: SupplierItem;
  readonly context: SuppliersApiContext;
  readonly canUpdate: boolean;
  readonly opening: boolean;
  readonly onEdit: () => void;
}) {
  const [full, setFull] = useState<SupplierItem | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setFailed(false);
    getSupplier(context, supplier.id).then(
      (next) => {
        if (!live) return;
        setFull(next);
        setFailed(!next);
      },
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [context, supplier]);

  const complete = (value: string | null | undefined) => (full ? value || "—" : failed ? "não foi possível carregar" : "carregando…");
  const missing = supplierMissingListFields(supplier);

  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <DetailProp label="Nome"><strong>{supplier.name}</strong></DetailProp>
          <DetailProp label="CNPJ/CPF">{supplier.document ?? "—"}</DetailProp>
          <DetailProp label="Contato">{formatSupplierContact(supplier)}</DetailProp>
          <DetailProp label="Endereço">{complete(full?.address)}</DetailProp>
          <DetailProp label="Situação">{getSupplierStatusLabel(supplier.isActive)}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Categoria">{supplier.category ?? "—"}</DetailProp>
          <DetailProp label="Oficina">{supplier.isWorkshop ? "Sim" : "Não"}</DetailProp>
          <DetailProp label="Especialidades">{supplier.workshopSpecialties.join(", ") || "—"}</DetailProp>
          <DetailProp label="Observações">{complete(full?.notes)}</DetailProp>
          {missing.length > 0 ? <DetailProp label="Falta completar">{missing.join(", ")}</DetailProp> : null}
        </div>
      </div>
      <PartyFinance party="supplier" partyId={supplier.id} />
      {canUpdate ? (
        <div className="pat-ab-detail-actions">
          <Button type="button" size="sm" variant="secondary" disabled={opening} aria-label={`Editar fornecedor ${supplier.name}`} onClick={onEdit}>
            <Pencil size={14} aria-hidden /> {opening ? "Carregando…" : "Editar"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export default FornecedoresPage;
