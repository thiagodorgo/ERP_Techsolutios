import { Ban, CheckCircle2, FileWarning, Pencil, Plus, RotateCcw, ShieldCheck } from "lucide-react";
import type { CSSProperties } from "react";
import { useEffect, useMemo, useState } from "react";

import { ProportionBars } from "../../../../components/charts/ProportionBars";
import { usePaletteSource } from "../../../../components/command-palette/sources";
import type { DenseColumn } from "../../../../components/dense-list";
import { DenseListPagination, DenseTable, DENSE_LIST_FETCH_LIMIT, sortItems, useDenseList } from "../../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill } from "../../../../components/patterns";
import { Alert, Button, Card, Chip, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useKeptList } from "../../../../hooks/useKeptList";
import { ApiError } from "../../../../services/api/client";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { ServiceFormModal } from "../components/ServiceFormModal";
import {
  filterServiceItems,
  formatBRL,
  formatDuration,
  formatServiceDate,
  getMissingServiceFields,
  getPricingModeLabel,
  getServiceStatusLabel,
  getServiceStatusOptionLabel,
  getServiceStatusTone,
  getServiceTypeLabel,
} from "../service-catalog.adapter";
import { updateServiceItem } from "../service-catalog.service";
import type { ServiceCatalogFilters, ServiceCatalogStatusFilter, ServiceItem } from "../service-catalog.types";
import { useServiceCatalog } from "../useServiceCatalog";
import { useNarrowScreen } from "../../price-tables/useNarrowScreen";

// Lista de "Serviços" (Catálogo de Serviço) — ligada ao endpoint real /api/v1/service-catalog.
// Carrega a janela de trabalho (limit) uma vez; busca/ordenação/paginação são client-side.
const STABLE_FILTERS: ServiceCatalogFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };

const STATUS_TABS: readonly { value: ServiceCatalogStatusFilter; label: string }[] = [
  { value: "all", label: "Todos" },
  { value: "active", label: "Ativos" },
  { value: "inactive", label: "Inativos" },
];

// Filtro ligado por um indicador ou por uma barra do gráfico; Ativos e Inativos usam a situação da própria lista.
type ListFilter = { readonly kind: "custody" | "incomplete" } | { readonly kind: "category"; readonly key: string };

const NO_CATEGORY = "sem-categoria";
const STATUS_CARD_LABEL: Record<ServiceCatalogStatusFilter, string | null> = { all: null, active: "Ativos", inactive: "Inativos" };
// O indicador ligado fica marcado à vista: borda e selo (a biblioteca só publica `aria-pressed`).
const PRESSED_BORDER = "var(--color-status-info)";
const PRESSED_TAG = { label: "Filtro ligado", bg: "var(--surface-panel-muted)", fg: "var(--color-status-info)" };
// Painel estreito: só a tabela rola para o lado, sem apagar a coluna de texto (mesmo padrão de Processos e Reboques).
const tableScrollStyle: CSSProperties = { overflowX: "auto", contain: "inline-size" };
const tableWidthStyle: CSSProperties = { minWidth: 780 };
const descriptionStyle: CSSProperties = { whiteSpace: "pre-wrap", overflowWrap: "anywhere" };
const countStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };

// A mesma categoria digitada com caixa ou espaço diferentes é um grupo só.
function categoryKey(service: ServiceItem): string {
  return service.category?.trim().toLocaleLowerCase("pt-BR") || NO_CATEGORY;
}

export function ServicosPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const { items: fetched, pagination, hasActiveCustodyLink, source, refused, loading, error, refresh, discardPending } = useServiceCatalog(STABLE_FILTERS);
  // WS-UI-REFRESH — o sistema recarrega sozinho em segundo plano (sem botão "Atualizar").
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });

  const [editing, setEditing] = useState<ServiceItem | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  // "Reativar" recusado por cadastro incompleto abre a edição, já dizendo o que falta.
  const [reactivating, setReactivating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // Serviço que cobra a diária de algum perfil: antes de desativar, troca-se o serviço no perfil.
  const [usedAsDaily, setUsedAsDaily] = useState(false);
  const [listFilter, setListFilter] = useState<ListFilter | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  // Se uma atualização falha, a tela mantém a última leitura boa DESTA organização (a falha devolve lista vazia).
  const scope = `${activeContext?.tenantId ?? ""}|${activeContext?.branchId ?? ""}`;
  const { rows: items, total, kept, unavailable, applySaved } = useKeptList({ items: fetched, total: pagination.total, failed: source === "fallback", scope });
  // Sem dado (erro ou primeira carga) o indicador mostra "—", nunca um zero fingido.
  const noData = unavailable || (loading && items.length === 0);
  const truncated = total > items.length;

  // O servidor recusou a leitura: nada do que estava na tela fica, nem reabre sozinho se o acesso voltar.
  useEffect(() => {
    if (!refused) return;
    setExpandedId(null);
    setModalOpen(false);
    setEditing(null);
    setActionError(null);
    setUsedAsDaily(false);
  }, [refused]);

  const canRead = can("service_catalog:read") && !refused;
  const canCreate = can("service_catalog:create");
  const canUpdate = can("service_catalog:update");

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
    setReactivating(false);
    setEditing(null);
    setModalOpen(true);
  }

  function openEdit(service: ServiceItem) {
    setReactivating(false);
    setEditing(service);
    setModalOpen(true);
  }

  function closeModal() {
    setModalOpen(false);
    setEditing(null);
  }

  // O que o servidor devolveu ao gravar entra na lista na hora: se a recarga falhar, a edição não se desfaz na tela.
  function keepSaved(saved: ServiceItem | null | undefined) {
    discardPending();
    applySaved(saved ?? undefined);
  }

  async function toggleActive(service: ServiceItem) {
    setBusyId(service.id);
    setActionError(null);
    setUsedAsDaily(false);
    try {
      keepSaved(await updateServiceItem(context, service.id, { isActive: !service.isActive }));
      await refresh();
    } catch (cause) {
      const incomplete = cause instanceof ApiError && (cause.reason === "service_incomplete" || cause.reason === "service_is_vehicle_required");
      if (incomplete && !service.isActive) {
        setEditing(service);
        setReactivating(true);
        setModalOpen(true);
      } else if (cause instanceof ApiError && cause.reason === "service_used_as_daily") {
        setActionError(cause.message);
        setUsedAsDaily(true);
      } else {
        setActionError(`Não foi possível ${service.isActive ? "desativar" : "reativar"} o serviço ${service.name}. Tente novamente.`);
        void refresh(true); // a resposta pode ter se perdido depois de gravar
      }
    } finally {
      setBusyId(null);
    }
  }

  const columns: DenseColumn<ServiceItem>[] = [
    { key: "name", header: "Nome", sortable: true, sortValue: (service) => service.name, render: (service) => <strong>{service.name}</strong> },
    { key: "category", header: "Categoria", sortable: true, sortValue: (service) => service.category, render: (service) => service.category ?? "—" },
    {
      key: "custody",
      header: "Abre custódia",
      sortable: true,
      sortValue: (service) => service.custodyProfileName ?? "",
      render: (service) => (service.custodyProfileName ? service.custodyProfileName : "Não abre custódia"),
    },
    {
      key: "duration",
      header: "Duração",
      sortable: true,
      width: 96,
      align: "right",
      tabular: true,
      sortValue: (service) => service.estimatedDurationMinutes,
      render: (service) => formatDuration(service.estimatedDurationMinutes),
    },
    {
      key: "basePrice",
      header: "Preço base",
      sortable: true,
      width: 124,
      align: "right",
      tabular: true,
      sortValue: (service) => service.basePrice,
      render: (service) => formatBRL(service.basePrice),
    },
    {
      key: "status",
      header: "Situação",
      sortable: true,
      width: 104,
      sortValue: (service) => getServiceStatusLabel(service.isActive),
      render: (service) =>
        service.isActive ? (
          <StatusPill sm label={getServiceStatusLabel(true)} bg="var(--ps-ok-fundo)" fg="var(--ps-ok)" dot="var(--ps-ok)" />
        ) : (
          <StatusPill sm label={getServiceStatusLabel(false)} bg="var(--ps-superficie-2)" fg="var(--ps-texto-mudo)" dot="var(--ps-texto-mudo)" />
        ),
    },
  ];

  // Texto inteiro ao passar o mouse na célula que corta.
  function cellTitle(service: ServiceItem, key: string): string | undefined {
    if (key === "name") return service.name;
    if (key === "category") return service.category ?? undefined;
    if (key === "custody") return service.custodyProfileName ?? "Não abre custódia";
    return undefined;
  }

  const baseItems = useMemo(
    () =>
      items.filter((service) => {
        if (!listFilter) return true;
        if (listFilter.kind === "category") return categoryKey(service) === listFilter.key;
        if (listFilter.kind === "custody") return Boolean(service.custodyProfileName);
        return getMissingServiceFields(service).length > 0;
      }),
    [items, listFilter],
  );

  const narrow = useNarrowScreen();
  // CA-I: na janela estreita, a coluna que também está no detalhe sai da linha.
  const tight = useNarrowScreen("(max-width: 800px)");
  const dense = useDenseList<ServiceItem>({ items: baseItems, columns, filter: filterServiceItems, defaultSort: { key: "name", dir: "asc" } });

  const paletteSource = (search: string) =>
    sortItems(filterServiceItems(baseItems, { search, isActive: dense.status }), columns, dense.sort)
      .slice(0, dense.pageSize)
      .map((item) => ({
        id: item.id,
        label: item.name,
        open: () => {
          dense.setSearch(search);
          setExpandedId(item.id);
        },
      }));
  usePaletteSource(canRead ? paletteSource : null);

  const categories = useMemo(() => {
    const groups = new Map<string, { key: string; label: string; value: number }>();
    for (const service of items) {
      const key = categoryKey(service);
      const group = groups.get(key) ?? { key, label: service.category?.trim() || "Sem categoria", value: 0 };
      groups.set(key, { ...group, value: group.value + 1 });
    }
    return [...groups.values()].sort((a, b) => b.value - a.value || a.label.localeCompare(b.label, "pt-BR"));
  }, [items]);

  // Cartão e barra ligam um filtro por vez; a busca continua valendo. Trocar a situação volta para a primeira página.
  function applyFilter(next: ListFilter | null, status: ServiceCatalogStatusFilter = "all") {
    setListFilter(next);
    setExpandedId(null);
    dense.setStatus(status);
  }

  function toggleStatus(status: ServiceCatalogStatusFilter) {
    applyFilter(null, !listFilter && dense.status === status ? "all" : status);
  }

  function toggleKind(kind: "custody" | "incomplete") {
    applyFilter(listFilter?.kind === kind ? null : { kind });
  }

  const kpiCards = [
    {
      label: "Ativos",
      hint: "disponíveis para uso",
      value: items.filter((service) => service.isActive).length,
      icon: CheckCircle2,
      iconBg: "var(--ps-ok-fundo)",
      iconColor: "var(--ps-ok)",
      pressed: !listFilter && dense.status === "active",
      onClick: () => toggleStatus("active"),
    },
    {
      label: "Inativos",
      hint: "desativados",
      value: items.filter((service) => !service.isActive).length,
      icon: Ban,
      iconBg: "var(--ps-superficie-2)",
      iconColor: "var(--text-secondary)",
      pressed: !listFilter && dense.status === "inactive",
      onClick: () => toggleStatus("inactive"),
    },
    {
      label: "Abrem custódia",
      hint: "ligados a um perfil",
      value: items.filter((service) => Boolean(service.custodyProfileName)).length,
      icon: ShieldCheck,
      iconBg: "var(--surface-panel-muted)",
      iconColor: "var(--color-status-info)",
      pressed: listFilter?.kind === "custody",
      onClick: () => toggleKind("custody"),
    },
    {
      label: "Cadastro incompleto",
      hint: "falta completar",
      value: items.filter((service) => getMissingServiceFields(service).length > 0).length,
      icon: FileWarning,
      iconBg: "var(--ps-aviso-fundo)",
      iconColor: "var(--ps-aviso)",
      pressed: listFilter?.kind === "incomplete",
      onClick: () => toggleKind("incomplete"),
    },
  ] as const;

  const listFilterLabel = !listFilter
    ? null
    : listFilter.kind === "category"
      ? (categories.find((category) => category.key === listFilter.key)?.label ?? "Categoria sem serviços")
      : listFilter.kind === "custody"
        ? "Abrem custódia"
        : "Cadastro incompleto";
  const filterLabel = [listFilterLabel, STATUS_CARD_LABEL[dense.status]].filter(Boolean).join(" · ") || null;
  const narrowed = Boolean(listFilter) || dense.hasActiveFilters;
  const windowNote = truncated ? `nos primeiros ${items.length} de ${total}` : null;

  const header = (
    <PageHeader
      kicker="Cadastros"
      title="Serviços"
      subtitle="Catálogo de Serviços da organização — nome, categoria, duração estimada e preço base."
      actions={
        canRead && canCreate ? (
          <button type="button" className="pat-btn pat-btn--primary" onClick={openCreate}>
            <Plus size={15} aria-hidden /> Novo serviço
          </button>
        ) : undefined
      }
    />
  );

  if (!canRead) {
    return (
      <section className="page-stack work-orders-page">
        {header}
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem acesso ao catálogo de serviços. Peça ao administrador da organização." />
      </section>
    );
  }

  return (
    <section className="page-stack work-orders-page">
      {header}

      {kept ? <StaleDataBanner lastUpdatedAt={kept.at} onRetry={() => void refresh()} /> : null}

      {!loading && source !== "fallback" && !hasActiveCustodyLink ? (
        <Alert title="Nenhum serviço abre custódia" tone="warning">
          O portal do órgão não abre chamados até um serviço abrir custódia.
        </Alert>
      ) : null}

      {actionError ? (
        <Alert title="Ação não concluída" tone="danger">
          {actionError}{" "}
          {usedAsDaily && can("jurisdiction:read") ? <a className="pat-link" href="/patios/perfis">Abrir Perfis Normativos</a> : null}
        </Alert>
      ) : null}

      <div className="pat-kpi-row pat-kpi-row--4" aria-busy={loading || undefined}>
        {kpiCards.map((card) => (
          <KpiStatCard
            key={card.label}
            icon={card.icon}
            iconBg={card.iconBg}
            iconColor={card.iconColor}
            value={noData ? "—" : card.value.toLocaleString("pt-BR")}
            label={card.label}
            hint={noData ? "sem dado agora" : truncated ? `nos primeiros ${items.length}` : card.hint}
            pressed={card.pressed}
            border={card.pressed ? PRESSED_BORDER : undefined}
            tag={card.pressed ? PRESSED_TAG : undefined}
            onClick={card.onClick}
          />
        ))}
      </div>

      {items.length > 0 ? (
        <Card title="Serviços por categoria" action={windowNote ? <span style={countStyle}>{windowNote}</span> : undefined}>
          <ProportionBars
            ariaLabel="Serviços por categoria"
            pressedKey={listFilter?.kind === "category" ? listFilter.key : null}
            onSelect={(key) => applyFilter(listFilter?.kind === "category" && listFilter.key === key ? null : { kind: "category", key })}
            items={categories.map((category) => ({ ...category, displayValue: category.value.toLocaleString("pt-BR"), color: "var(--color-status-info)" }))}
          />
        </Card>
      ) : null}

      <FilterChip label={dense.search ? `Busca: ${dense.search}` : null} onClear={() => { dense.setSearch(""); setExpandedId(null); }} />
      <FilterChip label={filterLabel} onClear={() => applyFilter(null)} />

      <Card
        title="Serviços cadastrados"
        action={
          <span style={countStyle}>
            {dense.total} registro(s)
            {windowNote ? ` · ${windowNote}` : ""}
          </span>
        }
      >
        <div className="pat-os-tabs" role="tablist" aria-label="Filtrar serviços por situação">
          {STATUS_TABS.map((tab) => (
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

        {!loading && unavailable ? (
          <StatePanel
            tone="error"
            embedded
            title="Não foi possível carregar os serviços"
            detail={error ?? "Verifique a conexão e tente de novo."}
            actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />}
          />
        ) : null}

        {!loading && !unavailable && dense.total === 0 ? (
          <StatePanel
            tone="empty"
            embedded
            title={narrowed ? "Nenhum serviço neste filtro" : "Nenhum serviço cadastrado"}
            detail={narrowed ? "Tire o filtro ou ajuste a busca para ver outros serviços." : "Cadastre o primeiro serviço para começar a operar."}
          />
        ) : null}

        {dense.total > 0 ? (
          <>
            <div style={tableScrollStyle}>
              <div style={narrow ? undefined : tableWidthStyle}>
                <DenseTable
                  rows={dense.visibleItems}
                  keyForRow={(service) => service.id}
                  columns={columns.filter((column) => !(narrow && (column.key === "custody" || column.key === "duration")) && !(tight && column.key === "category"))}
                  sort={dense.sort}
                  onSort={dense.toggleSort}
                  cellTitle={cellTitle}
                  onRowClick={(service) => setExpandedId((current) => (current === service.id ? null : service.id))}
                  expandedKey={expandedId}
                  renderDetail={(service) => (
                    <ServiceDetail
                      service={service}
                      canUpdate={canUpdate}
                      busy={busyId === service.id}
                      onEdit={() => openEdit(service)}
                      onToggle={() => void toggleActive(service)}
                    />
                  )}
                />
              </div>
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
        <ServiceFormModal
          key={editing?.id ?? "new"}
          service={editing}
          reactivating={reactivating}
          context={context}
          onClose={closeModal}
          onSaved={(saved) => {
            keepSaved(saved);
            closeModal();
            void refresh();
          }}
        />
      ) : null}
    </section>
  );
}

function ServiceDetail({
  service,
  canUpdate,
  busy,
  onEdit,
  onToggle,
}: {
  readonly service: ServiceItem;
  readonly canUpdate: boolean;
  readonly busy: boolean;
  readonly onEdit: () => void;
  readonly onToggle: () => void;
}) {
  const missing = getMissingServiceFields(service);
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <DetailProp label="Nome"><strong>{service.name}</strong></DetailProp>
          <DetailProp label="Categoria">{service.category ?? "—"}</DetailProp>
          <DetailProp label="Tipo de serviço">{getServiceTypeLabel(service.serviceType)}</DetailProp>
          <DetailProp label="É de veículo?">{service.isVehicleService === null ? "—" : service.isVehicleService ? "Sim" : "Não"}</DetailProp>
          <DetailProp label="Abre custódia">{service.custodyProfileName ?? "Não abre custódia"}</DetailProp>
          <DetailProp label="Endereço de destino">{service.requiresDestination ? "Obrigatório" : "Opcional"}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Situação"><Chip tone={getServiceStatusTone(service.isActive)}>{getServiceStatusLabel(service.isActive)}</Chip></DetailProp>
          <DetailProp label="Status">{getServiceStatusOptionLabel(service.status)}</DetailProp>
          <DetailProp label="Forma de preço">{getPricingModeLabel(service.pricingMode)}</DetailProp>
          <DetailProp label="Preço base">{formatBRL(service.basePrice)}</DetailProp>
          <DetailProp label="Duração">{formatDuration(service.estimatedDurationMinutes)}</DetailProp>
          <DetailProp label="Criado em">{formatServiceDate(service.createdAt)}</DetailProp>
          <DetailProp label="Atualizado em">{formatServiceDate(service.updatedAt)}</DetailProp>
        </div>
      </div>
      <DetailProp label="Descrição">
        <span style={descriptionStyle}>{service.description ?? "—"}</span>
      </DetailProp>
      {missing.length > 0 ? <DetailProp label="Falta completar">{missing.join(", ")}</DetailProp> : null}
      {canUpdate ? (
        <div className="pat-ab-detail-actions">
          <Button type="button" size="sm" variant="secondary" aria-label={`Editar ${service.name}`} onClick={onEdit}>
            <Pencil size={14} aria-hidden /> Editar
          </Button>
          <Button
            type="button"
            size="sm"
            variant={service.isActive ? "danger" : "secondary"}
            disabled={busy}
            aria-label={service.isActive ? `Desativar ${service.name}` : `Reativar ${service.name}`}
            onClick={onToggle}
          >
            {service.isActive ? <Ban size={14} aria-hidden /> : <RotateCcw size={14} aria-hidden />}
            {service.isActive ? "Desativar" : "Reativar"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export default ServicosPage;
