import { AlarmClock, Ban, CalendarClock, CheckCircle2, ChevronDown, Pencil, Plus, RotateCcw, Wrench } from "lucide-react";
import type { CSSProperties } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";

import { ProportionBars } from "../../../../components/charts/ProportionBars";
import type { DenseColumn } from "../../../../components/dense-list";
import { useDenseListPalette } from "../../../../components/dense-list/useDenseListPalette";
import { DenseListPagination, DenseTable, DENSE_LIST_FETCH_LIMIT, useDenseList } from "../../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../../components/patterns";
import type { KpiStatCardProps } from "../../../../components/patterns";
import { Alert, Button, Card, Chip, Select, Skeleton } from "../../../../components/ui";
import { useAutoRefresh } from "../../../../hooks/useAutoRefresh";
import { useKeptList } from "../../../../hooks/useKeptList";
import { useAuth } from "../../../../providers/AuthProvider";
import { usePermissions } from "../../../../providers/PermissionProvider";
import { useTenantContext } from "../../../../providers/TenantProvider";
import { useServerRead } from "../../../finance/useServerRead";
import { useVehicles } from "../../../registry/vehicles/useVehicles";
import type { Vehicle, VehiclesFilters } from "../../../registry/vehicles/vehicles.types";
import { ReviewOldExpenses } from "../../shared/ReviewOldExpenses";
import { maintenanceReviewOperations } from "../../shared/old-expenses-review.service";
import { MaintenanceCompletionModal } from "../components/MaintenanceCompletionModal";
import { MaintenanceExpenseOrigin } from "../components/MaintenanceExpenseOrigin";
import { MaintenanceFormModal } from "../components/MaintenanceFormModal";
import { WorkshopScheduleModal } from "../components/WorkshopScheduleModal";
import {
  filterMaintenanceOrders,
  formatCost,
  formatMaintenanceDate,
  getMaintenanceStatusLabel,
  getMaintenanceStatusTone,
  getMaintenanceTypeLabel,
  getMaintenanceTypeTone,
  getValidTransitions,
  interpretMaintenanceSubmitError,
  isVehicleStoppedByServer,
} from "../maintenance-orders.adapter";
import type { MaintenanceTransition } from "../maintenance-orders.adapter";
import { getMaintenanceOrder, updateMaintenanceOrder } from "../maintenance-orders.service";
import type { MaintenanceOrder, MaintenanceOrdersFilters, MaintenanceStatus, MaintenanceStatusFilter, MaintenanceTab } from "../maintenance-orders.types";
import { useMaintenanceOrders } from "../useMaintenanceOrders";
import { withdrawnExpenseMessage } from "../../withdrawn-expense";
import { useNarrowScreen } from "../../../registry/price-tables/useNarrowScreen";

// F2 Manutenção — lista densa ligada ao endpoint real /api/v1/maintenance-orders.
// Janela carregada uma vez (limit); abas/busca/ordenação/paginação são client-side sobre ela.
const STABLE_FILTERS: MaintenanceOrdersFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };
const STABLE_VEHICLE_FILTERS: VehiclesFilters = { search: "", isActive: "all", limit: DENSE_LIST_FETCH_LIMIT };

const WORKFLOW_TABS: readonly { value: MaintenanceTab; label: string }[] = [
  { value: "preventivas", label: "Preventivas" },
  { value: "corretivas", label: "Corretivas" },
  { value: "historico", label: "Histórico" },
];

const STATUS_TABS: readonly { value: MaintenanceStatusFilter; label: string }[] = [
  { value: "all", label: "Todos" },
  { value: "active", label: "Ativos" },
  { value: "inactive", label: "Inativos" },
];

function isTab(value: string | null): value is MaintenanceTab {
  return value === "preventivas" || value === "corretivas" || value === "historico";
}

// Filtro ligado por um cartão ou por uma barra de gráfico: um de cada vez, com o mesmo chip. Só recorta o que já veio.
type ListFilter =
  | { readonly kind: "status"; readonly key: MaintenanceStatus }
  | { readonly kind: "late" }
  | { readonly kind: "vehicle" | "month"; readonly key: string };

type KpiCard = Pick<KpiStatCardProps, "icon" | "iconBg" | "iconColor" | "label" | "hint"> & {
  readonly value: number;
  readonly pressed: boolean;
  readonly onClick: () => void;
};

const UNKNOWN_VEHICLE = "nao-identificada";
const NO_MONTH = "sem-data";
const MAX_BARS = 8;
// O cartão ligado fica marcado à vista: borda e selo (a biblioteca só publica `aria-pressed`).
const PRESSED_BORDER = "var(--color-status-info)";
const PRESSED_TAG = { label: "Filtro ligado", bg: "var(--surface-panel-muted)", fg: "var(--color-status-info)" };

const STATUS_FILTER_LABEL: Record<MaintenanceStatus, string> = {
  agendada: "Agendadas",
  em_execucao: "Em execução",
  concluida: "Concluídas",
  cancelada: "Canceladas",
};
const LATE_LABEL = "Agendadas em atraso";

const chartRowStyle: CSSProperties = { display: "flex", flexWrap: "wrap", gap: "var(--space-16)", alignItems: "flex-start" };
const chartStyle: CSSProperties = { flex: "1 1 300px", minWidth: 0 };
const filterRowStyle: CSSProperties = { display: "flex", alignItems: "flex-end", gap: "var(--space-8)", flexWrap: "wrap", justifyContent: "space-between", marginBottom: "var(--space-10)" };
const filterGroupStyle: CSSProperties = { display: "flex", alignItems: "flex-end", gap: "var(--space-8)", flexWrap: "wrap" };
const countStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };
const mutedStyle: CSSProperties = { color: "var(--text-secondary)" };
const descriptionStyle: CSSProperties = { whiteSpace: "pre-wrap", overflowWrap: "anywhere" };
const menuWrapStyle: CSSProperties = { position: "relative", display: "inline-block" };
const menuOverlayStyle: CSSProperties = { position: "fixed", inset: 0, zIndex: 40, background: "transparent", border: "none", cursor: "default" };
const menuPanelStyle: CSSProperties = {
  position: "absolute",
  top: "calc(100% + 4px)",
  right: 0,
  zIndex: 41,
  minWidth: 168,
  display: "flex",
  flexDirection: "column",
  gap: "var(--space-4)",
  padding: "var(--space-6)",
  background: "var(--surface-panel)",
  border: "1px solid var(--border-subtle)",
  borderRadius: "var(--radius-6)",
  boxShadow: "var(--shadow-overlay)",
};
const menuItemStyle: CSSProperties = {
  textAlign: "left",
  padding: "var(--space-6) var(--space-8)",
  borderRadius: "var(--radius-4)",
  border: "none",
  background: "transparent",
  color: "var(--text-primary)",
  font: "inherit",
  cursor: "pointer",
};

// Mês da agenda no fuso de quem usa, o mesmo da data mostrada na lista.
function scheduledMonth(order: MaintenanceOrder): string {
  const date = order.scheduledFor ? new Date(order.scheduledFor) : null;
  if (!date || Number.isNaN(date.getTime())) return NO_MONTH;
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function monthLabel(key: string): string {
  if (key === NO_MONTH) return "Sem data marcada";
  const [year, month] = key.split("-");
  return `${month}/${year}`;
}

// Ainda não começou e o dia marcado já passou.
function isLate(order: MaintenanceOrder, today: number): boolean {
  return order.status === "agendada" && order.scheduledFor !== null && Date.parse(order.scheduledFor) < today;
}

function countBy(orders: readonly MaintenanceOrder[], keyOf: (order: MaintenanceOrder) => string) {
  const counts = new Map<string, number>();
  for (const order of orders) counts.set(keyOf(order), (counts.get(keyOf(order)) ?? 0) + 1);
  return [...counts].map(([key, count]) => ({ key, count }));
}

export function ManutencaoPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const { items: fetched, pagination, source, refused, loading, error, refresh } = useMaintenanceOrders(STABLE_FILTERS);
  // WS-UI-REFRESH — o sistema recarrega sozinho em segundo plano (sem botão "Atualizar").
  useAutoRefresh(refresh, { enabled: Boolean(activeContext) });
  const { items: vehicles } = useVehicles(STABLE_VEHICLE_FILTERS);

  const [searchParams, setSearchParams] = useSearchParams();
  const [editing, setEditing] = useState<MaintenanceOrder | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [completing, setCompleting] = useState<MaintenanceOrder | null>(null);
  // B-FROTA-COMPRAS (d) — ordem com o modal de agendamento da oficina aberto.
  const [scheduling, setScheduling] = useState<MaintenanceOrder | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [listFilter, setListFilter] = useState<ListFilter | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  // Se uma atualização falha, a tela mantém a última leitura boa DESTA organização (a falha devolve lista vazia).
  const scope = `${activeContext?.tenantId ?? ""}|${activeContext?.branchId ?? ""}`;
  const { rows: items, total, kept, unavailable, applySaved } = useKeptList({ items: fetched, total: pagination.total, failed: source === "fallback", scope });
  // Sem dado (erro ou primeira carga) o cartão mostra "—", nunca um zero fingido.
  const noData = unavailable || (loading && items.length === 0);
  const truncated = total > items.length;
  const windowNote = truncated ? `nos primeiros ${items.length} de ${total}` : null;

  // O servidor recusou a leitura: nada do que estava na tela fica, nem reabre sozinho se o acesso voltar.
  useEffect(() => {
    if (!refused) return;
    setExpandedId(null);
    setModalOpen(false);
    setEditing(null);
    setCompleting(null);
    setActionError(null);
  }, [refused]);

  // A resposta de uma gravação não traz a contagem nem o total dos itens: esses ficam os da lista até ela recarregar.
  function keepSaved(saved: MaintenanceOrder | null | undefined) {
    if (!saved) return;
    const known = items.find((order) => order.id === saved.id);
    applySaved(known ? { ...saved, itemCount: known.itemCount, itemsTotal: known.itemsTotal } : saved);
  }

  const canRead = can("maintenance_orders:read") && !refused;
  const canCreate = can("maintenance_orders:create");
  const canUpdate = can("maintenance_orders:update");

  const activeTab: MaintenanceTab = isTab(searchParams.get("tab")) ? (searchParams.get("tab") as MaintenanceTab) : "preventivas";
  // F6 (Mapa real): deep-link do badge "Em manutenção" filtra por viatura (screen-element-map §Mapa)
  const vehicleFilter = searchParams.get("vehicle") ?? "";
  const recordFilter = searchParams.get("record") ?? "";
  const linked = useServerRead(JSON.stringify([scope, session?.user.id, recordFilter]), async () => {
    const order = await getMaintenanceOrder({
      token: session?.accessToken, tenantId: activeContext?.tenantId, branchId: activeContext?.branchId,
      role: activeContext?.role, permissions: activeContext?.permissions,
    }, recordFilter);
    if (!order) throw new Error("Manutenção indisponível");
    return order;
  }, Boolean(recordFilter && canRead && can("screen:fleet.maintenance") && activeContext?.tenantId));

  const setVehicleParam = useCallback(
    (value: string) => {
      const next = new URLSearchParams(searchParams);
      if (value) next.set("vehicle", value);
      else next.delete("vehicle");
      next.delete("page"); // troca de filtro volta para a primeira página
      setExpandedId(null);
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  const setTab = useCallback(
    (tab: MaintenanceTab) => {
      const next = new URLSearchParams(searchParams);
      if (tab === "preventivas") next.delete("tab");
      else next.set("tab", tab);
      next.delete("page"); // troca de aba volta para a primeira página
      setListFilter(null); // os cartões e as barras são os da aba
      setExpandedId(null);
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams],
  );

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

  const vehicleById = useMemo(() => new Map(vehicles.map((vehicle) => [vehicle.id, vehicle])), [vehicles]);
  const resolveVehicleName = useCallback(
    (id: string) => {
      const vehicle = vehicleById.get(id);
      return vehicle ? `${vehicle.plate} ${vehicle.model}` : undefined;
    },
    [vehicleById],
  );

  function openCreate() {
    setEditing(null);
    setModalOpen(true);
  }

  function openEdit(order: MaintenanceOrder) {
    setEditing(order);
    setModalOpen(true);
  }

  function closeModal() {
    setModalOpen(false);
    setEditing(null);
  }

  // B-FROTA-COMPRAS (d) — abrir o agendamento da oficina; "Salvar oficina e data" reabre o formulário
  // existente (o salvar é o gesto do PATCH update; o confirmar é gesto distinto, pela rota workshop).
  function openSchedule(order: MaintenanceOrder) {
    setActionError(null);
    setScheduling(order);
  }

  // Iniciar/Cancelar: transição direta (PATCH status). Concluir abre o modal de custo+data.
  async function applyTransition(order: MaintenanceOrder, transition: MaintenanceTransition) {
    if (transition.kind === "complete") {
      setActionError(null);
      setCompleting(order);
      return;
    }
    setBusyId(order.id);
    setActionError(null);
    try {
      keepSaved(await updateMaintenanceOrder(context, order.id, { status: transition.to }));
      await refresh();
    } catch (submitError) {
      const feedback = interpretMaintenanceSubmitError(submitError, "transition");
      setActionError(feedback.message);
    } finally {
      setBusyId(null);
    }
  }

  async function toggleActive(order: MaintenanceOrder) {
    setBusyId(order.id);
    setActionError(null);
    try {
      keepSaved(await updateMaintenanceOrder(context, order.id, { isActive: !order.isActive }));
      await refresh();
    } catch (cause) {
      setActionError(withdrawnExpenseMessage(cause, `Não foi possível ${order.isActive ? "desativar" : "reativar"} a manutenção. Tente novamente.`));
    } finally {
      setBusyId(null);
    }
  }

  const history = activeTab === "historico";
  const columns: DenseColumn<MaintenanceOrder>[] = [
    {
      key: "status",
      header: "Situação",
      sortable: true,
      width: items.some(isVehicleStoppedByServer) ? 236 : 112,
      sortValue: (order) => getMaintenanceStatusLabel(order.status),
      render: (order) => (
        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", whiteSpace: "nowrap" }}>
          <Chip tone={getMaintenanceStatusTone(order.status)}>{getMaintenanceStatusLabel(order.status)}</Chip>
          {/* B-FROTA-COMPRAS (d) — selo SÓ com o estado devolvido pelo servidor (DTO lista :69–71). */}
          {isVehicleStoppedByServer(order) ? <Chip tone="danger">Veículo parado</Chip> : null}
        </div>
      ),
    },
    {
      key: "vehicle",
      header: "Viatura",
      sortable: true,
      width: 92,
      sortValue: (order) => vehicleById.get(order.vehicleId)?.plate ?? "",
      render: (order) => <strong>{vehicleById.get(order.vehicleId)?.plate ?? "—"}</strong>,
    },
    {
      key: "description",
      header: "Descrição",
      sortable: true,
      sortValue: (order) => order.description,
      render: (order) => order.description || "—",
    },
    {
      key: "scheduledFor",
      header: "Agendada",
      sortable: true,
      tabular: true,
      width: 112,
      sortValue: (order) => order.scheduledFor,
      render: (order) => formatMaintenanceDate(order.scheduledFor),
    },
    // No histórico importa quando terminou e quanto custou; nas abertas, o valor dos itens já lançados.
    ...(history
      ? ([
          {
            key: "completedAt",
            header: "Concluída",
            sortable: true,
            tabular: true,
            width: 112,
            sortValue: (order) => order.completedAt,
            render: (order) => formatMaintenanceDate(order.completedAt),
          },
          {
            key: "cost",
            header: "Custo",
            sortable: true,
            align: "right",
            tabular: true,
            width: 112,
            sortValue: (order) => order.cost,
            render: (order) => formatCost(order.cost),
          },
        ] satisfies DenseColumn<MaintenanceOrder>[])
      : ([
          {
            // Ω4C PR-06 — total dos itens DERIVADO server-side (itemsTotal). "—" honesto quando não há item.
            key: "itemsTotal",
            header: "Valor total",
            sortable: true,
            align: "right",
            tabular: true,
            width: 118,
            sortValue: (order) => order.itemsTotal,
            render: (order) => (order.itemsTotal > 0 ? formatCost(order.itemsTotal) : "—"),
          },
        ] satisfies DenseColumn<MaintenanceOrder>[])),
  ];

  // Texto inteiro ao passar o mouse na célula que corta.
  function cellTitle(order: MaintenanceOrder, key: string): string | undefined {
    if (key === "description") return order.description || undefined;
    if (key === "vehicle") return resolveVehicleName(order.vehicleId);
    return undefined;
  }

  const today = useMemo(() => new Date().setHours(0, 0, 0, 0), []);
  const vehicleKey = useCallback((order: MaintenanceOrder) => (vehicleById.has(order.vehicleId) ? order.vehicleId : UNKNOWN_VEHICLE), [vehicleById]);

  // O recorte da aba, da busca, da viatura e de Ativos/Inativos: é sobre ele que os cartões e os gráficos contam, então
  // o número do cartão é o de linhas que aparecem ao clicar nele.
  const scopedFilter = useCallback(
    (rows: readonly MaintenanceOrder[], base: { search: string; isActive: MaintenanceStatusFilter }) =>
      filterMaintenanceOrders(rows, { ...base, tab: activeTab, vehicleId: vehicleFilter || undefined, resolveVehicleName }),
    [activeTab, vehicleFilter, resolveVehicleName],
  );

  const denseFilter = useCallback(
    (rows: readonly MaintenanceOrder[], base: { search: string; isActive: MaintenanceStatusFilter }) =>
      (recordFilter ? linked.data ? [linked.data] : [] : scopedFilter(rows, base)).filter((order) => {
        if (!listFilter) return true;
        if (listFilter.kind === "status") return order.status === listFilter.key;
        if (listFilter.kind === "late") return isLate(order, today);
        return (listFilter.kind === "vehicle" ? vehicleKey(order) : scheduledMonth(order)) === listFilter.key;
      }),
    [scopedFilter, listFilter, today, vehicleKey, recordFilter, linked.data],
  );

  // CA-I: na janela estreita, a coluna que também está no detalhe sai da linha.
  const tight = useNarrowScreen("(max-width: 800px)");
  const dense = useDenseList<MaintenanceOrder>({ items, columns, filter: denseFilter, defaultSort: { key: "scheduledFor", dir: "desc" } });
  useDenseListPalette(canRead, dense, order => order.description || "Manutenção da frota", order => setExpandedId(order.id));

  const scoped = useMemo(() => scopedFilter(items, { search: dense.search, isActive: dense.status }), [scopedFilter, items, dense.search, dense.status]);
  const byVehicle = countBy(scoped, vehicleKey).sort((a, b) => b.count - a.count);
  const byMonth = countBy(scoped, scheduledMonth).sort((a, b) => (a.key === NO_MONTH ? 1 : b.key === NO_MONTH ? -1 : b.key.localeCompare(a.key)));

  function vehicleLabel(key: string): string {
    return vehicleById.get(key)?.plate ?? "Viatura não identificada";
  }

  function applyFilter(next: ListFilter | null) {
    setListFilter(next);
    setExpandedId(null);
    dense.setPage(1);
  }

  function toggleGroup(kind: "vehicle" | "month", key: string) {
    applyFilter(listFilter?.kind === kind && listFilter.key === key ? null : { kind, key });
  }

  function filterText(filter: ListFilter): string {
    if (filter.kind === "status") return STATUS_FILTER_LABEL[filter.key];
    if (filter.kind === "late") return LATE_LABEL;
    return filter.kind === "vehicle" ? vehicleLabel(filter.key) : monthLabel(filter.key);
  }

  function statusCard(status: MaintenanceStatus, look: Pick<KpiCard, "hint" | "icon" | "iconBg" | "iconColor">): KpiCard {
    const pressed = listFilter?.kind === "status" && listFilter.key === status;
    return {
      ...look,
      label: STATUS_FILTER_LABEL[status],
      value: scoped.filter((order) => order.status === status).length,
      pressed,
      onClick: () => applyFilter(pressed ? null : { kind: "status", key: status }),
    };
  }

  const kpiCards: readonly KpiCard[] = [
    {
      label: "Manutenções na aba",
      hint: WORKFLOW_TABS.find((tab) => tab.value === activeTab)?.label ?? "",
      value: scoped.length,
      icon: Wrench,
      iconBg: "var(--surface-panel-muted)",
      iconColor: "var(--color-status-info)",
      pressed: listFilter === null,
      onClick: () => applyFilter(null),
    },
    ...(history
      ? [
          statusCard("concluida", { hint: "serviço terminado", icon: CheckCircle2, iconBg: "var(--ps-ok-fundo)", iconColor: "var(--ps-ok)" }),
          statusCard("cancelada", { hint: "não foram feitas", icon: Ban, iconBg: "var(--ps-superficie-2)", iconColor: "var(--ps-texto-mudo)" }),
        ]
      : [
          statusCard("agendada", { hint: "ainda não começaram", icon: CalendarClock, iconBg: "var(--surface-panel-muted)", iconColor: "var(--color-status-info)" }),
          statusCard("em_execucao", { hint: "viatura em serviço", icon: Wrench, iconBg: "var(--ps-aviso-fundo)", iconColor: "var(--ps-aviso)" }),
          {
            label: LATE_LABEL,
            hint: "o dia marcado já passou",
            value: scoped.filter((order) => isLate(order, today)).length,
            icon: AlarmClock,
            iconBg: "var(--ps-perigo-fundo)",
            iconColor: "var(--ps-perigo)",
            pressed: listFilter?.kind === "late",
            onClick: () => applyFilter(listFilter?.kind === "late" ? null : { kind: "late" }),
          },
        ]),
  ];

  const header = (
    <PageHeader
      kicker="Frota"
      title="Manutenção"
      subtitle="Ordens de manutenção preventivas e corretivas por viatura, com situação, custo e histórico de conclusão."
      actions={
        canRead ? (
          <>
            {can("financial_titles:create") ? <ReviewOldExpenses source="maintenance-orders" operations={maintenanceReviewOperations} context={context} onLaunched={() => void refresh()} /> : null}
            {canCreate ? (
              <button type="button" className="pat-btn pat-btn--primary" onClick={openCreate}>
                <Plus size={15} aria-hidden /> Nova manutenção
              </button>
            ) : null}
          </>
        ) : undefined
      }
    />
  );

  if (!canRead) {
    return (
      <section className="page-stack work-orders-page">
        {header}
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem acesso às manutenções da frota. Peça ao administrador da organização." />
      </section>
    );
  }

  const narrowed = Boolean(listFilter || vehicleFilter || dense.hasActiveFilters);
  const chartNote = (groups: number) => [groups > MAX_BARS ? `${MAX_BARS} de ${groups}` : null, windowNote].filter(Boolean).join(" · ");

  return (
    <section className="page-stack work-orders-page">
      {header}

      {kept ? <StaleDataBanner lastUpdatedAt={kept.at} onRetry={() => void refresh()} /> : null}

      {actionError ? (
        <Alert title="Ação não concluída" tone="danger">
          {actionError}
        </Alert>
      ) : null}

      <div className={history ? "pat-kpi-row pat-kpi-row--3" : "pat-kpi-row pat-kpi-row--4 pat-kpi-row--patios"} aria-busy={loading || undefined}>
        {kpiCards.map((card, index) => {
          // O primeiro cartão ligado é a aba sem filtro: publica o estado, sem o selo.
          const marked = card.pressed && index > 0;
          return (
            <KpiStatCard
              key={card.label}
              icon={card.icon}
              iconBg={card.iconBg}
              iconColor={card.iconColor}
              value={noData ? "—" : card.value.toLocaleString("pt-BR")}
              label={card.label}
              hint={noData ? "sem dado agora" : truncated ? `nos primeiros ${items.length}` : card.hint}
              pressed={card.pressed}
              border={marked ? PRESSED_BORDER : undefined}
              tag={marked ? PRESSED_TAG : undefined}
              onClick={card.onClick}
            />
          );
        })}
      </div>

      {scoped.length > 0 ? (
        <div style={chartRowStyle}>
          <div style={chartStyle}>
            <Card title="Manutenções por viatura" action={<span style={countStyle}>{chartNote(byVehicle.length)}</span>}>
              <ProportionBars
                ariaLabel="Manutenções por viatura"
                pressedKey={listFilter?.kind === "vehicle" ? listFilter.key : null}
                onSelect={(key) => toggleGroup("vehicle", key)}
                items={byVehicle.slice(0, MAX_BARS).map(({ key, count }) => ({
                  key,
                  label: vehicleLabel(key),
                  value: count,
                  displayValue: count.toLocaleString("pt-BR"),
                  color: "var(--color-status-info)",
                }))}
              />
            </Card>
          </div>
          <div style={chartStyle}>
            <Card title="Manutenções por mês agendado" action={<span style={countStyle}>{chartNote(byMonth.length)}</span>}>
              <ProportionBars
                ariaLabel="Manutenções por mês agendado"
                pressedKey={listFilter?.kind === "month" ? listFilter.key : null}
                onSelect={(key) => toggleGroup("month", key)}
                items={byMonth.slice(0, MAX_BARS).map(({ key, count }) => ({
                  key,
                  label: monthLabel(key),
                  value: count,
                  displayValue: count.toLocaleString("pt-BR"),
                  color: "var(--color-status-info)",
                }))}
              />
            </Card>
          </div>
        </div>
      ) : null}

      <FilterChip label={dense.search || null} onClear={() => { dense.setSearch(""); setExpandedId(null); }} />
      <FilterChip label={listFilter ? filterText(listFilter) : null} onClear={() => applyFilter(null)} />

      <Card
        title="Manutenções"
        action={
          <span style={countStyle}>
            {dense.total} {dense.total === 1 ? "registro" : "registros"}
            {windowNote ? ` · ${windowNote}` : ""}
          </span>
        }
      >
        <div style={filterRowStyle}>
          <div style={filterGroupStyle}>
            <div className="pat-os-tabs" role="tablist" aria-label="Filtrar manutenções por fluxo">
              {WORKFLOW_TABS.map((tab) => (
                <button
                  key={tab.value}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === tab.value}
                  className={activeTab === tab.value ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"}
                  onClick={() => setTab(tab.value)}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>
          <div style={filterGroupStyle}>
            <Select
              label="Registro"
              value={dense.status}
              onChange={(event) => {
                setExpandedId(null);
                dense.setStatus(event.target.value as MaintenanceStatusFilter);
              }}
            >
              {STATUS_TABS.map((tab) => (
                <option key={tab.value} value={tab.value}>
                  {tab.label}
                </option>
              ))}
            </Select>
            <Select label="Viatura" value={vehicleFilter} onChange={(event) => setVehicleParam(event.target.value)}>
              <option value="">Todas as viaturas</option>
              {vehicles.map((vehicle) => (
                <option key={vehicle.id} value={vehicle.id}>
                  {vehicle.plate} {vehicle.model}
                </option>
              ))}
            </Select>
          </div>
        </div>

        {recordFilter ? <FilterChip label="Manutenção vinculada" onClear={() => {
          const next = new URLSearchParams(searchParams);
          next.delete("record");
          setSearchParams(next, { replace: true });
        }} /> : null}
        {recordFilter && linked.status === "error" ? <StatePanel embedded tone="error" title="Não foi possível consultar a manutenção" detail="Confira a manutenção ou tente de novo."
          actions={<StatePanelAction label="Tentar novamente" onClick={() => void linked.refresh()} />} /> : null}
        {(recordFilter ? linked.status === "loading" : loading && items.length === 0) ? <Skeleton lines={5} /> : null}

        {!loading && unavailable ? (
          <StatePanel
            tone="error"
            embedded
            title="Não foi possível carregar as manutenções"
            detail={error ?? "Verifique a conexão e tente de novo."}
            actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />}
          />
        ) : null}

        {!loading && !unavailable && dense.total === 0 ? (
          <StatePanel
            tone="empty"
            embedded
            title={narrowed ? "Nenhuma manutenção neste filtro" : "Nenhuma manutenção nesta aba"}
            detail={
              narrowed
                ? "Ajuste a busca, a viatura ou a situação para encontrar ordens de manutenção."
                : history
                  ? "Ordens concluídas ou canceladas aparecerão aqui."
                  : "Registre a primeira manutenção para acompanhar a frota."
            }
          />
        ) : null}

        {dense.total > 0 ? (
          <>
            <DenseTable
              rows={dense.visibleItems}
              keyForRow={(order) => order.id}
              columns={tight ? columns.filter((column) => column.key !== "itemsTotal") : columns}
              sort={dense.sort}
              onSort={dense.toggleSort}
              cellTitle={cellTitle}
              onRowClick={(order) => setExpandedId((current) => (current === order.id ? null : order.id))}
              expandedKey={expandedId}
              renderDetail={(order) => (
                <MaintenanceDetail
                  order={order}
                  vehicle={vehicleById.get(order.vehicleId)}
                  canUpdate={canUpdate}
                  busy={busyId === order.id}
                  onEdit={() => openEdit(order)}
                  onSchedule={() => openSchedule(order)}
                  onTransition={(transition) => void applyTransition(order, transition)}
                  onToggleActive={() => void toggleActive(order)}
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
        <MaintenanceFormModal
          key={editing?.id ?? "new"}
          order={editing}
          vehicles={vehicles}
          context={context}
          canUploadAttachments={canUpdate}
          canEditItems={canCreate}
          canDeleteAttachments={canUpdate}
          canLaunchPayable={can("financial_titles:create")}
          canRemovePayable={can("financial_titles:update")}
          canLinkSupplier={can("suppliers:read")}
          onClose={closeModal}
          onSaved={(saved) => {
            keepSaved(saved);
            closeModal();
            void refresh();
          }}
        />
      ) : null}

      {completing ? (
        <MaintenanceCompletionModal
          key={completing.id}
          order={completing}
          context={context}
          onClose={() => setCompleting(null)}
          onCompleted={(saved) => {
            keepSaved(saved);
            setCompleting(null);
            void refresh();
          }}
        />
      ) : null}

      {scheduling ? (
        <WorkshopScheduleModal
          key={scheduling.id}
          order={scheduling}
          context={context}
          currentUserId={session?.user.id ?? null}
          // MESMO predicado da rota POST /maintenance-orders/:id/workshop (update + workshop + tela).
          canUpdate={canUpdate}
          canWorkshop={can("maintenance_orders:workshop")}
          canScreen={can("screen:fleet.maintenance")}
          onClose={() => setScheduling(null)}
          onEditSchedule={() => {
            // salvar oficina e data/hora = gesto do formulário existente (PATCH update).
            const target = scheduling;
            setScheduling(null);
            openEdit(target);
          }}
          onTransitioned={() => {
            void refresh();
          }}
        />
      ) : null}
    </section>
  );
}

function MaintenanceDetail({
  order,
  vehicle,
  canUpdate,
  busy,
  onEdit,
  onSchedule,
  onTransition,
  onToggleActive,
}: {
  readonly order: MaintenanceOrder;
  readonly vehicle: Vehicle | undefined;
  readonly canUpdate: boolean;
  readonly busy: boolean;
  readonly onEdit: () => void;
  readonly onSchedule: () => void;
  readonly onTransition: (transition: MaintenanceTransition) => void;
  readonly onToggleActive: () => void;
}) {
  // Referência humana (placa · tipo) para o leitor de tela.
  const ref = vehicle ? `${vehicle.plate} · ${getMaintenanceTypeLabel(order.type)}` : getMaintenanceTypeLabel(order.type);
  return (
    <div className="pat-ab-detail-content">
      <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
        <div className="pat-ab-detail-col">
          <DetailProp label="Situação">
            <Chip tone={getMaintenanceStatusTone(order.status)}>{getMaintenanceStatusLabel(order.status)}</Chip>
          </DetailProp>
          <DetailProp label="Tipo">
            <Chip tone={getMaintenanceTypeTone(order.type)}>{getMaintenanceTypeLabel(order.type)}</Chip>
          </DetailProp>
          <DetailProp label="Viatura">
            {vehicle ? (
              <Link to="/cadastros/viaturas" aria-label={`Ver viatura ${vehicle.plate} em Cadastros`}>
                <strong>{vehicle.plate}</strong> {vehicle.model}
              </Link>
            ) : (
              "—"
            )}
          </DetailProp>
          <DetailProp label="Fornecedor">{order.supplier ?? "—"}</DetailProp>
          {order.origin === "expense_report" ? <MaintenanceExpenseOrigin orderId={order.id} /> : null}
          <DetailProp label="Odômetro">{formatKm(order.odometer)}</DetailProp>
          <DetailProp label="Custo">{formatCost(order.cost)}</DetailProp>
          {order.cost == null && order.budgetDueDate ? (
            <DetailProp label="Prazo para orçamento">{order.budgetDueDate.split("-").reverse().join("/")}</DetailProp>
          ) : null}
          <DetailProp label="Itens">{order.itemCount > 0 ? order.itemCount : "—"}</DetailProp>
          <DetailProp label="Valor total">{order.itemsTotal > 0 ? formatCost(order.itemsTotal) : "—"}</DetailProp>
        </div>
        <div className="pat-ab-detail-col">
          <DetailProp label="Agendada para">{formatMaintenanceDate(order.scheduledFor)}</DetailProp>
          <DetailProp label="Concluída em">{formatMaintenanceDate(order.completedAt)}</DetailProp>
          <DetailProp label="Próxima manutenção">{formatMaintenanceDate(order.nextDueAt)}</DetailProp>
          <DetailProp label="Próximo odômetro">{formatKm(order.nextDueOdometer)}</DetailProp>
          <DetailProp label="Registro">{order.isActive ? "Ativo" : "Inativo"}</DetailProp>
          <DetailProp label="Registrada em">{formatMaintenanceDate(order.createdAt)}</DetailProp>
        </div>
      </div>
      <DetailProp label="Descrição">
        <span style={descriptionStyle}>{order.description || "—"}</span>
      </DetailProp>
      {canUpdate ? (
        <div className="pat-ab-detail-actions">
          <Button type="button" size="sm" variant="secondary" aria-label={`Editar manutenção ${ref}`} onClick={onEdit}>
            <Pencil size={14} aria-hidden /> Editar
          </Button>
          <Button type="button" size="sm" variant="secondary" aria-label={`Agendar oficina da manutenção ${ref}`} onClick={onSchedule}>
            <CalendarClock size={14} aria-hidden /> Agendar oficina
          </Button>
          <StatusTransitionMenu order={order} disabled={busy} onPick={onTransition} />
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            aria-label={`${order.isActive ? "Desativar" : "Reativar"} manutenção ${ref}`}
            onClick={onToggleActive}
          >
            {order.isActive ? <Ban size={14} aria-hidden /> : <RotateCcw size={14} aria-hidden />}
            {order.isActive ? "Desativar" : "Reativar"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function formatKm(value: number | null): string {
  return value === null ? "—" : `${value.toLocaleString("pt-BR")} km`;
}

// Menu de transição: só oferece as próximas situações válidas a partir da atual.
function StatusTransitionMenu({
  order,
  disabled,
  onPick,
}: {
  readonly order: MaintenanceOrder;
  readonly disabled: boolean;
  readonly onPick: (transition: MaintenanceTransition) => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const firstItemRef = useRef<HTMLButtonElement>(null);
  const transitions = getValidTransitions(order.status);

  // Ao abrir, leva o foco ao primeiro item (navegação por teclado).
  useEffect(() => {
    if (open) firstItemRef.current?.focus();
  }, [open]);

  // Fecha e devolve o foco ao gatilho (dismiss acessível — Escape / clique fora).
  const closeAndReturnFocus = useCallback(() => {
    setOpen(false);
    wrapRef.current?.querySelector<HTMLButtonElement>("[aria-haspopup='menu']")?.focus();
  }, []);

  if (transitions.length === 0) return null;

  return (
    <span ref={wrapRef} style={menuWrapStyle}>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        Avançar situação <ChevronDown size={14} aria-hidden />
      </Button>
      {open ? (
        <>
          <button type="button" aria-hidden tabIndex={-1} style={menuOverlayStyle} onClick={() => setOpen(false)} />
          <div
            role="menu"
            style={menuPanelStyle}
            aria-label={`Próxima situação de ${getMaintenanceTypeLabel(order.type)}`}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                closeAndReturnFocus();
              }
            }}
          >
            {transitions.map((transition, index) => (
              <button
                key={transition.to}
                ref={index === 0 ? firstItemRef : undefined}
                type="button"
                role="menuitem"
                className="ui-menu-item"
                style={menuItemStyle}
                onClick={() => {
                  setOpen(false);
                  onPick(transition);
                }}
              >
                {transition.label}
              </button>
            ))}
          </div>
        </>
      ) : null}
    </span>
  );
}

export default ManutencaoPage;
