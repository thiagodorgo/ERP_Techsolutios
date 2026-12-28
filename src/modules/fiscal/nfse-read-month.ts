import type { NfseSituation } from "./nfse-situation.js";

export type NfseMonthDocument = {
  readonly createdAt: Date;
  readonly confirmedAt: Date | null;
  readonly situation: NfseSituation["situation"];
};

const civilFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit",
});

function civilDate(date: Date): { year: number; month: number; day: number } {
  const parts = civilFormatter.formatToParts(date);
  const value = (name: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === name)?.value);
  return { year: value("year"), month: value("month"), day: value("day") };
}

// Rounds half away from zero, including a negative change.
export function nfsePercent(numerator: number, denominator: number): number | null {
  if (denominator === 0) return null;
  const magnitude = Math.floor((Math.abs(numerator) * 100 * 2 + denominator) / (2 * denominator));
  return numerator < 0 && magnitude !== 0 ? -magnitude : magnitude;
}

export function buildNfseMonthMetrics(documents: readonly NfseMonthDocument[], now: Date) {
  const current = civilDate(now);
  const previousMonth = current.month === 1 ? 12 : current.month - 1;
  const previousYear = current.month === 1 ? current.year - 1 : current.year;
  const previousLastDay = new Date(Date.UTC(previousYear, previousMonth, 0)).getUTCDate();
  const previousEndDay = Math.min(current.day, previousLastDay);
  let created = 0;
  let rejected = 0;
  let confirmedSituation = 0;
  let confirmedCurrent = 0;
  let confirmedPrevious = 0;

  for (const document of documents) {
    const createdDay = civilDate(document.createdAt);
    if (document.createdAt <= now && createdDay.year === current.year && createdDay.month === current.month) {
      created++;
      if (document.situation === "rejected") rejected++;
      if (document.situation === "confirmed") confirmedSituation++;
    }
    if (document.confirmedAt && document.confirmedAt <= now) {
      const confirmedDay = civilDate(document.confirmedAt);
      if (confirmedDay.year === current.year && confirmedDay.month === current.month) confirmedCurrent++;
      if (confirmedDay.year === previousYear && confirmedDay.month === previousMonth && confirmedDay.day <= previousEndDay) confirmedPrevious++;
    }
  }

  return {
    rejectedShareOfMonthPct: nfsePercent(rejected, created),
    confirmedVsPreviousMonthPct: nfsePercent(confirmedCurrent - confirmedPrevious, confirmedPrevious),
    monthConfirmedPct: nfsePercent(confirmedSituation, created),
  };
}
