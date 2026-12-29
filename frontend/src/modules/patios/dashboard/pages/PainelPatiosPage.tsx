import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import { ApiError } from "../../../../services/api/client";
import { PainelPatiosView } from "../components/PainelPatiosView";
import { usePatiosDashboardSummary } from "../usePatiosDashboardSummary";
import { currentMonthPeriod, exportPatiosStatistics, toggleIndicatorFilter, usePatiosStatistics, validateStatisticsPeriod } from "../usePatiosStatistics";
import type { PatiosStatisticsPeriod, StatisticIndicatorKey, StatisticsExportFormat } from "../usePatiosStatistics";

// Ω5P PR-20 — painel gerencial dos Pátios (/patios/painel). SÓ leitura/agregação sobre GET
// /patios/dashboard/summary (impound:read, reusada). Page = fiação do hook; a apresentação (5 estados
// obrigatórios §7, KPIs, tabelas) vive em PainelPatiosView (props-driven, mesmo padrão de GuiaDebitos —
// testável por props sem depender de efeitos assíncronos). White-label: "autoridade solicitante / pátio",
// nunca "polícia"/"tenant".
// B-LEG-M13-06 (06b) — a page também fia as estatísticas por período: o painel de hoje segue no hook de sempre e o
// período entra pelo hook novo (`usePatiosStatistics`), que busca a mesma rota com `startDate`/`endDate`. O estado do
// filtro mora aqui para a view seguir testável por props.
export function PainelPatiosPage() {
  const navigate = useNavigate();
  const { summary, loading, error, denied, stale, updatedAt, reload } = usePatiosDashboardSummary();

  // `draft` é o que está nos campos; `period` é o período aplicado (só muda no "Atualizar", depois de conferido).
  const [draft, setDraft] = useState<PatiosStatisticsPeriod>(() => currentMonthPeriod());
  const [period, setPeriod] = useState<PatiosStatisticsPeriod>(() => currentMonthPeriod());
  const [periodError, setPeriodError] = useState<string | null>(null);
  const [activeIndicator, setActiveIndicator] = useState<StatisticIndicatorKey | null>(null);
  const [expandedProcessId, setExpandedProcessId] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const stats = usePatiosStatistics(period, activeIndicator);

  function applyPeriod() {
    const problem = validateStatisticsPeriod(draft);
    setPeriodError(problem);
    if (problem) return;
    // a linha aberta pode não existir no período novo
    setExpandedProcessId(null);
    if (draft.startDate === period.startDate && draft.endDate === period.endDate) {
      void stats.reload();
      return;
    }
    setPeriod(draft);
  }

  function selectIndicator(key: StatisticIndicatorKey) {
    setExpandedProcessId(null);
    setActiveIndicator(toggleIndicatorFilter(activeIndicator, key));
  }

  // Dois cliques no mesmo instante geram um arquivo só (o botão só desliga no desenho seguinte).
  const exportBusy = useRef(false);

  async function exportList(format: StatisticsExportFormat) {
    if (exportBusy.current) return;
    exportBusy.current = true;
    setExporting(true);
    setExportError(null);
    try {
      const { blob, fileName } = await exportPatiosStatistics(stats.context, period, activeIndicator, format);
      if (typeof document === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return;
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = fileName ?? `estatisticas-patios.${format}`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setExportError(
        err instanceof ApiError && (err.status === 401 || err.status === 403)
          ? "Acesso não permitido: seu perfil não pode exportar as estatísticas."
          : "Tente de novo em instantes. Nenhum arquivo foi gerado.",
      );
    } finally {
      exportBusy.current = false;
      setExporting(false);
    }
  }

  function openProcessList(key: LegacyCardKey) {
    const path = legacyCardProcessPath(key, stats.statistics?.twelveMonthEntries ?? []);
    if (path) navigate(path);
  }

  function openEntryMonth(month: string) {
    navigate(entryMonthProcessPath(month));
  }

  return (
    <PainelPatiosView
      summary={summary}
      loading={loading}
      error={error}
      denied={denied}
      stale={stale}
      updatedAt={updatedAt}
      onReload={() => void reload()}
      period={draft}
      periodError={periodError}
      onPeriodChange={(next) => {
        setDraft(next);
        setPeriodError(null);
      }}
      onPeriodSubmit={applyPeriod}
      statistics={stats.statistics}
      statisticsLoading={stats.loading}
      statisticsError={stats.error}
      statisticsDenied={stats.denied}
      statisticsStale={stats.stale}
      statisticsUpdatedAt={stats.updatedAt}
      onStatisticsReload={() => void stats.reload()}
      activeIndicator={activeIndicator}
      onIndicatorSelect={selectIndicator}
      onLegacyCardSelect={openProcessList}
      onEntryMonthSelect={openEntryMonth}
      expandedProcessId={expandedProcessId}
      onRowSelect={(id) => setExpandedProcessId(expandedProcessId === id ? null : id)}
      onExport={stats.canExport ? (format) => void exportList(format) : undefined}
      exporting={exporting}
      exportError={exportError}
    />
  );
}

export type LegacyCardKey = "totalEntries12m" | "currentMonthEntries" | "inYard" | "retired";

/**
 * Para onde leva o clique em cada cartão do legado (N-951-2): "Em pátio" e "Retirados" abrem as filas da lista; os dois de
 * entradas abrem a lista pela data de entrada (12 meses: do 1º mês da série até hoje; mês corrente: o último mês). Sem
 * série, `null` (o clique não navega).
 */
export function legacyCardProcessPath(key: LegacyCardKey, months: readonly { readonly month: string }[], now: Date = new Date()): string | null {
  if (key === "inYard") return "/patios/processos?fila=em-patio&origem=painel";
  if (key === "retired") return "/patios/processos?fila=liberados&origem=painel";
  const month = key === "currentMonthEntries" ? months.at(-1)?.month : months[0]?.month;
  if (!month) return null;
  const start = `${month}-01`;
  const end = key === "totalEntries12m" ? currentMonthPeriod(now).endDate : monthPeriod(month, now).endDate;
  return `/patios/processos?origem=painel&periodo_de=${start}&periodo_ate=${end}&periodo_campo=entrada`;
}

/** Clique numa coluna do gráfico de 12 meses: a lista pelas entradas daquele mês. */
export function entryMonthProcessPath(month: string, now: Date = new Date()): string {
  const selected = monthPeriod(month, now);
  return `/patios/processos?origem=painel&periodo_de=${selected.startDate}&periodo_ate=${selected.endDate}&periodo_campo=entrada`;
}

function monthPeriod(month: string, now: Date = new Date()): PatiosStatisticsPeriod {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) return currentMonthPeriod(now);
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const lastDay = new Date(year, monthIndex + 1, 0).getDate();
  const current = currentMonthPeriod(now);
  const naturalEnd = `${match[1]}-${match[2]}-${String(lastDay).padStart(2, "0")}`;
  return { startDate: `${month}-01`, endDate: month === current.startDate.slice(0, 7) ? current.endDate : naturalEnd };
}

export default PainelPatiosPage;
