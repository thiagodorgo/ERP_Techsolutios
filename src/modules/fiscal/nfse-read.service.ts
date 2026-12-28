import { parseCanonicalAmountCents } from "./fiscal-document.repository.js";
import { currentNfseDocuments, toNfseLineInput, type NfseReadDocument, type resolveNfseReadContext } from "./nfse-read.repository.js";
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

export { buildNfseHistory } from "./nfse-read-history.js";
