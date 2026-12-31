import { currentNfseProcessLines, type NfseSummaryProcess } from "./nfse-read.repository.js";
import { buildNfseReadTotals, formatNfseCents, nfseDaysInProcessing } from "./nfse-read.service.js";
import { classifyNfseLine, NFSE_WORST_ORDER, publicRejectionReason, redactPersonalData, type NfseLineInput } from "./nfse-situation.js";

export function projectNfseListRow(lines: readonly NfseLineInput[], now: Date) {
  const { counts, withNoteCount, withNoteTotal } = buildNfseReadTotals(null, now, lines);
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
    withNote: withNoteCount,
    confirmed: counts.confirmed,
    withNoteAmount: withNoteTotal,
    stuckDays,
    noNoteReason,
  } as const;
}

export function projectNfseListProcess(process: NfseSummaryProcess, now: Date) {
  const entries = currentNfseProcessLines(process, now).map((entry) => ({
    ...entry,
    situation: classifyNfseLine(entry.input, now).situation,
  }));
  const row = projectNfseListRow(entries.map(({ input }) => input), now);
  const rejection = entries.find(({ situation, document }) => situation === "rejected" && document?.rejectionMessage != null);
  const rejectionReason = publicRejectionReason(rejection?.document?.rejectionMessage ?? null);
  const lines = entries.map(({ charge, input, document, situation }) => ({
    chargeId: charge.id,
    description: charge.description == null ? null : redactPersonalData(charge.description),
    amount: formatNfseCents(input.amountCents),
    situation,
    number: situation === "none" ? null : document?.number ?? null,
    daysInProcessing: situation === "none" ? null : nfseDaysInProcessing(document?.issuedAt, document?.confirmedAt ?? now),
  }));
  return { ...row, rejectionReason, lines };
}
