import { parseCanonicalAmountCents } from "./fiscal-document.repository.js";
import { classifyNfseLine, type NfseLineInput, type NfseSituation } from "./nfse-situation.js";

function formatCents(cents: bigint): string {
  const sign = cents < 0n ? "-" : "";
  const magnitude = cents < 0n ? -cents : cents;
  return `${sign}${magnitude / 100n}.${(magnitude % 100n).toString().padStart(2, "0")}`;
}

export function buildNfseReadTotals(
  settledTotal: string | null,
  now: Date,
  lines: readonly NfseLineInput[],
) {
  const settledCents = settledTotal === null ? null : parseCanonicalAmountCents(settledTotal);
  const counts = {
    none: 0,
    to_issue: 0,
    processing: 0,
    stuck: 0,
    unknown: 0,
    confirmed: 0,
    rejected: 0,
    cancelled: 0,
  } satisfies Record<NfseSituation["situation"], number>;
  let withNoteCents = 0n;
  let withoutNoteCents = 0n;

  for (const line of lines) {
    const { situation } = classifyNfseLine(line, now);
    counts[situation] += 1;
    if (situation === "none") {
      withoutNoteCents += line.amountCents;
    } else {
      withNoteCents += line.amountCents;
    }
  }

  return {
    settledTotal: settledCents === null ? null : formatCents(settledCents),
    withNoteTotal: formatCents(withNoteCents),
    withoutNoteTotal: formatCents(withoutNoteCents),
    reconciled: settledCents !== null && withNoteCents + withoutNoteCents === settledCents,
    counts,
  };
}

const saoPauloCivilDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Sao_Paulo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function civilDay(date: Date): { month: string; ordinal: number } {
  const parts = saoPauloCivilDate.formatToParts(date);
  const year = Number(parts.find((part) => part.type === "year")!.value);
  const month = Number(parts.find((part) => part.type === "month")!.value);
  const day = Number(parts.find((part) => part.type === "day")!.value);
  return {
    month: `${year}-${String(month).padStart(2, "0")}`,
    ordinal: Date.UTC(year, month - 1, day) / 86_400_000,
  };
}

export function buildNfseLeadTime(
  month: string,
  confirmations: readonly { releasedAt: Date; confirmedAt: Date }[],
) {
  const buckets: {
    bucket: "same_day" | "one_day" | "two_days" | "three_plus";
    count: number;
  }[] = [
    { bucket: "same_day", count: 0 },
    { bucket: "one_day", count: 0 },
    { bucket: "two_days", count: 0 },
    { bucket: "three_plus", count: 0 },
  ];

  for (const confirmation of confirmations) {
    const confirmed = civilDay(confirmation.confirmedAt);
    if (confirmed.month !== month) continue;
    const days = confirmed.ordinal - civilDay(confirmation.releasedAt).ordinal;
    if (days < 0) throw new RangeError("Confirmation precedes release");
    buckets[Math.min(days, 3)].count += 1;
  }
  return buckets;
}

export { buildNfseHistory } from "./nfse-read-history.js";
