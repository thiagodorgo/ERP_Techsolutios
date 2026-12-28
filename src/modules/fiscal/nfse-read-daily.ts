const saoPaulo = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Sao_Paulo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function civilDate(instant: Date): string {
  const parts = saoPaulo.formatToParts(instant);
  const part = (type: string) => parts.find((item) => item.type === type)!.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export function buildNfseDaily(
  asOf: Date,
  releases: readonly { processId: string; releasedAt: Date }[],
  confirmations: readonly { noteId: string; processId?: string; confirmedAt: Date }[],
): { date: string; releases: number; confirmed: number }[] {
  const today = civilDate(asOf);
  const midnight = Date.parse(`${today}T00:00:00Z`);
  const daily = Array.from({ length: 14 }, (_, index) => ({
    date: new Date(midnight - (13 - index) * 86_400_000).toISOString().slice(0, 10),
    releases: 0,
    confirmed: 0,
  }));
  const byDate = new Map(daily.map((day) => [day.date, day]));
  const count = (events: readonly { id: string; at: Date }[], field: "releases" | "confirmed") => {
    const seen = new Set<string>();
    for (const event of [...events].sort((a, b) => a.at.getTime() - b.at.getTime())) {
      if (event.at.getTime() > asOf.getTime() || seen.has(event.id)) continue;
      const day = byDate.get(civilDate(event.at));
      if (day) {
        seen.add(event.id);
        day[field]++;
      }
    }
  };
  count(releases.map((event) => ({ id: event.processId, at: event.releasedAt })), "releases");
  count(confirmations.map((event) => ({ id: event.noteId, at: event.confirmedAt })), "confirmed");
  return daily;
}
