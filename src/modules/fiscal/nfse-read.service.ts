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

export { buildNfseHistory } from "./nfse-read-history.js";
