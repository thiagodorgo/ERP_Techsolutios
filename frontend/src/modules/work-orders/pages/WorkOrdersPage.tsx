import { Download, Filter, Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";

import { FilterChip } from "../../../components/patterns";
import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { usePermissions } from "../../../providers/PermissionProvider";
import { SingleDesignNotice } from "../../appearance";
import { RevokeDispatchPrompt } from "../components/RevokeDispatchPrompt";
import { WorkOrderBilling } from "../components/WorkOrderBilling";
import { WorkOrderDetailWindow } from "../components/WorkOrderDetailWindow";
import { WorkOrdersListFilterCard } from "../components/WorkOrdersListFilterCard";
import { exportAvailability, exportWorkOrdersCsv } from "../work-orders-export";
import { countActiveFilters, EMPTY_LIST_FILTERS, toApiFilters, type WorkOrdersListFilterState } from "../work-orders-list-filters";
import { ConcludeWorkOrderDialog } from "../components/ConcludeWorkOrderDialog";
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
import { WorkOrdersViewB } from "./views/WorkOrdersViewB";

// A lista mantém os recortes na URL para links do Dashboard e de outros cadastros.
// Os filtros, as ações, o resumo e a janela compartilham a mesma leitura de OS.

export function WorkOrdersPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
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
  const [concluding, setConcluding] = useState<WorkOrderListItem | null>(null);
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

  const openDetail = (id: string) => writeState({ ...state, openId: id });
  const openPage = (id: string) => navigate(`/work-orders/${id}`);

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
        {showListActions ? <SingleDesignNotice screenKey="ordens-de-servico" /> : null}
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
    onOpenPage: openPage,
    billing: readBilling ? (order) => <WorkOrderBilling context={context} order={order} /> : null,
    onOpenFinance: (id) => navigate(`/work-orders/${id}?aba=financeiro`),
    onLink: openDetail,
    onAssign: (id) => navigate(`/operations/dispatches?workOrderId=${id}`),
    onAdvance: (order) => void handleAdvance(order),
    onRevoke: (order) => void handleRevokeClick(order),
    onConclude: (order) => setConcluding(order),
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
      <WorkOrdersViewB {...model} />

      {showListActions && state.openId ? <WorkOrderDetailWindow key={state.openId} workOrderId={state.openId} onClose={closeWindow} onChanged={() => void refresh(true)} onOpenPage={openPage} /> : null}

      {concluding ? (
        <ConcludeWorkOrderDialog key={concluding.id} workOrderId={concluding.id} workOrderCode={concluding.code} context={context} onClose={() => setConcluding(null)} onDone={() => void refresh()} />
      ) : null}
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
