import { deriveBusinessDate, deriveCompetencia, parseBusinessDate } from "../../config/business-time.js";
import { parseCanonicalAmountCents } from "./fiscal-document.repository.js";
import { currentNfseDocuments, currentNfseProcessLines, toNfseLineInput, type NfseReadDocument, type NfseSummaryDocument, type NfseSummaryProcess, type NfseSummarySource, type resolveNfseReadContext } from "./nfse-read.repository.js";
import { buildNfseDaily } from "./nfse-read-daily.js";
import { buildNfseHistory } from "./nfse-read-history.js";
import { buildNfseReadKpis, type NfseKpiProcess } from "./nfse-read-kpis.js";
import { buildNfseMonthMetrics, nfsePercent, type NfseMonthDocument } from "./nfse-read-month.js";
import { classifyNfseLine, publicRejectionReason, redactPersonalData, type NfseLineInput, type NfseSituation } from "./nfse-situation.js";

export function formatNfseCents(cents: bigint): string {
  const sign = cents < 0n ? "-" : "";
  const magnitude = cents < 0n ? -cents : cents;
  return `${sign}${magnitude / 100n}.${(magnitude % 100n).toString().padStart(2, "0")}`;
}

/** Serviço COM nota: emitida ou a caminho da prefeitura. A emitir, rejeitada e cancelada são serviço sem nota. */
function hasNfseNote({ document }: NfseLineInput, situation: NfseSituation["situation"]): boolean {
  switch (situation) {
    case "processing":
    case "stuck":
    case "unknown":
    case "confirmed":
      return true;
    case "to_issue":
      return document?.status === "DRAFT"; // pedida e na fila de envio: o cartão da tela já mostra "Em andamento"
    default:
      return false;
  }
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
  let withNoteCount = 0;
  let withNoteCents = 0n;
  let withoutNoteCents = 0n;

  for (const line of lines) {
    const { situation } = classifyNfseLine(line, now);
    counts[situation] += 1;
    if (hasNfseNote(line, situation)) {
      withNoteCount += 1;
      withNoteCents += line.amountCents;
    } else if (!line.absorbed) {
      withoutNoteCents += line.amountCents;
    }
  }

  return {
    settledTotal: settledCents === null ? null : formatNfseCents(settledCents),
    withNoteCount,
    withNoteTotal: formatNfseCents(withNoteCents),
    withoutNoteTotal: formatNfseCents(withoutNoteCents),
    reconciled: settledCents !== null && withNoteCents + withoutNoteCents === settledCents,
    counts,
  };
}

export function buildNfseProcessRead(source: Awaited<ReturnType<typeof resolveNfseReadContext>>, now: Date) {
  const documents = currentNfseDocuments(source.documents);
  const inputs = source.charges.map((charge, index) =>
    toNfseLineInput(charge, source.classifications[index]!.isCte, documents.get(charge.id) ?? null),
  );
  return {
    emission: source.emission,
    ...buildNfseReadTotals(source.settledTotal, now, inputs),
    lines: source.charges.map((charge, index) => {
      const input = inputs[index]!;
      const document = documents.get(charge.id);
      const situation = classifyNfseLine(input, now);
      return {
        chargeId: charge.id,
        description: charge.description === null ? null : redactPersonalData(charge.description),
        amount: formatNfseCents(input.amountCents),
        ...situation,
        releasePending: !document && situation.situation === "to_issue" && source.pendingChargeIds.has(charge.id),
        fiscalServiceLabel: source.classifications[index]!.label,
        document: document ? toReadDocument(document, source.releasedAt, now) : null,
      };
    }),
    recipients: source.recipients,
    asOf: now.toISOString(),
  };
}

function toReadDocument(document: NfseReadDocument, releasedAt: Date | null, now: Date) {
  const sentAt = document.status === "UNKNOWN" ? document.unknownAt : document.issuedAt;
  const competence = typeof document.competence === "string" ? document.competence.match(/^(\d{4})-(\d{2})$/) : null;
  return {
    id: document.id,
    recipientRole: document.recipientRole,
    number: document.number ?? null,
    competence: competence ? `${competence[2]}/${competence[1]}` : null,
    readyAt: (document.createdAt ?? releasedAt)?.toISOString() ?? null,
    sentAt: sentAt?.toISOString() ?? null,
    confirmedAt: document.confirmedAt?.toISOString() ?? null,
    daysInProcessing: nfseDaysInProcessing(sentAt, document.confirmedAt ?? now),
    rejectionReason: publicRejectionReason(document.rejectionMessage ?? null),
    cancellationRequestedAt: document.cancelRequestedAt?.toISOString() ?? null,
  };
}

export function nfseDaysInProcessing(sentAt: Date | null | undefined, end: Date) {
  return sentAt ? Math.max(0, civilDay(end).ordinal - civilDay(sentAt).ordinal) : null;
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

function nfseCurrentMonth(now: Date) {
  const start = parseBusinessDate(`${deriveCompetencia(now)}-01`);
  return (at: Date) => at >= start && at <= now;
}

export const NFSE_LIST_FILTERS = ["to_issue", "processing", "stuck", "rejected", "unknown", "confirmed_this_month"] as const;
export type NfseListFilter = (typeof NFSE_LIST_FILTERS)[number];

export function filterNfseListProcesses(processes: readonly NfseSummaryProcess[], filter: NfseListFilter, now: Date) {
  const inMonth = nfseCurrentMonth(now);
  return processes.filter((process) => currentNfseProcessLines(process, now).some(({ input, document }) => {
    const line = classifyNfseLine(input, now);
    switch (filter) {
      case "stuck": return line.situation === "stuck";
      case "confirmed_this_month":
        return line.situation === "confirmed" && !!document?.confirmedAt && inMonth(document.confirmedAt);
      default: return line.situation === filter;
    }
  }));
}

export function buildNfseSummary(source: NfseSummarySource, now: Date) {
  const inMonth = nfseCurrentMonth(now);
  const today = deriveBusinessDate(now);
  const isToday = (at: Date) => at <= now && deriveBusinessDate(at) === today;
  const current: NfseKpiProcess[] = [];
  const history: Parameters<typeof buildNfseHistory>[1][number][] = [];
  const releases: { processId: string; releasedAt: Date }[] = [];
  const confirmations: { noteId: string; confirmedAt: Date }[] = [];
  const leadTimes: { releasedAt: Date; confirmedAt: Date }[] = [];
  const monthDocuments: NfseMonthDocument[] = [];
  const monthSituations = new Map<NfseSituation["situation"], number>();
  let processingToday = 0;
  let monthReleases = 0;
  let monthReleasesWithNote = 0;

  const pendingCharges = new Set(source.pending.map(({ processId, chargeId }) => `${processId}:${chargeId}`));
  for (const process of source.processes) {
    const { processId, yardId, releasedAt, documents } = process;
    const documentsByCharge = new Map<string, NfseSummaryDocument[]>();
    for (const document of documents) {
      const attempts = documentsByCharge.get(document.chargeId) ?? [];
      attempts.push(document);
      documentsByCharge.set(document.chargeId, attempts);
    }
    const currentLines: NfseKpiProcess["lines"][number][] = [];
    const historicalLines: (typeof history)[number]["lines"][number][] = [];
    for (const { charge, isCte, input, document: selected } of currentNfseProcessLines(process, now)) {
      if (!documentsByCharge.has(charge.id) && !pendingCharges.has(`${processId}:${charge.id}`)) continue;
      currentLines.push({ ...input, confirmedAt: selected?.confirmedAt ?? null });
      const attempts = documentsByCharge.get(charge.id) ?? [];
      historicalLines.push({
        ...input, settledAt: charge.settledAt,
        documents: attempts.map((document) => ({
          ...document, issuedAt: document.issuedAt ?? null, currentStatus: document.status,
        })),
      });
      for (const document of attempts) {
        if (document.createdAt > now) continue;
        const { situation } = classifyNfseLine(toNfseLineInput(charge, isCte, document), now);
        if (situation === "none") continue;
        monthDocuments.push({ createdAt: document.createdAt, confirmedAt: document.confirmedAt ?? null, situation });
        if (inMonth(document.createdAt)) monthSituations.set(situation, (monthSituations.get(situation) ?? 0) + 1);
        if (document.events?.some((event) => event.fromStatus !== "PROCESSING" && event.toStatus === "PROCESSING" && isToday(event.occurredAt))) {
          processingToday++;
        }
        if (document.confirmedAt && document.confirmedAt <= now) {
          confirmations.push({ noteId: document.id, confirmedAt: document.confirmedAt });
          if (releasedAt && releasedAt <= document.confirmedAt) leadTimes.push({ releasedAt, confirmedAt: document.confirmedAt });
        }
      }
    }

    current.push({ processId, yardId, lines: currentLines });
    history.push({ id: processId, releasedAt, lines: historicalLines });
    if (releasedAt) {
      releases.push({ processId, releasedAt });
      if (inMonth(releasedAt)) {
        monthReleases++;
        if (currentLines.some((line) => line.confirmedAt && line.confirmedAt <= now && classifyNfseLine(line, now).situation === "confirmed")) {
          monthReleasesWithNote++;
        }
      }
    }
  }

  const indicators = buildNfseReadKpis(now, source.yards, current, inMonth);
  const [lastWeek, ...points] = buildNfseHistory(now, history, 8);
  const { monthConfirmedPct, ...monthlyTrends } = buildNfseMonthMetrics(monthDocuments, now);
  return {
    kpis: { ...indicators, lockedYards: source.lockedYards },
    trends: {
      toIssueWeekDelta: lastWeek!.toIssue === null ? null : indicators.toIssue.processes - lastWeek!.toIssue,
      processingToday,
      ...monthlyTrends,
    },
    sparklines: {
      toIssue: points.map((point) => point.toIssue),
      processing: points.map((point) => point.processing),
      stuck: points.map((point) => point.stuck),
      rejected: points.map((point) => point.rejected),
      unknown: points.map((point) => point.unknown),
      confirmedThisMonth: points.map((point) => point.confirmedThisMonth),
    },
    daily: buildNfseDaily(now, releases, confirmations),
    monthSituation: [...monthSituations].sort(([left], [right]) => left.localeCompare(right))
      .map(([situation, notes]) => ({ situation, notes })),
    monthConfirmedPct,
    leadTime: buildNfseLeadTime(deriveCompetencia(now), leadTimes),
    releasesWithNoteSharePct: nfsePercent(monthReleasesWithNote, monthReleases),
  };
}

export { buildNfseHistory };
