import { deriveCompetencia } from "../../config/business-time.js";
import { classifyNfseLine, type NfseLineInput } from "./nfse-situation.js";

export type NfseKpiLine = NfseLineInput & {
  readonly confirmedAt: Date | null;
};

export type NfseKpiProcess = {
  readonly processId: string;
  readonly yardId: string | null;
  readonly lines: readonly NfseKpiLine[];
};

export type NfseKpiYard = {
  readonly yardId: string;
  readonly yardName: string;
};

function noteCounter() {
  return { processIds: new Set<string>(), notes: 0 };
}

function totals(counter: ReturnType<typeof noteCounter>) {
  return { processes: counter.processIds.size, notes: counter.notes };
}

/** Projeta os indicadores a partir dos processos liberados, das linhas e dos pátios já recortados pelo chamador. */
export function buildNfseReadKpis(
  now: Date,
  yards: readonly NfseKpiYard[],
  processes: readonly NfseKpiProcess[],
  isInMonth = (instant: Date) => deriveCompetencia(instant) === deriveCompetencia(now),
) {
  const counters = {
    to_issue: noteCounter(),
    processing: noteCounter(),
    stuck: noteCounter(),
    rejected: noteCounter(),
    unknown: noteCounter(),
    confirmed: noteCounter(),
  };
  const stuckNotesByYard = new Map<string, number>();
  let confirmedCents = 0n;

  for (const { processId, yardId, lines } of processes) {
    for (const line of lines) {
      const { situation } = classifyNfseLine(line, now);
      if (situation === "none" || situation === "cancelled") continue;

      if (situation === "confirmed") {
        if (line.confirmedAt === null || !isInMonth(line.confirmedAt)) continue;
        confirmedCents += line.amountCents;
      }

      const counter = counters[situation];
      counter.processIds.add(processId);
      counter.notes += 1;

      if (situation === "stuck" && yardId !== null) {
        stuckNotesByYard.set(yardId, (stuckNotesByYard.get(yardId) ?? 0) + 1);
      }
    }
  }

  return {
    toIssue: totals(counters.to_issue),
    processing: totals(counters.processing),
    stuck: totals(counters.stuck),
    rejected: totals(counters.rejected),
    unknown: totals(counters.unknown),
    confirmedThisMonth: {
      ...totals(counters.confirmed),
      amount: `${confirmedCents / 100n}.${(confirmedCents % 100n).toString().padStart(2, "0")}`,
    },
    stuckByYard: yards.map(({ yardId, yardName }) => ({
      yardId,
      yardName,
      notes: stuckNotesByYard.get(yardId) ?? 0,
    })),
  };
}
