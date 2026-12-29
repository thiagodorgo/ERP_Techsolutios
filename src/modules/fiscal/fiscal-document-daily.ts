import { BUSINESS_TIMEZONE, deriveBusinessDate, endOfBusinessDay, parseBusinessDate } from "../../config/business-time.js";

// B-LEG-M07-07 (07c) — "Emissões por dia": os dias civis de São Paulo do período e o total do período anterior de mesmo
// tamanho. As linhas vêm agrupadas pelo banco, com o MESMO recorte e os mesmos filtros da lista.

export const FISCAL_DAILY_DEFAULT_DAYS = 30;
export const FISCAL_DAILY_MAX_DAYS = 92;
export const FISCAL_DAILY_TIME_ZONE = BUSINESS_TIMEZONE;

export type FiscalDailyTotal = { readonly date: string; readonly count: number; readonly amountCents: number };
type FiscalDailyPeriod = { readonly from: string; readonly to: string; readonly totalItems: number; readonly totalAmountCents: number };
export type FiscalDailySummary = FiscalDailyPeriod & { readonly days: readonly FiscalDailyTotal[]; readonly previous: FiscalDailyPeriod };

const shiftDay = (day: string, days: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string): number => (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1;

export type FiscalDailyWindow = { readonly from: string; readonly to: string; readonly previousFrom: string; readonly issuedFrom: Date; readonly issuedTo: Date };

/** Sem período, os últimos 30 dias até hoje. `null` = mais dias do que a leitura aceita. */
export function fiscalDailyWindow(period: { readonly issuedFrom?: Date; readonly issuedTo?: Date }, now: Date): FiscalDailyWindow | null {
  const to = deriveBusinessDate(period.issuedTo ?? now);
  const from = period.issuedFrom ? deriveBusinessDate(period.issuedFrom) : shiftDay(to, 1 - FISCAL_DAILY_DEFAULT_DAYS);
  const length = daysBetween(from, to);
  if (length > FISCAL_DAILY_MAX_DAYS) return null;
  const previousFrom = shiftDay(from, -length);
  return { from, to, previousFrom, issuedFrom: parseBusinessDate(previousFrom), issuedTo: endOfBusinessDay(parseBusinessDate(to)) };
}

/** Todo dia do período tem linha: dia sem nota é zero de verdade, contado pelo servidor. */
export function buildFiscalDailySummary(window: FiscalDailyWindow, totals: readonly FiscalDailyTotal[]): FiscalDailySummary {
  const byDate = new Map(totals.map((total) => [total.date, total]));
  const read = (from: string, to: string) => {
    const days = Array.from({ length: daysBetween(from, to) }, (_, index) => {
      const date = shiftDay(from, index);
      return byDate.get(date) ?? { date, count: 0, amountCents: 0 };
    });
    return {
      from, to, days,
      totalItems: days.reduce((sum, day) => sum + day.count, 0),
      totalAmountCents: days.reduce((sum, day) => sum + day.amountCents, 0),
    };
  };
  const { days: _days, ...previous } = read(window.previousFrom, shiftDay(window.from, -1));
  return { ...read(window.from, window.to), previous };
}
