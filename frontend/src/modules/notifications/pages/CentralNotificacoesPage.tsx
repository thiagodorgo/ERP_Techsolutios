import { Ban, CalendarClock, List, Plus, Send, Trash2 } from "lucide-react";
import type { CSSProperties } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { ProportionBars } from "../../../components/charts/ProportionBars";
import type { DenseColumn } from "../../../components/dense-list";
import { DenseTable } from "../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction, StatusPill } from "../../../components/patterns";
import { Alert, Button, Card, Chip, Input, Select, Skeleton } from "../../../components/ui";
import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { CreateNotificationDialog } from "../components/CreateNotificationDialog";
import type { NotificationApiContext } from "../notification.types";
import {
  formatNotifyAt,
  getRemindBeforeLabel,
  getScheduledStatusLabel,
  getScheduledStatusTone,
  getSourceTypeLabel,
  getVisibilityLabel,
  interpretCancelError,
  SCHEDULED_PILL,
} from "../scheduled-notification.adapter";
import { cancelCentralScheduledNotification, listCentralScheduledNotifications } from "../scheduled-notification.service";
import type {
  CentralScheduledNotificationStatusFilter,
  CentralScheduledNotificationView,
} from "../scheduled-notification.types";
import { useNarrowScreen } from "../../registry/price-tables/useNarrowScreen";

// Ω4C PR-20 (D-Ω4C-NOTIF-CENTRAL-SPLIT) — Central de Notificações (tenant-wide). Recria o COMPORTAMENTO do
// AutEM `controle / notificações` (lista TODAS as notificações agendadas da org — manutenção, multas,
// seguros, contas a pagar e avulsas; cadastrar e excluir) no visual do ERP. Consome o motor PR-04:
// GET /notifications/scheduled/central + DELETE .../central/:id + POST /notifications/scheduled (reuso do
// CreateNotificationDialog). §2.8: a view nunca carrega customRecipientIds/sourceId/tenant_id/createdBy.
// Editar = DEFERIDO (D-007, honest-partial). Estados §7: loading/empty/error/acesso não permitido/desatualizado.

const STATUS_FILTER_OPTIONS: readonly { readonly value: CentralScheduledNotificationStatusFilter; readonly label: string }[] = [
  { value: "all", label: "Todas" },
  { value: "pending", label: "Pendentes" },
  { value: "fired", label: "Disparadas" },
  { value: "cancelled", label: "Canceladas" },
];

const NOOP_SORT = () => {};

const countStyle: CSSProperties = { fontSize: "var(--text-sm)", color: "var(--text-secondary)", fontWeight: 700 };
const actionsStyle: CSSProperties = { display: "flex", alignItems: "flex-end", gap: "var(--space-8)", flexWrap: "wrap" };
const titleRowStyle: CSSProperties = { display: "inline-flex", alignItems: "center", gap: "var(--space-8)" };
const PRESSED_BORDER = "var(--color-status-info)";
const PRESSED_TAG = { label: "Filtro ligado", bg: "var(--surface-panel-muted)", fg: "var(--color-status-info)" };
// Teto do servidor por consulta.
const CENTRAL_LIMIT = 20;
const LOAD_ERROR = "Não foi possível carregar as notificações agendadas.";

type ListFilter = { readonly kind: "status"; readonly key: string } | { readonly kind: "source"; readonly key: string };

const sourceKey = (item: CentralScheduledNotificationView) => item.sourceType || "none";

// ── View pura (SSR-testável; totalmente controlada pelo container) ────────────────
export type CentralNotificacoesViewProps = {
  readonly items: readonly CentralScheduledNotificationView[];
  readonly loading: boolean;
  readonly isRefreshing: boolean;
  readonly forbidden: boolean;
  readonly error: string | null;
  readonly feedback: string | null;
  readonly statusFilter: CentralScheduledNotificationStatusFilter;
  readonly from: string;
  readonly to: string;
  readonly invalidSource?: boolean;
  readonly onInvalidSourceChange?: (value: boolean) => void;
  readonly canCreate: boolean;
  readonly cancelingId: string | null;
  readonly onStatusFilterChange: (value: CentralScheduledNotificationStatusFilter) => void;
  readonly onFromChange: (value: string) => void;
  readonly onToChange: (value: string) => void;
  readonly onCreateClick: () => void;
  readonly onCancelItem: (item: CentralScheduledNotificationView) => void;
  readonly onRetry: () => void;
  /** Falha de uma ação (excluir). */
  readonly actionError?: string | null;
  /** Hora do último dado bom, quando a atualização falhou e a lista continua na tela. */
  readonly staleAt?: string | null;
  /** Linha que já nasce aberta. */
  readonly initialExpandedId?: string | null;
};

export function CentralNotificacoesView({
  items,
  loading,
  isRefreshing,
  forbidden,
  error,
  feedback,
  statusFilter,
  from,
  to,
  invalidSource,
  onInvalidSourceChange,
  canCreate,
  cancelingId,
  onStatusFilterChange,
  onFromChange,
  onToChange,
  onCreateClick,
  onCancelItem,
  onRetry,
  actionError,
  staleAt,
  initialExpandedId = null,
}: CentralNotificacoesViewProps) {
  const [listFilter, setListFilter] = useState<ListFilter | null>(null);
  const [expanded, setExpanded] = useState<string | null>(initialExpandedId);
  // CA-I: na janela estreita, a coluna que também está no detalhe sai da linha.
  const tight = useNarrowScreen("(max-width: 800px)");
  const columns: DenseColumn<CentralScheduledNotificationView>[] = [
    {
      key: "title",
      header: "Título",
      width: "23%",
      render: (item) => (
        <span style={titleRowStyle}>
          <strong>{item.title || "—"}</strong>
          {item.mine ? <Chip tone="info">Você</Chip> : null}
        </span>
      ),
    },
    { key: "notifyAt", header: "Data-alvo", width: "15%", tabular: true, render: (item) => formatNotifyAt(item.notifyAt).replace(/^(\d{2}\/\d{2}\/)\d{2}(\d{2}).*$/, "$1$2") },
    { key: "remind", header: "Antecedência", width: "18%", render: (item) => getRemindBeforeLabel(item.remindBeforeMinutes) },
    { key: "visibility", header: "Tipo", width: "10%", render: (item) => getVisibilityLabel(item.visibility) },
    { key: "source", header: "Origem", width: "13%", render: (item) => getSourceTypeLabel(item.sourceType) },
    {
      key: "status",
      header: "Situação",
      width: "21%",
      render: (item) => {
        const [bg, fg] = SCHEDULED_PILL[getScheduledStatusTone(item.status)];
        return <StatusPill sm label={getScheduledStatusLabel(item.status)} bg={bg} fg={fg} />;
      },
    },
  ];

  const noData = items.length === 0 && (loading || Boolean(error));
  const truncated = items.length >= CENTRAL_LIMIT;
  const countOf = (status: string) => items.filter((item) => item.status === status).length;
  const visible = listFilter
    ? items.filter((item) => (listFilter.kind === "status" ? item.status : sourceKey(item)) === listFilter.key)
    : items;

  function applyFilter(next: ListFilter | null) {
    setListFilter(next);
    setExpanded(null);
  }

  const bySource = new Map<string, CentralScheduledNotificationView[]>();
  for (const item of items) bySource.set(sourceKey(item), [...(bySource.get(sourceKey(item)) ?? []), item]);
  const sources = [...bySource].sort(([, a], [, b]) => b.length - a.length);

  const cards = [
    { key: null, label: "Total", hint: "após os filtros", icon: List },
    { key: "pending", label: "Pendentes", hint: "ainda vão disparar", icon: CalendarClock },
    { key: "fired", label: "Disparadas", hint: "já enviadas", icon: Send },
    { key: "cancelled", label: "Canceladas", hint: "não serão enviadas", icon: Ban },
  ] as const;

  const chipLabel = !listFilter
    ? null
    : listFilter.kind === "status"
      ? getScheduledStatusLabel(listFilter.key as CentralScheduledNotificationView["status"])
      : getSourceTypeLabel(bySource.get(listFilter.key)?.[0]?.sourceType);

  const header = (
    <PageHeader
      kicker="Controle · Notificações"
      title="Central de Notificações"
      subtitle="Todas as notificações agendadas da organização — de manutenção, multas, seguros, contas a pagar e avisos avulsos."
      actions={
        canCreate ? (
          <Button type="button" onClick={onCreateClick}>
            <Plus size={16} aria-hidden /> Cadastrar notificação
          </Button>
        ) : undefined
      }
    />
  );

  const filters = (
    <div style={actionsStyle}>
      <Select
        label="Situação"
        value={statusFilter}
        onChange={(event) => onStatusFilterChange(event.target.value as CentralScheduledNotificationStatusFilter)}
      >
        {STATUS_FILTER_OPTIONS.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </Select>
      <Input label="De" type="date" value={from} onChange={(event) => onFromChange(event.target.value)} />
      <Input label="Até" type="date" value={to} onChange={(event) => onToChange(event.target.value)} />
      {canCreate && onInvalidSourceChange ? (
        <label><input type="checkbox" checked={invalidSource} onChange={(event) => onInvalidSourceChange(event.target.checked)} /> Avisos com fonte inválida</label>
      ) : null}
    </div>
  );

  if (forbidden) {
    return (
      <section className="page-stack work-orders-page">
        {header}
        <StatePanel
          tone="forbidden"
          title="Acesso não permitido"
          detail="Seu perfil não tem permissão para gerir as notificações desta organização. Fale com um administrador se precisar deste acesso."
        />
      </section>
    );
  }

  return (
    <section className="page-stack work-orders-page">
      {header}
      {filters}

      {staleAt ? <StaleDataBanner lastUpdatedAt={staleAt} onRetry={onRetry} /> : null}

      {feedback ? (
        <Alert title="Tudo certo" tone="info">
          {feedback}
        </Alert>
      ) : null}
      {actionError ? (
        <Alert title="Ação não concluída" tone="danger">
          {actionError}
        </Alert>
      ) : null}

      <div className="pat-kpi-row pat-kpi-row--4" aria-busy={loading || undefined}>
        {cards.map((card) => {
          const pressed = card.key === null ? listFilter === null : listFilter?.kind === "status" && listFilter.key === card.key;
          const marked = pressed && card.key !== null;
          const count = card.key === null ? items.length : countOf(card.key);
          return (
            <KpiStatCard
              key={card.label}
              icon={card.icon}
              iconBg="var(--surface-panel-muted)"
              iconColor="var(--color-status-info)"
              value={noData ? "—" : count.toLocaleString("pt-BR")}
              label={card.label}
              hint={noData ? "sem dado agora" : truncated ? `nos primeiros ${items.length}` : card.hint}
              pressed={pressed}
              border={marked ? PRESSED_BORDER : undefined}
              tag={marked ? PRESSED_TAG : undefined}
              onClick={() =>
                applyFilter(card.key === null || (listFilter?.kind === "status" && listFilter.key === card.key) ? null : { kind: "status", key: card.key })
              }
            />
          );
        })}
      </div>

      {sources.length > 0 ? (
        <Card title="Por origem">
          <ProportionBars
            ariaLabel="Por origem"
            pressedKey={listFilter?.kind === "source" ? listFilter.key : null}
            onSelect={(key) => applyFilter(listFilter?.kind === "source" && listFilter.key === key ? null : { kind: "source", key })}
            items={sources.map(([key, group]) => ({
              key,
              label: getSourceTypeLabel(group[0]!.sourceType),
              value: group.length,
              displayValue: group.length.toLocaleString("pt-BR"),
              color: "var(--color-status-info)",
            }))}
          />
        </Card>
      ) : null}

      <FilterChip label={chipLabel} onClear={() => applyFilter(null)} />

      <Card
        title="Notificações agendadas"
        action={
          noData ? undefined : (
            <span style={countStyle}>
              {visible.length} notificação(ões){truncated ? ` · nos primeiros ${items.length}` : ""}
              {isRefreshing ? " · atualizando…" : ""}
            </span>
          )
        }
      >
        {loading && items.length === 0 ? <Skeleton lines={6} /> : null}

        {!loading && error && items.length === 0 ? (
          <StatePanel
            tone="error"
            embedded
            title="Não foi possível carregar"
            detail={error}
            actions={<StatePanelAction label="Tentar de novo" onClick={onRetry} />}
          />
        ) : null}

        {!noData && visible.length === 0 ? (
          <StatePanel
            tone="empty"
            embedded
            title="Nenhuma notificação cadastrada"
            detail="Cadastre uma notificação avulsa ou aguarde os avisos gerados por manutenção, multas, seguros e contas a pagar."
          />
        ) : null}

        {visible.length > 0 ? (
          <DenseTable
            rows={visible}
            keyForRow={(item) => item.id}
            columns={tight ? columns.filter((column) => column.key !== "visibility" && column.key !== "source") : columns}
            cellTitle={(item, key) => (key === "title" ? item.title : key === "notifyAt" ? formatNotifyAt(item.notifyAt) : key === "visibility" ? getVisibilityLabel(item.visibility) : undefined)}
            sort={null}
            onSort={NOOP_SORT}
            onRowClick={(item) => setExpanded((current) => (current === item.id ? null : item.id))}
            expandedKey={expanded}
            renderDetail={(item) => (
              <div className="pat-ab-detail-content">
                <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
                  <DetailProp label="Título">{item.title || "—"}</DetailProp>
                  <DetailProp label="Mensagem">{item.message || "—"}</DetailProp>
                  <DetailProp label="Data-alvo">{formatNotifyAt(item.notifyAt)}</DetailProp>
                  <DetailProp label="Antecedência">{getRemindBeforeLabel(item.remindBeforeMinutes)}</DetailProp>
                  <DetailProp label="Tipo">{getVisibilityLabel(item.visibility)}</DetailProp>
                  <DetailProp label="Origem">{getSourceTypeLabel(item.sourceType)}</DetailProp>
                  <DetailProp label="Situação">{getScheduledStatusLabel(item.status)}</DetailProp>
                </div>
                {/* Excluir = soft-cancel; só faz sentido em PENDENTE (RN-NOTIFCEN-04). */}
                {item.status === "pending" ? (
                  <div className="pat-ab-detail-actions" role="group" aria-label="Ações">
                    <button
                      type="button"
                      className="pat-btn"
                      disabled={cancelingId === item.id}
                      aria-label={`Excluir notificação: ${item.title}`}
                      onClick={() => onCancelItem(item)}
                    >
                      <Trash2 size={14} aria-hidden /> Excluir
                    </button>
                  </div>
                ) : null}
              </div>
            )}
          />
        ) : null}
      </Card>
    </section>
  );
}

// ── Container: contexto + carga tenant-wide + filtros + ações ao backend ──────────
export function CentralNotificacoesPage() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();
  const context = useMemo(
    () => buildCentralContext(session?.accessToken, activeContext),
    [activeContext, session?.accessToken],
  );
  // Backend é a autoridade: a Central é gestão/broadcast (notifications:create), NÃO o inbox (read).
  const canCreate = can("notifications:create");

  const [statusFilter, setStatusFilter] = useState<CentralScheduledNotificationStatusFilter>("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [invalidSource, setInvalidSource] = useState(false);
  const [loaded, setLoaded] = useState<{ key: string; items: CentralScheduledNotificationView[]; at: string } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [forbidden, setForbidden] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [cancelingId, setCancelingId] = useState<string | null>(null);

  // O dado só vale para a organização e os filtros em que foi lido.
  const listKey = `${context?.tenantId ?? ""}|${context?.branchId ?? ""}|${statusFilter}|${from}|${to}|${invalidSource}`;
  const current = loaded?.key === listKey ? loaded : null;
  const items = current?.items ?? [];

  // WS-UI-REFRESH — em segundo plano (background) NÃO mostra skeleton: mantém a lista visível sem flicker.
  const load = useCallback(
    async (background = false) => {
      if (!context) return;

      if (background) setIsRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const result = await listCentralScheduledNotifications(context, {
          status: statusFilter === "all" ? undefined : statusFilter,
          from: from || undefined,
          to: to || undefined,
          invalidSource,
        });
        setForbidden(result.forbidden);
        if (result.forbidden) {
          setLoaded(null);
          setDialogOpen(false);
        } else if (result.source === "fallback") {
          setError(LOAD_ERROR);
        } else {
          setLoaded({ key: listKey, items: result.items, at: new Date().toISOString() });
        }
      } catch {
        // D-007: nunca fabrica notificações; a queda mantém o último dado, com aviso.
        setError(LOAD_ERROR);
      } finally {
        setLoading(false);
        setIsRefreshing(false);
      }
    },
    [context, statusFilter, from, to, invalidSource, listKey],
  );

  useEffect(() => {
    void load();
  }, [load]);

  // O sistema recarrega sozinho em segundo plano (dados desatualizados §7); pausa se não há acesso.
  useAutoRefresh(load, { enabled: Boolean(context) && !forbidden });

  function handleCreated() {
    setFeedback("Notificação agendada com sucesso.");
    setError(null);
    setActionError(null);
    void load();
  }

  async function handleCancel(item: CentralScheduledNotificationView) {
    if (!context) return;
    if (typeof window !== "undefined" && typeof window.confirm === "function" && !window.confirm("Excluir esta notificação agendada?")) {
      return;
    }

    setCancelingId(item.id);
    setFeedback(null);
    setActionError(null);
    try {
      await cancelCentralScheduledNotification(context, item.id);
      setFeedback("Notificação excluída.");
      await load();
    } catch (err) {
      setActionError(interpretCancelError(err));
    } finally {
      setCancelingId(null);
    }
  }

  if (!context && !forbidden) {
    return <StatePanel tone="error" title="Contexto indisponível" detail="Selecione uma organização ativa antes de gerir as notificações." />;
  }

  return (
    <>
      <CentralNotificacoesView
        items={items}
        loading={loading}
        isRefreshing={isRefreshing}
        forbidden={forbidden}
        error={error}
        feedback={feedback}
        statusFilter={statusFilter}
        from={from}
        to={to}
        invalidSource={invalidSource}
        onInvalidSourceChange={setInvalidSource}
        canCreate={canCreate}
        cancelingId={cancelingId}
        onStatusFilterChange={setStatusFilter}
        onFromChange={setFrom}
        onToChange={setTo}
        onCreateClick={() => setDialogOpen(true)}
        onCancelItem={(item) => void handleCancel(item)}
        onRetry={() => void load()}
        actionError={actionError}
        staleAt={error && current && current.items.length > 0 ? current.at : null}
      />
      {canCreate && context ? (
        <CreateNotificationDialog open={dialogOpen} onClose={() => setDialogOpen(false)} context={context} onCreated={handleCreated} />
      ) : null}
    </>
  );
}

// Contexto de API a partir da sessão + organização ativa (espelha buildNotificationContext do inbox, sem
// acoplar à página do inbox — que é intocada nesta fatia).
function buildCentralContext(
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

export default CentralNotificacoesPage;
