import { useCompactOperationalTable } from "../../../../hooks/useCompactOperationalTable";
import { AlertTriangle, CalendarX, CheckCircle2, Clock, List, PauseCircle, Pencil, Plus, RefreshCw, ShieldAlert, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";

import { usePaletteSource } from "../../../../components/command-palette/sources";
import type { DenseColumn } from "../../../../components/dense-list";
import { DENSE_LIST_FETCH_LIMIT, DenseListPagination, DenseTable, useDenseList } from "../../../../components/dense-list";
import { ColumnBars, type ColumnBarsItem } from "../../../../components/charts";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Button, Card, Chip, Skeleton } from "../../../../components/ui";
import { createLatestRequestGate } from "../../../../hooks/latestRequestGate";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { useNarrowScreen } from "../../../registry/price-tables/useNarrowScreen";
import { useSuppliers } from "../../../registry/suppliers/useSuppliers";
import type { SuppliersFilters } from "../../../registry/suppliers/suppliers.types";
import { useYards } from "../../../patios/yards/useYards";
import type { YardsFilters } from "../../../patios/yards/yards.types";
import {
  addDays,
  authorizationDay,
  AUTHORIZATION_URL_VALUES,
  authorizationUrlValue,
  businessToday,
  describeReboqueError,
  formatAuthorizationDay,
  formatReboqueDate,
  getAuthorizationLabel,
  getAuthorizationTone,
  getReboqueStatusLabel,
  getReboqueStatusTone,
  isStaleRenewal,
  reboqueMissingFields,
} from "../reboques.adapter";
import { getReboque, getReboqueOwnerName, renewReboqueAuthorization } from "../reboques.service";
import { getProviderVehicleKindLabel } from "../reboques.types";
import type { ReboqueAuthorizationFilter, ReboqueItem, ReboquesApiContext, ReboquesFilters } from "../reboques.types";
import { ReboqueFormModal } from "../components/ReboqueFormModal";
import { useReboqueAuthorizationBlocks, useReboques } from "../useReboques";

// Filtros estáveis: a busca e a paginação client-side vivem na dense-list; o backend recebe só a
// janela (`limit`). Espelha o padrão dos Cadastros irmãos (Fornecedores / Credenciais).
const STABLE_FILTERS: ReboquesFilters = { search: "", limit: DENSE_LIST_FETCH_LIMIT };
const STABLE_SUPPLIER_FILTERS: SuppliersFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };
const STABLE_YARD_FILTERS: YardsFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };
type SummaryFilter = "all" | "active" | "inactive" | "incomplete";

const AUTHORIZATION_FILTER_LABELS: Record<ReboqueAuthorizationFilter, string> = {
  valid: "Vigente",
  expiring: "Vencendo",
  expired: "Vencida",
  none: "Sem autorização",
};
// O cartão concorda com o número: 1 vigente / 5 vigentes, 1 vencida / 2 vencidas ("vencendo" não muda; sem número, plural).
function blockLabel(filter: ReboqueAuthorizationFilter, value: number | null): string {
  if (value === 1 && filter === "valid") return "Vigente";
  if (value === 1 && filter === "expired") return "Vencida";
  if (filter === "valid") return "Vigentes";
  if (filter === "expired") return "Vencidas";
  return AUTHORIZATION_FILTER_LABELS[filter];
}
const SUMMARY_FILTER_LABELS: Record<Exclude<SummaryFilter, "all">, string> = { active: "Ativos", inactive: "Inativos", incomplete: "Falta completar" };
const CHART_DAYS = 7;
const AUTHORIZATION_BLOCK_META = {
  valid: { icon: ShieldCheck, bg: "var(--ps-ok-fundo)", fg: "var(--ps-ok)", hint: "autorizado além de 2 dias" },
  expiring: { icon: Clock, bg: "var(--ps-aviso-fundo)", fg: "var(--ps-aviso)", hint: "vence em até 2 dias" },
  expired: { icon: CalendarX, bg: "var(--ps-perigo-fundo)", fg: "var(--ps-perigo)", hint: "não pode retirar veículo" },
  none: { icon: ShieldAlert, bg: "var(--ps-perigo-fundo)", fg: "var(--ps-perigo)", hint: "informe a data para liberar" },
} as const;

export function ReboquesPage() {
  const { can } = usePermissions();
  const canRead = can("provider_vehicles:read");
  const canCreate = can("provider_vehicles:create");
  const canUpdate = can("provider_vehicles:update");
  const { session } = useAuth();
  const { activeContext } = useTenantContext();

  // O filtro de validade mora no endereço (`?autorizacao=sem|vencendo|vencida|vigente`): é o link do aviso e do balcão.
  const [searchParams, setSearchParams] = useSearchParams();
  const authorizationFilter: ReboqueAuthorizationFilter | null = AUTHORIZATION_URL_VALUES[searchParams.get("autorizacao") ?? ""] ?? null;

  const { items, pagination, loading, error, lastUpdatedAt, refresh } = useReboques(STABLE_FILTERS);
  const serverFilters = useMemo<ReboquesFilters>(
    () => ({ search: "", limit: DENSE_LIST_FETCH_LIMIT, isActive: true, ...(authorizationFilter ? { authorization: authorizationFilter } : {}) }),
    [authorizationFilter],
  );
  // Com um bloco de validade selecionado a lista vem JÁ filtrada do servidor (a janela de 100 não esconde ninguém).
  const filtered = useReboques(serverFilters, { enabled: authorizationFilter !== null });
  const authorizationBlocks = useReboqueAuthorizationBlocks();
  const suppliers = useSuppliers(STABLE_SUPPLIER_FILTERS, { allPages: true });
  const yards = useYards(STABLE_YARD_FILTERS);

  const [foundId, setFoundId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const detailId = useRef(expandedId);
  detailId.current = expandedId;
  const [authorizationOpen, setAuthorizationOpen] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ReboqueItem | null>(null);
  const [summaryFilter, setSummaryFilter] = useState<SummaryFilter>("all");
  const [details, setDetails] = useState<Record<string, ReboqueItem>>({});
  const [detailLoad, setDetailLoad] = useState<Record<string, "loading" | "ready" | "error">>({});
  const [dayFilter, setDayFilter] = useState<string | null>(null);
  // A renovação em voo e o erro dela pertencem a UM reboque (id) e a uma organização: o detalhe de outra linha não os herda.
  const [renewState, setRenewState] = useState<{ readonly id: string; readonly pending: boolean; readonly error: string | null } | null>(null);
  // Só a edição pedida por último abre o formulário; detalhe lido antes de uma gravação não volta para a tela.
  const editRequest = useRef(createLatestRequestGate()).current;
  const savedVersion = useRef(0);
  const [editError, setEditError] = useState(false);
  const tenantId = activeContext?.tenantId ?? "";
  const tenantRef = useRef(tenantId);
  tenantRef.current = tenantId;
  const lastTenant = useRef(tenantId);
  useEffect(() => {
    if (lastTenant.current === tenantId) return;
    // Outra organização na mesma sessão: nada da anterior fica de pé (detalhe aberto, cache de detalhes, pop-up, filtros locais).
    lastTenant.current = tenantId;
    setFoundId(null);
    setExpandedId(null);
    setModalOpen(false);
    setEditing(null);
    setDetails({});
    setDetailLoad({});
    setDayFilter(null);
    setSummaryFilter("all");
    setRenewState(null);
    setEditError(false);
    editRequest.invalidate();
  }, [tenantId, editRequest]);

  const supplierById = useMemo(() => new Map(suppliers.items.map((supplier) => [supplier.id, supplier.name])), [suppliers.items]);
  const supplierLabel = (item: ReboqueItem) => supplierById.get(item.supplierId ?? "") ?? (suppliers.error && item.supplierId ? "Não foi possível ler agora" : "—");
  const yardById = useMemo(() => new Map(yards.items.map((yard) => [yard.id, yard.name])), [yards.items]);
  const counts = useMemo(() => ({
    all: items.length,
    active: items.filter((item) => item.isActive).length,
    inactive: items.filter((item) => !item.isActive).length,
    incomplete: items.filter((item) => reboqueMissingFields(item).length > 0).length,
  }), [items]);
  const summarizedItems = useMemo(() => {
    if (authorizationFilter) return filtered.items;
    return items.filter((item) => {
      if (dayFilter) return item.isActive && authorizationDay(item.authorizedUntil) === dayFilter;
      if (summaryFilter === "active") return item.isActive;
      if (summaryFilter === "inactive") return !item.isActive;
      if (summaryFilter === "incomplete") return reboqueMissingFields(item).length > 0;
      return true;
    });
  }, [authorizationFilter, dayFilter, filtered.items, items, summaryFilter]);

  // Gráfico "Vencimentos nos próximos 7 dias": conta só reboque ativo e some quando o servidor tem mais reboques do que a
  // tela carregou (um número menor que o real seria pior que nenhum).
  const showExpiryChart = pagination.total <= items.length;
  const today = businessToday();
  const expiryColumns = useMemo<ColumnBarsItem[]>(() => Array.from({ length: CHART_DAYS }, (_, index) => {
    const day = addDays(today, index);
    const value = items.filter((item) => item.isActive && authorizationDay(item.authorizedUntil) === day).length;
    const label = index === 0 ? "hoje" : formatAuthorizationDay(day).slice(0, 5);
    return { key: day, label, ariaLabel: `${formatAuthorizationDay(day)}: ${value} reboque(s) vencem neste dia`, value, bars: [{ tone: index <= 2 ? "agenda-soon" as const : "agenda-later" as const, value }] };
  }), [items, today]);

  function setAuthorizationParam(next: ReboqueAuthorizationFilter | null) {
    const params = new URLSearchParams(searchParams);
    if (next) params.set("autorizacao", authorizationUrlValue(next));
    else params.delete("autorizacao");
    setSearchParams(params, { replace: true });
  }

  function selectAuthorization(next: ReboqueAuthorizationFilter | null) {
    setFoundId(null);
    setSummaryFilter("all");
    setDayFilter(null);
    setExpandedId(null);
    setAuthorizationParam(next);
  }

  function selectSummary(next: SummaryFilter) {
    setFoundId(null);
    setDayFilter(null);
    setExpandedId(null);
    setSummaryFilter(next);
    if (authorizationFilter) setAuthorizationParam(null);
  }

  function selectDay(day: string) {
    setFoundId(null);
    const next = dayFilter === day ? null : day;
    setExpandedId(null);
    setSummaryFilter("all");
    setDayFilter(next);
    if (authorizationFilter) setAuthorizationParam(null);
  }

  const activeFilterLabel = authorizationFilter
    ? AUTHORIZATION_FILTER_LABELS[authorizationFilter]
    : dayFilter
      ? `vencem em ${formatAuthorizationDay(dayFilter)}`
      : summaryFilter !== "all"
        ? SUMMARY_FILTER_LABELS[summaryFilter]
        : null;
  const anyFilter = activeFilterLabel !== null;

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

  const compactTable = useCompactOperationalTable();
  const narrowTable = useNarrowScreen("(max-width: 820px)");
  const columns: DenseColumn<ReboqueItem>[] = [
    { key: "plate", header: "Placa", width: "96px", sortable: true, sortValue: (item) => item.plate, render: (item) => <strong title={item.plate}>{item.plate}</strong> },
    { key: "kind", header: "Tipo", width: "64px", sortable: true, sortValue: (item) => getProviderVehicleKindLabel(item.kind), render: (item) => <span title={getProviderVehicleKindLabel(item.kind)}>{getProviderVehicleKindLabel(item.kind)}</span> },
    { key: "isActive", header: "Situação", width: "104px", sortable: true, sortValue: (item) => (item.isActive ? 1 : 0), render: (item) => <Chip tone={getReboqueStatusTone(item.isActive)}>{getReboqueStatusLabel(item.isActive)}</Chip> },
    ...(!compactTable ? [
      { key: "supplier", header: "Fornecedor", width: "140px", sortable: true, sortValue: (item: ReboqueItem) => supplierById.get(item.supplierId ?? "") ?? "", render: (item: ReboqueItem) => <span title={supplierById.get(item.supplierId ?? "")}>{supplierLabel(item)}</span> },
    ] : []),
    { key: "authorizedUntil", header: "Autorizado até", width: "100px", sortable: true, sortValue: (item) => authorizationDay(item.authorizedUntil) ?? "", render: (item) => <span>{formatAuthorizationDay(item.authorizedUntil)}</span> },
    { key: "authorization", header: "Autorização", width: "142px", sortable: true, sortValue: (item) => getAuthorizationLabel(item.authorizationStatus), render: (item) => (item.isActive ? <Chip tone={getAuthorizationTone(item.authorizationStatus)}>{getAuthorizationLabel(item.authorizationStatus)}</Chip> : <Chip>Inativo</Chip>) },
  ];

  const visibleColumns = narrowTable ? columns.filter(({ key }) => key !== "kind" && key !== "isActive") : columns;

  const foundItem = summarizedItems.find((item) => item.id === foundId);
  const searchLabel = useCallback((item: ReboqueItem) =>
    [item.plate, getProviderVehicleKindLabel(item.kind), supplierById.get(item.supplierId ?? "")]
      .filter(Boolean)
      .join(" · "),
  [supplierById]);

  const dense = useDenseList({
    items: foundItem ? [foundItem] : summarizedItems,
    sourceTotal: foundItem || dayFilter || summaryFilter !== "all" ? null : authorizationFilter ? filtered.pagination.total : pagination.total,
    columns,
    filter: (source, values) => {
      const query = values.search.toLocaleLowerCase("pt-BR").trim();
      return source.filter((item) => searchLabel(item).toLocaleLowerCase("pt-BR").includes(query));
    },
    defaultSort: { key: "plate", dir: "asc" },
  });

  // Com um bloco de validade selecionado, carregando e erro são os da lista FILTRADA (a geral pode estar boa).
  const listLoading = authorizationFilter ? filtered.loading : loading;
  const listError = authorizationFilter ? filtered.error : error;
  const listStale = Boolean(listError && summarizedItems.length > 0);
  const stale = Boolean(error && items.length > 0);

  function openCreate() {
    editRequest.invalidate();
    setEditError(false);
    setEditing(null);
    setModalOpen(true);
  }

  const loadDetail = useCallback(async (item: ReboqueItem, force = false): Promise<ReboqueItem> => {
    const cached = details[item.id];
    if (cached && !force) return cached;
    const startedIn = tenantRef.current;
    const version = savedVersion.current;
    const isCurrent = () => tenantRef.current === startedIn && savedVersion.current === version;
    setDetailLoad((current) => ({ ...current, [item.id]: "loading" }));
    try {
      const detail = await getReboque(context, item.id);
      if (!detail) throw new Error("Detalhe indisponível.");
      if (isCurrent()) {
        setDetails((current) => ({ ...current, [item.id]: detail }));
        setDetailLoad((current) => ({ ...current, [item.id]: "ready" }));
      }
      return detail;
    } catch (cause) {
      if (isCurrent()) setDetailLoad((current) => ({ ...current, [item.id]: "error" }));
      throw cause;
    }
  }, [context, details]);

  function refreshAll() {
    void refresh();
    void filtered.refresh();
    void authorizationBlocks.refresh();
  }

  async function renew(item: ReboqueItem) {
    const startedIn = tenantRef.current;
    const sameTenant = () => tenantRef.current === startedIn;
    // Só mexe no estado se ele ainda é DESTE reboque (outra linha pode ter assumido enquanto a resposta vinha).
    const patch = (next: { readonly pending: boolean; readonly error: string | null }) => setRenewState((previous) => (previous === null || previous.id === item.id ? { id: item.id, ...next } : previous));
    setRenewState({ id: item.id, pending: true, error: null });
    try {
      const renewed = await renewReboqueAuthorization(context, item.id);
      if (!sameTenant()) return;
      if (renewed) setDetails((current) => ({ ...current, [item.id]: renewed }));
      patch({ pending: false, error: null });
      refreshAll();
    } catch (cause) {
      if (!sameTenant()) return;
      patch({ pending: false, error: describeReboqueError(cause, "Não foi possível renovar a autorização.") });
      // A validade mudou no meio: relê a linha para a tela mostrar a data de agora.
      if (isStaleRenewal(cause)) {
        try {
          const current = await getReboque(context, item.id);
          if (current && sameTenant()) setDetails((all) => ({ ...all, [item.id]: current }));
        } catch {
          // A mensagem acima já avisa; a lista é relida logo em seguida.
        }
        if (sameTenant()) refreshAll();
      }
    }
  }

  const toggleDetail = useCallback(async (item: ReboqueItem, keepOpen = false) => {
    // Abrir ou fechar a linha descarta o aviso de uma recusa antiga DESTE reboque; renovação em voo continua.
    setRenewState((previous) => (previous !== null && previous.id === item.id && !previous.pending ? null : previous));
    if (!keepOpen && expandedId === item.id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(item.id);
    try {
      await loadDetail(item);
    } catch {
      // O detalhe mostra a recusa e permite reler sem alterar a autorização.
    }
  }, [expandedId, loadDetail]);

  async function openEdit(item: ReboqueItem) {
    setEditError(false);
    const ticket = editRequest.begin();
    const startedIn = tenantRef.current;
    const isCurrent = () => editRequest.isLatest(ticket) && tenantRef.current === startedIn;
    try {
      const detail = await getReboque(context, item.id);
      if (!isCurrent() || detailId.current !== item.id) return;
      if (!detail) {
        setEditError(true);
        return;
      }
      setDetails((current) => ({ ...current, [item.id]: detail }));
      setEditing(detail);
      setModalOpen(true);
    } catch {
      if (isCurrent()) setEditError(true);
    }
  }

  const selectSearchResult = useRef<(item: ReboqueItem) => void>(() => undefined);
  const canSearch = canRead && can("screen:registry.providerVehicles") && Boolean(activeContext) && !listLoading && !listError;
  selectSearchResult.current = (item) => {
    if (!canSearch || !summarizedItems.some((row) => row.id === item.id)) return;
    setFoundId(item.id);
    dense.setSearch("");
    void toggleDetail(item, true);
  };
  const paletteSource = useCallback((query: string) => {
    const term = query.toLocaleLowerCase("pt-BR");
    return summarizedItems
      .filter((item) => item.plate && [searchLabel(item), item.trailerPlate, item.brand, item.model]
        .filter(Boolean).join(" ").toLocaleLowerCase("pt-BR").includes(term))
      .map((item) => ({
        id: item.id,
        label: searchLabel(item),
        open: () => {
          if (tenantRef.current === tenantId) selectSearchResult.current(item);
        },
      }));
  }, [searchLabel, summarizedItems, tenantId]);
  usePaletteSource(canSearch ? paletteSource : null);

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
        actions={canCreate ? (
          <button type="button" className="pat-btn pat-btn--primary" onClick={openCreate}>
            <Plus size={15} aria-hidden /> Novo reboque
          </button>
        ) : null}
      />
      {stale || listStale ? (
        <StaleDataBanner lastUpdatedAt={authorizationFilter ? filtered.lastUpdatedAt : lastUpdatedAt} onRetry={refreshAll} />
      ) : null}
      <div className="pat-kpi-row pat-kpi-row--4" role="group" aria-label="Cadastro" aria-busy={loading || undefined}>
        <KpiStatCard icon={List} iconBg="var(--surface-panel-muted)" iconColor="var(--color-status-info)" value={error && !items.length ? "—" : counts.all} label="Todos" hint="reboques cadastrados" pressed={!anyFilter} onClick={() => selectSummary("all")} />
        <KpiStatCard icon={CheckCircle2} iconBg="var(--ps-ok-fundo)" iconColor="var(--ps-ok)" value={error && !items.length ? "—" : counts.active} label="Ativos" hint="aptos para operação" pressed={!authorizationFilter && !dayFilter && summaryFilter === "active"} onClick={() => selectSummary(summaryFilter === "active" ? "all" : "active")} />
        <KpiStatCard icon={PauseCircle} iconBg="var(--ps-aviso-fundo)" iconColor="var(--ps-aviso)" value={error && !items.length ? "—" : counts.inactive} label="Inativos" hint="fora de operação" pressed={!authorizationFilter && !dayFilter && summaryFilter === "inactive"} onClick={() => selectSummary(summaryFilter === "inactive" ? "all" : "inactive")} />
        <KpiStatCard icon={AlertTriangle} iconBg="var(--ps-aviso-fundo)" iconColor="var(--ps-aviso)" value={error && !items.length ? "—" : counts.incomplete} label="Falta completar" hint="sem fornecedor, pátio ou validade" pressed={!authorizationFilter && !dayFilter && summaryFilter === "incomplete"} onClick={() => selectSummary(summaryFilter === "incomplete" ? "all" : "incomplete")} />
      </div>
      {showExpiryChart && !loading && !error && items.length > 0 ? (
        <Card title="Vencimentos nos próximos 7 dias" action={<span className="fleet-list-note">só reboques ativos · clique no dia para filtrar</span>}>
          <ColumnBars ariaLabel="Vencimentos nos próximos 7 dias" items={expiryColumns} pressedKey={dayFilter} onSelect={selectDay} />
        </Card>
      ) : null}
      <Card title="Reboques cadastrados" action={<span className="fleet-list-note">{dense.truncated ? `mostrando os primeiros ${summarizedItems.length} de ${dense.sourceTotal} — refine a busca` : `${dense.total} registro(s)`}</span>}>
        <Button size="sm" variant="secondary" aria-expanded={authorizationOpen} onClick={() => setAuthorizationOpen((open) => !open)}>Autorização de transporte</Button>
        {authorizationOpen && (
          <div className="pat-kpi-row pat-kpi-row--4" role="group" aria-label="Autorização de transporte (só reboques ativos)">
            {authorizationBlocks.blocks.map((block) => {
              const meta = AUTHORIZATION_BLOCK_META[block.filter];
              return (
                <KpiStatCard
                  key={block.filter}
                  icon={meta.icon}
                  iconBg={meta.bg}
                  iconColor={meta.fg}
                  value={block.value ?? "—"}
                  label={blockLabel(block.filter, block.value)}
                  hint={meta.hint}
                  pressed={authorizationFilter === block.filter}
                  onClick={() => selectAuthorization(authorizationFilter === block.filter ? null : block.filter)}
                />
              );
            })}
          </div>
        )}
        {editError ? <StatePanel embedded tone="error" title="Não foi possível abrir a edição" detail="Tente editar o reboque novamente." /> : null}
        <FilterChip label={foundItem?.plate ?? null} onClear={() => { setFoundId(null); setExpandedId(null); }} />
        <FilterChip label={dense.search ? `Busca: ${dense.search}` : null} onClear={() => dense.setSearch("")} />
        <FilterChip label={activeFilterLabel} onClear={() => (authorizationFilter ? selectAuthorization(null) : dayFilter ? selectDay(dayFilter) : selectSummary("all"))} />
        {listLoading && summarizedItems.length === 0 ? (
          <>
            <span className="sr-only">Carregando</span>
            <Skeleton lines={7} />
          </>
        ) : null}
        {!listLoading && listError && !listStale ? (
          <StatePanel embedded tone="error" title="Não foi possível carregar os reboques" detail={listError} actions={<StatePanelAction label="Tentar novamente" onClick={() => refreshAll()} />} />
        ) : null}
        {!listLoading && !listError && dense.total === 0 ? (
          <StatePanel embedded tone="empty" title={anyFilter ? "Nenhum reboque neste filtro" : "Nenhum reboque cadastrado"} detail={anyFilter ? "Selecione outro filtro." : "Cadastre o primeiro reboque da frota."} />
        ) : null}
        {dense.total > 0 ? (
          <>
            <div className="reboques-table-scroll">
            <DenseTable
              rows={dense.visibleItems}
              keyForRow={(item) => item.id}
              columns={visibleColumns}
              sort={dense.sort}
              onSort={dense.toggleSort}
              onRowClick={(item) => void toggleDetail(item)}
              expandedKey={expandedId}
              detailColumnWidth={27}
              renderDetail={(item) => detailLoad[item.id] === "error" ? (
                <StatePanel embedded tone="error" title="Não foi possível carregar o detalhe" detail="Tente novamente para consultar os dados completos do reboque." actions={<StatePanelAction label="Tentar novamente" onClick={() => void loadDetail(item, true).catch(() => undefined)} />} />
              ) : detailLoad[item.id] === "loading" ? (
                <div className="pat-ab-detail-content">
                  <div role="status" aria-label="Carregando detalhe"><Skeleton lines={4} /></div>
                  {/* Editar espera a mesma leitura: não precisa esperar o detalhe aparecer. */}
                  {canUpdate ? <div className="pat-ab-detail-actions"><Button size="sm" variant="secondary" onClick={() => void openEdit(item)}><Pencil size={14} aria-hidden /> Editar</Button></div> : null}
                </div>
              ) : <ReboqueDetail item={details[item.id] ?? item} supplierName={supplierLabel(details[item.id] ?? item)} yardName={yardById.get((details[item.id] ?? item).yardId ?? "") ?? (yards.error && (details[item.id] ?? item).yardId ? "Não foi possível ler agora" : "—")} owner={<ReboqueOwner partyId={(details[item.id] ?? item).transporterPartyId ?? null} canRead={can("parties:read")} context={context} />} canUpdate={canUpdate} renewing={renewState?.id === item.id && renewState.pending} renewError={renewState?.id === item.id ? renewState.error : null} onRenew={() => void renew(details[item.id] ?? item)} onEdit={() => void openEdit(item)} />}
            />
            </div>
            <DenseListPagination page={dense.page} pageSize={dense.pageSize} pageSizeOptions={dense.pageSizeOptions} total={dense.total} totalPages={dense.totalPages} pageStart={dense.pageStart} pageEnd={dense.pageEnd} onPageChange={dense.setPage} onPageSizeChange={dense.setPageSize} />
          </>
        ) : null}
      </Card>
      {modalOpen ? (
        <ReboqueFormModal
          key={`${tenantId}:${editing?.id ?? "novo"}`}
          reboque={editing}
          context={context}
          onClose={() => setModalOpen(false)}
          onSaved={(saved) => {
            if (tenantRef.current !== tenantId) return;
            setModalOpen(false);
            setEditing(null);
            savedVersion.current += 1;
            editRequest.invalidate();
            setDetails({});
            setDetailLoad({});
            setRenewState(null);
            const row = saved ?? editing;
            if (row) void loadDetail(row, true).catch(() => undefined);
            refreshAll();
            if (saved && saved.id === detailId.current) void loadDetail(saved).catch(() => undefined);
          }}
        />
      ) : null}
    </section>
  );
}

/** Proprietário (transportador): lido só ao abrir o detalhe, e só por quem consulta pessoas. */
function ReboqueOwner({ partyId, canRead, context }: { readonly partyId: string | null; readonly canRead: boolean; readonly context: ReboquesApiContext }) {
  const [text, setText] = useState("Carregando…");
  useEffect(() => {
    if (!partyId || !canRead) return undefined;
    const controller = new AbortController();
    setText("Carregando…");
    getReboqueOwnerName(context, partyId, { signal: controller.signal, suppressScreenRefusal: true }).then(
      (name) => { if (!controller.signal.aborted) setText(name ?? "—"); },
      () => { if (!controller.signal.aborted) setText("Não foi possível carregar"); },
    );
    return () => controller.abort();
  }, [canRead, context, partyId]);
  if (!partyId) return <>Sem proprietário ligado</>;
  return <>{canRead ? text : "Seu perfil não consulta pessoas"}</>;
}

function ReboqueDetail({ item, supplierName, yardName, owner, canUpdate, renewing, renewError, onRenew, onEdit }: { readonly item: ReboqueItem; readonly supplierName: string; readonly yardName: string; readonly owner: React.ReactNode; readonly canUpdate: boolean; readonly renewing: boolean; readonly renewError: string | null; readonly onRenew: () => void; readonly onEdit: () => void }) {
  // Sem data não há o que renovar: a primeira autorização se dá editando e informando o dia.
  const canRenew = canUpdate && item.isActive && item.authorizationStatus !== "NONE";
  const withoutAuthorization = item.authorizationStatus === "NONE";
  const missing = reboqueMissingFields(item);
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <DetailProp label="Placa">{item.plate}</DetailProp>
          <DetailProp label="Placa do reboque">{item.trailerPlate ?? "—"}</DetailProp>
          <DetailProp label="Marca e modelo">{[item.brand, item.model].filter(Boolean).join(" ") || "—"}</DetailProp>
          <DetailProp label="Tipo">{getProviderVehicleKindLabel(item.kind)}</DetailProp>
          <DetailProp label="Situação">{getReboqueStatusLabel(item.isActive)}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Fornecedor">{supplierName}</DetailProp>
          <DetailProp label="Proprietário">{owner}</DetailProp>
          <DetailProp label="Pátio">{yardName}</DetailProp>
          <DetailProp label="Autorizado até">{item.authorizedUntil === undefined ? "Carregando…" : withoutAuthorization ? "Sem autorização" : formatAuthorizationDay(item.authorizedUntil)}</DetailProp>
          <DetailProp label="Autorização">{item.isActive ? getAuthorizationLabel(item.authorizationStatus) : "Reboque inativo"}</DetailProp>
          <DetailProp label="Criado em">{formatReboqueDate(item.createdAt)}</DetailProp>
        </div>
      </div>
      {missing.length > 0 ? <p role="note">Falta completar: {missing.join(", ")}.</p> : null}
      {withoutAuthorization && item.isActive ? <p role="note">Sem data, o reboque não pode retirar veículo. Edite e informe a data em Autorizado até.</p> : null}
      {renewError ? <StatePanel embedded tone="error" title="Não foi possível renovar" detail={renewError} /> : null}
      <div className="pat-ab-detail-actions">
        {canUpdate ? (
          <Button size="sm" variant="secondary" onClick={onEdit}>
            <Pencil size={14} aria-hidden /> Editar
          </Button>
        ) : null}
        {canRenew ? (
          <Button size="sm" onClick={onRenew} disabled={renewing}>
            <RefreshCw size={14} aria-hidden /> {renewing ? "Renovando…" : "Renovar por 7 dias"}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export default ReboquesPage;
