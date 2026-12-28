import { buildNfseReadTotals } from "./nfse-read.service.js";
import { classifyNfseLine, NFSE_WORST_ORDER, type NfseLineInput } from "./nfse-situation.js";

export function projectNfseListRow(lines: readonly NfseLineInput[], now: Date) {
  const { counts, withNoteTotal } = buildNfseReadTotals(null, now, lines);
  const worst = NFSE_WORST_ORDER.find((situation) => counts[situation] > 0) ?? null;
  let stuckDays: number | null = null;

  if (counts.stuck > 0) {
    for (const line of lines) {
      if (line.document?.status !== "PROCESSING" || classifyNfseLine(line, now).situation !== "stuck") continue;
      if (!line.document.issuedAt) continue; // sem data de envio não há idade a contar
      const days = Math.floor((now.getTime() - line.document.issuedAt.getTime()) / 86_400_000);
      stuckDays = Math.max(stuckDays ?? 0, days);
    }
  }

  const noNoteReason = worst ? null : lines.some((line) => line.settled)
    ? "no_eligible_charges" : "no_settled_charges";

  return {
    worst,
    withNote: lines.length - counts.none,
    confirmed: counts.confirmed,
    withNoteAmount: withNoteTotal,
    stuckDays,
    noNoteReason,
  } as const;
}
