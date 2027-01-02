import { AlertTriangle, Ban, Download, ExternalLink, FileText, Filter, KeyRound, UserRoundSearch } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";

import { DetailProp, FilterChip, InitialsAvatar, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../components/patterns";
import { DenseTable, type DenseColumn } from "../../../components/dense-list";
import { useKeptList } from "../../../hooks/useKeptList";
import { downloadCsv } from "../../../lib/csv";
import { usePermissions } from "../../../providers/PermissionProvider";
import {
  auditActionMeta,
  auditActorPresentation,
  computeAuditKpis,
  formatEventTime,
  groupAuditEventsByDay,
} from "../audit-events.presenter";
import { FinancialAdjustmentsPanel } from "../components/FinancialAdjustmentsPanel";
import { useAuditEvents, type AuditFilters } from "../useAuditEvents";
import type { AuditEventView } from "../audit-events.types";

// "Auditoria" — PR-C TELAS PADRONIZADAS. Reproduz o bloco `sc_audit` do protótipo
// "ERP Web - Telas Padronizadas.dc.html" com os DADOS REAIS de GET /api/v1/audit-events
// (useAuditEvents + adapter — contratos intocados). Nenhum evento/número fabricado (D-007).
// Degradações honestas documentadas inline:
//  · Coluna "ORIGEM" (dispositivo + IP) OMITIDA: o DTO real é a allowlist §2.8
//    {id, action, actor_user_id, timestamp} — metadata (ipAddress/userAgent) NUNCA sai do backend.
//  · "QUEM": nome da pessoa que o servidor devolve (mesma organização e dentro do alcance); sem nome → "Usuário",
//    com cor determinística por ator (NUNCA UUID cru na UI).
//  · "Últimas 24 horas" do design → "Hoje" (o filtro real é por data, não por hora).
//  · "DETALHE" do design não tem destino real → a coluna de ação filtra pelos eventos do ator
//    (usa o filtro server-side REAL já existente).
//  · KPIs derivados das actions REAIS da janela carregada (auth.login/logout/session/refresh).
// B-LEG-M13-07 (07b): a visão "Exclusões, estornos e cancelamentos" usa os mesmos filtros de período e usuário e tem
// impressão em paisagem (components/FinancialAdjustments*).

const PAGE_TEXT = {
  emptyFiltered: "Nenhum evento para o filtro",
  empty: "Sem eventos de auditoria",
};

// Exporta SOMENTE os eventos reais carregados (nunca dado fabricado). Delega ao util compartilhado
// (BOM UTF-8, `;`, `\r\n` — D-Ω4C-REM-CSV). §2.8: o CSV só carrega o que o view já expõe.
function exportAuditCsv(events: readonly AuditEventView[]): void {
  const header = ["Quando", "Ator", "Evento"];
  const rows = events.map((event) => [event.when, event.actorName ?? event.actor, event.action]);
  downloadCsv("auditoria.csv", header, rows);
}

// ── Seletor de período (real: escreve nos filtros de data server-side do hook) ──
type PeriodKey = "all" | "today" | "7d" | "30d" | "custom";

const PERIOD_OPTIONS: readonly { key: Exclude<PeriodKey, "custom">; label: string }[] = [
  { key: "all", label: "Todo o período" },
  { key: "today", label: "Hoje" },
  { key: "7d", label: "Últimos 7 dias" },
  { key: "30d", label: "Últimos 30 dias" },
];

const PERIOD_HINT: Record<PeriodKey, string> = {
  all: "todo o período registrado",
  today: "eventos de hoje",
  "7d": "últimos 7 dias",
  "30d": "últimos 30 dias",
  custom: "período personalizado",
};

function localDateString(date: Date): string {
  const pad = (value: number) => value.toString().padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function periodRange(key: Exclude<PeriodKey, "custom">, now: Date): { from: string; to: string } {
  if (key === "all") return { from: "", to: "" };
  const today = localDateString(now);
  if (key === "today") return { from: today, to: today };
  const days = key === "7d" ? 6 : 29;
  return { from: localDateString(new Date(now.getTime() - days * 86_400_000)), to: "" };
}

function derivePeriod(filters: AuditFilters, now: Date): PeriodKey {
  if (!filters.from && !filters.to) return "all";
  for (const option of PERIOD_OPTIONS) {
    if (option.key === "all") continue;
    const range = periodRange(option.key, now);
    if (filters.from === range.from && filters.to === range.to) return option.key;
  }
  return "custom";
}

// Junta PR-C (MÉDIA-1) — id opaco de ator NUNCA ecoa cru na UI (§2.8/§11): vira chip "Filtrando por 1 usuário".
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function AuditTenantPage() {
  const navigate = useNavigate();
  const { data, dataTenantId, loading, isRefreshing, refresh, filters, setFilter, clearFilters, loadMore, hasMore, hasActiveFilters, context, organizationName } =
    useAuditEvents();
  const { forbidden, source } = data;
  const { rows: events, kept, unavailable } = useKeptList({ items: data.events, total: data.events.length, failed: !forbidden && source === "fallback", scope: JSON.stringify([context.tenantId, context.branchId, context.token, filters]) });
  const [kpiTarget, setKpiTarget] = useState<"all" | "logins" | "ended" | "denied">("all");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const shown = useMemo(() => kpiTarget === "all" ? events : events.filter((event) => computeAuditKpis([event])[kpiTarget] > 0), [events, kpiTarget]);
  const targetLabel = { all: null, logins: "Entradas no sistema", ended: "Sessões encerradas", denied: "Tentativas recusadas" }[kpiTarget];
  const noData = unavailable || (loading && events.length === 0);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [financialViewSelected, setFinancialView] = useState(false);
  const { permissions } = usePermissions();
  const canPrint = permissions.includes("audit.read");
  const financialView = canPrint && financialViewSelected;
  // Colaboradores já vistos na visão financeira, por organização (o seletor não encolhe ao filtrar).
  const [actors, setActors] = useState<{ readonly tenantId: string; readonly names: ReadonlyMap<string, string> }>({ tenantId: "", names: new Map() });
  const tenantId = context.tenantId ?? "";
  const rememberActors = useCallback(
    (seen: ReadonlyArray<readonly [string, string]>) =>
      setActors((current) => ({ tenantId, names: new Map([...(current.tenantId === tenantId ? current.names : []), ...seen]) })),
    [tenantId],
  );
  // As pessoas dos eventos já carregados alimentam o filtro por usuário.
  useEffect(() => {
    if (!tenantId || dataTenantId !== tenantId) return;
    const seen = data.events.flatMap((event) => (event.actorName ? [[event.actor, event.actorName] as const] : []));
    if (seen.length > 0) rememberActors(seen);
  }, [data.events, dataTenantId, rememberActors, tenantId]);
  // Junta PR-C (MÉDIA-2) — deeplink real: /audit?actorId=<id> (vindo de "Ver auditoria deste usuário" na tela de
  // Usuários) semeia o filtro por ator no mount e some da URL (replace) — o id fica só no estado.
  const [searchParams, setSearchParams] = useSearchParams();
  useEffect(() => {
    const seeded = searchParams.get("actorId");
    if (seeded && UUID_RE.test(seeded)) {
      setFilter("actorId", seeded);
      const next = new URLSearchParams(searchParams);
      next.delete("actorId");
      setSearchParams(next, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- só no mount (seed único do deeplink)
  }, []);
  // Ações REAIS já vistas nesta sessão (para o seletor "Tipo de evento" não encolher ao filtrar).
  const [knownActions, setKnownActions] = useState<readonly string[]>([]);

  useEffect(() => {
    setKnownActions((current) => {
      const merged = new Set(current);
      for (const event of events) merged.add(event.action);
      return merged.size === current.length ? current : [...merged];
    });
  }, [events]);

  const now = new Date();
  const kpis = useMemo(() => computeAuditKpis(events), [events]);
  const groups = useMemo(() => groupAuditEventsByDay(shown), [shown]);
  const period = derivePeriod(filters, now);

  // Opções do seletor de tipo: ações reais conhecidas (+ a filtrada, se veio de fora), rotuladas em PT-BR.
  const actionOptions = useMemo(() => {
    const values = new Set(knownActions);
    if (filters.action) values.add(filters.action);
    return [...values]
      .map((value) => ({ value, label: auditActionMeta(value).label }))
      .sort((a, b) => a.label.localeCompare(b.label, "pt-BR"));
  }, [knownActions, filters.action]);

  const actorOptions = [...(actors.tenantId === tenantId ? actors.names : [])].sort((a, b) => a[1].localeCompare(b[1], "pt-BR"));

  // §7 — acesso não permitido: gate `audit.read` respondeu 403. Não é erro de sistema.
  if (forbidden) {
    return (
      <div className="ondas-auditoria" style={{ color: "var(--text-strong)" }}>
        <PageHeader kicker="ADMINISTRAÇÃO" title="Auditoria" subtitle="Trilha de acessos, alterações sensíveis e eventos críticos da organização." />
        <StatePanel tone="forbidden"
          title="Acesso não permitido"
          detail="Seu perfil não tem permissão para consultar a trilha de auditoria desta organização. Fale com um administrador se precisar deste acesso."
        />
      </div>
    );
  }

  const columns: readonly DenseColumn<AuditEventView>[] = [
    { key: "when", header: "Quando", width: "25%", render: (event) => formatEventTime(event.whenIso) },
    { key: "actor", header: "Quem", width: "25%", render: (event) => { const actor = auditActorPresentation(event.actor, event.actorName); return <span className="ondas-auditoria-ator"><InitialsAvatar name={actor.name} size={24} bg={actor.bg} fg={actor.fg} />{actor.name}</span>; } },
    { key: "action", header: "O que aconteceu", render: (event) => auditActionMeta(event.action).label },
  ];

  const canExport = shown.length > 0;
  const kpiSkeleton = loading && events.length === 0;

  function applyPeriod(key: string) {
    const option = PERIOD_OPTIONS.find((candidate) => candidate.key === key);
    if (!option) return;
    const range = periodRange(option.key, new Date());
    setFilter("from", range.from);
    setFilter("to", range.to);
  }

  return (
    <div className="ondas-auditoria" style={{ color: "var(--text-strong)" }}>
      <PageHeader
        kicker="ADMINISTRAÇÃO"
        title="Auditoria"
        subtitle="Trilha de acessos, alterações sensíveis e eventos críticos da organização."
        actions={
          <>
            <select
              className="pat-select"
              value={financialView ? "financial" : "all"}
              onChange={(event) => setFinancialView(event.target.value === "financial")}
              aria-label="Escolher a visão"
            >
              <option value="all">Todos os eventos</option>
              {canPrint ? <option value="financial">Exclusões, estornos e cancelamentos</option> : null}
            </select>
            <select
              className="pat-select"
              value={period}
              onChange={(event) => applyPeriod(event.target.value)}
              aria-label="Filtrar por período"
            >
              {PERIOD_OPTIONS.map((option) => (
                <option key={option.key} value={option.key}>
                  {option.label}
                </option>
              ))}
              {period === "custom" ? <option value="custom">Período personalizado</option> : null}
            </select>
            <button
              type="button"
              className="pat-btn"
              aria-expanded={filtersOpen}
              aria-controls="audit-filtros"
              onClick={() => setFiltersOpen((open) => !open)}
            >
              <Filter size={15} aria-hidden="true" />
              Filtrar
            </button>
            {financialView ? null : (
            <button
              type="button"
              className="pat-btn pat-btn--primary"
              disabled={!canExport}
              style={canExport ? undefined : { opacity: 0.55, cursor: "not-allowed" }}
              title={canExport ? "Exportar os eventos carregados" : "Nenhum evento carregado para exportar."}
              onClick={() => exportAuditCsv(shown)}
            >
              <Download size={15} aria-hidden="true" />
              Exportar
            </button>
            )}
          </>
        }
      />

      {/* KPIs derivados das actions REAIS carregadas (D-007) */}
      {financialView ? null : (
      <div className="pat-kpi-row pat-kpi-row--4" aria-live="polite">
        {kpiSkeleton ? (
          Array.from({ length: 4 }).map((_, index) => (
            <div key={index} className="pat-kpi" aria-hidden="true">
              <div className="pat-skel" style={{ width: 30, height: 30, borderRadius: 9 }} />
              <div className="pat-skel" style={{ width: 54, height: 24, marginTop: 12 }} />
              <div className="pat-skel" style={{ width: "70%", height: 12, marginTop: 8 }} />
            </div>
          ))
        ) : (
          <>
            <KpiStatCard
              icon={FileText}
              iconColor="var(--tela-info)"
              iconBg="var(--tela-info-fundo)"
              value={noData ? "—" : kpis.total}
              pressed={kpiTarget === "all"}
              onClick={noData ? undefined : () => setKpiTarget("all")}
              label={hasMore ? "Eventos carregados" : "Eventos no período"}
              hint={PERIOD_HINT[period]}
              tag={
                hasMore
                  ? { label: "há mais para carregar", bg: "var(--tela-aviso-fundo-2)", fg: "var(--tela-aviso)" }
                  : { label: "tudo carregado", bg: "var(--tela-info-fundo)", fg: "var(--tela-info)" }
              }
            />
            <KpiStatCard
              icon={KeyRound}
              iconColor="var(--tela-ok)"
              iconBg="var(--tela-ok-fundo)"
              value={noData ? "—" : kpis.logins}
              pressed={kpiTarget === "logins"}
              onClick={noData ? undefined : () => setKpiTarget("logins")}
              label="Entradas no sistema"
              hint={`${kpis.loginActors} usuário(s) distinto(s)`}
              tag={
                kpis.deniedLogins === 0
                  ? { label: "sem recusas", bg: "var(--tela-ok-fundo-2)", fg: "var(--tela-ok)" }
                  : { label: `${kpis.deniedLogins} recusada(s)`, bg: "var(--tela-aviso-fundo-2)", fg: "var(--tela-aviso)" }
              }
            />
            <KpiStatCard
              icon={Ban}
              iconColor="var(--tela-aviso)"
              iconBg="var(--tela-aviso-fundo)"
              value={noData ? "—" : kpis.ended}
              pressed={kpiTarget === "ended"}
              onClick={noData ? undefined : () => setKpiTarget("ended")}
              label="Sessões encerradas"
              hint={`${kpis.endedBySystem} pelo sistema`}
              tag={kpis.endedBySystem > 0 ? { label: "revisar", bg: "var(--tela-aviso-fundo-2)", fg: "var(--tela-aviso)" } : undefined}
            />
            <KpiStatCard
              icon={AlertTriangle}
              iconColor={kpis.denied > 0 ? "var(--tela-perigo-marca)" : "var(--tela-ok)"}
              iconBg={kpis.denied > 0 ? "var(--tela-perigo-fundo)" : "var(--tela-ok-fundo)"}
              value={noData ? "—" : kpis.denied}
              pressed={kpiTarget === "denied"}
              onClick={noData ? undefined : () => setKpiTarget("denied")}
              label={kpis.denied === 1 ? "Tentativa recusada" : "Tentativas recusadas"}
              hint="entradas, renovações e acessos negados"
              tag={
                kpis.denied > 0
                  ? { label: "atenção", bg: "var(--tela-perigo-fundo-2)", fg: "var(--tela-perigo)" }
                  : { label: "nenhuma", bg: "var(--tela-ok-fundo-2)", fg: "var(--tela-ok)" }
              }
              border={kpis.denied > 0 ? "var(--tela-perigo-borda-2)" : undefined}
            />
          </>
        )}
      </div>
      )}

      {/* Card de filtros — filtros server-side REAIS do hook */}
      {filtersOpen ? (
        <div className="pat-filter-card" id="audit-filtros">
          <div className="pat-filter-grid">
            {financialView ? (
              <div className="pat-filter-field">
                <label htmlFor="audit-filtro-colaborador">Colaborador</label>
                <select id="audit-filtro-colaborador" value={filters.actorId} onChange={(event) => setFilter("actorId", event.target.value)}>
                  <option value="">Todos os colaboradores</option>
                  {actorOptions.map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                  {filters.actorId && !actorOptions.some(([id]) => id === filters.actorId) ? (
                    <option value={filters.actorId}>Colaborador escolhido</option>
                  ) : null}
                </select>
              </div>
            ) : null}
            {financialView ? null : (
            <div className="pat-filter-field">
              <label htmlFor="audit-filtro-tipo">Tipo de evento</label>
              <select
                id="audit-filtro-tipo"
                value={filters.action}
                onChange={(event) => setFilter("action", event.target.value)}
              >
                <option value="">Todos os eventos</option>
                {actionOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
            )}
            {financialView ? null : (
            <div className="pat-filter-field">
              <label htmlFor="audit-filtro-usuario">Usuário</label>
              {/* O código da pessoa nunca aparece na tela: quem veio por outro caminho e não está na lista vira "Usuário escolhido". */}
              <select id="audit-filtro-usuario" value={filters.actorId} onChange={(event) => setFilter("actorId", event.target.value)} aria-describedby="audit-filtro-usuario-nota">
                <option value="">Todos os usuários</option>
                {actorOptions.map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
                {filters.actorId && !actorOptions.some(([id]) => id === filters.actorId) ? (
                  <option value={filters.actorId}>Usuário escolhido</option>
                ) : null}
              </select>
            </div>
            )}
            <div className="pat-filter-field">
              <label htmlFor="audit-filtro-de">De</label>
              <input id="audit-filtro-de" type="date" value={filters.from} onChange={(event) => setFilter("from", event.target.value)} />
            </div>
            <div className="pat-filter-field">
              <label htmlFor="audit-filtro-ate">Até</label>
              <input id="audit-filtro-ate" type="date" value={filters.to} onChange={(event) => setFilter("to", event.target.value)} />
            </div>
            <button type="button" className="pat-btn" disabled={!hasActiveFilters} onClick={clearFilters}>
              Limpar
            </button>
          </div>
          {/* Fora da grade: dentro do campo, a nota empurrava "Usuário" para cima dos outros filtros. */}
          {financialView ? null : <small id="audit-filtro-usuario-nota" className="pat-cell-sub" style={{ marginTop: 8 }}>Usuário: pessoas dos eventos já carregados.</small>}
        </div>
      ) : null}

      {financialView ? (
        <FinancialAdjustmentsPanel
          key={`${tenantId}|${filters.actorId}|${filters.from}|${filters.to}`}
          context={context}
          filters={filters}
          organizationName={organizationName}
          canPrint={canPrint}
          onFilterActor={(actorId) => setFilter("actorId", actorId)}
          onActors={rememberActors}
        />
      ) : (
        <>
      {kept ? <StaleDataBanner lastUpdatedAt={kept.at} onRetry={() => void refresh()} /> : null}
      {unavailable ? <StatePanel tone="error" title="Não foi possível carregar a auditoria" detail="Verifique a conexão e tente novamente." actions={<StatePanelAction label="Tentar novamente" onClick={() => void refresh()} />} /> : null}
      <FilterChip label={targetLabel} onClear={() => setKpiTarget("all")} />

      {/* Tabela de eventos agrupada por dia */}
      <div className="pat-table">
        <div className="pat-table__topbar">
          <div>
            <div className="pat-table__title">Eventos</div>
            <div className="pat-table__subtitle">Ordenados do mais recente para o mais antigo</div>
          </div>
          <span className="pat-table__count">
            {hasMore
              ? events.length === 1 ? "1 evento carregado" : `${events.length} eventos carregados`
              : events.length === 1 ? "1 evento no período" : `${events.length} eventos no período`}
            {hasMore ? " · há mais" : ""}
            {isRefreshing ? " · atualizando…" : ""}
          </span>
        </div>

        {loading && events.length === 0 ? (
          [0, 1, 2, 3, 4].map((index) => (
            <div key={index} className="pat-table__row pat-audit-grid" aria-hidden="true">
              <div className="pat-skel" style={{ height: 12 }} />
              <div className="pat-skel" style={{ height: 12 }} />
              <div className="pat-skel" style={{ height: 12 }} />
              <div className="pat-skel" style={{ height: 12 }} />
            </div>
          ))
        ) : !unavailable && shown.length === 0 ? (
          <StatePanel embedded tone="empty" title={hasActiveFilters || kpiTarget !== "all" ? PAGE_TEXT.emptyFiltered : PAGE_TEXT.empty} detail={hasActiveFilters || kpiTarget !== "all" ? "Nenhum evento de auditoria corresponde aos filtros. Ajuste o tipo, o usuário ou o período." : "Ainda não há registros de auditoria para esta organização. Assim que ações auditáveis acontecerem, elas aparecerão aqui."} />
        ) : (
          groups.map((group) => (
            <div key={group.key}>
              <div className="pat-table__daybar">{group.label}</div>
              <DenseTable
                rows={group.events}
                keyForRow={(event) => event.id}
                columns={columns}
                sort={null}
                onSort={() => undefined}
                expandedKey={expandedId}
                onRowClick={(event) => setExpandedId((current) => current === event.id ? null : event.id)}
                renderDetail={(event) => (
                  <div className="pat-ab-detail-content">
                    <div className="pat-ab-detail-grid">
                      <DetailProp label="Quando">{event.when}</DetailProp>
                      <DetailProp label="Quem">{auditActorPresentation(event.actor, event.actorName).name}</DetailProp>
                      <DetailProp label="O que aconteceu">{auditActionMeta(event.action).label}</DetailProp>
                    </div>
                    {event.processId || !auditActorPresentation(event.actor).isSystem ? <div className="pat-ab-detail-actions">{event.processId ? <button type="button" className="pat-btn" onClick={() => navigate(`/patios/processos/${encodeURIComponent(event.processId!)}`)}><ExternalLink size={14} aria-hidden="true" /> Abrir o processo</button> : null}{!auditActorPresentation(event.actor).isSystem ? <button type="button" className="pat-btn" onClick={() => setFilter("actorId", event.actor)}><UserRoundSearch size={14} aria-hidden="true" /> Ver só os eventos deste usuário</button> : null}</div> : null}
                  </div>
                )}
              />
            </div>
          ))
        )}

        {hasMore ? (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "center", padding: 14 }}>
            <button type="button" className="pat-btn" onClick={loadMore}>
              Carregar mais eventos
            </button>
          </div>
        ) : null}
      </div>
        </>
      )}
    </div>
  );
}

export default AuditTenantPage;
