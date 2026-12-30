import { CircleCheck, CircleOff, Pencil, Plus, Tags, TriangleAlert } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { usePaletteSource } from "../../../../components/command-palette/sources";
import type { DenseColumn } from "../../../../components/dense-list";
import { DenseListPagination, DenseTable, DENSE_LIST_FETCH_LIMIT, useDenseList } from "../../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Button, Card, Chip, Select, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useKeptList } from "../../../../hooks/useKeptList";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { useNarrowScreen } from "../../price-tables/useNarrowScreen";
import { TariffFormModal } from "../components/TariffFormModal";
import {
  BILLING_MODE_OPTIONS,
  filterTariffs,
  formatTariffDate,
  formatUnitPrice,
  formatValidity,
  getTariffActiveLabel,
  getTariffActiveTone,
} from "../tariffs.adapter";
import type { TariffItem, TariffsFilters } from "../tariffs.types";
import { useTariffReferences } from "../useTariffReferences";
import { useTariffs } from "../useTariffs";

// Lista de Tarifas (Ω2-a.2) — itens de preço ligados a uma Tabela de Valores. Endpoint /api/v1/tariffs.
// A janela (limit) é carregada por tabela selecionada; busca/situação/ordenação/paginação são client-side.
const filterRowStyle: CSSProperties = { display: "flex", alignItems: "center", gap: "var(--space-8)", flexWrap: "wrap" };
const filterLabelStyle: CSSProperties = { fontSize: "var(--text-xs)", color: "var(--text-secondary)", fontWeight: 700, textTransform: "uppercase", letterSpacing: ".04em" };
const countStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };
const mutedStyle: CSSProperties = { color: "var(--text-secondary)" };
const selectWrapStyle: CSSProperties = { minWidth: 240 };
// O cartão ligado fica marcado à vista (a biblioteca só publica `aria-pressed`).
const PRESSED_BORDER = "var(--color-status-info)";
const PRESSED_TAG = { label: "Filtro ligado", bg: "var(--surface-panel-muted)", fg: "var(--color-status-info)" };
const detailGridStyle: CSSProperties = { gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 210px), 1fr))" };
const touchTarget: CSSProperties = { minHeight: 44 };
// Na tela estreita a lista fica com serviço, cliente, valor e situação; o resto está no detalhe.
const SECONDARY_COLUMNS = new Set(["origin", "validity"]);

type TariffCardKey = "all" | "active" | "inactive" | "pending";
const CARD_FILTER_LABEL: Record<Exclude<TariffCardKey, "all">, string> = { active: "Ativas", inactive: "Inativas", pending: "A completar" };

// Tarifa antiga, sem serviço e sem a marca de "vale para todos": ainda falta escolher.
const isPendingService = (tariff: TariffItem) => !tariff.serviceCatalogId && !(tariff.appliesToAllServices && !tariff.legacyAllServices);

export function TarifasPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();

  const [priceTableId, setPriceTableId] = useState<string>("");

  // Filtro server-side por Tabela de Valores muda a janela buscada; memorizado para não re-buscar em loop.
  const filters = useMemo<TariffsFilters>(
    () => ({ search: "", isActive: "all", priceTableId: priceTableId || undefined, limit: DENSE_LIST_FETCH_LIMIT }),
    [priceTableId],
  );

  const { items: fetched, pagination, source, refused, loading, error, refresh } = useTariffs(filters);
  // WS-UI-REFRESH — o sistema recarrega sozinho em segundo plano (sem botão "Atualizar").
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });
  const references = useTariffReferences();
  const narrow = useNarrowScreen();
  // Se uma atualização falha, a tela mantém a última leitura boa DESTA organização e desta tabela.
  const scopeKey = `${activeContext?.tenantId ?? ""}|${activeContext?.branchId ?? ""}|${priceTableId}`;
  const { rows: items, total, kept, unavailable } = useKeptList({ items: fetched, total: pagination.total, failed: source === "fallback", scope: scopeKey });
  // Sem dado (erro ou primeira carga) o cartão mostra "—", nunca um zero fingido.
  const noData = unavailable || (loading && items.length === 0);
  const truncated = total > items.length;
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [pendingOnly, setPendingOnly] = useState(false);

  const [editing, setEditing] = useState<TariffItem | null>(null);
  const [modalOpen, setModalOpen] = useState(false);

  // O servidor recusou a leitura: nada do que estava na tela fica.
  useEffect(() => {
    if (!refused) return;
    setExpandedId(null);
    setModalOpen(false);
    setEditing(null);
  }, [refused]);

  const canCreate = can("tariffs:create");
  const canUpdate = can("tariffs:update");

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

  function openEdit(tariff: TariffItem) {
    setEditing(tariff);
    setModalOpen(true);
  }

  function closeModal() {
    setModalOpen(false);
    setEditing(null);
  }

  // Serviço/Cliente são IDs no item; a tela resolve o rótulo pela lista de referência.
  // Vazio = tarifa geral ("Todos") ou antiga sem escolha ("A completar"); ID sem correspondência na janela = "—" (nunca vaza UUID cru).
  function renderService(tariff: TariffItem) {
    if (!tariff.serviceCatalogId) {
      // Só quem marcou "vale para todos" é "Todos"; a tarifa antiga sem escolha ainda falta completar.
      return isPendingService(tariff) ? <Chip tone="warning">A completar</Chip> : <span style={mutedStyle}>Todos os serviços</span>;
    }
    const label = references.serviceLabelById.get(tariff.serviceCatalogId);
    return label ? <span>{label}</span> : <span style={mutedStyle}>—</span>;
  }

  function renderCustomer(tariff: TariffItem) {
    if (!tariff.customerId) return <span style={mutedStyle}>Todos os clientes</span>;
    const label = references.customerLabelById.get(tariff.customerId);
    return label ? <span>{label}</span> : <span style={mutedStyle}>—</span>;
  }

  function cellTitle(tariff: TariffItem, key: string): string | undefined {
    if (key === "service") return tariff.serviceCatalogId ? references.serviceLabelById.get(tariff.serviceCatalogId) : undefined;
    if (key === "customer") return tariff.customerId ? references.customerLabelById.get(tariff.customerId) : undefined;
    if (key === "origin") return tariff.origin || undefined;
    if (key === "validity") return formatValidity(tariff.validFrom, tariff.validTo);
    return undefined;
  }

  const columns: DenseColumn<TariffItem>[] = [
    {
      key: "service",
      header: "Serviço",
      sortable: true,
      sortValue: (tariff) => (tariff.serviceCatalogId ? references.serviceLabelById.get(tariff.serviceCatalogId) ?? "" : ""),
      render: renderService,
    },
    {
      key: "customer",
      header: "Cliente",
      sortable: true,
      sortValue: (tariff) => (tariff.customerId ? references.customerLabelById.get(tariff.customerId) ?? "" : ""),
      render: renderCustomer,
    },
    {
      key: "unitPrice",
      header: "Valor unitário",
      width: 150,
      sortable: true,
      align: "right",
      tabular: true,
      sortValue: (tariff) => tariff.unitPrice,
      render: (tariff) => <strong>{formatUnitPrice(tariff.unitPrice, tariff.currency)}</strong>,
    },
    {
      key: "origin",
      header: "Origem",
      sortable: true,
      sortValue: (tariff) => tariff.origin,
      render: (tariff) => tariff.origin || <span style={mutedStyle}>—</span>,
    },
    {
      key: "validity",
      header: "Vigência",
      sortable: true,
      tabular: true,
      sortValue: (tariff) => tariff.validFrom ?? "",
      render: (tariff) => formatValidity(tariff.validFrom, tariff.validTo),
    },
    {
      key: "isActive",
      header: "Ativa",
      width: 90,
      sortable: true,
      sortValue: (tariff) => getTariffActiveLabel(tariff.isActive),
      render: (tariff) => <Chip tone={getTariffActiveTone(tariff.isActive)}>{getTariffActiveLabel(tariff.isActive)}</Chip>,
    },
  ];

  const denseFilter = useCallback(
    (list: readonly TariffItem[], base: Parameters<typeof filterTariffs>[1]) => {
      const narrowed = filterTariffs(list, base);
      return pendingOnly ? narrowed.filter(isPendingService) : narrowed;
    },
    [pendingOnly],
  );
  const dense = useDenseList<TariffItem>({ items, columns, filter: denseFilter, defaultSort: { key: "unitPrice", dir: "asc" } });

  // A busca da sidebar usa a mesma janela, ordenação e filtros da lista; a escolha abre o detalhe.
  const { firstSearchPage, setSearch } = dense;
  const findInSidebar = useCallback((search: string) => firstSearchPage(search).map((item) => ({
    id: item.id,
    label: [(item.serviceCatalogId ? references.serviceLabelById.get(item.serviceCatalogId) : "Todos os serviços") ?? "Serviço sem descrição", formatUnitPrice(item.unitPrice, item.currency), item.origin].filter(Boolean).join(" · "),
    open: () => {
      setSearch(search);
      setExpandedId(item.id);
    },
  })), [firstSearchPage, setSearch, references.serviceLabelById]);
  usePaletteSource(can("tariffs:read") && !refused && source === "api" && !loading ? findInSidebar : null);
  const visibleColumns = narrow ? columns.filter((column) => !SECONDARY_COLUMNS.has(column.key)) : columns;

  // O cartão conta o que aparece ao clicar nele: mesma busca e mesma tabela.
  const counted = useMemo(() => filterTariffs(items, { search: dense.search, isActive: "all" }), [items, dense.search]);
  const cardFilter: TariffCardKey = pendingOnly ? "pending" : dense.status;

  const hasAnyFilter = dense.hasActiveFilters || pendingOnly || priceTableId !== "";

  // Um filtro de cartão por vez; `setStatus` já volta para a primeira página.
  function applyCardFilter(next: TariffCardKey) {
    setPendingOnly(next === "pending");
    setExpandedId(null);
    dense.setStatus(next === "pending" ? "all" : next);
  }

  const kpiCards = [
    { key: "all" as const, label: "Total de tarifas", hint: "todas as situações", value: counted.length, icon: Tags },
    { key: "active" as const, label: CARD_FILTER_LABEL.active, hint: "em uso", value: counted.filter((tariff) => tariff.isActive).length, icon: CircleCheck },
    { key: "inactive" as const, label: CARD_FILTER_LABEL.inactive, hint: "fora de uso", value: counted.filter((tariff) => !tariff.isActive).length, icon: CircleOff },
    { key: "pending" as const, label: CARD_FILTER_LABEL.pending, hint: "sem serviço escolhido", value: counted.filter(isPendingService).length, icon: TriangleAlert },
  ];

  const header = (
    <PageHeader
      kicker="Cadastros"
      title="Tarifas"
      subtitle="Itens de preço das tabelas de valores — serviço, cliente, valor unitário, origem e vigência."
      actions={
        refused ? undefined : (
          <>
            {canCreate ? (
              <Button type="button" onClick={openCreate}>
                <Plus size={16} aria-hidden /> Nova tarifa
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
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem acesso às tarifas. Peça ao administrador da organização." />
      </section>
    );
  }

  return (
    <section className="page-stack work-orders-page">
      {header}

      {kept ? <StaleDataBanner lastUpdatedAt={kept.at} onRetry={() => void refresh()} /> : null}

      <div className="pat-kpi-row pat-kpi-row--4" aria-busy={loading || undefined}>
        {kpiCards.map((card) => {
          const pressed = cardFilter === card.key;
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
              onClick={() => applyCardFilter(card.key === "all" || pressed ? "all" : card.key)}
            />
          );
        })}
      </div>

      <Card
        title="Tarifas cadastradas"
        action={
          <span style={countStyle}>
            {dense.total} registro(s)
            {truncated ? ` · janela: primeiras ${items.length} de ${total}` : ""}
          </span>
        }
      >
        <FilterChip label={cardFilter === "all" ? null : CARD_FILTER_LABEL[cardFilter]} onClear={() => applyCardFilter("all")} />
      <FilterChip label={dense.search.trim() ? `Busca: ${dense.search.trim()}` : null} onClear={() => { dense.setSearch(""); setExpandedId(null); }} />

        <div style={filterRowStyle}>
          <span style={filterLabelStyle}>Tabela de Valores</span>
          <div style={selectWrapStyle}>
            <Select aria-label="Filtrar por Tabela de Valores" value={priceTableId} onChange={(event) => setPriceTableId(event.target.value)}>
              <option value="">Todas as tabelas</option>
              {references.priceTables.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </Select>
          </div>
        </div>

        {loading && items.length === 0 ? <Skeleton lines={5} /> : null}

        {!loading && unavailable ? (
          <StatePanel
            tone="error"
            embedded
            title="Não foi possível carregar as tarifas"
            detail={error ?? "Verifique a conexão e tente de novo."}
            actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />}
          />
        ) : null}

        {!loading && !unavailable && dense.total === 0 ? (
          <StatePanel
            tone="empty"
            embedded
            title="Nenhuma tarifa cadastrada"
            detail={hasAnyFilter ? "Ajuste a busca, a situação ou a Tabela de Valores para encontrar tarifas." : "Cadastre a primeira tarifa para precificar serviços e clientes."}
          />
        ) : null}

        {dense.total > 0 ? (
          <>
            <DenseTable
              rows={dense.visibleItems}
              keyForRow={(tariff) => tariff.id}
              columns={visibleColumns}
              sort={dense.sort}
              onSort={dense.toggleSort}
              cellTitle={cellTitle}
              onRowClick={(tariff) => setExpandedId((current) => (current === tariff.id ? null : tariff.id))}
              expandedKey={expandedId}
              renderDetail={(tariff) => (
                <TariffDetail
                  tariff={tariff}
                  service={renderService(tariff)}
                  customer={renderCustomer(tariff)}
                  priceTable={references.priceTables.find((option) => option.id === tariff.priceTableId)?.label}
                  canUpdate={canUpdate}
                  onEdit={() => openEdit(tariff)}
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
        <TariffFormModal
          key={editing?.id ?? "new"}
          tariff={editing}
          context={context}
          priceTables={references.priceTables}
          services={references.services}
          customers={references.customers}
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
function TariffDetail({
  tariff,
  service,
  customer,
  priceTable,
  canUpdate,
  onEdit,
}: {
  readonly tariff: TariffItem;
  readonly service: ReactNode;
  readonly customer: ReactNode;
  readonly priceTable: string | undefined;
  readonly canUpdate: boolean;
  readonly onEdit: () => void;
}) {
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid" style={detailGridStyle}>
        <div className="pat-ab-detail-col">
          <DetailProp label="Nome">{tariff.name ?? "Sem nome"}</DetailProp>
          <DetailProp label="Tabela de Valores">{priceTable ?? "—"}</DetailProp>
          <DetailProp label="Serviço">{service}</DetailProp>
          <DetailProp label="Cliente">{customer}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Valor unitário">{formatUnitPrice(tariff.unitPrice, tariff.currency)}</DetailProp>
          <DetailProp label="Cobrança">{BILLING_MODE_OPTIONS.find((option) => option.value === tariff.billingMode)?.label ?? "Não informada"}</DetailProp>
          <DetailProp label="Vigência">{formatValidity(tariff.validFrom, tariff.validTo)}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Origem">{tariff.origin || "—"}</DetailProp>
          <DetailProp label="Regra">{tariff.rule ?? "Sem regra"}</DetailProp>
          <DetailProp label="Situação">{getTariffActiveLabel(tariff.isActive)}</DetailProp>
          <DetailProp label="Cadastrada em">{formatTariffDate(tariff.createdAt)}</DetailProp>
        </div>
      </div>
      {canUpdate ? (
        <div className="pat-ab-detail-actions">
          <Button type="button" size="sm" variant="secondary" style={touchTarget} aria-label={`Editar tarifa ${tariff.origin || tariff.id}`} onClick={onEdit}>
            <Pencil size={14} aria-hidden /> Editar
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export default TarifasPage;
