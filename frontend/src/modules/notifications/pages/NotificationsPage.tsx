import { AlertTriangle, Bell, CheckCheck, Mail, Plus, Siren, Sparkles, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";

import { ProportionBars } from "../../../components/charts/ProportionBars";
import { DenseTable } from "../../../components/dense-list";
import type { DenseColumn } from "../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill } from "../../../components/patterns";
import { Alert, Skeleton } from "../../../components/ui";
import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { ApiError } from "../../../services/api/client";
import { useNarrowScreen } from "../../registry/price-tables/useNarrowScreen";
import { CreateNotificationDialog } from "../components/CreateNotificationDialog";
import { NotificationList } from "../components/NotificationList";
import {
  filterNotificationsByCategory,
  getNotificationCategory,
  isNotificationCategory,
  NOTIFICATION_CATEGORY_LABELS,
  NOTIFICATION_CATEGORY_ORDER,
  type NotificationCategory,
} from "../notification.adapter";
import {
  archiveNotification,
  listInboxNotifications,
  markAllNotificationsAsRead,
  markNotificationAsRead,
  runFleetAlerts,
} from "../notification.service";
import type { NotificationApiContext, NotificationItem, NotificationStatus } from "../notification.types";
import {
  formatNotifyAt,
  getScheduledStatusLabel,
  getScheduledStatusTone,
  SCHEDULED_PILL,
  getVisibilityLabel,
  interpretCancelError,
} from "../scheduled-notification.adapter";
import { cancelScheduledNotification, listScheduledNotifications } from "../scheduled-notification.service";
import type { ScheduledNotificationView } from "../scheduled-notification.types";

type FilterTab = "all" | NotificationStatus;
type CategoryFilter = "all" | NotificationCategory;

const SITUATIONS: readonly { readonly id: FilterTab; readonly label: string }[] = [
  { id: "all", label: "Todas" },
  { id: "unread", label: "Não lidas" },
  { id: "read", label: "Lidas" },
  { id: "archived", label: "Arquivadas" },
];

function isFilterTab(value: string | null): value is FilterTab {
  return value === "all" || value === "unread" || value === "read" || value === "archived";
}

const NOOP_SORT = () => {};
const PRESSED_BORDER = "var(--color-status-info)";
const PRESSED_TAG = { label: "Filtro ligado", bg: "var(--surface-panel-muted)", fg: "var(--color-status-info)" };
// Tetos do servidor por consulta: a caixa devolve até 50; as agendadas, até 20.
const INBOX_LIMIT = 50;
const SCHEDULED_LIMIT = 20;
const LOAD_ERROR = "Não foi possível carregar suas notificações.";
const SCHEDULED_ERROR = "Não foi possível carregar as notificações agendadas.";

type CardFilter = "unread" | "critical" | "warning";
type Loaded<T> = { readonly key: string; readonly items: T[]; readonly at: string };

function isRefusal(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 401 || error.status === 403);
}

function matchesCard(item: NotificationItem, filter: CardFilter): boolean {
  return filter === "unread" ? item.status === "unread" : item.severity === filter;
}

const scheduledColumns = (compact: boolean): DenseColumn<ScheduledNotificationView>[] => [
  { key: "title", header: "Título", width: "46%", render: (item) => <strong>{item.title}</strong> },
  { key: "notifyAt", header: "Data-alvo", width: "18%", tabular: true, render: (item) => formatNotifyAt(item.notifyAt, compact) },
  { key: "visibility", header: "Tipo", width: "16%", render: (item) => getVisibilityLabel(item.visibility) },
  {
    key: "status",
    header: "Situação",
    width: "16%",
    render: (item) => {
      const tone = SCHEDULED_PILL[getScheduledStatusTone(item.status)];
      return <StatusPill sm label={getScheduledStatusLabel(item.status)} bg={tone[0]} fg={tone[1]} />;
    },
  },
];

export function NotificationsPage() {
  const compact = useNarrowScreen("(max-width: 1024px)");
  const navigate = useNavigate();
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { permissions } = usePermissions();
  const [searchParams, setSearchParams] = useSearchParams();
  const listRequest = useRef(0);
  const [loaded, setLoaded] = useState<Loaded<NotificationItem> | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [refused, setRefused] = useState(false);
  const [cardFilter, setCardFilter] = useState<CardFilter | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [alertMessage, setAlertMessage] = useState<string | null>(null);
  const context = useMemo(() => buildNotificationContext(session?.accessToken, activeContext), [activeContext, session?.accessToken]);
  const canManage = permissions.includes("notifications:update");
  // Backend é a autoridade: `notifications:create` separa "criar/gerir/broadcast" de "ler as minhas".
  const canCreate = permissions.includes("notifications:create");

  // ── Notificações agendadas (motor Ω4C PR-04) — fundação do criador; central tenant-wide é PR-20 ──
  const [dialogOpen, setDialogOpen] = useState(false);
  const [scheduledData, setScheduledData] = useState<Loaded<ScheduledNotificationView> | null>(null);
  const [scheduledFailed, setScheduledFailed] = useState(false);
  const [scheduledLoading, setScheduledLoading] = useState(false);
  const [scheduledForbidden, setScheduledForbidden] = useState(false);
  const [scheduledError, setScheduledError] = useState<string | null>(null);
  const [scheduledFeedback, setScheduledFeedback] = useState<string | null>(null);
  const [cancelingId, setCancelingId] = useState<string | null>(null);

  // Filtros (situação + categoria) persistidos na URL — compartilháveis e estáveis no recarregamento.
  const statusParam = searchParams.get("status");
  const activeTab: FilterTab = isFilterTab(statusParam) ? statusParam : "all";
  const categoryParam = searchParams.get("categoria");
  const activeCategory: CategoryFilter = isNotificationCategory(categoryParam) ? categoryParam : "all";
  const mutedOnly = searchParams.get("muted") === "only";

  // O dado só vale para a organização (e a aba) em que foi lido.
  const scope = `${session?.user?.id ?? ""}|${activeContext?.tenantId ?? ""}|${activeContext?.branchId ?? ""}`;
  const listKey = `${scope}|${activeTab}|${mutedOnly}`;
  const current = loaded?.key === listKey ? loaded : null;
  const notifications = current?.items ?? [];
  const scheduledGood = scheduledData?.key === scope ? scheduledData : null;
  const scheduled = scheduledGood?.items ?? [];

  const refuse = useCallback(() => {
    setRefused(true);
    setLoaded(null);
    setScheduledData(null);
    setDialogOpen(false);
    setExpanded(null);
  }, []);

  function setNotifications(update: (items: NotificationItem[]) => NotificationItem[]) {
    setLoaded((previous) => (previous ? { ...previous, items: update(previous.items) } : previous));
  }

  const setParam = useCallback(
    (key: "status" | "categoria" | "muted", value: string) => {
      const next = new URLSearchParams(searchParams);
      if (value && value !== "all") next.set(key, value);
      else next.delete(key);
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  // WS-UI-REFRESH — loadNotifications(background): em segundo plano NÃO mostra o skeleton (mantém a
  // lista atual visível, sem flicker no auto-refresh); só a 1ª carga usa `loading`.
  const loadNotifications = useCallback(async (background = false) => {
    if (!context) return;
    const request = ++listRequest.current;

    if (!background) setLoading(true);
    setError(null);

    try {
      const status = activeTab === "all" ? undefined : activeTab;
      const items = await listInboxNotifications(context, { status, muted: mutedOnly ? "only" : undefined });
      if (request !== listRequest.current) return;
      setLoaded({ key: listKey, items, at: new Date().toISOString() });
      setLoadFailed(false);
      setRefused(false);
    } catch (err) {
      if (request !== listRequest.current) return;
      // D-007: nunca fabrica notificações. Recusa apaga o que havia; queda mantém o último dado, com aviso.
      if (isRefusal(err)) refuse();
      else setLoadFailed(true);
    } finally {
      if (request === listRequest.current) setLoading(false);
    }
  }, [activeTab, context, listKey, mutedOnly, refuse]);

  useEffect(() => {
    void loadNotifications();
    return () => { listRequest.current++; };
  }, [loadNotifications]);

  // WS-UI-REFRESH — o sistema recarrega sozinho em segundo plano (sem botão "Atualizar").
  useAutoRefresh(loadNotifications, { enabled: Boolean(context) && !refused });

  // Carrega as notificações agendadas do próprio criador (só quem tem `notifications:create`).
  const loadScheduled = useCallback(async () => {
    if (!context || !canCreate) return;

    setScheduledLoading(true);
    setScheduledError(null);
    try {
      const result = await listScheduledNotifications(context);
      const failed = result.source === "fallback" && !result.forbidden;
      setScheduledForbidden(result.forbidden);
      setScheduledFailed(failed);
      if (result.forbidden) setScheduledData(null);
      else if (!failed) setScheduledData({ key: scope, items: result.items, at: new Date().toISOString() });
    } catch {
      setScheduledFailed(true);
    } finally {
      setScheduledLoading(false);
    }
  }, [context, canCreate, scope]);

  useEffect(() => {
    void loadScheduled();
  }, [loadScheduled]);

  function handleScheduledCreated() {
    setScheduledFeedback("Notificação agendada com sucesso.");
    setScheduledError(null);
    void loadScheduled();
  }

  async function handleCancelScheduled(item: ScheduledNotificationView) {
    if (!context) return;
    if (typeof window !== "undefined" && typeof window.confirm === "function" && !window.confirm("Cancelar esta notificação agendada?")) {
      return;
    }

    setCancelingId(item.id);
    setScheduledFeedback(null);
    setScheduledError(null);
    try {
      await cancelScheduledNotification(context, item.id);
      setScheduledFeedback("Notificação cancelada.");
      await loadScheduled();
    } catch (err) {
      setScheduledError(interpretCancelError(err));
    } finally {
      setCancelingId(null);
    }
  }

  // Categoria e cartão são filtrados client-side sobre a janela já carregada (a situação vai ao endpoint).
  const byCategory = useMemo(
    () => filterNotificationsByCategory(notifications, activeCategory),
    [notifications, activeCategory],
  );
  const visibleNotifications = cardFilter ? byCategory.filter((item) => matchesCard(item, cardFilter)) : byCategory;
  const loadedUnread = notifications.filter((notification) => notification.status === "unread").length;

  function selectCategory(value: CategoryFilter) {
    setCardFilter(null);
    setExpanded(null);
    setParam("categoria", value);
  }

  function selectCard(value: CardFilter | null) {
    setCardFilter(value);
    setExpanded(null);
    if (activeCategory !== "all") setParam("categoria", "all");
  }

  function toggle(id: string) {
    setExpanded((open) => (open === id ? null : id));
  }

  async function handleMarkRead(notification: NotificationItem) {
    if (!context) return;

    setActionLoading(notification.id);
    try {
      const updated = await markNotificationAsRead(context, notification.id);
      setNotifications((items) => items.map((item) => (item.id === updated.id ? updated : item)));
      notifyCounterChanged();
    } catch {
      setError("Não foi possível marcar a notificação como lida.");
    } finally {
      setActionLoading(null);
    }
  }

  async function handleMarkAllRead() {
    if (!context) return;

    setActionLoading("read-all");
    try {
      await markAllNotificationsAsRead(context);
      await loadNotifications();
      notifyCounterChanged();
    } catch {
      setError("Não foi possível marcar todas as notificações como lidas.");
    } finally {
      setActionLoading(null);
    }
  }

  async function handleArchive(notification: NotificationItem) {
    if (!context) return;

    setActionLoading(notification.id);
    try {
      const updated = await archiveNotification(context, notification.id);
      setNotifications((items) =>
        activeTab === "all" || activeTab === "archived"
          ? items.map((item) => (item.id === updated.id ? updated : item))
          : items.filter((item) => item.id !== updated.id),
      );
      notifyCounterChanged();
    } catch {
      setError("Não foi possível arquivar a notificação.");
    } finally {
      setActionLoading(null);
    }
  }

  async function handleRunAlerts() {
    if (!context) return;

    setActionLoading("run-alerts");
    setError(null);
    setAlertMessage(null);
    try {
      await runFleetAlerts(context);
      await loadNotifications();
      notifyCounterChanged();
      setAlertMessage("Alertas atualizados");
    } catch {
      setError("Não foi possível gerar os alertas de frota.");
    } finally {
      setActionLoading(null);
    }
  }

  function handleOpen(notification: NotificationItem) {
    if (!notification.actionUrl?.startsWith("/") || notification.actionUrl.startsWith("//")) return;
    navigate(notification.actionUrl);
  }

  const busy = loading || Boolean(actionLoading);
  const noData = !current && (loading || loadFailed);
  const truncated = notifications.length >= INBOX_LIMIT;
  const stale = loadFailed && current;
  const scheduledStale = scheduledFailed && scheduledGood;

  const byKind = new Map<NotificationCategory, number>();
  for (const item of notifications) {
    const category = getNotificationCategory(item.type, item.sourceType);
    byKind.set(category, (byKind.get(category) ?? 0) + 1);
  }

  const cards = [
    { filter: null, label: "Notificações", hint: activeTab === "all" ? "em todas as situações" : "na situação escolhida", icon: Bell, count: notifications.length },
    { filter: "unread", label: "Não lidas", hint: "aguardando leitura", icon: Mail },
    { filter: "critical", label: "Críticas", hint: "severidade crítica", icon: Siren },
    { filter: "warning", label: "Atenção", hint: "severidade atenção", icon: AlertTriangle },
  ] as const;

  const chipLabel = cardFilter
    ? cards.find((card) => card.filter === cardFilter)!.label
    : activeCategory !== "all"
      ? NOTIFICATION_CATEGORY_LABELS[activeCategory]
      : null;

  const header = (
    <PageHeader
      kicker="Operação"
      title="Notificações"
      subtitle="Avisos e eventos operacionais do seu usuário na organização."
      actions={
        refused ? undefined : (
          <>
            {canManage ? (
              <button type="button" className="pat-btn" onClick={handleRunAlerts} disabled={busy}>
                <Sparkles size={15} aria-hidden />
                Gerar alertas
              </button>
            ) : null}
            {canManage && !mutedOnly ? (
              <button type="button" className="pat-btn" onClick={handleMarkAllRead} disabled={loadedUnread === 0 || Boolean(actionLoading)} title="Avisos silenciados continuam como estão">
                <CheckCheck size={15} aria-hidden />
                Marcar todas como lidas
              </button>
            ) : null}
            {canCreate ? (
              <button type="button" className="pat-btn pat-btn--primary" onClick={() => setDialogOpen(true)}>
                <Plus size={15} aria-hidden />
                Nova notificação
              </button>
            ) : null}
          </>
        )
      }
    />
  );

  if (refused) {
    return (
      <section className="page-stack work-orders-page notifications-page">
        {header}
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não tem permissão para consultar as notificações desta organização." />
      </section>
    );
  }

  if (!context) {
    return <StatePanel tone="error" title="Contexto indisponível" detail="Selecione uma organização ativa antes de consultar notificações." />;
  }

  return (
    <section className="page-stack work-orders-page notifications-page">
      {header}

      {stale ? <StaleDataBanner lastUpdatedAt={stale.at} onRetry={() => void loadNotifications()} /> : null}

      {alertMessage ? (
        <Alert title={alertMessage} tone="info">
          Os produtores de alertas de frota foram executados.
        </Alert>
      ) : null}
      {error ? (
        <Alert title="Falha nas notificações" tone="warning">
          {error}
        </Alert>
      ) : null}

      <div className="pat-kpi-row pat-kpi-row--4" aria-busy={loading || undefined}>
        {cards.map((card) => {
          const pressed = card.filter === null ? cardFilter === null && activeCategory === "all" : cardFilter === card.filter;
          const marked = pressed && card.filter !== null;
          const count = card.filter === null ? notifications.length : notifications.filter((item) => matchesCard(item, card.filter)).length;
          return (
            <KpiStatCard
              key={card.label}
              icon={card.icon}
              iconBg="var(--surface-panel-muted)"
              iconColor="var(--color-status-info)"
              value={noData ? "—" : count.toLocaleString("pt-BR")}
              label={card.label}
              hint={noData ? "sem dado agora" : truncated ? `nos primeiros ${notifications.length}` : card.hint}
              pressed={pressed}
              border={marked ? PRESSED_BORDER : undefined}
              tag={marked ? PRESSED_TAG : undefined}
              onClick={() => selectCard(card.filter === null || cardFilter === card.filter ? null : card.filter)}
            />
          );
        })}
      </div>

      {byKind.size > 0 ? (
        <section className="notificacoes-bloco">
          <h2 className="notificacoes-bloco__titulo">Por categoria</h2>
          <ProportionBars
            ariaLabel="Por categoria"
            pressedKey={activeCategory === "all" ? null : activeCategory}
            onSelect={(key) => selectCategory(activeCategory === key ? "all" : (key as NotificationCategory))}
            items={NOTIFICATION_CATEGORY_ORDER.filter((category) => byKind.has(category)).map((category) => ({
              key: category,
              label: NOTIFICATION_CATEGORY_LABELS[category],
              value: byKind.get(category)!,
              displayValue: byKind.get(category)!.toLocaleString("pt-BR"),
              color: "var(--color-status-info)",
            }))}
          />
        </section>
      ) : null}

      <FilterChip label={chipLabel} onClear={() => selectCard(null)} />
      <FilterChip
        label={activeTab === "all" ? null : `Situação: ${SITUATIONS.find((item) => item.id === activeTab)!.label}`}
        onClear={() => { setExpanded(null); setParam("status", "all"); }}
        clearLabel="Limpar situação"
      />

      <section className="notificacoes-lista" aria-label="Caixa de entrada">
        <div className="pat-os-toolbar">
          <div className="pat-os-tabs" role="group" aria-label="Filtrar notificações por categoria">
            {(["all", ...NOTIFICATION_CATEGORY_ORDER] as const).map((category) => (
              <button
                key={category}
                type="button"
                className={activeCategory === category ? "pat-os-tab pat-os-tab--active" : "pat-os-tab"}
                aria-pressed={activeCategory === category}
                onClick={() => selectCategory(category)}
              >
                {category === "all" ? "Todas" : NOTIFICATION_CATEGORY_LABELS[category]}
              </button>
            ))}
          </div>
          <label className="notificacoes-situacao">
            <span>Situação</span>
            <select value={activeTab} onChange={(event) => { setExpanded(null); setParam("status", event.target.value); }}>
              {SITUATIONS.map((item) => (
                <option key={item.id} value={item.id}>{item.label}</option>
              ))}
            </select>
          </label>
          <label className="notificacoes-situacao">
            <span>Exibir avisos</span>
            <select id="inbox-muted" value={mutedOnly ? "only" : "all"} onChange={(event) => {
              setExpanded(null);
              setCardFilter(null);
              setParam("muted", event.target.value);
            }}>
              <option value="all">Todos</option>
              <option value="only">Silenciadas</option>
            </select>
          </label>
          {noData ? null : (
            <span className="pat-os-count">
              {visibleNotifications.length === 1 ? "1 notificação" : `${visibleNotifications.length} notificações`}
              {truncated ? ` · nos primeiros ${notifications.length}` : ""}
            </span>
          )}
        </div>
        {loading && !current ? <Skeleton lines={5} /> : null}
        {!loading && loadFailed && !current ? (
          <StatePanel
            tone="error"
            embedded
            title={LOAD_ERROR}
            detail="Nenhuma notificação é exibida para não apresentar informação que ainda não existe."
            actions={<StatePanelAction label="Tentar de novo" onClick={() => void loadNotifications()} />}
          />
        ) : null}
        {!noData ? (
          <NotificationList
            notifications={visibleNotifications}
            expandedId={expanded}
            onToggle={(item) => toggle(item.id)}
            onArchive={canManage ? handleArchive : undefined}
            onMarkRead={canManage ? handleMarkRead : undefined}
            onOpen={handleOpen}
          />
        ) : null}
      </section>

      {canCreate ? (
        <section className="notificacoes-lista" aria-label="Notificações agendadas">
          <div className="pat-os-toolbar">
            <h2 className="notificacoes-bloco__titulo">Notificações agendadas</h2>
            {scheduled.length >= SCHEDULED_LIMIT ? <span className="pat-os-count">nos primeiros {scheduled.length}</span> : null}
          </div>
          {scheduledFeedback ? (
            <Alert title="Tudo certo" tone="info">
              {scheduledFeedback}
            </Alert>
          ) : null}
          {scheduledError ? (
            <Alert title="Falha nas notificações agendadas" tone="warning">
              {scheduledError}
            </Alert>
          ) : null}
          {scheduledStale ? <StaleDataBanner lastUpdatedAt={scheduledStale.at} onRetry={() => void loadScheduled()} /> : null}

          {scheduledForbidden ? (
            <StatePanel tone="forbidden" embedded title="Acesso não permitido" detail="Você não tem permissão para ver as notificações agendadas." />
          ) : scheduledLoading && !scheduledGood ? (
            <Skeleton lines={3} />
          ) : scheduledFailed && !scheduledGood ? (
            <StatePanel
              tone="error"
              embedded
              title={SCHEDULED_ERROR}
              detail="Verifique a conexão e tente de novo."
              actions={<StatePanelAction label="Tentar de novo" onClick={() => void loadScheduled()} />}
            />
          ) : scheduled.length === 0 ? (
            <p className="notificacoes-vazio" data-state="empty">
              <strong>Sem notificações agendadas</strong> Use “Nova notificação” para avisar você mesmo ou a organização em uma data e hora.
            </p>
          ) : (
            <DenseTable
              rows={scheduled}
              keyForRow={(item) => item.id}
              columns={scheduledColumns(compact)}
              cellTitle={(item, key) => (key === "title" ? item.title : key === "notifyAt" ? formatNotifyAt(item.notifyAt) : undefined)}
              sort={null}
              onSort={NOOP_SORT}
              onRowClick={(item) => toggle(item.id)}
              expandedKey={expanded}
              renderDetail={(item) => (
                <div className="pat-ab-detail-content">
                  <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
                    <DetailProp label="Título">{item.title}</DetailProp>
                    <DetailProp label="Mensagem">{item.message || "—"}</DetailProp>
                    <DetailProp label="Data-alvo">{formatNotifyAt(item.notifyAt)}</DetailProp>
                    <DetailProp label="Visibilidade">{getVisibilityLabel(item.visibility)}</DetailProp>
                    <DetailProp label="Situação">{getScheduledStatusLabel(item.status)}</DetailProp>
                  </div>
                  {item.status === "pending" ? (
                    <div className="pat-ab-detail-actions">
                      <button
                        type="button"
                        className="pat-btn"
                        disabled={cancelingId === item.id}
                        onClick={() => void handleCancelScheduled(item)}
                        aria-label={`Cancelar notificação agendada: ${item.title}`}
                      >
                        <Trash2 size={14} aria-hidden /> Cancelar
                      </button>
                    </div>
                  ) : null}
                </div>
              )}
            />
          )}
        </section>
      ) : null}

      {canCreate && context ? (
        <CreateNotificationDialog
          open={dialogOpen}
          onClose={() => setDialogOpen(false)}
          context={context}
          onCreated={handleScheduledCreated}
        />
      ) : null}
    </section>
  );
}

export function buildNotificationContext(
  token: string | undefined,
  activeContext: ReturnType<typeof useTenantContext>["activeContext"],
): NotificationApiContext | null {
  if (!activeContext) return null;

  return {
    token,
    tenantId: activeContext.tenantId,
    branchId: activeContext.branchId,
    role: activeContext.role,
    permissions: activeContext.permissions,
  };
}

function notifyCounterChanged(): void {
  window.dispatchEvent(new Event("notifications:changed"));
}
