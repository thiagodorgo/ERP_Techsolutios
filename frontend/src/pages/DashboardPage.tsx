import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useOutletContext, useSearchParams } from "react-router-dom";

import { useAutoRefresh } from "../hooks/useAutoRefresh";
import { SingleDesignNotice } from "../modules/appearance";
import { useDashboardData } from "../modules/dashboard/useDashboardData";
import { useWorkOrderTimeseries } from "../modules/dashboard/useWorkOrderTimeseries";
import type { BlockStatus, DashboardBlock, DashboardRowDetail, DashboardState, DashboardViewModel, DashboardWorkOrdersPage } from "../modules/dashboard/views/dashboard.view-model";
import { criticalRowKey } from "../modules/dashboard/views/dashboard.shared";
import { DashboardViewB } from "../modules/dashboard/views/DashboardViewB";
import { useLastGood } from "../modules/finance/pages/financeiro.state";
import { canAccessGovernedMenuPath, type ReportNavigationOutletContext } from "../modules/navigation/report-navigation.access";
import type { OperationalApproval } from "../modules/work-orders/approval.types";
import { loadApprovalsQueue } from "../modules/work-orders/useApprovalsQueue";
import { getWorkOrderFromApi, listWorkOrdersFromApi } from "../modules/work-orders/work-orders.service";
import { useAuth } from "../providers/AuthProvider";
import { usePermissions } from "../providers/PermissionProvider";
import { useTenantContext } from "../providers/TenantProvider";

// O painel reúne os indicadores, as tendências e a fila de prioridades em um desenho.
// A lista e o detalhe compartilham o escopo da sessão. A URL guarda o indicador e a linha abertos.

const LOCAL_DEFAULTS = { aba: "todas", etapa: null, dia: null, campo: null, bloco: "todas", rail: "campo" } as const;
type LocalState = Pick<DashboardState, "aba" | "etapa" | "dia" | "campo" | "bloco" | "rail">;

export function DashboardPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const scope = JSON.stringify([session?.user.id, activeContext?.tenantId, activeContext?.branchId]);
  return <DashboardContent key={scope} />;
}

function DashboardContent() {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const navigation = useOutletContext<ReportNavigationOutletContext | null>();

  const readWorkOrders = can("work_orders:read");
  const access = {
    readWorkOrders,
    createWorkOrder: can("work_orders:create"),
    readDispatches: can("field_dispatch:read"),
    readLocations: can("field_location:read"),
    // `GET /approvals/pending` exige `work_orders:read` (work-order.routes.ts) — é o mesmo gate.
    readApprovals: readWorkOrders,
    can,
    canAccessGovernedPath: (path: string) => Boolean(
      navigation && !navigation.navigationLoading && canAccessGovernedMenuPath(navigation.reportSession.menu, path),
    ),
  };

  const data = useDashboardData();
  // Série diária carregada UMA vez; sem work_orders:read o hook não dispara fetch (gate por `enabled`).
  const timeseries = useWorkOrderTimeseries(30, readWorkOrders);
  // Painel e série recarregam sozinhos em segundo plano (sem botão "Atualizar").
  useAutoRefresh(data.refresh, { enabled: Boolean(activeContext) });
  useAutoRefresh(timeseries.refresh, { enabled: Boolean(activeContext) && readWorkOrders });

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

  // Série: falha numa atualização em segundo plano mantém o último bom (e acende a faixa de desatualizado).
  const seriesGood = !timeseries.loading && timeseries.data.source !== "fallback" && !timeseries.data.forbidden;
  const series = useLastGood(timeseries.data, seriesGood);
  const seriesStatus: BlockStatus = !readWorkOrders || series.value.forbidden ? "forbidden" : timeseries.loading && !series.stale ? "loading" : series.value.source === "fallback" ? "error" : "ready";

  // As aprovações e a página de OS complementam os dados do painel.
  // As OS do tipo "OS sem operador" (Emenda 1 ao §2 / Emenda 4): a função VIVA do serviço de OS, `listWorkOrdersFromApi`,
  // SEM `limit` (o serviço de OS é PROIBIDO neste bloco): a primeira página que o servidor devolve, com o total que ele
  // informa. Nunca o repositório legado. Falha ou 403 → o tipo some com o aviso, nunca com zero.
  const [workOrders, setWorkOrders] = useState<DashboardWorkOrdersPage | null>(null);
  const loadWorkOrders = useCallback(() => {
    if (!readWorkOrders) {
      setWorkOrders({ status: "forbidden", items: [], loaded: 0, serverTotal: 0, partial: false });
      return;
    }
    setWorkOrders((current) => current ?? { status: "loading", items: [], loaded: 0, serverTotal: 0, partial: false });
    void listWorkOrdersFromApi(context, {}, { allPages: true }).then((result) => {
      const status: BlockStatus = result.forbidden ? "forbidden" : result.source === "fallback" ? "error" : "ready";
      const loaded = status === "ready" ? result.items.length : 0;
      const serverTotal = status === "ready" ? Math.max(result.pagination.total, loaded) : 0;
      setWorkOrders({ status, items: status === "ready" ? result.items : [], loaded, serverTotal, partial: serverTotal > loaded });
    });
  }, [readWorkOrders, context]);
  const tenantKey = activeContext?.tenantId ?? "";
  const [approvals, setApprovals] = useState<DashboardBlock<OperationalApproval> | null>(null);
  const approvalsFor = useRef<string | null>(null);
  const loadApprovals = useCallback(() => {
    if (!access.readApprovals) {
      setApprovals({ status: "forbidden", items: [] });
      return;
    }
    setApprovals((current) => current ?? { status: "loading", items: [] });
    void loadApprovalsQueue(context).then((result) =>
      setApprovals({ status: result.forbidden ? "forbidden" : result.source === "fallback" ? "error" : "ready", items: result.items }),
    );
  }, [access.readApprovals, context]);
  useEffect(() => {
    if (!tenantKey || approvalsFor.current === tenantKey) return;
    approvalsFor.current = tenantKey;
    setApprovals(null);
    setWorkOrders(null);
    loadApprovals();
    loadWorkOrders();
  }, [tenantKey, loadApprovals, loadWorkOrders]);

  // Os indicadores e a linha aberta ficam no endereço. As abas são escolhas desta visita.
  const [local, setLocal] = useState<LocalState>(LOCAL_DEFAULTS);
  const state: DashboardState = { cartao: searchParams.get("cartao") || null, linha: searchParams.get("linha") || null, ...local };
  const onState = (next: DashboardState) => {
    const params = new URLSearchParams(searchParams);
    const put = (key: string, value: string | null) => (value ? params.set(key, value) : params.delete(key));
    put("cartao", next.cartao);
    put("linha", next.linha);
    if (params.toString() !== searchParams.toString()) setSearchParams(params, { replace: true });
    setLocal({ aba: next.aba, etapa: next.etapa, dia: next.dia, campo: next.campo, bloco: next.bloco, rail: next.rail });
  };

  // ---- B: endereço e técnico da linha crítica, `GET /work-orders/:id` só ao abrir a linha, guardado por id. ----
  const [rowDetail, setRowDetail] = useState<Record<string, DashboardRowDetail>>({});
  const requested = useRef(new Set<string>());
  // A linha leva o CÓDIGO da OS (`crit:<código>`); o id vem da própria fila crítica do agregado.
  const openCriticalId = data.criticalWorkOrders.find((order) => criticalRowKey(order) === state.linha)?.id
    ?? workOrders?.items.find((order) => criticalRowKey(order) === state.linha)?.id
    ?? null;
  useEffect(() => {
    if (!openCriticalId || !readWorkOrders || requested.current.has(openCriticalId)) return;
    requested.current.add(openCriticalId);
    setRowDetail((current) => ({ ...current, [openCriticalId]: { status: "loading" } }));
    void getWorkOrderFromApi(context, openCriticalId).then((result) => {
      const next: DashboardRowDetail = result.workOrder
        ? { status: "ready", workOrder: result.workOrder }
        : result.forbidden
          ? { status: "forbidden" }
          : result.notFound
            ? { status: "not_found" }
            : { status: "error" };
      setRowDetail((current) => ({ ...current, [openCriticalId]: next }));
    });
  }, [openCriticalId, readWorkOrders, context]);

  const now = new Date();
  const summaryReady = data.summaryStatus === "ready";
  const model: DashboardViewModel = {
    now,
    userName: (session?.user?.name ?? "").split(" ")[0] || "operação",
    orgName: activeContext?.tenantName ?? "sua organização",
    summary: {
      status: data.summaryStatus,
      reason: data.summaryReason,
      kpis: data.kpis,
      byStatus: summaryReady ? data.byStatus : null,
      critical: data.criticalWorkOrders,
      events: data.recentEvents,
      source: data.summarySource,
    },
    series: { status: seriesStatus, items: seriesStatus === "ready" ? series.value.points : [], source: series.value.source },
    dispatches: { status: access.readDispatches ? data.dispatchesStatus : "forbidden", items: data.dispatches },
    locations: { status: access.readLocations ? data.locationsStatus : "forbidden", items: data.locations },
    approvals,
    workOrders,
    rowDetail,
    access,
    state,
    stale: data.stale || series.stale,
    lastUpdatedAt: data.lastUpdatedAt,
    demo: data.summarySource === "mock" && !data.stale,
    onState,
    onRetry: () => {
      void data.refresh();
      if (readWorkOrders) void timeseries.refresh();
      if (approvals && approvals.status !== "ready") loadApprovals();
      if (workOrders && workOrders.status !== "ready") loadWorkOrders();
    },
    onNavigate: (to) => navigate(to),
    // "Abrir OS" leva sempre à PÁGINA da OS, com a volta ao Dashboard (e ao filtro) no estado da navegação.
    onOpenWorkOrder: (id) => navigate(`/work-orders/${id}`, { state: { from: `${location.pathname}${location.search}` } }),
    onCreate: () => navigate("/work-orders/new"),
  };

  return <DashboardViewB {...model} notice={<SingleDesignNotice screenKey="dashboard" />} />;
}

export default DashboardPage;
