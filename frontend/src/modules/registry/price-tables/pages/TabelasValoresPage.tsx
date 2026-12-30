import { Archive, CheckCircle2, FilePen, Layers, Pencil, Plus, Send } from "lucide-react";
import type { CSSProperties } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocation } from "react-router-dom";

import { usePaletteSource } from "../../../../components/command-palette/sources";
import type { DenseColumn } from "../../../../components/dense-list";
import { DenseListPagination, DenseTable, DENSE_LIST_FETCH_LIMIT, useDenseList } from "../../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Alert, Button, Card, Chip, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useKeptList } from "../../../../hooks/useKeptList";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { PriceTableFormModal } from "../components/PriceTableFormModal";
import {
  filterPriceTables,
  formatCurrency,
  formatPriceTableDate,
  formatValidity,
  formatVehicleCategory,
  formatVersion,
  getPriceTableActiveLabel,
  getPriceTableActiveTone,
  getPriceTableScopeLabel,
  getPriceTableScopeTone,
  getPriceTableStatusActions,
  getPriceTableStatusLabel,
  getPriceTableStatusTone,
} from "../price-tables.adapter";
import { updatePriceTable } from "../price-tables.service";
import type { PriceTableActiveFilter, PriceTableItem, PriceTablePublishFilter, PriceTableScopeFilter, PriceTableStatus, PriceTablesFilters } from "../price-tables.types";
import { useNarrowScreen } from "../useNarrowScreen";
import { usePriceTables } from "../usePriceTables";

// Lista de "Tabela de Valores" (Ω2-a.1) — ligada ao endpoint real /api/v1/price-tables.
// Carrega a janela de trabalho (limit) uma vez; busca/ordenação/paginação são client-side.
const STABLE_FILTERS: PriceTablesFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };

// Situação de cadastro (isActive) — FEMININO (tabela). Dimensão distinta do status de publicação.
const ACTIVE_TABS: readonly { value: PriceTableActiveFilter; label: string }[] = [
  { value: "all", label: "Todas" },
  { value: "active", label: "Ativas" },
  { value: "inactive", label: "Inativas" },
];

// Status de publicação (RN-CAD-008): os cartões filtram por ele.
const PUBLISH_FILTER_LABEL: Record<PriceTableStatus, string> = { draft: "Rascunho", published: "Publicadas", archived: "Arquivadas" };

// Ω5P PR-04 — Escopo (dupla natureza tarifária, ESTUDO §9). Filtro client-side sobre a janela carregada.
const SCOPE_TABS: readonly { value: PriceTableScopeFilter; label: string }[] = [
  { value: "all", label: "Todos" },
  { value: "PUBLIC_AGREEMENT", label: "Convênio público" },
  { value: "PRIVATE_CONTRACT", label: "Contrato privado" },
];

// Categoria de veículo — filtro por app-code curado ("" = Todas). Conveniência PT-BR (D-Ω5P-UI-05).
const CATEGORY_TABS: readonly { value: string; label: string }[] = [
  { value: "all", label: "Todas" },
  { value: "MOTORCYCLE", label: "Motocicleta" },
  { value: "CAR", label: "Automóvel" },
  { value: "TRUCK", label: "Caminhão / Pesado" },
];

const filterRowStyle: CSSProperties = { display: "flex", alignItems: "center", gap: "var(--space-8)", flexWrap: "wrap" };
const filterLabelStyle: CSSProperties = { fontSize: "var(--text-xs)", color: "var(--text-secondary)", fontWeight: 700, textTransform: "uppercase", letterSpacing: ".04em" };
const dividerStyle: CSSProperties = { width: 1, alignSelf: "stretch", background: "var(--border-subtle)", margin: "0 var(--space-4)" };
const countStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };
// O cartão ligado fica marcado à vista (a biblioteca só publica `aria-pressed`).
const PRESSED_BORDER = "var(--color-status-info)";
const PRESSED_TAG = { label: "Filtro ligado", bg: "var(--surface-panel-muted)", fg: "var(--color-status-info)" };
const detailGridStyle: CSSProperties = { gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 210px), 1fr))" };
const touchTarget: CSSProperties = { minHeight: 44 };
// Na tela estreita a lista fica com nome, vigência, status e situação; o resto está no detalhe.
const SECONDARY_COLUMNS = new Set(["currency", "version", "scope", "vehicleCategory"]);

export function TabelasValoresPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  // Ω5P PR-04 — a mesma tela é exposta em dois caminhos (GESTÃO→/cadastros/tabelas-valores e PÁTIOS→/patios/tarifas).
  // Só o cabeçalho é sensível à rota (breadcrumb/subtítulo coerentes com o grupo de origem) — sem duplicar a página.
  const { pathname } = useLocation();
  const inPatios = pathname.startsWith("/patios");
  const breadcrumb = inPatios ? "Pátios" : "Cadastros";
  const subtitle = inPatios
    ? "Tabelas de valores do pátio — escopo (público/privado), categoria de veículo, vigência e status de publicação."
    : "Tabelas de valores da organização — moeda, versão, vigência e status de publicação.";
  const { items: fetched, pagination, source, refused, loading, error, refresh } = usePriceTables(STABLE_FILTERS);
  // WS-UI-REFRESH — o sistema recarrega sozinho em segundo plano (sem botão "Atualizar").
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });
  const narrow = useNarrowScreen();
  // Se uma atualização falha, a tela mantém a última leitura boa DESTA organização.
  const scopeKey = `${activeContext?.tenantId ?? ""}|${activeContext?.branchId ?? ""}`;
  const { rows: items, total, kept, unavailable } = useKeptList({ items: fetched, total: pagination.total, failed: source === "fallback", scope: scopeKey });
  // Sem dado (erro ou primeira carga) o cartão mostra "—", nunca um zero fingido.
  const noData = unavailable || (loading && items.length === 0);
  const truncated = total > items.length;
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const [editing, setEditing] = useState<PriceTableItem | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [publishFilter, setPublishFilter] = useState<PriceTablePublishFilter>("all");
  const [scopeFilter, setScopeFilter] = useState<PriceTableScopeFilter>("all");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");

  // O servidor recusou a leitura: nada do que estava na tela fica.
  useEffect(() => {
    if (!refused) return;
    setExpandedId(null);
    setModalOpen(false);
    setEditing(null);
    setActionError(null);
  }, [refused]);

  const canCreate = can("price_tables:create");
  const canUpdate = can("price_tables:update");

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

  // Escopo e categoria são pré-aplicados; a publicação é o filtro dos cartões; a dense-list cuida de busca/situação.
  const scoped = useMemo(
    () =>
      items.filter((table) => {
        if (scopeFilter !== "all" && table.scope !== scopeFilter) return false;
        if (categoryFilter !== "all" && (table.vehicleCategory ?? "") !== categoryFilter) return false;
        return true;
      }),
    [items, scopeFilter, categoryFilter],
  );
  const publishedFiltered = useMemo(
    () => (publishFilter === "all" ? scoped : scoped.filter((table) => table.status === publishFilter)),
    [scoped, publishFilter],
  );

  function openCreate() {
    setEditing(null);
    setModalOpen(true);
  }

  function openEdit(table: PriceTableItem) {
    setEditing(table);
    setModalOpen(true);
  }

  function closeModal() {
    setModalOpen(false);
    setEditing(null);
  }

  async function changeStatus(table: PriceTableItem, target: PriceTableStatus) {
    setBusyId(table.id);
    setActionError(null);
    try {
      await updatePriceTable(context, table.id, { status: target });
      await refresh();
    } catch {
      setActionError(`Não foi possível ${target === "published" ? "publicar" : "arquivar"} a tabela ${table.name}. Tente novamente.`);
    } finally {
      setBusyId(null);
    }
  }

  const columns: DenseColumn<PriceTableItem>[] = [
    { key: "name", header: "Nome", sortable: true, sortValue: (table) => table.name, render: (table) => <strong>{table.name}</strong> },
    { key: "currency", header: "Moeda", width: 80, sortable: true, sortValue: (table) => table.currency, render: (table) => formatCurrency(table.currency) },
    {
      key: "version",
      header: "Versão",
      width: 80,
      sortable: true,
      align: "right",
      tabular: true,
      sortValue: (table) => table.version,
      render: (table) => formatVersion(table.version),
    },
    {
      key: "validity",
      header: "Vigência",
      width: 170,
      sortable: true,
      tabular: true,
      sortValue: (table) => table.validFrom ?? "",
      render: (table) => formatValidity(table.validFrom, table.validTo),
    },
    {
      key: "status",
      header: "Status",
      width: 112,
      sortable: true,
      sortValue: (table) => getPriceTableStatusLabel(table.status),
      render: (table) => <Chip tone={getPriceTableStatusTone(table.status)}>{getPriceTableStatusLabel(table.status)}</Chip>,
    },
    {
      key: "scope",
      header: "Escopo",
      width: 160,
      sortable: true,
      sortValue: (table) => getPriceTableScopeLabel(table.scope),
      render: (table) => <Chip tone={getPriceTableScopeTone(table.scope)}>{getPriceTableScopeLabel(table.scope)}</Chip>,
    },
    {
      key: "vehicleCategory",
      header: "Categoria",
      sortable: true,
      sortValue: (table) => formatVehicleCategory(table.vehicleCategory),
      render: (table) => formatVehicleCategory(table.vehicleCategory),
    },
    {
      key: "isActive",
      header: "Ativa",
      width: 90,
      sortable: true,
      sortValue: (table) => getPriceTableActiveLabel(table.isActive),
      render: (table) => <Chip tone={getPriceTableActiveTone(table.isActive)}>{getPriceTableActiveLabel(table.isActive)}</Chip>,
    },
  ];

  const dense = useDenseList<PriceTableItem>({ items: publishedFiltered, columns, filter: filterPriceTables, defaultSort: { key: "name", dir: "asc" } });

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
  usePaletteSource(can("price_tables:read") && !refused && source === "api" && !loading ? findInSidebar : null);
  // Na janela estreita, larguras proporcionais reservam espaço para nome, valor e situação.
  const narrowWidths: Readonly<Record<string, string>> = {name: "36%",validity: "30%",status: "20%",isActive: "14%"};
  const visibleColumns = narrow ? columns.filter((column) => !SECONDARY_COLUMNS.has(column.key)).map((column) => ({ ...column, width: narrowWidths[column.key] ?? column.width })) : columns;

  // O cartão conta o que aparece ao clicar nele: mesma busca, situação, escopo e categoria.
  const counted = useMemo(() => filterPriceTables(scoped, { search: dense.search, isActive: dense.status }), [scoped, dense.search, dense.status]);
  const countBy = (status: PriceTableStatus) => counted.filter((table) => table.status === status).length;

  const hasAnyFilter = dense.hasActiveFilters || publishFilter !== "all" || scopeFilter !== "all" || categoryFilter !== "all";

  function applyPublishFilter(next: PriceTablePublishFilter) {
    setPublishFilter(next);
    setExpandedId(null);
    dense.setPage(1);
  }

  const kpiCards = [
    { key: "all" as const, label: "Total de tabelas", hint: "todos os status", value: counted.length, icon: Layers },
    { key: "published" as const, label: PUBLISH_FILTER_LABEL.published, hint: "valendo", value: countBy("published"), icon: CheckCircle2 },
    { key: "draft" as const, label: PUBLISH_FILTER_LABEL.draft, hint: "aguardando publicação", value: countBy("draft"), icon: FilePen },
    { key: "archived" as const, label: PUBLISH_FILTER_LABEL.archived, hint: "fora de uso", value: countBy("archived"), icon: Archive },
  ];

  const header = (
    <PageHeader
      kicker={breadcrumb}
      title="Tabela de Valores"
      subtitle={subtitle}
      actions={
        refused ? undefined : (
          <>
            {canCreate ? (
              <Button type="button" onClick={openCreate}>
                <Plus size={16} aria-hidden /> Nova tabela
              </Button>
            ) : null}
          </>
        )
      }
    />
  );

  if (refused) {
    return (
      <section className="page-stack work-orders-page">
        {header}
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem acesso às tabelas de valores. Peça ao administrador da organização." />
      </section>
    );
  }

  return (
    <section className="page-stack work-orders-page">
      {header}

      {kept ? <StaleDataBanner lastUpdatedAt={kept.at} onRetry={() => void refresh()} /> : null}

      {actionError ? (
        <Alert title="Ação não concluída" tone="danger">
          {actionError}
        </Alert>
      ) : null}

      <div className="pat-kpi-row pat-kpi-row--4" aria-busy={loading || undefined}>
        {kpiCards.map((card) => {
          const pressed = publishFilter === card.key;
          const marked = pressed && card.key !== "all";
          return (
            <KpiStatCard
              key={card.key}
              icon={card.icon}
              iconBg="var(--surface-panel-muted)"
              iconColor="var(--color-status-info)"
              value={noData ? "—" : card.value.toLocaleString("pt-BR")}
              label={card.label}
              hint={noData ? "sem dado agora" : truncated ? `nos primeiros ${items.length}` : card.hint}
              pressed={pressed}
              border={marked ? PRESSED_BORDER : undefined}
              tag={marked ? PRESSED_TAG : undefined}
              onClick={() => applyPublishFilter(card.key === "all" || pressed ? "all" : card.key)}
            />
          );
        })}
      </div>

      <Card
        title="Tabelas cadastradas"
        action={
          <span style={countStyle}>
            {dense.total} registro(s)
            {truncated ? ` · janela: primeiros ${items.length} de ${total}` : ""}
          </span>
        }
      >
        <FilterChip label={publishFilter === "all" ? null : PUBLISH_FILTER_LABEL[publishFilter]} onClear={() => applyPublishFilter("all")} />
      <FilterChip label={dense.search.trim() ? `Busca: ${dense.search.trim()}` : null} onClear={() => { dense.setSearch(""); setExpandedId(null); }} />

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
          <span style={dividerStyle} aria-hidden />
          <span style={filterLabelStyle}>Escopo</span>
          {SCOPE_TABS.map((tab) => (
            <Button
              key={tab.value}
              type="button"
              size="sm"
              variant={scopeFilter === tab.value ? "primary" : "ghost"}
              aria-pressed={scopeFilter === tab.value}
              onClick={() => setScopeFilter(tab.value)}
            >
              {tab.label}
            </Button>
          ))}
          <span style={dividerStyle} aria-hidden />
          <span style={filterLabelStyle}>Categoria</span>
          {CATEGORY_TABS.map((tab) => (
            <Button
              key={tab.value}
              type="button"
              size="sm"
              variant={categoryFilter === tab.value ? "primary" : "ghost"}
              aria-pressed={categoryFilter === tab.value}
              onClick={() => setCategoryFilter(tab.value)}
            >
              {tab.label}
            </Button>
          ))}
        </div>

        {loading && items.length === 0 ? <Skeleton lines={5} /> : null}

        {!loading && unavailable ? (
          <StatePanel
            tone="error"
            embedded
            title="Não foi possível carregar as tabelas de valores"
            detail={error ?? "Verifique a conexão e tente de novo."}
            actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />}
          />
        ) : null}

        {!loading && !unavailable && dense.total === 0 ? (
          <StatePanel
            tone="empty"
            embedded
            title="Nenhuma tabela de valores cadastrada"
            detail={hasAnyFilter ? "Ajuste a busca ou os filtros de situação e publicação para encontrar tabelas." : "Cadastre a primeira tabela de valores para começar a precificar."}
          />
        ) : null}

        {dense.total > 0 ? (
          <>
            <DenseTable
              rows={dense.visibleItems}
              keyForRow={(table) => table.id}
              columns={visibleColumns}
              sort={dense.sort}
              onSort={dense.toggleSort}
              cellTitle={(table, key) => (key === "name" ? table.name : key === "validity" ? formatValidity(table.validFrom, table.validTo) : undefined)}
              onRowClick={(table) => setExpandedId((current) => (current === table.id ? null : table.id))}
              expandedKey={expandedId}
              renderDetail={(table) => (
                <PriceTableDetail
                  table={table}
                  canUpdate={canUpdate}
                  busy={busyId === table.id}
                  onEdit={() => openEdit(table)}
                  onChangeStatus={(target) => void changeStatus(table, target)}
                />
              )}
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
        <PriceTableFormModal
          key={editing?.id ?? "new"}
          priceTable={editing}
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

// O detalhe aberto abaixo da linha: as propriedades e TODAS as ações (a linha não tem botão).
function PriceTableDetail({
  table,
  canUpdate,
  busy,
  onEdit,
  onChangeStatus,
}: {
  readonly table: PriceTableItem;
  readonly canUpdate: boolean;
  readonly busy: boolean;
  readonly onEdit: () => void;
  readonly onChangeStatus: (target: PriceTableStatus) => void;
}) {
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid" style={detailGridStyle}>
        <div className="pat-ab-detail-col">
          <DetailProp label="Nome">{table.name}</DetailProp>
          <DetailProp label="Descrição">{table.description ?? "Sem descrição"}</DetailProp>
          <DetailProp label="Cadastrada em">{formatPriceTableDate(table.createdAt)}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Moeda">{formatCurrency(table.currency)}</DetailProp>
          <DetailProp label="Versão">{formatVersion(table.version)}</DetailProp>
          <DetailProp label="Vigência">{formatValidity(table.validFrom, table.validTo)}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Status">{getPriceTableStatusLabel(table.status)}</DetailProp>
          <DetailProp label="Situação">{getPriceTableActiveLabel(table.isActive)}</DetailProp>
          <DetailProp label="Escopo">{getPriceTableScopeLabel(table.scope)}</DetailProp>
          <DetailProp label="Categoria">{formatVehicleCategory(table.vehicleCategory)}</DetailProp>
        </div>
      </div>
      {canUpdate ? (
        <div className="pat-ab-detail-actions">
          <Button type="button" size="sm" variant="secondary" style={touchTarget} aria-label={`Editar ${table.name}`} onClick={onEdit}>
            <Pencil size={14} aria-hidden /> Editar
          </Button>
          {getPriceTableStatusActions(table.status).map((action) => (
            <Button
              key={action.target}
              type="button"
              size="sm"
              variant="ghost"
              style={touchTarget}
              disabled={busy}
              aria-label={`${action.label} ${table.name}`}
              onClick={() => onChangeStatus(action.target)}
            >
              {action.target === "published" ? <Send size={14} aria-hidden /> : <Archive size={14} aria-hidden />}
              {action.label}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export default TabelasValoresPage;
