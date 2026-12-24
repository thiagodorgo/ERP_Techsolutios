import type { Request } from "express";

import { requireTenantContext } from "../core-saas/middleware/rbac.middleware.js";
import { canReadNonDebtMoney } from "../core-saas/permissions/money-visibility.js";
import type { ReportExportFormat } from "../reports/report.types.js";
import { toPatiosDashboardSummaryDto } from "./patios-dashboard.dto.js";
import type { PatiosDashboardService } from "./patios-dashboard.service.js";
import {
  PatiosDashboardError,
  STATISTIC_INDICATOR_KEYS,
  toStatisticDate,
  type PatiosDashboardPeriodInput,
  type PatiosDashboardSummary,
  type PatiosStatistics,
  type StatisticIndicatorKey,
} from "./patios-dashboard.types.js";

export type PatiosDashboardServiceResolver = () => Promise<PatiosDashboardService>;

export class PatiosDashboardController {
  constructor(private readonly resolveService: PatiosDashboardServiceResolver) {}

  async summary(request: Request) {
    const service = await this.resolveService();
    const actor = requireTenantContext(request);
    const query = parsePatiosStatisticsQuery(request.query as Record<string, unknown>);
    if (query.format) {
      const file = await service.exportStatistics(actor, {
        period: query.period,
        indicator: query.indicator,
        format: query.format,
        yardId: query.yardId,
      });
      return { status: 200, file };
    }
    const summary = await service.getSummary(actor, { period: query.period, indicator: query.indicator, type: query.type, yardId: query.yardId });

    return {
      data: toPatiosDashboardSummaryEnvelope(summary, canReadNonDebtMoney(actor.permissions ?? [])),
    };
  }
}

// ── B-LEG-M13-06 (06a) — fronteira HTTP do período ────────────────────────────────────────────────────────────
// A serialização do bloco novo fica AQUI (e não em `patios-dashboard.dto.ts`) porque o PERMITIDO do plano lista
// controller/service/routes/types/repository/export e não lista o dto.ts; o envelope base continua saindo do
// `toPatiosDashboardSummaryDto` de sempre, e `statistics` só é acrescentado quando há período (T-11: sem período o
// JSON é o de hoje, chave por chave).
export type PatiosStatisticsQuery = {
  readonly period?: PatiosDashboardPeriodInput;
  readonly indicator?: StatisticIndicatorKey;
  readonly type?: "situation";
  readonly format?: ReportExportFormat;
  readonly yardId?: string;
};

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const UUID_ONLY = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EXPORT_FORMATS: readonly ReportExportFormat[] = ["csv", "xlsx"];

/** Janela máxima do relatório 047 (período + tipo). */
const MAX_ANALYTICS_WINDOW_DAYS = 366;

/**
 * `startDate`/`endDate` (YYYY-MM-DD) + `indicator` + `format`, todos opcionais. Sem as duas datas o painel devolve o
 * estado ATUAL (comportamento anterior). Recusa 400: período incompleto, data inválida, data futura e
 * `startDate > endDate` (A8/T-08). O tenant vem SEMPRE do ator autenticado — nenhum parâmetro de organização é lido.
 */
export function parsePatiosStatisticsQuery(query: Record<string, unknown>, now: Date = new Date()): PatiosStatisticsQuery {
  const startDate = readText(query.startDate);
  const endDate = readText(query.endDate);
  const yardId = readText(query.yardId);
  const indicator = readText(query.indicator);
  const analyticsType = readText(query.type);
  const format = readText(query.format);

  let period: PatiosDashboardPeriodInput | undefined;
  if (startDate !== undefined || endDate !== undefined) {
    if (startDate === undefined || endDate === undefined) {
      throw invalidPeriod("period_incomplete", "Both startDate and endDate are required.");
    }
    const today = toStatisticDate(now) ?? "";
    for (const value of [startDate, endDate]) {
      if (parseDateOnly(value) === undefined) {
        throw invalidPeriod("invalid_period_date", `Invalid period date: ${value}.`);
      }
      if (value > today) {
        throw invalidPeriod("period_in_future", `Period date is in the future: ${value}.`);
      }
    }
    if (startDate > endDate) {
      throw invalidPeriod("invalid_period_range", "startDate must not be after endDate.");
    }
    period = { startDate, endDate };
  }

  if (period === undefined && yardId !== undefined) {
    throw invalidPeriod("period_required", "yardId requires startDate and endDate.");
  }
  const requestedYardId = parseOptionalUuid(yardId, "yardId");

  let parsedType: "situation" | undefined;
  if (analyticsType !== undefined) {
    if (analyticsType !== "situation") {
      throw invalidPeriod("invalid_report_type", `Unknown report type: ${analyticsType}.`);
    }
    if (period === undefined) {
      throw invalidPeriod("period_required", "Report type requires startDate and endDate.");
    }
    const startMs = Date.parse(`${period.startDate}T00:00:00.000Z`);
    const endMs = Date.parse(`${period.endDate}T00:00:00.000Z`);
    if ((endMs - startMs) / 86_400_000 > MAX_ANALYTICS_WINDOW_DAYS) {
      throw invalidPeriod("period_window_exceeded", `Analytics window must not exceed ${MAX_ANALYTICS_WINDOW_DAYS} days.`);
    }
    parsedType = analyticsType;
  }

  let parsedIndicator: StatisticIndicatorKey | undefined;
  if (indicator !== undefined) {
    if (!STATISTIC_INDICATOR_KEYS.includes(indicator as StatisticIndicatorKey)) {
      throw invalidPeriod("invalid_indicator", `Unknown indicator: ${indicator}.`);
    }
    parsedIndicator = indicator as StatisticIndicatorKey;
  }

  let parsedFormat: ReportExportFormat | undefined;
  if (format !== undefined) {
    if (!EXPORT_FORMATS.includes(format as ReportExportFormat)) {
      throw invalidPeriod("invalid_format", `Unknown export format: ${format}.`);
    }
    parsedFormat = format as ReportExportFormat;
  }

  return {
    period,
    indicator: parsedIndicator,
    format: parsedFormat,
    ...(requestedYardId === undefined ? {} : { yardId: requestedYardId }),
    ...(parsedType === undefined ? {} : { type: parsedType }),
  };
}

/** Envelope público: o resumo de sempre + `statistics` (allowlist §2.8) somente quando o período foi pedido. */
export function toPatiosDashboardSummaryEnvelope(summary: PatiosDashboardSummary, readsAuctionMoney = false) {
  const envelope = toPatiosDashboardSummaryDto(summary, readsAuctionMoney);
  return summary.statistics ? { ...envelope, statistics: toPatiosStatisticsDto(summary.statistics) } : envelope;
}

/** Allowlist explícita: nenhum campo de pessoa, endereço, `case_number` ou `tenant_id` sai daqui (§2.8). */
export function toPatiosStatisticsDto(statistics: PatiosStatistics) {
  return {
    periodStart: statistics.periodStart,
    periodEnd: statistics.periodEnd,
    indicators: statistics.indicators.map((indicator) => ({
      key: indicator.key,
      label: indicator.label,
      count: indicator.count,
      percent: indicator.percent,
      enabled: indicator.enabled,
    })),
    analyticalList: statistics.analyticalList.map((row) => ({
      processId: row.processId,
      plate: row.plate,
      entryDate: row.entryDate,
      exitDate: row.exitDate,
      debts: row.debts,
      blockCode: row.blockCode,
      autoCount: row.autoCount,
      theftFlag: row.theftFlag,
      renajudFlag: row.renajudFlag,
      financingFlag: row.financingFlag,
      status: row.status,
      vehicleType: row.vehicleType,
      removalReason: row.removalReason,
    })),
    monthlySeries: statistics.monthlySeries.map((point) => ({
      month: point.month,
      entries: point.entries,
      releases: point.releases,
    })),
    ...(statistics.groups
      ? {
          groups: statistics.groups.map((group) => ({
            key: group.key,
            label: group.label,
            count: group.count,
            percent: group.percent,
            total: group.total,
            filter: { type: group.filter.type, group: group.filter.group },
          })),
        }
      : {}),
    ...(statistics.legacyCards
      ? {
          legacyCards: {
            totalEntries12m: statistics.legacyCards.totalEntries12m,
            currentMonthEntries: statistics.legacyCards.currentMonthEntries,
            inYard: statistics.legacyCards.inYard,
            retired: statistics.legacyCards.retired,
          },
        }
      : {}),
    ...(statistics.twelveMonthEntries
      ? {
          twelveMonthEntries: statistics.twelveMonthEntries.map((point) => ({
            month: point.month,
            entries: point.entries,
          })),
        }
      : {}),
  };
}

function readText(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function parseOptionalUuid(value: string | undefined, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (!UUID_ONLY.test(value)) {
    throw invalidPeriod("invalid_yard_id", `Invalid UUID for ${field}.`);
  }
  return value;
}

function parseDateOnly(value: string): Date | undefined {
  if (!DATE_ONLY.test(value)) return undefined;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) return undefined;
  return parsed.toISOString().slice(0, 10) === value ? parsed : undefined;
}

function invalidPeriod(reason: string, message: string): PatiosDashboardError {
  return new PatiosDashboardError(400, "PATIOS_DASHBOARD_INVALID_PERIOD", reason, message);
}
