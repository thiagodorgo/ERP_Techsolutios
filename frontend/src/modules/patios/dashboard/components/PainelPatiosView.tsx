import { AlertTriangle, CarFront, Coins, FileStack, Gavel, LogOut, RefreshCw, ShieldAlert, Siren, Unlock, Wallet, Warehouse } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { ColumnBars, MonthSeriesChart } from "../../../../components/charts";
import { ProportionBars } from "../../../../components/charts/ProportionBars";
import { DenseTable } from "../../../../components/dense-list";
import type { DenseColumn } from "../../../../components/dense-list";
import { DetailProp, FilterChip, KpiStatCard, PageHeader, StaleDataBanner, StatePanel, StatePanelAction } from "../../../../components/patterns";
import { Alert, Card, Input, Skeleton } from "../../../../components/ui";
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
import type { DeadlineAlert, PatiosDashboardSummary } from "../dashboard.types";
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
  statisticsDenied?: boolean;
  statisticsStale?: boolean;
  statisticsUpdatedAt?: Date | null;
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

// Legenda por token: as linhas do `MonthSeriesChart` têm cor própria, fixa no componente da biblioteca (fora do escopo).
const COLOR_ENTRIES = "var(--color-status-info)";

/** Barra da ocupação: vagas ocupadas sobre as vagas do próprio pátio (1 de 4 = 25%), nunca sobre o maior pátio. */
function occupancyWidth(occupied: number, spots: number): string {
  return spots > 0 ? `${Math.min(100, (occupied / spots) * 100)}%` : "0%";
}
const COLOR_RELEASES = "var(--color-chart-outflow)";

function indicatorHint(indicator: StatisticIndicator): string {
  return indicator.percent === null ? "—" : `${formatStatisticPercent(indicator.percent)} dos apreendidos`;
}

function indicatorAriaLabel(indicator: StatisticIndicator): string {
  const percent = indicator.percent === null ? "" : `, ${formatStatisticPercent(indicator.percent)} dos apreendidos`;
  const hint = indicator.key === "financial_pending" ? ` ${FINANCIAL_PENDING_HINT}` : "";
  return `${indicator.label}: ${indicator.count.toLocaleString("pt-BR")}${percent}.${hint} Filtrar a lista.`;
}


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
  statisticsDenied = false,
  statisticsStale = false,
  statisticsUpdatedAt = null,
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
  const navigate = useNavigate();
  const [openDeadline, setOpenDeadline] = useState<string | null>(null);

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

  const summaryCards = summary ? buildSummaryCards(summary, rate, occupied, spots) : [];

  if (denied) {
    return (
      <section className="page-stack">
        <PageHeader kicker="Pátios" title="Painel gerencial" />
        <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não possui permissão para visualizar o painel gerencial dos pátios." />
      </section>
    );
  }

  return (
    <section className="page-stack work-orders-page">
      <PageHeader
        kicker="Pátios"
        title="Painel gerencial"
        subtitle={`Ocupação, processos por fase, fila de liberação${summary && !summary.auctionRevenue ? " e prazos" : ", prazos e arrecadação de leilão"} — visão consolidada dos pátios de recolhimento.`}
      />

      {summary && (stale || error) ? <StaleDataBanner lastUpdatedAt={updatedAt ? updatedAt.toISOString() : null} onRetry={onReload} /> : null}

      {error && !summary && !loading ? (
        <StatePanel
          tone="error"
          title="Não foi possível carregar o painel"
          detail={error}
          actions={<StatePanelAction label="Tentar de novo" onClick={onReload} />}
        />
      ) : null}

      {loading && !summary ? (
        <div className="pat-kpi-row pat-kpi-row--6" aria-hidden="true">
          {Array.from({ length: 6 }).map((_, index) => (
            <Card key={index}>
              <Skeleton lines={2} />
            </Card>
          ))}
        </div>
      ) : null}

      {!loading && !summary && !error ? (
        <StatePanel tone="empty" title="Sem indicadores para exibir" detail="Não há dados suficientes para compor o painel gerencial dos pátios agora." />
      ) : null}

      {summary ? (
        <>
          <div className="pat-kpi-row pat-kpi-row--6" aria-live="polite">
            {summaryCards.map((card) => (
              <KpiStatCard
                key={card.label}
                icon={card.look.icon}
                iconColor={card.look.color}
                iconBg={card.look.bg}
                value={card.value}
                label={card.label}
                hint={card.hint}
                ariaLabel={`${card.label}: ${card.value}. ${card.action}.`}
                onClick={() => navigate(card.to)}
              />
            ))}
          </div>

          <div className="painel-patios__resumos">
            <Card title="Ocupação por pátio" action={<Link to="/patios/patios" className="painel-patios__atalho">Ver pátios</Link>}>
              {summary.occupancy.length === 0 ? (
                <StatePanel tone="empty" embedded title="Nenhum pátio cadastrado" detail="Cadastre pátios e vagas para acompanhar a ocupação aqui." />
              ) : (
                <div className="ui-proportion-bars painel-patios__ocupacao" role="group" aria-label="Ocupação por pátio">
                  {summary.occupancy.map((yard) => {
                    const displayValue = `${yard.occupiedSpots}/${yard.totalSpots} ocupadas${yard.blockedSpots > 0 ? ` · ${yard.blockedSpots}\u00a0bloqueada(s)` : ""}`;
                    return (
                      <button key={yard.yardId} type="button" className="ui-proportion-bars__row" data-alvo={yard.yardId} title={`${yard.yardName}: ${displayValue}`}
                        aria-label={`${yard.yardName}: ${displayValue}. Abrir o pátio.`} onClick={() => navigate(`/patios/patios/${yard.yardId}`)}>
                        <span className="ui-proportion-bars__label">
                          <span className="ui-proportion-bars__dot" style={{ background: COLOR_ENTRIES }} aria-hidden="true" />
                          <span className="ui-proportion-bars__text">{yard.yardName}</span>
                        </span>
                        <span className="ui-proportion-bars__track" aria-hidden="true">
                          <span className="ui-proportion-bars__fill" style={{ width: occupancyWidth(yard.occupiedSpots, yard.totalSpots), background: COLOR_ENTRIES }} />
                        </span>
                        <span className="ui-proportion-bars__value">{displayValue}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </Card>

            <Card title="Processos por fase" action={<Link to="/patios/processos" className="painel-patios__atalho">Ver processos</Link>}>
              {summary.totalProcesses === 0 ? (
                <StatePanel tone="empty" embedded title="Nenhum processo em custódia" detail="Ainda não há processos de custódia registrados nesta organização." />
              ) : (
                <ProportionBars
                  kind="list"
                  ariaLabel="Processos por fase"
                  items={phaseRows.map((row) => ({ key: row.bucket, label: row.label, value: row.count, displayValue: row.count.toLocaleString("pt-BR"), color: COLOR_ENTRIES }))}
                />
              )}
            </Card>

            {summary.auctionRevenue ? (
              <Card title="Arrecadação de leilão por beneficiário" action={<Link to="/patios/leiloes" className="painel-patios__atalho">Ver leilões</Link>}>
                {beneficiaryRows.length === 0 ? (
                  <StatePanel tone="empty" embedded title="Sem arrecadação registrada" detail="Nenhuma liquidação de leilão foi registrada ainda." />
                ) : (
                  <ProportionBars
                    kind="list"
                    ariaLabel="Arrecadação de leilão por beneficiário"
                    items={beneficiaryRows.map((row) => ({ key: row.beneficiaryKind, label: getBeneficiaryLabel(row.beneficiaryKind), value: Number(row.totalAmount), displayValue: formatMoney(row.totalAmount), color: "var(--color-status-success)" }))}
                  />
                )}
              </Card>
            ) : null}
          </div>

          <Card title="Próximos prazos" action={<Link to="/patios/processos" className="painel-patios__atalho">Ver processos</Link>}>
            {sortedAlerts.length === 0 ? (
              <StatePanel tone="empty" embedded title="Nenhum prazo pendente" detail="Não há notificações ou editais com prazo em aberto no momento." />
            ) : (
              <DenseTable
                rows={sortedAlerts.slice(0, 8)}
                keyForRow={deadlineKey}
                columns={deadlineColumns(now)}
                sort={null}
                onSort={noop}
                onRowClick={(alert) => setOpenDeadline((current) => (current === deadlineKey(alert) ? null : deadlineKey(alert)))}
                expandedKey={openDeadline}
                renderDetail={(alert) => (
                  <div className="pat-ab-detail-content">
                    <div className="pat-ab-detail-grid pat-ab-detail-grid--2">
                      <div className="pat-ab-detail-col">
                        <DetailProp label="Notificação ou edital">{getNotificationKindLabel(alert.kind)}</DetailProp>
                      </div>
                      <div className="pat-ab-detail-col">
                        <DetailProp label="Prazo">{formatDateTime(alert.dueAt)}</DetailProp>
                        <DetailProp label="Situação do prazo">{isDeadlineOverdue(alert, now) ? "Vencido" : "Em aberto"}</DetailProp>
                      </div>
                    </div>
                    <div className="pat-ab-detail-actions">
                      <Link to={`/patios/processos/${alert.processId}`} className="ui-button ui-button--secondary ui-button--sm">Abrir o processo</Link>
                    </div>
                  </div>
                )}
              />
            )}
          </Card>
        </>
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
          statisticsDenied={statisticsDenied}
          statisticsStale={statisticsStale}
          statisticsUpdatedAt={statisticsUpdatedAt}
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
    </section>
  );
}

function noop(): void {}

function deadlineKey(alert: DeadlineAlert): string {
  return `${alert.processId}-${alert.kind}`;
}

function deadlineColumns(now: Date): readonly DenseColumn<DeadlineAlert>[] {
  return [
    {
      key: "kind",
      header: "Notificação ou edital",
      width: "65%",
      render: (alert) => (
        <span>
          {getNotificationKindLabel(alert.kind)}
          {isDeadlineOverdue(alert, now) ? <span className="painel-patios__prazo-vencido"> · vencido</span> : null}
        </span>
      ),
    },
    { key: "dueAt", header: "Prazo", tabular: true, render: (alert) => formatDateTime(alert.dueAt) },
  ];
}

type StatisticsSectionProps = {
  readonly period: PatiosStatisticsPeriod;
  readonly periodError: string | null;
  readonly onPeriodChange: (period: PatiosStatisticsPeriod) => void;
  readonly onPeriodSubmit: () => void;
  readonly statistics: PatiosStatistics | null;
  readonly statisticsLoading: boolean;
  readonly statisticsError: string | null;
  readonly statisticsDenied: boolean;
  readonly statisticsStale: boolean;
  readonly statisticsUpdatedAt: Date | null;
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
  statisticsDenied,
  statisticsStale,
  statisticsUpdatedAt,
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
  const indicatorLabel = statistics?.indicators.find((indicator) => indicator.key === activeIndicator)?.label ?? null;
  const [month, setMonth] = useState<string | null>(null);
  // O mês clicado no gráfico recorta a lista que já veio (pela data de entrada); período novo sem esse mês tira o filtro.
  const activeMonth = month !== null && statistics?.monthlySeries.some((point) => point.month === month) ? month : null;
  const rows = useMemo(
    () => (statistics?.analyticalList ?? []).filter((row) => activeMonth === null || (row.entryDate ?? "").slice(0, 7) === activeMonth),
    [statistics, activeMonth],
  );
  useEffect(() => {
    if (month !== null && statistics && activeMonth === null) setMonth(null);
  }, [activeMonth, month, statistics]);
  const monthPoints = statistics ? buildStatisticsMonthPoints(statistics.monthlySeries) : [];

  const activeLabel = [indicatorLabel, activeMonth ? `Entradas de ${legacyMonthLabel(activeMonth)}` : null].filter(Boolean).join(" · ") || null;

  if (statisticsDenied) {
    return <StatePanel tone="forbidden" title="Acesso não permitido" detail="Seu perfil não pode ver as estatísticas do período." />;
  }

  return (
    <section className="painel-patios__estatisticas" aria-labelledby="painel-patios-estatisticas">
      <div className="pat-card">
        <div className="pat-card__head">
          <div>
            <h2 className="pat-card__title" id="painel-patios-estatisticas">
              Estatísticas do período
            </h2>
            <div className="pat-card__subtitle">Veículos que entraram no período: saídas, restrições e pendências.</div>
          </div>
          <form
            className="painel-patios__periodo"
            onSubmit={(event) => {
              event.preventDefault();
              onPeriodSubmit();
            }}
          >
            <div className="painel-patios__data">
              <Input label="De" type="date" value={period.startDate} max={today} onChange={(event) => onPeriodChange({ ...period, startDate: event.target.value })} aria-label="Início do período" />
            </div>
            <div className="painel-patios__data">
              <Input label="Até" type="date" value={period.endDate} max={today} onChange={(event) => onPeriodChange({ ...period, endDate: event.target.value })} aria-label="Fim do período" />
            </div>
            <button type="submit" className="ui-button ui-button--secondary ui-button--sm" disabled={statisticsLoading}>
              <RefreshCw size={14} aria-hidden style={{ verticalAlign: "-2px", marginRight: 4 }} /> Atualizar
            </button>
          </form>
        </div>
        {periodError ? (
          <p role="alert" className="painel-patios__nota painel-patios__nota--erro">
            {periodError}
          </p>
        ) : null}
      </div>

      {statistics && statisticsStale ? (
        <StaleDataBanner lastUpdatedAt={statisticsUpdatedAt ? statisticsUpdatedAt.toISOString() : null} onRetry={onStatisticsReload} />
      ) : statisticsError && !statisticsLoading ? (
        <StatePanel
          tone="error"
          title="Não foi possível carregar as estatísticas"
          detail={statisticsError}
          actions={<StatePanelAction label="Tentar de novo" onClick={onStatisticsReload} />}
        />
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
          <p className="painel-patios__nota">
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
                  <div className="pat-card__subtitle pat-card__subtitle--gap">Embaixo de cada mês, a taxa de liberação: liberações sobre entradas. Clique num mês para ver só as entradas dele.</div>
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
                <MonthSeriesChart mode="lines" points={monthPoints} scale="count" currency="" pressedKey={activeMonth} onSelect={(key) => setMonth((current) => (current === key ? null : key))} ariaLabel="Entradas e liberações de veículos por mês no período" />
              </div>
            </div>
          ) : null}

          <FilterChip
            label={activeLabel}
            onClear={() => {
              setMonth(null);
              if (activeIndicator) onIndicatorSelect(activeIndicator);
            }}
          />

          {exportError ? (
            <Alert title="Não foi possível exportar" tone="warning">
              {exportError}
            </Alert>
          ) : null}

          <StatisticsList rows={rows} expandedProcessId={expandedProcessId} onRowSelect={onRowSelect} onExport={onExport} exporting={exporting} />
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
    { key: "inYard", label: "Em pátio", hint: "custódia ativa, em liberação ou apto a leilão · clique para abrir a lista", value: cards.inYard, icon: Warehouse, token: "--color-status-warning" },
    { key: "retired", label: "Retirados", hint: "saída física registrada · clique para abrir a lista", value: cards.retired, icon: LogOut, token: "--color-status-success" },
  ];
  return (
    <section className="painel-patios__estatisticas" aria-labelledby="painel-patios-legado">
      <div>
        <h2 className="pat-card__title" id="painel-patios-legado">Movimento do pátio</h2>
        <p className="painel-patios__nota">Indicadores equivalentes ao painel anterior, contados nos pátios e unidades que você acessa.</p>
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

type SummaryCard = {
  readonly label: string;
  readonly value: string;
  readonly hint: string;
  readonly look: ReturnType<typeof statusLook>;
  /** O que o clique faz, para o leitor de tela. */
  readonly action: string;
  readonly to: string;
};

/** Os cartões de hoje: cada um leva à lista do assunto. Os números são os do servidor; a tela não soma. */
function buildSummaryCards(summary: PatiosDashboardSummary, rate: number | null, occupied: number, spots: number): readonly SummaryCard[] {
  return [
    { label: "Ocupação", value: rate === null ? "—" : `${rate}%`, hint: spots > 0 ? `${occupied} de ${spots} vagas` : "Sem vagas cadastradas", look: statusLook(Warehouse, "--color-status-info"), action: "Ver pátios", to: "/patios/patios" },
    { label: "Processos ativos", value: summary.activeProcesses.toLocaleString("pt-BR"), hint: "sem os encerrados", look: statusLook(FileStack, "--color-status-info"), action: "Ver processos", to: "/patios/processos" },
    { label: "Fila de liberação", value: summary.releaseQueueDepth.toLocaleString("pt-BR"), hint: "restituição ou saída para reparo", look: statusLook(Unlock, "--color-status-success"), action: "Ver liberações", to: "/patios/liberacoes" },
    { label: "Prazos vencidos", value: summary.overdueNotifications.toLocaleString("pt-BR"), hint: "sem emissão nem dispensa", look: statusLook(AlertTriangle, "--color-status-danger"), action: "Ver processos", to: "/patios/processos" },
    { label: "Lotes abertos", value: summary.openLots.toLocaleString("pt-BR"), hint: "aguardando o leilão", look: statusLook(Gavel, "--color-status-pending"), action: "Ver leilões", to: "/patios/leiloes" },
    ...(summary.auctionRevenue
      ? [{ label: "Arrecadação do mês", value: formatMoney(summary.auctionRevenue.currentMonthTotal), hint: `Total acumulado: ${formatMoney(summary.auctionRevenue.grandTotal)}`, look: statusLook(Coins, "--color-status-success"), action: "Ver leilões", to: "/patios/leiloes" }]
      : []),
  ];
}
