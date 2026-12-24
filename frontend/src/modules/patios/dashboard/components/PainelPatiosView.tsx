import { AlertTriangle, CarFront, Coins, FileStack, Gavel, LogOut, RefreshCw, ShieldAlert, Siren, Unlock, Wallet, Warehouse, X } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { CSSProperties } from "react";
import { useMemo } from "react";
import { Link } from "react-router-dom";

import { ColumnBars, MonthSeriesChart } from "../../../../components/charts";
import { ClickableKpiCard } from "../../../../components/kpi";
import type { KpiDetail } from "../../../../components/kpi";
import { KpiStatCard } from "../../../../components/patterns/KpiStatCard";
import { Alert, Card, EmptyState, ErrorState, Input, Skeleton } from "../../../../components/ui";
import {
  formatDateTime,
  formatMoney,
  getBeneficiaryLabel,
  getNotificationKindLabel,
  getPhaseBucketLabel,
  isDeadlineOverdue,
  occupancyRate,
  ORDERED_PHASE_BUCKETS,
  sortByBeneficiaryTotal,
  totalOccupiedSpots,
  totalSpots,
} from "../dashboard.adapter";
import type { PatiosDashboardSummary } from "../dashboard.types";
import { buildStatisticsMonthPoints, currentMonthPeriod, formatStatisticPercent } from "../usePatiosStatistics";
import type { PatiosDashboardEntriesMonth, PatiosStatistics, PatiosStatisticsPeriod, StatisticIndicator, StatisticIndicatorKey, StatisticsExportFormat } from "../usePatiosStatistics";
import { StatisticsList } from "./StatisticsList";

// Ω5P PR-20 — presentational view do painel gerencial dos Pátios, extraída de PainelPatiosPage para ser
// testável por props (mesmo padrão de GuiaDebitos: hook fica na page, os 5 estados obrigatórios (§7) viram
// props diretas aqui). A UI NÃO soma nada: cada card/tabela exibe exatamente o agregado que o backend já
// calculou (I1 ocupação, I6 notificações, I7 arrecadação). D-007: sem dado → empty honesto, nunca fabricado.

export type PainelPatiosViewProps = {
  summary: PatiosDashboardSummary | null;
  loading: boolean;
  error: string | null;
  denied: boolean;
  stale: boolean;
  updatedAt: Date | null;
  onReload: () => void;
  // B-LEG-M13-06 (06b) — estatísticas por período. Todas opcionais: sem `period` o painel é exatamente o de hoje (T-18).
  period?: PatiosStatisticsPeriod;
  periodError?: string | null;
  onPeriodChange?: (period: PatiosStatisticsPeriod) => void;
  onPeriodSubmit?: () => void;
  statistics?: PatiosStatistics | null;
  statisticsLoading?: boolean;
  statisticsError?: string | null;
  onStatisticsReload?: () => void;
  activeIndicator?: StatisticIndicatorKey | null;
  onIndicatorSelect?: (key: StatisticIndicatorKey) => void;
  onLegacyCardSelect?: (key: "totalEntries12m" | "currentMonthEntries" | "inYard" | "retired") => void;
  onEntryMonthSelect?: (month: string) => void;
  expandedProcessId?: string | null;
  onRowSelect?: (processId: string) => void;
  /** Ausente quando o perfil não exporta (sem `reports:export`): os botões somem; o servidor é quem confere. */
  onExport?: (format: StatisticsExportFormat) => void;
  exporting?: boolean;
  exportError?: string | null;
};

// Ícone e cor de cada indicador, só por token de status (a catraca de cores do B-PADRAO-00 não aceita hex novo);
// o fundo do ícone é o mesmo token clareado sobre o painel, como em `ChecklistEditorLockViews`.
function statusLook(icon: LucideIcon, token: string): { readonly icon: LucideIcon; readonly color: string; readonly bg: string } {
  return { icon, color: `var(${token})`, bg: `color-mix(in srgb, var(${token}) 10%, var(--surface-panel))` };
}

const INDICATOR_LOOK: Record<StatisticIndicatorKey, { readonly icon: LucideIcon; readonly color: string; readonly bg: string }> = {
  apprehended: statusLook(CarFront, "--color-status-info"),
  released: statusLook(LogOut, "--color-status-success"),
  renajud: statusLook(ShieldAlert, "--color-status-warning"),
  theft: statusLook(Siren, "--color-status-danger"),
  financial_pending: statusLook(Wallet, "--color-status-pending"),
};

// E3.2 — a dica do card "Pendências Financeiras" (a união decidida pelo dono, D-DONO-0612-M13-06).
const FINANCIAL_PENDING_HINT = "Veículos com financiamento ou gravame, ou com débito em aberto, no fim do período.";

const statsStackStyle: CSSProperties = { display: "grid", gap: "var(--space-12, 12px)" };
const periodFormStyle: CSSProperties = { display: "flex", alignItems: "flex-end", gap: "var(--space-10, 10px)", flexWrap: "wrap" };
const periodFieldStyle: CSSProperties = { minWidth: 150 };
const statsNoteStyle: CSSProperties = { margin: 0, fontSize: 12, color: "var(--text-secondary)" };
// Legenda por token: as linhas do `MonthSeriesChart` têm cor própria, fixa no componente da biblioteca (fora do escopo).
const COLOR_ENTRIES = "var(--color-status-info)";
const COLOR_RELEASES = "var(--color-chart-outflow)";

function indicatorHint(indicator: StatisticIndicator): string {
  return indicator.percent === null ? "—" : `${formatStatisticPercent(indicator.percent)} dos apreendidos`;
}

function indicatorAriaLabel(indicator: StatisticIndicator): string {
  const percent = indicator.percent === null ? "" : `, ${formatStatisticPercent(indicator.percent)} dos apreendidos`;
  const hint = indicator.key === "financial_pending" ? ` ${FINANCIAL_PENDING_HINT}` : "";
  return `${indicator.label}: ${indicator.count.toLocaleString("pt-BR")}${percent}.${hint} Filtrar a lista.`;
}

const kpiGridStyle: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: "var(--space-10)" };
const tablesGridStyle: CSSProperties = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(360px, 1fr))", gap: "var(--space-16)" };
const mutedStyle: CSSProperties = { color: "var(--text-secondary)" };
const tabularStyle: CSSProperties = { fontVariantNumeric: "tabular-nums" };
const rowStyle: CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", padding: "9px 0", borderTop: "1px solid var(--border-subtle, #F1F5F9)" };
const cardActionLinkStyle: CSSProperties = { fontSize: "var(--text-sm)", fontWeight: 700, color: "var(--brand-primary, #2563EB)", textDecoration: "none" };

export function PainelPatiosView({
  summary,
  loading,
  error,
  denied,
  stale,
  updatedAt,
  onReload,
  period,
  periodError = null,
  onPeriodChange,
  onPeriodSubmit,
  statistics = null,
  statisticsLoading = false,
  statisticsError = null,
  onStatisticsReload,
  activeIndicator = null,
  onIndicatorSelect,
  onLegacyCardSelect,
  onEntryMonthSelect,
  expandedProcessId = null,
  onRowSelect,
  onExport,
  exporting = false,
  exportError = null,
}: PainelPatiosViewProps) {
  const now = new Date();

  const rate = summary ? occupancyRate(summary.occupancy) : null;
  const occupied = summary ? totalOccupiedSpots(summary.occupancy) : 0;
  const spots = summary ? totalSpots(summary.occupancy) : 0;

  const phaseRows = useMemo(() => {
    if (!summary) return [];
    return ORDERED_PHASE_BUCKETS.map((bucket) => ({ bucket, label: getPhaseBucketLabel(bucket), count: summary.processesByPhase[bucket] }));
  }, [summary]);

  const beneficiaryRows = useMemo(() => (summary?.auctionRevenue ? sortByBeneficiaryTotal(summary.auctionRevenue.byBeneficiary) : []), [summary]);

  const sortedAlerts = useMemo(() => {
    if (!summary) return [];
    return [...summary.deadlineAlerts].sort((a, b) => new Date(a.dueAt).getTime() - new Date(b.dueAt).getTime());
  }, [summary]);

  const kpiDetails = useMemo(() => {
    if (!summary) return null;
    return buildKpiDetails(summary, rate, occupied, spots);
  }, [summary, rate, occupied, spots]);

  if (denied) {
    return (
      <section className="page-stack">
        <header className="page-heading">
          <span>Pátios</span>
          <h1>Painel gerencial</h1>
        </header>
        <ErrorState title="Acesso não permitido" detail="Seu perfil não possui permissão para visualizar o painel gerencial dos pátios." />
      </section>
    );
  }

  return (
    <section className="page-stack work-orders-page">
      <header className="page-heading page-heading--row">
        <div>
          <span>Pátios</span>
          <h1>Painel gerencial</h1>
          <p>{`Ocupação, processos por fase, fila de liberação${summary && !summary.auctionRevenue ? " e prazos" : ", prazos e arrecadação de leilão"} — visão consolidada dos pátios de recolhimento.`}</p>
        </div>
      </header>

      {error ? (
        <Alert title="Não foi possível carregar o painel" tone="warning">
          {error}{" "}
          <button
            type="button"
            className="ui-button ui-button--secondary ui-button--sm"
            onClick={() => onReload()}
            style={{ marginLeft: 8 }}
          >
            <RefreshCw size={14} aria-hidden style={{ verticalAlign: "-2px", marginRight: 4 }} /> Tentar novamente
          </button>
        </Alert>
      ) : null}

      {stale && !error ? (
        <Alert title="Dados podem estar desatualizados" tone="warning">
          Exibindo os últimos indicadores carregados{updatedAt ? ` (atualizados às ${formatDateTime(updatedAt.toISOString())})` : ""}. Tentaremos novamente em segundo plano.
        </Alert>
      ) : null}

      {period ? (
        <StatisticsSection
          period={period}
          periodError={periodError}
          onPeriodChange={onPeriodChange ?? noop}
          onPeriodSubmit={onPeriodSubmit ?? noop}
          statistics={statistics}
          statisticsLoading={statisticsLoading}
          statisticsError={statisticsError}
          onStatisticsReload={onStatisticsReload ?? noop}
          activeIndicator={activeIndicator}
          onIndicatorSelect={onIndicatorSelect ?? noop}
          onLegacyCardSelect={onLegacyCardSelect ?? noop}
          onEntryMonthSelect={onEntryMonthSelect ?? noop}
          expandedProcessId={expandedProcessId}
          onRowSelect={onRowSelect ?? noop}
          onExport={onExport}
          exporting={exporting}
          exportError={exportError}
        />
      ) : null}

      {loading && !summary ? (
        <div style={kpiGridStyle} aria-hidden="true">
          {Array.from({ length: 6 }).map((_, index) => (
            <Card key={index}>
              <Skeleton lines={2} />
            </Card>
          ))}
        </div>
      ) : null}

      {!loading && !summary && !error ? (
        <EmptyState title="Sem indicadores para exibir" detail="Não há dados suficientes para compor o painel gerencial dos pátios agora." />
      ) : null}

      {summary && kpiDetails ? (
        <div aria-live="polite" style={kpiGridStyle}>
          <ClickableKpiCard detail={kpiDetails.occupancy}>
            <div className="work-orders-kpi">
              <span>
                <Warehouse size={16} aria-hidden /> Ocupação
              </span>
              <strong style={tabularStyle}>{rate === null ? "—" : `${rate}%`}</strong>
              <span style={mutedStyle}>{spots > 0 ? `${occupied} de ${spots} vagas` : "Sem vagas cadastradas"}</span>
            </div>
          </ClickableKpiCard>

          <ClickableKpiCard detail={kpiDetails.processes}>
            <div className="work-orders-kpi">
              <span>
                <FileStack size={16} aria-hidden /> Processos ativos
              </span>
              <strong style={tabularStyle}>{summary.totalProcesses.toLocaleString("pt-BR")}</strong>
            </div>
          </ClickableKpiCard>

          <ClickableKpiCard detail={kpiDetails.releaseQueue}>
            <div className="work-orders-kpi">
              <span>
                <Unlock size={16} aria-hidden /> Fila de liberação
              </span>
              <strong style={tabularStyle}>{summary.releaseQueueDepth.toLocaleString("pt-BR")}</strong>
            </div>
          </ClickableKpiCard>

          <ClickableKpiCard detail={kpiDetails.overdue}>
            <div className="work-orders-kpi">
              <span>
                <AlertTriangle size={16} aria-hidden /> Prazos vencidos
              </span>
              <strong style={tabularStyle}>{summary.overdueNotifications.toLocaleString("pt-BR")}</strong>
            </div>
          </ClickableKpiCard>

          <ClickableKpiCard detail={kpiDetails.lots}>
            <div className="work-orders-kpi">
              <span>
                <Gavel size={16} aria-hidden /> Lotes abertos
              </span>
              <strong style={tabularStyle}>{summary.openLots.toLocaleString("pt-BR")}</strong>
            </div>
          </ClickableKpiCard>

          {summary.auctionRevenue && kpiDetails.revenue ? (
            <ClickableKpiCard detail={kpiDetails.revenue}>
              <div className="work-orders-kpi">
                <span>
                  <Coins size={16} aria-hidden /> Arrecadação do mês
                </span>
                <strong style={tabularStyle}>{formatMoney(summary.auctionRevenue.currentMonthTotal)}</strong>
                <span style={mutedStyle}>Total acumulado: {formatMoney(summary.auctionRevenue.grandTotal)}</span>
              </div>
            </ClickableKpiCard>
          ) : null}
        </div>
      ) : null}

      {summary ? (
        <div style={tablesGridStyle}>
          <Card title="Ocupação por pátio" action={<Link to="/patios/patios" style={cardActionLinkStyle}>Ver pátios</Link>}>
            {summary.occupancy.length === 0 ? (
              <EmptyState title="Nenhum pátio cadastrado" detail="Cadastre pátios e vagas para acompanhar a ocupação aqui." />
            ) : (
              summary.occupancy.map((yard) => (
                <div key={yard.yardId} style={rowStyle}>
                  <span>{yard.yardName}</span>
                  <span style={tabularStyle}>
                    {yard.occupiedSpots}/{yard.totalSpots} ocupadas
                    {yard.blockedSpots > 0 ? ` · ${yard.blockedSpots} bloqueada(s)` : ""}
                  </span>
                </div>
              ))
            )}
          </Card>

          <Card title="Processos por fase" action={<Link to="/patios/processos" style={cardActionLinkStyle}>Ver processos</Link>}>
            {summary.totalProcesses === 0 ? (
              <EmptyState title="Nenhum processo em custódia" detail="Ainda não há processos de custódia registrados nesta organização." />
            ) : (
              phaseRows.map((row) => (
                <div key={row.bucket} style={rowStyle}>
                  <span>{row.label}</span>
                  <span style={tabularStyle}>{row.count.toLocaleString("pt-BR")}</span>
                </div>
              ))
            )}
          </Card>

          {summary.auctionRevenue ? (
            <Card title="Arrecadação de leilão por beneficiário" action={<Link to="/patios/leiloes" style={cardActionLinkStyle}>Ver leilões</Link>}>
              {beneficiaryRows.length === 0 ? (
                <EmptyState title="Sem arrecadação registrada" detail="Nenhuma liquidação de leilão foi registrada ainda." />
              ) : (
                beneficiaryRows.map((row) => (
                  <div key={row.beneficiaryKind} style={rowStyle}>
                    <span>{getBeneficiaryLabel(row.beneficiaryKind)}</span>
                    <strong style={tabularStyle}>{formatMoney(row.totalAmount)}</strong>
                  </div>
                ))
              )}
            </Card>
          ) : null}

          <Card title="Próximos prazos" action={<Link to="/patios/processos" style={cardActionLinkStyle}>Ver processos</Link>}>
            {sortedAlerts.length === 0 ? (
              <EmptyState title="Nenhum prazo pendente" detail="Não há notificações ou editais com prazo em aberto no momento." />
            ) : (
              sortedAlerts.slice(0, 8).map((alert) => (
                <div key={`${alert.processId}-${alert.kind}`} style={rowStyle}>
                  <span>
                    <Link to={`/patios/processos/${alert.processId}`}>{getNotificationKindLabel(alert.kind)}</Link>
                    {isDeadlineOverdue(alert, now) ? <span style={{ color: "var(--color-danger, #DC2626)", fontWeight: 700 }}> · vencido</span> : null}
                  </span>
                  <span style={mutedStyle}>{formatDateTime(alert.dueAt)}</span>
                </div>
              ))
            )}
          </Card>
        </div>
      ) : null}
    </section>
  );
}

function noop(): void {}

type StatisticsSectionProps = {
  readonly period: PatiosStatisticsPeriod;
  readonly periodError: string | null;
  readonly onPeriodChange: (period: PatiosStatisticsPeriod) => void;
  readonly onPeriodSubmit: () => void;
  readonly statistics: PatiosStatistics | null;
  readonly statisticsLoading: boolean;
  readonly statisticsError: string | null;
  readonly onStatisticsReload: () => void;
  readonly activeIndicator: StatisticIndicatorKey | null;
  readonly onIndicatorSelect: (key: StatisticIndicatorKey) => void;
  readonly onLegacyCardSelect: (key: "totalEntries12m" | "currentMonthEntries" | "inYard" | "retired") => void;
  readonly onEntryMonthSelect: (month: string) => void;
  readonly expandedProcessId: string | null;
  readonly onRowSelect: (processId: string) => void;
  readonly onExport?: (format: StatisticsExportFormat) => void;
  readonly exporting: boolean;
  readonly exportError: string | null;
};

/**
 * B-LEG-M13-06 (06b) — o bloco de estatísticas por período, DENTRO do painel que já existe (tela-modelo): seletor
 * De/Até, os 5 indicadores do sistema antigo (`KpiStatCard` que filtra, com `aria-pressed`), o gráfico de entradas ×
 * liberações por mês (`MonthSeriesChart`) e a lista analítica (`StatisticsList`). Tudo vem do servidor; a UI não soma.
 */
function StatisticsSection({
  period,
  periodError,
  onPeriodChange,
  onPeriodSubmit,
  statistics,
  statisticsLoading,
  statisticsError,
  onStatisticsReload,
  activeIndicator,
  onIndicatorSelect,
  onLegacyCardSelect,
  onEntryMonthSelect,
  expandedProcessId,
  onRowSelect,
  onExport,
  exporting,
  exportError,
}: StatisticsSectionProps) {
  const today = currentMonthPeriod().endDate;
  const activeLabel = statistics?.indicators.find((indicator) => indicator.key === activeIndicator)?.label ?? null;
  const monthPoints = statistics ? buildStatisticsMonthPoints(statistics.monthlySeries) : [];

  return (
    <section style={statsStackStyle} aria-labelledby="painel-patios-estatisticas">
      <div className="pat-card">
        <div className="pat-card__head">
          <div>
            <h2 className="pat-card__title" id="painel-patios-estatisticas">
              Estatísticas do período
            </h2>
            <div className="pat-card__subtitle">Veículos que entraram no período: saídas, restrições e pendências.</div>
          </div>
          <form
            style={periodFormStyle}
            onSubmit={(event) => {
              event.preventDefault();
              onPeriodSubmit();
            }}
          >
            <div style={periodFieldStyle}>
              <Input label="De" type="date" value={period.startDate} max={today} onChange={(event) => onPeriodChange({ ...period, startDate: event.target.value })} aria-label="Início do período" />
            </div>
            <div style={periodFieldStyle}>
              <Input label="Até" type="date" value={period.endDate} max={today} onChange={(event) => onPeriodChange({ ...period, endDate: event.target.value })} aria-label="Fim do período" />
            </div>
            <button type="submit" className="ui-button ui-button--secondary ui-button--sm" disabled={statisticsLoading}>
              <RefreshCw size={14} aria-hidden style={{ verticalAlign: "-2px", marginRight: 4 }} /> Atualizar
            </button>
          </form>
        </div>
        {periodError ? (
          <p role="alert" style={{ ...statsNoteStyle, color: "var(--color-status-danger)" }}>
            {periodError}
          </p>
        ) : null}
      </div>

      {statisticsError ? (
        <Alert title="Não foi possível carregar as estatísticas" tone="warning">
          {statisticsError}{" "}
          <button type="button" className="ui-button ui-button--secondary ui-button--sm" onClick={() => onStatisticsReload()} style={{ marginLeft: 8 }}>
            <RefreshCw size={14} aria-hidden style={{ verticalAlign: "-2px", marginRight: 4 }} /> Tentar novamente
          </button>
        </Alert>
      ) : null}

      {statisticsLoading && !statistics ? (
        <div className="pat-kpi-row pat-kpi-row--5" aria-hidden="true">
          {Array.from({ length: 5 }).map((_, index) => (
            <Card key={index}>
              <Skeleton lines={2} />
            </Card>
          ))}
        </div>
      ) : null}

      {statistics ? (
        <>
          <div className="pat-kpi-row pat-kpi-row--5" aria-live="polite" aria-busy={statisticsLoading}>
            {statistics.indicators.map((indicator) => {
              const look = INDICATOR_LOOK[indicator.key];
              return (
                <KpiStatCard
                  key={indicator.key}
                  icon={look.icon}
                  iconColor={look.color}
                  iconBg={look.bg}
                  value={indicator.count.toLocaleString("pt-BR")}
                  label={indicator.label}
                  hint={indicatorHint(indicator)}
                  ariaLabel={indicatorAriaLabel(indicator)}
                  onClick={() => onIndicatorSelect(indicator.key)}
                  pressed={activeIndicator === indicator.key}
                />
              );
            })}
          </div>
          <p style={statsNoteStyle}>
            Percentuais sobre os veículos apreendidos no período. Renajud, Furto/Roubo e Pendências Financeiras mostram a situação no fim do período.{" "}
            <b>Pendências Financeiras:</b> {FINANCIAL_PENDING_HINT}
          </p>

          {statistics.legacyCards && statistics.twelveMonthEntries?.length === 12 ? (
            <LegacyDashboardSection
              cards={statistics.legacyCards}
              months={statistics.twelveMonthEntries}
              onCardSelect={onLegacyCardSelect}
              onMonthSelect={onEntryMonthSelect}
            />
          ) : null}

          {monthPoints.length > 0 ? (
            <div className="pat-card">
              <div className="pat-card__head">
                <div>
                  <h2 className="pat-card__title">Entradas × liberações por mês</h2>
                  <div className="pat-card__subtitle pat-card__subtitle--gap">Embaixo de cada mês, a taxa de liberação: liberações sobre entradas.</div>
                </div>
                <div className="pat-dash-legend" aria-hidden="true">
                  <span className="pat-dash-legend__item">
                    <span className="pat-dash-legend__swatch" style={{ background: COLOR_ENTRIES }} />
                    Entradas
                  </span>
                  <span className="pat-dash-legend__item">
                    <span className="pat-dash-legend__swatch" style={{ background: COLOR_RELEASES }} />
                    Liberações
                  </span>
                </div>
              </div>
              <div className="patios-statistics-chart">
                <MonthSeriesChart mode="lines" points={monthPoints} scale="count" currency="" ariaLabel="Entradas e liberações de veículos por mês no período" />
              </div>
            </div>
          ) : null}

          {activeLabel ? (
            <div className="pat-filtro-chip-bar">
              <span className="pat-filtro-chip">
                {activeLabel}
                <button type="button" aria-label={`Remover o filtro ${activeLabel}`} onClick={() => activeIndicator && onIndicatorSelect(activeIndicator)}>
                  <X size={11} aria-hidden="true" />
                </button>
              </span>
            </div>
          ) : null}

          {exportError ? (
            <Alert title="Não foi possível exportar" tone="warning">
              {exportError}
            </Alert>
          ) : null}

          <StatisticsList rows={statistics.analyticalList} expandedProcessId={expandedProcessId} onRowSelect={onRowSelect} onExport={onExport} exporting={exporting} />
        </>
      ) : null}
    </section>
  );
}

type LegacyCardKey = "totalEntries12m" | "currentMonthEntries" | "inYard" | "retired";

function legacyMonthLabel(month: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) return month;
  const index = Number(match[2]) - 1;
  return `${["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"][index]}/${match[1].slice(2)}`;
}

function legacyMonthAria(point: PatiosDashboardEntriesMonth): string {
  const match = /^(\d{4})-(\d{2})$/.exec(point.month);
  const monthName = match ? ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"][Number(match[2]) - 1] : point.month;
  return `${monthName}${match ? ` de ${match[1]}` : ""}: ${point.entries.toLocaleString("pt-BR")} ${point.entries === 1 ? "entrada" : "entradas"}. Abrir a lista deste mês.`;
}

function LegacyDashboardSection({
  cards,
  months,
  onCardSelect,
  onMonthSelect,
}: {
  readonly cards: NonNullable<PatiosStatistics["legacyCards"]>;
  readonly months: readonly PatiosDashboardEntriesMonth[];
  readonly onCardSelect: (key: LegacyCardKey) => void;
  readonly onMonthSelect: (month: string) => void;
}) {
  const cardItems: readonly { readonly key: LegacyCardKey; readonly label: string; readonly hint: string; readonly value: number; readonly icon: LucideIcon; readonly token: string }[] = [
    { key: "totalEntries12m", label: "Entradas em 12 meses", hint: "janela móvel · clique para abrir a lista", value: cards.totalEntries12m, icon: FileStack, token: "--color-status-info" },
    { key: "currentMonthEntries", label: "Entradas no mês", hint: "mês corrente · clique para abrir a lista", value: cards.currentMonthEntries, icon: CarFront, token: "--color-status-pending" },
    { key: "inYard", label: "Em pátio", hint: "situação atual · clique para abrir a lista", value: cards.inYard, icon: Warehouse, token: "--color-status-warning" },
    { key: "retired", label: "Retirados", hint: "saída física registrada · clique para abrir a lista", value: cards.retired, icon: LogOut, token: "--color-status-success" },
  ];
  return (
    <section style={statsStackStyle} aria-labelledby="painel-patios-legado">
      <div>
        <h2 className="pat-card__title" id="painel-patios-legado">Movimento do pátio</h2>
        <p style={statsNoteStyle}>Indicadores equivalentes ao painel anterior, calculados pelo servidor no seu alcance de pátio e unidade.</p>
      </div>
      <div className="pat-kpi-row pat-kpi-row--4">
        {cardItems.map((item) => {
          const look = statusLook(item.icon, item.token);
          return (
            <KpiStatCard
              key={item.key}
              icon={look.icon}
              iconColor={look.color}
              iconBg={look.bg}
              value={item.value.toLocaleString("pt-BR")}
              label={item.label}
              hint={item.hint}
              ariaLabel={`${item.label}: ${item.value.toLocaleString("pt-BR")}. Abrir a lista filtrada.`}
              pressed={false}
              onClick={() => onCardSelect(item.key)}
            />
          );
        })}
      </div>
      <div className="pat-card">
        <div className="pat-card__head">
          <div>
            <h3 className="pat-card__title">Entradas nos últimos 12 meses</h3>
            <div className="pat-card__subtitle">Cada coluna abre a lista do mês, inclusive quando o total real é zero.</div>
          </div>
        </div>
        <ColumnBars
          ariaLabel="Entradas de veículos nos últimos 12 meses"
          pressedKey={null}
          onSelect={onMonthSelect}
          items={months.map((point) => ({
            key: point.month,
            label: legacyMonthLabel(point.month),
            value: point.entries,
            ariaLabel: legacyMonthAria(point),
            bars: [{ tone: "inflow", value: point.entries }],
          }))}
        />
      </div>
    </section>
  );
}

export function buildKpiDetails(
  summary: PatiosDashboardSummary,
  rate: number | null,
  occupied: number,
  spots: number,
): Record<"occupancy" | "processes" | "releaseQueue" | "overdue" | "lots", KpiDetail> & { readonly revenue: KpiDetail | null } {
  return {
    occupancy: {
      title: "Ocupação",
      value: rate === null ? "—" : `${rate}%`,
      caption: spots > 0 ? `${occupied} de ${spots} vagas ocupadas` : "Sem vagas cadastradas",
      body: { kind: "explain", text: "Percentual de vagas ocupadas sobre o total de vagas cadastradas em todos os pátios da organização." },
      cta: { label: "Ver pátios", to: "/patios/patios" },
    },
    processes: {
      title: "Processos ativos",
      value: summary.totalProcesses.toLocaleString("pt-BR"),
      body: { kind: "breakdown", parts: ORDERED_PHASE_BUCKETS.map((bucket) => ({ label: getPhaseBucketLabel(bucket), value: summary.processesByPhase[bucket].toLocaleString("pt-BR") })) },
      cta: { label: "Ver processos", to: "/patios/processos" },
    },
    releaseQueue: {
      title: "Fila de liberação",
      value: summary.releaseQueueDepth.toLocaleString("pt-BR"),
      body: { kind: "explain", text: "Processos com uma liberação (restituição ou saída para reparo) em andamento neste momento." },
      cta: { label: "Ver liberações", to: "/patios/liberacoes" },
    },
    overdue: {
      title: "Prazos vencidos",
      value: summary.overdueNotifications.toLocaleString("pt-BR"),
      body: { kind: "explain", text: "Notificações ao proprietário ou editais que já venceram o prazo devido e ainda não têm emissão nem dispensa registrada." },
      cta: { label: "Ver processos", to: "/patios/processos" },
    },
    lots: {
      title: "Lotes abertos",
      value: summary.openLots.toLocaleString("pt-BR"),
      body: { kind: "explain", text: "Processos já organizados em lote de leilão, aguardando o certame." },
      cta: { label: "Ver leilões", to: "/patios/leiloes" },
    },
    revenue: summary.auctionRevenue ? {
      title: "Arrecadação de leilão",
      value: formatMoney(summary.auctionRevenue.currentMonthTotal),
      caption: `Total acumulado: ${formatMoney(summary.auctionRevenue.grandTotal)}`,
      body: {
        kind: "breakdown",
        parts: sortByBeneficiaryTotal(summary.auctionRevenue.byBeneficiary).map((row) => ({ label: getBeneficiaryLabel(row.beneficiaryKind), value: formatMoney(row.totalAmount) })),
      },
      cta: { label: "Ver leilões", to: "/patios/leiloes" },
    } : null,
  };
}
