import { CalendarCheck, Clock, LogIn, MonitorSmartphone, ShieldOff } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";

import { ProportionBars } from "../../../components/charts/ProportionBars";
import type { DenseColumn } from "../../../components/dense-list";
import { DenseListPagination, DenseTable, useDenseList } from "../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../components/patterns";
import { Alert, Card, Chip, Skeleton } from "../../../components/ui";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { RevokeSessionDialog } from "../components/RevokeSessionDialog";
import {
  formatWhen,
  getSessionStatusLabel,
  getSessionStatusTone,
  interpretRevokeError,
  SESSION_REVOKE_CAVEAT,
  shouldOfferRevoke,
  toEpoch,
} from "../sessions.adapter";
import { revokeSession } from "../sessions.service";
import type { SessionsApiContext, SessionView } from "../sessions.types";
import { useLastGood } from "../useLastGood";
import { useSessions } from "../useSessions";

const DAY_MS = 86_400_000;
const PRESSED_BORDER = "var(--color-status-info)";
const PRESSED_TAG = { label: "Filtro ligado", bg: "var(--surface-panel-muted)", fg: "var(--color-status-info)" };

const DAY_KEY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" });

type ListFilter = { readonly kind: "used" | "opened" | "idle" } | { readonly kind: "device"; readonly key: string };

function isToday(value: string): boolean {
  const epoch = toEpoch(value);
  return Number.isFinite(epoch) && DAY_KEY.format(epoch) === DAY_KEY.format(Date.now());
}

function matches(session: SessionView, filter: ListFilter): boolean {
  if (filter.kind === "device") return session.deviceLabel === filter.key;
  if (filter.kind === "used") return isToday(session.lastActivityAt);
  if (filter.kind === "opened") return isToday(session.loginAt);
  return Date.now() - toEpoch(session.lastActivityAt) > 7 * DAY_MS;
}

// Ω4C PR-11 — Sessões ativas + revogar. Gate de rota sessions:read; a ação Revogar exige sessions:revoke
// (auditor vê a lista mas NÃO o botão). Honest: a revogação corta o próximo refresh (em até ~15 min); o copy
// nunca promete logout instantâneo. §2.8: a view nunca carrega token/IP/tenant_id.
export function SessoesPage() {
  const { can } = usePermissions();
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { data, loading, isRefreshing, refresh } = useSessions();

  const context = useMemo<SessionsApiContext | null>(
    () =>
      activeContext
        ? {
            token: session?.accessToken,
            tenantId: activeContext.tenantId,
            branchId: activeContext.branchId,
            role: activeContext.role,
            permissions: activeContext.permissions,
          }
        : null,
    [activeContext, session?.accessToken],
  );

  const [pending, setPending] = useState<SessionView | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const sending = useRef(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [listFilter, setListFilter] = useState<ListFilter | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  const canRevoke = can("sessions:revoke");
  const forbidden = data.source === "forbidden";
  const failed = data.source === "fallback";
  const fresh = !loading && !forbidden && !failed;
  const scope = `${activeContext?.tenantId ?? ""}|${activeContext?.branchId ?? ""}`;
  const good = useLastGood(data, fresh, forbidden, data.sessions, scope);
  const sessions = fresh ? data.sessions : forbidden ? [] : good?.value ?? [];
  const noData = !fresh && !good;

  async function confirmRevoke() {
    if (!context || !pending || sending.current) return;
    sending.current = true;
    setBusyId(pending.id);
    setActionError(null);
    setNotice(null);
    try {
      await revokeSession(context, pending.id);
      setNotice(SESSION_REVOKE_CAVEAT);
      setPending(null);
      await refresh();
    } catch (error) {
      setActionError(interpretRevokeError(error));
    } finally {
      sending.current = false;
      setBusyId(null);
    }
  }

  const isOwn = (item: SessionView) => item.id === session?.sessionId;

  const columns: DenseColumn<SessionView>[] = [
    {
      key: "user",
      header: "Usuário",
      width: "28%",
      sortable: true,
      sortValue: (item) => item.userLabel,
      render: (item) => (
        <span>
          <strong>{item.userLabel}</strong>
          {isOwn(item) ? <> <Chip tone="info">Esta sessão</Chip></> : null}
        </span>
      ),
    },
    { key: "device", header: "Dispositivo", width: "20%", sortable: true, sortValue: (item) => item.deviceLabel, render: (item) => item.deviceLabel },
    { key: "loginAt", header: "Início", width: "16%", tabular: true, sortable: true, sortValue: (item) => item.loginAt, render: (item) => formatWhen(item.loginAt).slice(0, 8) },
    { key: "lastActivityAt", header: "Último acesso", width: "21%", tabular: true, sortable: true, sortValue: (item) => item.lastActivityAt, render: (item) => formatWhen(item.lastActivityAt).slice(0, 8) },
    {
      key: "status",
      header: "Situação",
      width: "15%",
      sortable: true,
      sortValue: (item) => getSessionStatusLabel(item.status),
      render: (item) => <Chip tone={getSessionStatusTone(item.status)}>{getSessionStatusLabel(item.status)}</Chip>,
    },
  ];

  const denseFilter = useCallback((rows: readonly SessionView[], base: { search: string }) => {
    const term = base.search.trim().toLowerCase();
    if (!term) return [...rows];
    return rows.filter((item) =>
      `${item.userLabel} ${item.deviceLabel} ${getSessionStatusLabel(item.status)}`.toLowerCase().includes(term),
    );
  }, []);

  const listItems = listFilter ? sessions.filter((item) => matches(item, listFilter)) : sessions;
  const dense = useDenseList<SessionView>({
    items: listItems,
    columns,
    filter: denseFilter,
    defaultSort: { key: "lastActivityAt", dir: "desc" },
  });

  function applyFilter(next: ListFilter | null) {
    setListFilter(next);
    setExpanded(null);
    dense.setPage(1);
  }

  const byDevice = new Map<string, number>();
  for (const item of sessions) byDevice.set(item.deviceLabel, (byDevice.get(item.deviceLabel) ?? 0) + 1);
  const devices = [...byDevice].sort(([, a], [, b]) => b - a);

  const cards = [
    { kind: null, label: "Sessões", hint: "na organização", icon: MonitorSmartphone },
    { kind: "used", label: "Usadas hoje", hint: "com acesso hoje", icon: CalendarCheck },
    { kind: "opened", label: "Abertas hoje", hint: "iniciadas hoje", icon: LogIn },
    { kind: "idle", label: "Sem uso há mais de 7 dias", hint: "paradas há uma semana", icon: Clock },
  ] as const;

  const header = (
    <PageHeader
      kicker="Controle · Usuários"
      title="Sessões"
      subtitle="Sessões ativas de usuários da organização. Revogar encerra o acesso no próximo ciclo de renovação (em até ~15 min)."
    />
  );

  if (forbidden) {
    return (
      <section className="page-stack work-orders-page">
        {header}
        <StatePanel
          tone="forbidden"
          title="Acesso não permitido"
          detail="Seu perfil não tem permissão para consultar as sessões ativas desta organização. Fale com um administrador se precisar deste acesso."
        />
      </section>
    );
  }

  return (
    <section className="page-stack work-orders-page">
      {header}

      {failed && good ? <StaleDataBanner lastUpdatedAt={good.at} onRetry={() => void refresh()} /> : null}

      {notice ? (
        <Alert title="Sessão revogada" tone="info">
          {notice}
        </Alert>
      ) : null}
      {actionError ? (
        <Alert title="Ação não concluída" tone="danger">
          {actionError}
        </Alert>
      ) : null}

      <div className="pat-kpi-row pat-kpi-row--4" aria-busy={loading || undefined}>
        {cards.map((card) => {
          const pressed = card.kind === null ? listFilter === null : listFilter?.kind === card.kind;
          const marked = pressed && card.kind !== null;
          const count = card.kind === null ? sessions.length : sessions.filter((item) => matches(item, { kind: card.kind })).length;
          return (
            <KpiStatCard
              key={card.label}
              icon={card.icon}
              iconBg="var(--surface-panel-muted)"
              iconColor="var(--color-status-info)"
              value={noData ? "—" : count.toLocaleString("pt-BR")}
              label={card.label}
              hint={noData ? "sem dado agora" : card.hint}
              pressed={pressed}
              border={marked ? PRESSED_BORDER : undefined}
              tag={marked ? PRESSED_TAG : undefined}
              onClick={() => applyFilter(card.kind === null || listFilter?.kind === card.kind ? null : { kind: card.kind })}
            />
          );
        })}
      </div>

      {devices.length > 0 ? (
        <Card title="Sessões por dispositivo">
          <ProportionBars
            ariaLabel="Sessões por dispositivo"
            pressedKey={listFilter?.kind === "device" ? listFilter.key : null}
            onSelect={(key) => applyFilter(listFilter?.kind === "device" && listFilter.key === key ? null : { kind: "device", key })}
            items={devices.map(([key, count]) => ({
              key,
              label: key,
              value: count,
              displayValue: count.toLocaleString("pt-BR"),
              color: "var(--color-status-info)",
            }))}
          />
        </Card>
      ) : null}

      <FilterChip
        label={listFilter ? (listFilter.kind === "device" ? listFilter.key : cards.find((card) => card.kind === listFilter.kind)!.label) : null}
        onClear={() => applyFilter(null)}
      />

      <Card title="Sessões ativas" action={noData ? undefined : <span>{dense.total} sessão(ões){isRefreshing ? " · atualizando…" : ""}</span>}>
        {loading && noData ? <Skeleton lines={6} /> : null}

        {!loading && failed && !good ? (
          <StatePanel
            tone="error"
            embedded
            title="Não foi possível carregar as sessões"
            detail="Houve uma falha ao buscar as sessões ativas. Nenhuma sessão é exibida para não apresentar informação que ainda não existe."
            actions={<StatePanelAction label="Tentar de novo" onClick={() => void refresh()} />}
          />
        ) : null}

        {!noData && dense.total === 0 ? (
          <StatePanel
            tone="empty"
            embedded
            title="Nenhuma sessão ativa"
            detail={
              listFilter || dense.hasActiveFilters
                ? "Ajuste a busca para encontrar sessões ativas."
                : "Não há sessões ativas no momento. Assim que usuários entrarem, elas aparecerão aqui."
            }
          />
        ) : null}

        {dense.total > 0 ? (
          <>
            <DenseTable
              rows={dense.visibleItems}
              keyForRow={(item) => item.id}
              columns={columns}
              cellTitle={(item, key) => {
                if (key === "loginAt") return formatWhen(item.loginAt);
                if (key === "lastActivityAt") return formatWhen(item.lastActivityAt);
                return key === "user" ? item.userLabel : key === "device" ? item.deviceLabel : undefined;
              }}
              sort={dense.sort}
              onSort={dense.toggleSort}
              onRowClick={(item) => setExpanded((current) => (current === item.id ? null : item.id))}
              expandedKey={expanded}
              renderDetail={(item) => (
                <div className="pat-ab-detail-content">
                  <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
                    <DetailProp label="Usuário">
                      {item.userLabel}
                      {isOwn(item) ? " (esta sessão, a sua)" : ""}
                    </DetailProp>
                    <DetailProp label="Dispositivo">{item.deviceLabel}</DetailProp>
                    <DetailProp label="Início">{formatWhen(item.loginAt)}</DetailProp>
                    <DetailProp label="Último acesso">{formatWhen(item.lastActivityAt)}</DetailProp>
                    <DetailProp label="Situação">{getSessionStatusLabel(item.status)}</DetailProp>
                  </div>
                  {shouldOfferRevoke(canRevoke, item.status) ? (
                    <div className="pat-ab-detail-actions">
                      <button
                        type="button"
                        className="pat-btn"
                        disabled={busyId === item.id}
                        aria-label={`Revogar a sessão de ${item.userLabel} (${item.deviceLabel})`}
                        onClick={() => setPending(item)}
                      >
                        <ShieldOff size={14} aria-hidden /> Revogar
                      </button>
                    </div>
                  ) : null}
                </div>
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

        {!canRevoke ? <p>Seu perfil pode consultar as sessões, mas a revogação é restrita a administradores da organização.</p> : null}
      </Card>

      {pending ? (
        <RevokeSessionDialog session={pending} busy={busyId === pending.id} onConfirm={() => void confirmRevoke()} onClose={() => setPending(null)} />
      ) : null}
    </section>
  );
}
