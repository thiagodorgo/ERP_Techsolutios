import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { MonthSeriesPoint } from "../../../components/charts";
import { isMockMode } from "../../../config/env";
import { createLatestRequestGate } from "../../../hooks/latestRequestGate";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { ApiError, apiBlobRequest, apiRequest } from "../../../services/api/client";

// B-LEG-M13-06 (06b) — estatísticas por período do painel de pátios. Consome o contrato da 06a (PR 783):
// GET /patios/dashboard/summary?startDate&endDate[&indicator][&format], sob impound:read (a exportação exige
// reports:export, conferida no servidor). A UI NÃO soma nem refiltra: contagem, percentual, filtro da lista e ordem das
// linhas vêm do servidor (E4.6). O tenant vem do ator autenticado; nenhum parâmetro de organização vai na query.
// D-007: sem dado, nada é fabricado (mock → null; percentual nulo → "—").

// ── Tipos — espelho de `toPatiosStatisticsDto` (src/modules/patios-dashboard/patios-dashboard.controller.ts) ──────
export type StatisticIndicatorKey = "apprehended" | "released" | "renajud" | "theft" | "financial_pending";

export type PatiosStatisticsPeriod = { readonly startDate: string; readonly endDate: string };

export type StatisticIndicator = {
  readonly key: StatisticIndicatorKey;
  readonly label: string;
  readonly count: number;
  readonly percent: string | null;
  readonly enabled: boolean;
};

export type StatisticRow = {
  readonly processId: string;
  readonly plate: string;
  readonly entryDate: string | null;
  readonly exitDate: string | null;
  readonly debts: string;
  readonly blockCode: string | null;
  readonly autoCount: number | null;
  readonly theftFlag: boolean;
  readonly renajudFlag: boolean;
  readonly financingFlag: boolean;
  readonly status: string;
  readonly vehicleType: string | null;
  readonly removalReason: string | null;
};

export type StatisticsMonthPoint = { readonly month: string; readonly entries: number; readonly releases: number };

export type PatiosDashboardLegacyCards = {
  readonly totalEntries12m: number;
  readonly currentMonthEntries: number;
  readonly inYard: number;
  readonly retired: number;
};

export type PatiosDashboardEntriesMonth = { readonly month: string; readonly entries: number };

export type PatiosStatistics = {
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly indicators: readonly StatisticIndicator[];
  readonly analyticalList: readonly StatisticRow[];
  readonly monthlySeries: readonly StatisticsMonthPoint[];
  readonly legacyCards?: PatiosDashboardLegacyCards;
  readonly twelveMonthEntries?: readonly PatiosDashboardEntriesMonth[];
};

export type StatisticsExportFormat = "csv" | "xlsx";

export type PatiosStatisticsApiContext = {
  token?: string;
  tenantId?: string;
  branchId?: string;
  role?: string;
  permissions?: string[];
};

const INDICATOR_KEYS: readonly StatisticIndicatorKey[] = ["apprehended", "released", "renajud", "theft", "financial_pending"];

// ── Funções puras ─────────────────────────────────────────────────────────────────────────────────────────────────

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** O mês corrente até hoje, no calendário de quem usa a tela (o servidor recusa data futura). */
export function currentMonthPeriod(now: Date = new Date()): PatiosStatisticsPeriod {
  const year = now.getFullYear();
  const month = pad2(now.getMonth() + 1);
  return { startDate: `${year}-${month}-01`, endDate: `${year}-${month}-${pad2(now.getDate())}` };
}

/** Janela máxima que o servidor aceita com `type` (`MAX_ANALYTICS_WINDOW_DAYS`, 400 `period_window_exceeded`). */
const MAX_SITUATION_WINDOW_DAYS = 366;

function fitsSituationWindow(period: PatiosStatisticsPeriod): boolean {
  const start = Date.parse(`${period.startDate}T00:00:00.000Z`);
  const end = Date.parse(`${period.endDate}T00:00:00.000Z`);
  return Number.isFinite(start) && Number.isFinite(end) && (end - start) / 86_400_000 <= MAX_SITUATION_WINDOW_DAYS;
}

/**
 * Caminho da rota da 06a com o período, o indicador (quando há filtro) e o formato (quando é exportação). `type=situation`
 * (cartões e 12 meses do legado) só vai quando a janela cabe em 366 dias; período maior segue o pedido sem `type`, que o
 * servidor aceita (N-951-1).
 */
export function buildStatisticsQuery(period: PatiosStatisticsPeriod, indicator?: StatisticIndicatorKey | null, format?: StatisticsExportFormat): string {
  const params = new URLSearchParams({ startDate: period.startDate, endDate: period.endDate });
  if (fitsSituationWindow(period)) params.set("type", "situation");
  if (indicator) params.set("indicator", indicator);
  if (format) params.set("format", format);
  return `/patios/dashboard/summary?${params.toString()}`;
}

export const PERIOD_RULE_MESSAGE = "Confira o período: a data inicial não pode passar da final, e nenhuma das duas pode passar de hoje.";

/**
 * A mesma regra que o servidor aplica (400 `PATIOS_DASHBOARD_INVALID_PERIOD`), conferida antes de pedir: as duas datas
 * preenchidas, válidas, início ≤ fim e nenhuma depois de hoje. Devolve a mensagem para a tela ou `null` se está certo.
 */
export function validateStatisticsPeriod(period: PatiosStatisticsPeriod, now: Date = new Date()): string | null {
  const valid = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && formatStatisticDate(value) !== "—";
  if (!valid(period.startDate) || !valid(period.endDate)) return "Informe as duas datas do período.";
  const today = currentMonthPeriod(now).endDate;
  if (period.startDate > period.endDate || period.endDate > today) return PERIOD_RULE_MESSAGE;
  return null;
}

/** A3: clicar no card ativo remove o filtro; clicar em outro troca o filtro. */
export function toggleIndicatorFilter(current: StatisticIndicatorKey | null, key: StatisticIndicatorKey): StatisticIndicatorKey | null {
  return current === key ? null : key;
}

/** A2: base zero vem `null` do servidor e vira "—"; nunca "0,00%" fabricado. Separador decimal em pt-BR. */
export function formatStatisticPercent(percent: string | null): string {
  return percent === null ? "—" : `${percent.replace(".", ",")}%`;
}

/** "AAAA-MM-DD" do servidor → "DD/MM/AAAA", sem passar por `Date` (evita o dia anterior no fuso de São Paulo). */
export function formatStatisticDate(value: string | null): string {
  if (!value) return "—";
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : "—";
}

const MONTH_SHORT = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const MONTH_LONG = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];

function monthParts(month: string): { readonly year: string; readonly index: number } | null {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) return null;
  const index = Number(match[2]) - 1;
  return index >= 0 && index < 12 ? { year: match[1], index } : null;
}

function plural(count: number, singular: string, pluralForm: string): string {
  return `${count.toLocaleString("pt-BR")} ${count === 1 ? singular : pluralForm}`;
}

/** Um ponto por mês para o `MonthSeriesChart`: `a` = entradas, `b` = liberações, a taxa de liberação embaixo do mês. */
export function buildStatisticsMonthPoints(series: readonly StatisticsMonthPoint[]): MonthSeriesPoint[] {
  return series.map((point) => {
    const parts = monthParts(point.month);
    const rate = point.entries > 0 ? ((point.releases / point.entries) * 100).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : null;
    const monthName = parts ? `${MONTH_LONG[parts.index]} de ${parts.year}` : point.month;
    return {
      key: point.month,
      label: parts ? `${MONTH_SHORT[parts.index]}/${parts.year.slice(2)}` : point.month,
      sublabel: rate === null ? "—" : `${rate}%`,
      sublabelTone: rate === null ? "muted" : "positive",
      a: point.entries,
      b: point.releases,
      state: "ok",
      ariaLabel: `${monthName}: ${plural(point.entries, "entrada", "entradas")}, ${plural(point.releases, "liberação", "liberações")}${rate === null ? ", sem taxa de liberação" : `, taxa de liberação ${rate}%`}`,
    };
  });
}

// ── Adapter (o mesmo jeito defensivo de `adaptPatiosDashboardSummary`) ──────────────────────────────────────────

function readRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function readArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function readString(input: Record<string, unknown> | undefined, keys: readonly string[]): string | null {
  if (!input) return null;
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function readNumber(input: Record<string, unknown> | undefined, keys: readonly string[]): number | null {
  if (!input) return null;
  for (const key of keys) {
    const value = input[key];
    const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : Number.NaN;
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function readBoolean(input: Record<string, unknown> | undefined, keys: readonly string[]): boolean {
  if (!input) return false;
  return keys.some((key) => input[key] === true);
}

function adaptIndicator(input: unknown): StatisticIndicator | null {
  const item = readRecord(input);
  const key = readString(item, ["key"]);
  if (!key || !INDICATOR_KEYS.includes(key as StatisticIndicatorKey)) return null;
  return {
    key: key as StatisticIndicatorKey,
    label: readString(item, ["label"]) ?? key,
    count: readNumber(item, ["count"]) ?? 0,
    percent: readString(item, ["percent"]),
    enabled: item?.enabled !== false,
  };
}

function adaptRow(input: unknown): StatisticRow | null {
  const item = readRecord(input);
  const processId = readString(item, ["processId", "process_id"]);
  if (!processId) return null;
  return {
    processId,
    plate: readString(item, ["plate"]) ?? "",
    entryDate: readString(item, ["entryDate", "entry_date"]),
    exitDate: readString(item, ["exitDate", "exit_date"]),
    // dinheiro segue string decimal do servidor, nunca float
    debts: readString(item, ["debts"]) ?? "0.00",
    blockCode: readString(item, ["blockCode", "block_code"]),
    autoCount: readNumber(item, ["autoCount", "auto_count"]),
    theftFlag: readBoolean(item, ["theftFlag", "theft_flag"]),
    renajudFlag: readBoolean(item, ["renajudFlag", "renajud_flag"]),
    financingFlag: readBoolean(item, ["financingFlag", "financing_flag"]),
    status: readString(item, ["status"]) ?? "",
    vehicleType: readString(item, ["vehicleType", "vehicle_type"]),
    removalReason: readString(item, ["removalReason", "removal_reason"]),
  };
}

function adaptMonthPoint(input: unknown): StatisticsMonthPoint | null {
  const item = readRecord(input);
  const month = readString(item, ["month"]);
  if (!month) return null;
  return { month, entries: readNumber(item, ["entries"]) ?? 0, releases: readNumber(item, ["releases"]) ?? 0 };
}

function adaptEntriesMonth(input: unknown): PatiosDashboardEntriesMonth | null {
  const item = readRecord(input);
  const month = readString(item, ["month"]);
  if (!month) return null;
  return { month, entries: readNumber(item, ["entries"]) ?? 0 };
}

function adaptLegacyCards(input: unknown): PatiosDashboardLegacyCards | undefined {
  const item = readRecord(input);
  if (!item) return undefined;
  return {
    totalEntries12m: readNumber(item, ["totalEntries12m", "total_entries_12m"]) ?? 0,
    currentMonthEntries: readNumber(item, ["currentMonthEntries", "current_month_entries"]) ?? 0,
    inYard: readNumber(item, ["inYard", "in_yard"]) ?? 0,
    retired: readNumber(item, ["retired"]) ?? 0,
  };
}

/** Lê `statistics` do envelope (`{ data }` ou direto); sem `statistics`, `null` (é o painel de hoje). */
export function adaptPatiosStatistics(response: unknown): PatiosStatistics | null {
  const payload = readRecord(response);
  const record = readRecord(payload?.data) ?? payload;
  const statistics = readRecord(record?.statistics);
  if (!statistics) return null;
  const legacyCards = adaptLegacyCards(statistics.legacyCards ?? statistics.legacy_cards);
  const twelveMonthEntries = readArray(statistics.twelveMonthEntries ?? statistics.twelve_month_entries)
    .map(adaptEntriesMonth)
    .filter((item): item is PatiosDashboardEntriesMonth => item !== null);
  return {
    periodStart: readString(statistics, ["periodStart", "period_start"]) ?? "",
    periodEnd: readString(statistics, ["periodEnd", "period_end"]) ?? "",
    indicators: readArray(statistics.indicators).map(adaptIndicator).filter((item): item is StatisticIndicator => item !== null),
    analyticalList: readArray(statistics.analyticalList ?? statistics.analytical_list).map(adaptRow).filter((item): item is StatisticRow => item !== null),
    monthlySeries: readArray(statistics.monthlySeries ?? statistics.monthly_series).map(adaptMonthPoint).filter((item): item is StatisticsMonthPoint => item !== null),
    ...(legacyCards ? { legacyCards } : {}),
    ...(twelveMonthEntries.length > 0 ? { twelveMonthEntries } : {}),
  };
}

// ── Chamadas à rota ───────────────────────────────────────────────────────────────────────────────────────────────

export async function getPatiosStatistics(context: PatiosStatisticsApiContext, period: PatiosStatisticsPeriod, indicator: StatisticIndicatorKey | null): Promise<PatiosStatistics | null> {
  if (isMockMode()) return null;
  const response = await apiRequest<unknown>(buildStatisticsQuery(period, indicator), context);
  return adaptPatiosStatistics(response);
}

export async function exportPatiosStatistics(
  context: PatiosStatisticsApiContext,
  period: PatiosStatisticsPeriod,
  indicator: StatisticIndicatorKey | null,
  format: StatisticsExportFormat,
): Promise<{ blob: Blob; fileName?: string }> {
  return apiBlobRequest(buildStatisticsQuery(period, indicator, format), context);
}

// ── Hook ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Estatísticas do período. Sem `period` não busca (o painel de hoje). Re-busca quando o período ou o indicador mudam.
 * 401/403 → `denied`; erro com dado anterior em tela → `stale` (§7).
 */
export function usePatiosStatistics(period: PatiosStatisticsPeriod | null, indicator: StatisticIndicatorKey | null) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();

  const canRead = can("impound:read");
  const canExport = can("reports:export");

  const [statistics, setStatistics] = useState<PatiosStatistics | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [stale, setStale] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);

  const context = useMemo<PatiosStatisticsApiContext>(
    () => ({
      token: session?.accessToken,
      tenantId: activeContext?.tenantId,
      branchId: activeContext?.branchId,
      role: activeContext?.role,
      permissions: activeContext?.permissions,
    }),
    [activeContext, session?.accessToken],
  );

  const startDate = period?.startDate ?? null;
  const endDate = period?.endDate ?? null;

  // O que está na tela é de UM pedido (organização, período e indicador): se o pedido novo falha, o resultado do antigo
  // não fica à vista como se fosse dele. Só a resposta do pedido mais novo vale.
  const gate = useMemo(() => createLatestRequestGate(), []);
  const loadedFor = useRef<string | null>(null);

  const reload = useCallback(async () => {
    const ticket = gate.begin();
    const requested = [activeContext?.tenantId, startDate, endDate, indicator].join("|");
    if (loadedFor.current !== null && loadedFor.current.split("|")[0] !== String(activeContext?.tenantId ?? "")) setStatistics(null);
    if (!activeContext || !canRead || !startDate || !endDate) {
      setStatistics(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const next = await getPatiosStatistics(context, { startDate, endDate }, indicator);
      if (!gate.isLatest(ticket)) return;
      loadedFor.current = requested;
      setStatistics(next);
      setDenied(false);
      setStale(false);
      setUpdatedAt(new Date());
    } catch (err) {
      if (!gate.isLatest(ticket)) return;
      const sameRequest = loadedFor.current === requested;
      if (!sameRequest) setStatistics(null);
      setStale(false);
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        loadedFor.current = null;
        setStatistics(null);
        setDenied(true);
      } else if (err instanceof ApiError && err.status === 400) {
        setError(PERIOD_RULE_MESSAGE);
      } else {
        setError("Não foi possível carregar as estatísticas do período.");
        setStale(sameRequest);
      }
    } finally {
      if (gate.isLatest(ticket)) {
        setLoading(false);
        setLoaded(true);
      }
    }
  }, [activeContext, canRead, context, startDate, endDate, gate, indicator]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { statistics, loading, error, denied: denied || !canRead, loaded, stale, updatedAt, reload, context, canExport };
}
