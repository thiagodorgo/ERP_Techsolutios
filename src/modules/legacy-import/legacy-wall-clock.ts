// Resolvedor PURO de relógio de parede → instante UTC, sem nova dependência de fuso; válido se as
// transições do fuso distam mais de 2 dias umas das outras (o caso de "America/Sao_Paulo").
export type LegacyWallClockResolution = {
  readonly instantMs: number;
  readonly exists: boolean;
};

const DAY_MS = 86_400_000;

export function resolveLegacyWallClock(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timeZone: string,
): LegacyWallClockResolution {
  const wall = Date.UTC(year, month - 1, day, hour, minute, second);

  const wallOf = (instantMs: number): number => {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).formatToParts(new Date(instantMs));
    const fields = new Map(parts.map((part) => [part.type as string, part.value]));
    const read = (field: string): number => Number(fields.get(field));
    return Date.UTC(read("year"), read("month") - 1, read("day"), read("hour"), read("minute"), read("second"));
  };

  const offset = (instantMs: number): number => wallOf(instantMs) - instantMs;

  const before = wall - offset(wall - DAY_MS);
  const after = wall - offset(wall + DAY_MS);
  const candidates = [before, after].filter((candidate) => wallOf(candidate) === wall);

  if (candidates.length === 0) return { instantMs: before, exists: false };
  return { instantMs: Math.min(...candidates), exists: true };
}