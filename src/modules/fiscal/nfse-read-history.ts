import { classifyNfseLine, type NfseLineInput } from "./nfse-situation.js";
import type { FiscalDocumentStatus } from "./fiscal-document.types.js";

export type NfseHistoryEvent = { id: string; fromStatus: FiscalDocumentStatus; toStatus: FiscalDocumentStatus; occurredAt: Date; action: string };
type Document = { id: string; currentStatus: FiscalDocumentStatus; createdAt: Date; issuedAt: Date | null; events: readonly NfseHistoryEvent[] | null };
type Line = Omit<NfseLineInput, "document"> & { settledAt?: Date | null; documents: readonly Document[] };
type Process = { id: string; releasedAt: Date | null; lines: readonly Line[] };
type Situation = "to_issue" | "processing" | "stuck" | "rejected" | "unknown" | "confirmed" | "cancelled" | "none";

const localDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" });
const localParts = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
function dayAt(instant: Date): string {
  const p = Object.fromEntries(localDate.formatToParts(instant).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
function midnight(day: string): number {
  const target = Date.parse(`${day}T00:00:00Z`);
  let value = target;
  for (let i = 0; i < 4; i++) {
    const p = Object.fromEntries(localParts.formatToParts(new Date(value)).map(x => [x.type, x.value]));
    const represented = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
    value += target - represented;
  }
  return value;
}
function shiftDay(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
}
function atCut(line: Line, cut: Date): { situation: Situation; confirmedAt: Date | null } | null {
  if (line.settledAt && line.settledAt > cut) return { situation: "none", confirmedAt: null };
  const eligible = classifyNfseLine({ ...line, document: null }, cut);
  if (eligible.situation === "none") return { situation: "none", confirmedAt: null };
  const documents = line.documents.filter(d => d.createdAt <= cut).slice().sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
  const doc = documents[documents.length - 1];
  if (!doc) return { situation: "to_issue", confirmedAt: null };
  if (doc.events === null) return null;
  const events = doc.events.slice().sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime() || a.id.localeCompare(b.id));
  if (events.some((e, i) => e.occurredAt < doc.createdAt || (i > 0 && events[i - 1].toStatus !== e.fromStatus))) return null;
  if (events.length && events[events.length - 1].toStatus !== doc.currentStatus) return null;
  if (!events.length && doc.currentStatus !== "DRAFT") return null;
  const prior = events.filter(e => e.occurredAt <= cut);
  const status = prior.length ? prior[prior.length - 1].toStatus : (events[0]?.fromStatus ?? "DRAFT");
  // DRAFT's dispatch lease is not timestamped in the event trail.
  if (status === "DRAFT") return null;
  let document: NfseLineInput["document"];
  if (status === "PROCESSING") {
    if (!doc.issuedAt || doc.issuedAt > cut) return null;
    document = { status, issuedAt: doc.issuedAt };
  } else if (status === "REJECTED") {
    const archived = prior.some(e => e.action === "archive");
    document = { status, archivedAt: archived ? cut : null };
  } else {
    document = { status };
  }
  const situation = classifyNfseLine({ ...line, document }, cut).situation;
  const confirmedEvent = prior.slice().reverse().find(e => e.toStatus === "CONFIRMED" && e.fromStatus !== "CONFIRMED");
  if (situation === "confirmed" && !confirmedEvent) return null;
  return { situation, confirmedAt: confirmedEvent?.occurredAt ?? null };
}

/** Local end-of-day snapshots; null means a required historical fact is unavailable. */
export function buildNfseHistory(now: Date, processes: readonly Process[], days = 7) {
  const today = dayAt(now);
  return Array.from({ length: days }, (_, index) => {
    const date = shiftDay(today, index - days + 1);
    const cut = new Date(Math.min(now.getTime(), midnight(shiftDay(date, 1)) - 1));
    const counts = { toIssue: 0, processing: 0, stuck: 0, rejected: 0, unknown: 0, confirmedThisMonth: 0 };
    let unavailable = false;
    for (const process of processes) {
      if (!process.releasedAt) { unavailable = true; continue; }
      if (process.releasedAt > cut) continue;
      let issue = false;
      for (const line of process.lines) {
        const result = atCut(line, cut);
        if (!result) { unavailable = true; continue; }
        switch (result.situation) {
          case "to_issue": issue = true; break;
          case "processing": counts.processing++; break;
          case "stuck": counts.stuck++; break;
          case "rejected": counts.rejected++; break;
          case "unknown": counts.unknown++; break;
          case "confirmed": if (result.confirmedAt && dayAt(result.confirmedAt).slice(0, 7) === date.slice(0, 7)) counts.confirmedThisMonth++; break;
        }
      }
      if (issue) counts.toIssue++;
    }
    return unavailable ? { date, toIssue: null, processing: null, stuck: null, rejected: null, unknown: null, confirmedThisMonth: null } : { date, ...counts };
  });
}


/** Loads the trail only for documents already authorized by the caller. */
export async function loadNfseHistoryEvents(
  db: { fiscalDocumentEvent: { findMany(args: { where: { tenant_id: string; document_id: { in: string[] } }; orderBy: ({ occurred_at: "asc" } | { id: "asc" })[] }): PromiseLike<readonly { id: string; document_id: string; from_status: string; to_status: string; occurred_at: Date; action: string }[]> } },
  tenantId: string,
  authorizedDocumentIds: readonly string[],
): Promise<Map<string, NfseHistoryEvent[] | null>> {
  const result = new Map<string, NfseHistoryEvent[] | null>(authorizedDocumentIds.map(id => [id, []]));
  if (!authorizedDocumentIds.length) return result;
  const rows = await db.fiscalDocumentEvent.findMany({ where: { tenant_id: tenantId, document_id: { in: [...authorizedDocumentIds] } }, orderBy: [{ occurred_at: "asc" }, { id: "asc" }] });
  const statuses: readonly string[] = ["DRAFT", "PROCESSING", "UNKNOWN", "CONFIRMED", "CANCELLING", "REJECTED", "CANCELLED"];
  for (const row of rows) {
    if (!result.has(row.document_id)) throw new Error("Unexpected fiscal document event");
    if (!statuses.includes(row.from_status) || !statuses.includes(row.to_status)) { result.set(row.document_id, null); continue; }
    result.get(row.document_id)?.push({ id: row.id, fromStatus: row.from_status as FiscalDocumentStatus, toStatus: row.to_status as FiscalDocumentStatus, occurredAt: row.occurred_at, action: row.action });
  }
  return result;
}
