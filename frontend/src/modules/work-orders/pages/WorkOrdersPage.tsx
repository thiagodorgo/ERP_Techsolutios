import { Download, Filter, Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";

import { FilterChip } from "../../../components/patterns";
import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useScreenAppearance } from "../../appearance";
import { RevokeDispatchPrompt } from "../components/RevokeDispatchPrompt";
import { WorkOrderBilling } from "../components/WorkOrderBilling";
import { WorkOrderDetailWindow } from "../components/WorkOrderDetailWindow";
import { WorkOrdersListFilterCard } from "../components/WorkOrdersListFilterCard";
import { exportAvailability, exportWorkOrdersCsv } from "../work-orders-export";
import { countActiveFilters, EMPTY_LIST_FILTERS, toApiFilters, type WorkOrdersListFilterState } from "../work-orders-list-filters";
import { runAdvance, runRevokeConfirm, runRevokeDiscovery, type RevokeTarget } from "../work-orders-row.handlers";
import { listStatusKind } from "../work-orders.state";
import { useWorkOrders } from "../useWorkOrders";
import { usePaletteSource } from "../../../components/command-palette/sources";
import { findWorkOrdersForPalette, workOrderPaletteLabel } from "../work-orders-palette";
import { listWorkOrdersFromApi } from "../work-orders.service";
import { useBillingPending, useYardPendingCount } from "../useWorkOrderYardOptions";
import type { WorkOrderListItem } from "../work-orders.types";
import { BillingPendingBlock, filterWorkOrderList, readTab, targetDef, YardPendingBlock } from "./views/work-orders.shared";
import type { WorkOrdersListState, WorkOrdersViewModel } from "./views/work-orders.view-model";
import { WorkOrdersViewA } from "./views/WorkOrdersViewA";
import { WorkOrdersViewB } from "./views/WorkOrdersViewB";
import { WorkOrdersViewC } from "./views/WorkOrdersViewC";

// "Ordens de Serviço" (lista). B-APAR-OS — esta página é o CONTÊINER das 3 aparências aprovadas pelo dono
// (`screen-refs/ordens-de-servico-3opcoes.reference.html`: A · Padrão fiel, B · Analítica, C · Fila por agenda;
// D-APARENCIA-POR-USUARIO, padrão A por D-APARENCIA-RESPOSTAS (b)), no padrão do `FinanceiroPage`: lê a aparência PESSOAL
// (`useScreenAppearance("ordens-de-servico")`), chama a lista UMA vez (`useWorkOrders`, com a auto-atualização de hoje —
// trocar de aparência NÃO repete a chamada), guarda o estado navegável na querystring (`?aba=`, `?alvo=`, `?q=`, `?os=`;
// é o que deixa o "Ver fila" do Dashboard abrir a lista já recortada), monta UM modelo e entrega a uma view PURA. Os
// handlers de linha (dar andamento, revogar envio), o prompt de motivo, o cartão de filtros, o CSV e a janela fixa do
// detalhe (B e C) moram aqui. Nenhum número é fabricado (D-007): contagem sobre a lista carregada diz o universo quando o
// servidor tem mais OS; técnico sem nome na lista é "Atribuído" (P-WO-LIST-TECH-NAME).

export function WorkOrdersPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { appearance } = useScreenAppearance("ordens-de-servico");
  const { permissions } = usePermissions();

  const [listFilters, setListFilters] = useState<WorkOrdersListFilterState>(EMPTY_LIST_FILTERS);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const { priority: filterPriority, from: filterFrom, to: filterTo } = listFilters;
  // Só existe para OS antigas, anteriores ao pátio obrigatório; o filtro é do servidor porque a lista carregada não bastaria.
  const yardPendingOnly = searchParams.get("alvo") === "sem-patio";
  // B-LEG-M04-07 (07e) — o recorte e a soma são do servidor; quem não lê o financeiro da OS não o pede, nem pelo endereço.
  const readBilling = permissions.includes("work_order_financials:read");
  const billingPendingOnly = readBilling && searchParams.get("alvo") === "sem-faturar";
  // Quem vem do cadastro do cliente ("Ver as OS") vê as OS dele pelo cadastro, não pelo nome escrito.
  const customerId = searchParams.get("cliente") ?? "";
  const apiFilters = useMemo(
    () => ({ ...toApiFilters({ priority: filterPriority, from: filterFrom, to: filterTo }), ...(yardPendingOnly ? { yard: "none" as const } : {}), ...(billingPendingOnly ? { billingStatus: "not_invoiced" as const } : {}), ...(customerId ? { customerId } : {}) }),
    [filterPriority, filterFrom, filterTo, yardPendingOnly, billingPendingOnly, customerId],
  );
  // B-SAN3-01 (P-008) — `status` decide o painel (§7): vazio ≠ erro ≠ sem permissão; `stale` acende a faixa
  // "dados desatualizados" sem apagar a lista. Nada aqui recebe OS fabricada.
  const { items, allItems, current, pagination, loading, source, status, error, stale, lastUpdatedAt, refresh, context } = useWorkOrders(apiFilters);
  // WS-UI-REFRESH — o sistema recarrega sozinho em segundo plano (sem botão "Atualizar").
  useAutoRefresh(refresh, { enabled: Boolean(context.tenantId) });
  // A contagem é relida quando a lista é relida (inclusive depois de completar um pátio pela janela).
  const yardPending = useYardPendingCount(context, true, lastUpdatedAt);
  const billingPending = useBillingPending(context, readBilling, lastUpdatedAt);

  const target = searchParams.get("alvo");
  const state: WorkOrdersListState = {
    tab: readTab(searchParams.get("aba")),
    target: targetDef(target) && (target !== "sem-faturar" || readBilling) ? target : null,
    q: searchParams.get("q") ?? "",
    openId: searchParams.get("os") || null,
  };

  const [expandedId, setExpandedId] = useState<string | null>(null);
  // Ω3F-9 — estado por-linha das ações (avançar/revogar) + o prompt de motivo do revogar.
  const [rowBusy, setRowBusy] = useState<Record<string, boolean>>({});
  const [rowError, setRowError] = useState<Record<string, string | null>>({});
  const [revoke, setRevoke] = useState<RevokeTarget | null>(null);
  const [revokeBusy, setRevokeBusy] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const [focusRowId, setFocusRowId] = useState<string | null>(null);
  const openDetailRef = useRef<(id: string) => void>(() => undefined);

  const setBusy = useCallback((id: string, value: boolean) => setRowBusy((m) => ({ ...m, [id]: value })), []);
  const setError = useCallback((id: string, value: string | null) => setRowError((m) => ({ ...m, [id]: value })), []);
  const handleAdvance = useCallback((order: WorkOrderListItem) => runAdvance({ context, refresh, setBusy, setError }, order), [context, refresh, setBusy, setError]);
  const handleRevokeClick = useCallback(
    async (order: WorkOrderListItem) => {
      setRevokeError(null);
      const target = await runRevokeDiscovery({ context, setBusy, setError }, order);
      if (target) setRevoke(target);
    },
    [context, setBusy, setError],
  );
  const handleRevokeConfirm = useCallback(
    async (reason: string) => {
      if (!revoke) return;
      setRevokeBusy(true);
      setRevokeError(null);
      const result = await runRevokeConfirm({ context, refresh }, revoke, reason);
      if (result === true) setRevoke(null);
      else setRevokeError(result);
      setRevokeBusy(false);
    },
    [context, revoke, refresh],
  );

  // Fechar a janela devolve o foco à linha da OS (referência `fecharOS`); o resumo dela fica aberto.
  useEffect(() => {
    if (!focusRowId || typeof document === "undefined") return;
    const key = typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(focusRowId) : focusRowId;
    const row = document.querySelector?.<HTMLElement>(`[data-row-key="${key}"]`);
    row?.focus?.();
    setFocusRowId(null);
  }, [focusRowId]);

  const writeState = (next: WorkOrdersListState, replace = true) => {
    const params = new URLSearchParams(searchParams);
    const put = (key: string, value: string | null) => (value ? params.set(key, value) : params.delete(key));
    put("aba", next.tab === "todas" ? null : next.tab);
    put("alvo", next.target);
    put("q", next.q || null);
    put("os", next.openId);
    setSearchParams(params, { replace });
  };
  const onState = (next: WorkOrdersListState) => {
    if (next.tab !== state.tab || next.target !== state.target || next.q !== state.q) setExpandedId(null);
    writeState(next);
  };

  const now = new Date();
  const visible = filterWorkOrderList(items, state, now);
  const activeFilterCount = countActiveFilters(listFilters);
  const kind = listStatusKind(status);
  const canCreate = permissions.includes("work_orders:create");
  const showListActions = status !== "forbidden";
  const exportState = exportAvailability({
    loading,
    failure: kind === "failure",
    total: visible.length,
    stale,
    demo: source === "mock",
    loaded: allItems.length,
    serverTotal: pagination.total,
  });
  const updateListFilters = (next: WorkOrdersListFilterState) => setListFilters(next);
  const openWindow = appearance !== "A";

  const headerActions =
    showListActions || canCreate ? (
      <>
        {showListActions ? (
          <>
            <button
              type="button"
              className={activeFilterCount > 0 ? "pat-btn pat-btn--engaged" : "pat-btn"}
              aria-expanded={filtersOpen}
              aria-controls={filtersOpen ? "os-filtros" : undefined}
              onClick={() => setFiltersOpen((open) => !open)}
            >
              <Filter size={15} aria-hidden="true" />
              Filtrar
              {activeFilterCount > 0 ? <span className="pat-btn__count" aria-hidden="true">{activeFilterCount}</span> : null}
              {activeFilterCount > 0 ? <span className="sr-only">{activeFilterCount === 1 ? ", 1 filtro ativo" : `, ${activeFilterCount} filtros ativos`}</span> : null}
            </button>
            <button
              type="button"
              className="pat-btn"
              disabled={!exportState.enabled}
              style={exportState.enabled ? undefined : { opacity: 0.55, cursor: "not-allowed" }}
              title={exportState.hint}
              onClick={() => exportWorkOrdersCsv(visible, source, Date.now())}
            >
              <Download size={15} aria-hidden="true" />
              Exportar
            </button>
          </>
        ) : null}
        {canCreate ? (
          <button type="button" className="pat-btn pat-btn--primary" onClick={() => navigate("/work-orders/new")}>
            <Plus size={15} aria-hidden="true" />
            Nova OS
          </button>
        ) : null}
      </>
    ) : undefined;

  const filterCard =
    filtersOpen && showListActions ? (
      <WorkOrdersListFilterCard id="os-filtros" value={listFilters} now={now} onChange={updateListFilters} onClear={() => updateListFilters(EMPTY_LIST_FILTERS)} />
    ) : null;

  const yardPendingBlock =
    kind === "data" && ((yardPending.status === "ready" && yardPending.total > 0) || yardPending.status === "error") ? (
      <YardPendingBlock
        total={yardPending.status === "ready" ? yardPending.total : null}
        pressed={yardPendingOnly}
        onToggle={() => onState({ ...state, target: yardPendingOnly ? null : "sem-patio" })}
      />
    ) : null;

  const billingPendingBlock =
    kind === "data" && ((billingPending.status === "ready" && billingPending.total.count > 0) || billingPending.status === "error") ? (
      <BillingPendingBlock
        pending={billingPending.status === "ready" ? billingPending.total : null}
        pressed={billingPendingOnly}
        onToggle={() => onState({ ...state, target: billingPendingOnly ? null : "sem-faturar" })}
      />
    ) : null;

  const clearCustomer = () => {
    const params = new URLSearchParams(searchParams);
    params.delete("cliente");
    setSearchParams(params, { replace: true });
  };

  const openDetail = (id: string) => {
    if (openWindow) writeState({ ...state, openId: id });
    else navigate(`/work-orders/${id}`);
  };

  // Busca da barra lateral com a tela aberta: acha a OS por código, cliente ou placa e abre o detalhe dela.
  const paletteSource = useCallback(
    async (query: string) =>
      (await findWorkOrdersForPalette(query, allItems, (search) => listWorkOrdersFromApi(context, { search }))).map((order) => ({
        id: order.id,
        label: workOrderPaletteLabel(order),
        open: () => openDetailRef.current(order.id),
      })),
    [allItems, context],
  );
  usePaletteSource(status === "forbidden" ? null : paletteSource);
  openDetailRef.current = openDetail;

  const model: WorkOrdersViewModel = {
    items,
    loaded: allItems.length,
    serverTotal: pagination.total,
    partial: pagination.total > allItems.length,
    status,
    loading,
    error,
    stale,
    lastUpdatedAt,
    demo: source === "mock" && !stale,
    now,
    access: { create: canCreate, dispatch: permissions.includes("field_dispatch:create"), permissions },
    state,
    activeFilterCount,
    headerActions,
    filterCard: (
      <>
        {yardPendingBlock || billingPendingBlock ? (
          <div className="pat-kpi-row pat-kpi-row--4">
            {yardPendingBlock}
            {billingPendingBlock}
          </div>
        ) : null}
        {filterCard}
        {customerId ? <FilterChip label={`Cliente: ${(current && allItems[0]?.customerName) || "o escolhido no cadastro"}`} onClear={clearCustomer} /> : null}
      </>
    ),
    expandedId,
    rowBusy,
    rowError,
    onState,
    onToggleRow: (id) => setExpandedId((current) => (current === id ? null : id)),
    onOpenDetail: openDetail,
    billing: readBilling ? (order) => <WorkOrderBilling context={context} order={order} /> : null,
    onOpenFinance: (id) => navigate(`/work-orders/${id}?aba=financeiro`),
    onLink: (id) => (openWindow ? writeState({ ...state, openId: id }) : navigate(`/work-orders/${id}?aba=informacoes-gerais`)),
    onAssign: (id) => navigate(`/operations/dispatches?workOrderId=${id}`),
    onAdvance: (order) => void handleAdvance(order),
    onRevoke: (order) => void handleRevokeClick(order),
    onCreate: () => navigate("/work-orders/new"),
    onRetry: () => void refresh(),
  };

  const closeWindow = () => {
    const id = state.openId;
    writeState({ ...state, openId: null });
    if (id) {
      setExpandedId(id);
      setFocusRowId(id);
    }
  };

  return (
    <>
      {appearance === "B" ? <WorkOrdersViewB {...model} /> : appearance === "C" ? <WorkOrdersViewC {...model} /> : <WorkOrdersViewA {...model} />}

      {openWindow && state.openId ? <WorkOrderDetailWindow key={state.openId} workOrderId={state.openId} onClose={closeWindow} onChanged={() => void refresh(true)} onOpenPage={(id) => navigate(`/work-orders/${id}`)} /> : null}

      {revoke ? (
        <RevokeDispatchPrompt
          key={`${revoke.workOrder.id}:${revoke.dispatchId}`}
          workOrderCode={revoke.workOrder.code}
          submitting={revokeBusy}
          errorMessage={revokeError}
          onConfirm={(reason) => void handleRevokeConfirm(reason)}
          onClose={() => setRevoke(null)}
        />
      ) : null}
    </>
  );
}

export default WorkOrdersPage;
