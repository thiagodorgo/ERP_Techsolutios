import { deriveBusinessDate, deriveCompetencia, parseBusinessDate } from "../../config/business-time.js";
import { parseCanonicalAmountCents } from "./fiscal-document.repository.js";
import { currentNfseDocuments, toNfseLineInput, type NfseReadDocument, type NfseSummaryDocument, type NfseSummarySource, type resolveNfseReadContext } from "./nfse-read.repository.js";
import { buildNfseDaily } from "./nfse-read-daily.js";
import { buildNfseHistory } from "./nfse-read-history.js";
import { buildNfseReadKpis, type NfseKpiProcess } from "./nfse-read-kpis.js";
import { buildNfseMonthMetrics, nfsePercent, type NfseMonthDocument } from "./nfse-read-month.js";
import { classifyNfseLine, publicRejectionReason, redactPersonalData, type NfseLineInput, type NfseSituation } from "./nfse-situation.js";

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
      return {
        chargeId: charge.id,
        description: charge.description === null ? null : redactPersonalData(charge.description),
        amount: formatCents(input.amountCents),
        ...classifyNfseLine(input, now),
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
  const end = document.confirmedAt ?? now;
  const competence = typeof document.competence === "string" ? document.competence.match(/^(\d{4})-(\d{2})$/) : null;
  return {
    id: document.id,
    recipientRole: document.recipientRole,
    number: document.number ?? null,
    competence: competence ? `${competence[2]}/${competence[1]}` : null,
    readyAt: (document.createdAt ?? releasedAt)?.toISOString() ?? null,
    sentAt: sentAt?.toISOString() ?? null,
    confirmedAt: document.confirmedAt?.toISOString() ?? null,
    daysInProcessing: sentAt ? Math.max(0, civilDay(end).ordinal - civilDay(sentAt).ordinal) : null,
    rejectionReason: publicRejectionReason(document.rejectionMessage ?? null),
    cancellationRequestedAt: document.cancelRequestedAt?.toISOString() ?? null,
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

function startOfMonthInZone(now: Date, zone: "America/Sao_Paulo" | "UTC"): Date {
  if (zone === "UTC") return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  return parseBusinessDate(`${deriveCompetencia(now)}-01`);
}

export function buildNfseSummary(source: NfseSummarySource, now: Date) {
  // Fila derivada "A emitir" (B-LEG-M07-02 02b): encargo SEM nenhum documento só entra na contagem
  // quando o ato de restituição comum foi comprovado pelo leitor canônico (nfse-release-pending).
  // Encargo com documento explícito segue o próprio estado fiscal (classifyNfseLine).
  const monthStart = startOfMonthInZone(now, "America/Sao_Paulo");
  const pendingCharges = new Set(source.pending.map(({ processId, chargeId }) => `${processId}:${chargeId}`));
  const inMonth = (at: Date) => at >= monthStart && at <= now;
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

  for (const { processId, yardId, releasedAt, charges, documents } of source.processes) {
    const currentByCharge = currentNfseDocuments(documents.filter((document) => document.createdAt <= now));
    const documentsByCharge = new Map<string, NfseSummaryDocument[]>();
    for (const document of documents) {
      const attempts = documentsByCharge.get(document.chargeId) ?? [];
      attempts.push(document);
      documentsByCharge.set(document.chargeId, attempts);
    }
    const currentLines: NfseKpiProcess["lines"][number][] = [];
    const historicalLines: (typeof history)[number]["lines"][number][] = [];
    for (const { charge, isCte } of charges) {
      const selected = currentByCharge.get(charge.id);
      // Sem documento e sem ato comprovado → fora da fila e das contagens (leitor canônico, 02b).
      if (!documentsByCharge.has(charge.id) && !pendingCharges.has(`${processId}:${charge.id}`)) continue;
      const input = toNfseLineInput(charge, isCte, selected ?? null);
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
