export const SAO_PAULO_TIME_ZONE = "America/Sao_Paulo";

const civilDate = new Intl.DateTimeFormat("sv-SE", {
  timeZone: SAO_PAULO_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const DAY_MS = 86_400_000;

export function saoPauloDay(instant: string | undefined): string | null {
  const date = new Date(instant ?? "");
  return Number.isNaN(date.getTime()) ? null : civilDate.format(date);
}

/** Converte datas civis em limites inclusivos. Instantes já completos passam intactos. */
export function saoPauloDayBoundary(day: string | null | undefined, edge: "start" | "end") {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return day;
  const midnight = Date.parse(`${day}T00:00:00.000Z`);
  if (!Number.isFinite(midnight)) return day;

  // O fim inclusivo é 1 ms antes do primeiro instante do dia seguinte.
  // Buscar pela data local também cobre a noite em que a meia-noite não existiu.
  const anchor = edge === "end" ? midnight + DAY_MS : midnight;
  const target = new Date(anchor).toISOString().split("T")[0];
  let before = anchor - DAY_MS;
  let first = anchor + DAY_MS;
  while (first - before > 1) {
    const middle = Math.floor((before + first) / 2);
    if (civilDate.format(middle) < target) before = middle;
    else first = middle;
  }
  return new Date(edge === "end" ? first - 1 : first).toISOString();
}
