// Calendário local PURO (sem I/O, sem dependência): lido pela cobrança, pelo leilão e pela carga do sistema antigo.
// Mora fora dos módulos de cobrança para que a carga não os alcance (B-LEG-M14-05 C2/C4).
export type LocalWallClock = {
  readonly year: number;
  readonly month: number; // 1-based
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
};

const partsCache = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let dtf = partsCache.get(timeZone);
  if (!dtf) {
    dtf = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    partsCache.set(timeZone, dtf);
  }
  return dtf;
}

// Relógio de parede LOCAL de um instante no fuso dado.
export function localWallClock(instant: Date, timeZone: string): LocalWallClock {
  const parts = formatter(timeZone).formatToParts(instant);
  const pick = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? "0");
  let hour = pick("hour");
  if (hour === 24) hour = 0; // normaliza o "24:00" de alguns ICU
  return { year: pick("year"), month: pick("month"), day: pick("day"), hour, minute: pick("minute"), second: pick("second") };
}

// Data local "YYYY-MM-DD" de um instante no fuso.
export function localDateStr(instant: Date, timeZone: string): string {
  const w = localWallClock(instant, timeZone);
  return `${pad4(w.year)}-${pad2(w.month)}-${pad2(w.day)}`;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function pad4(value: number): string {
  return String(value).padStart(4, "0");
}

// Instante UTC da data do leilão num horário local (DST-safe via iteração do offset).
function tzOffsetMs(instant: Date, timezone: string): number {
  const w = localWallClock(instant, timezone);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  return asUtc - instant.getTime();
}

export function auctionReferenceInstant(auctionOn: string, reference: Date | { hour: number; minute: number; second: number }, timezone: string): Date {
  const wall = reference instanceof Date ? localWallClock(reference, timezone) : reference;
  const [aYear, aMonth, aDay] = auctionOn.split("-").map(Number);
  const asUtc = Date.UTC(aYear, aMonth - 1, aDay, wall.hour, wall.minute, wall.second);
  let offset = tzOffsetMs(new Date(asUtc), timezone);
  let utc = asUtc - offset;
  offset = tzOffsetMs(new Date(utc), timezone);
  utc = asUtc - offset;
  return new Date(utc);
}
