import { randomUUID } from "node:crypto";
import { deriveBusinessDate, endOfBusinessDay } from "../../../config/business-time.js";
import type { PartyRoleSnapshot } from "../process-party.types.js";
import type { ExternalLookupCallItem, ExternalLookupCallPage, ExternalLookupContext, ExternalLookupOutcome, ExternalLookupOwnerSuggestion, ExternalLookupPage, ExternalLookupReservation, ExternalLookupRepository, ExternalOwner, RecordLookupInput } from "./external-lookup.types.js";
import { ExternalLookupError, ExternalLookupReservationSettledError, publicFailureReason } from "./external-lookup.types.js";
import { buildOwnerSuggestion, compareOwnerIdentity } from "./external-lookup.identity.js";
import { buildOwnerSnapshot } from "./external-lookup.normalize.js";

type MemoryParty = { id: string; tenantId: string; displayName: string; documentType?: "CPF" | "CNPJ" | "FOREIGN" | "NONE"; documentKey?: string; documentCountry?: string; contacts: Array<Record<string, unknown>> };
type MemoryProcess = Omit<ExternalLookupContext, "yardId" | "authorityId"> & { tenantId: string; yardId?: string | null; authorityId?: string | null; ownerPartyId?: string };
type MemoryReservation = { id: string; tenantId: string; userId: string; processId: string; usageDate: string; status: "RESERVED" | "CONSUMED" | "RELEASED" };
/** Espelho em memória de uma linha de `external_lookup_calls` (para L2 e para a conferência A13′). */
export type MemoryCall = ExternalLookupOutcome & { tenantId: string; userId: string; processId: string; reservationId: string; failureReason: string | null; resultOpaque?: Readonly<Record<string, unknown>> };

export class InMemoryExternalLookupRepository implements ExternalLookupRepository {
  readonly outcomes: ExternalLookupOutcome[] = [];
  readonly privateResults: Readonly<Record<string, unknown>>[] = [];
  readonly parties = new Map<string, MemoryParty>();
  readonly reservations = new Map<string, MemoryReservation>();
  readonly calls: MemoryCall[] = [];
  /** Retrato gravado no papel OWNER (mesma forma do repositório Prisma; N-1). */
  readonly ownerSnapshots = new Map<string, PartyRoleSnapshot>();
  private readonly processes = new Map<string, MemoryProcess>();
  private readonly limits = new Map<string, number>();
  private readonly usage = new Map<string, number>();
  private readonly users = new Map<string, string>();

  seedProcess(input: MemoryProcess): void { this.processes.set(input.processId, input); }
  seedParty(input: MemoryParty): void { this.parties.set(input.id, input); }
  seedUser(tenantId: string, userId: string, name: string): void { this.users.set(`${tenantId}:${userId}`, name); }

  async getContext(tenantId: string, processId: string) {
    const process = this.processes.get(processId);
    return process?.tenantId === tenantId ? { processId: process.processId, plate: process.plate, yardId: process.yardId ?? null, authorityId: process.authorityId ?? null } : undefined;
  }

  async setDailyLimit(tenantId: string, userId: string, dailyLimit: number | null, _actorId: string) {
    const key = `${tenantId}:${userId}`;
    if (dailyLimit === null) this.limits.delete(key); else this.limits.set(key, dailyLimit);
  }

  async reserve(tenantId: string, userId: string, now: Date, processId: string) {
    const limit = this.limits.get(`${tenantId}:${userId}`);
    if (limit === undefined) throw new ExternalLookupError(403, "EXTERNAL_LOOKUP_DISABLED", "daily_limit_not_configured", "External lookup is not enabled for this user.");
    // t1-08 (E-M08-10-achados-do-designer): o dia da cota é o dia de NEGÓCIO (America/Sao_Paulo), nunca UTC.
    const usageDate = deriveBusinessDate(now);
    const key = `${tenantId}:${userId}:${usageDate}`;
    const used = this.usage.get(key) ?? 0;
    if (used >= limit) throw new ExternalLookupError(429, "EXTERNAL_LOOKUP_DAILY_LIMIT", "daily_limit_reached", "The daily external lookup limit was reached.");
    this.usage.set(key, used + 1);
    const reservation: MemoryReservation = { id: randomUUID(), tenantId, userId, processId, usageDate, status: "RESERVED" };
    this.reservations.set(reservation.id, reservation);
    return { id: reservation.id, remaining: limit - used - 1, usageDate };
  }

  async getQuotaState(tenantId: string, userId: string, now: Date) {
    const businessDate = deriveBusinessDate(now);
    const reservations = [...this.reservations.values()].filter((r) => r.tenantId === tenantId && r.userId === userId && r.usageDate === businessDate && r.status === "RESERVED").length;
    const dailyLimit = this.limits.get(`${tenantId}:${userId}`) ?? null;
    const usedToday = this.usageCount(tenantId, userId, businessDate);
    const remainingToday = dailyLimit === null ? 0 : Math.max(0, dailyLimit - usedToday);
    return { dailyLimit, usedToday, unsettledToday: reservations, remainingToday, businessDate, resetsAt: new Date(endOfBusinessDay(now).getTime() + 1) };
  }

  async listLimits(tenantId: string, now: Date, page: { limit: number; cursor?: string }) {
    const rows = [...this.limits.entries()].filter(([key]) => key.startsWith(`${tenantId}:`)).map(([key, dailyLimit]) => ({ userId: key.slice(tenantId.length + 1), dailyLimit }));
    rows.sort((a, b) => (this.users.get(`${tenantId}:${a.userId}`) ?? a.userId).localeCompare(this.users.get(`${tenantId}:${b.userId}`) ?? b.userId) || a.userId.localeCompare(b.userId));
    const offset = page.cursor ? Number(Buffer.from(page.cursor, "base64url").toString("utf8")) : 0;
    const stateRows = await Promise.all(rows.slice(offset, offset + page.limit).map(async (row) => ({ userId: row.userId, name: this.users.get(`${tenantId}:${row.userId}`) ?? row.userId, updatedAt: now, ...await this.getQuotaState(tenantId, row.userId, now) })));
    return { businessDate: deriveBusinessDate(now), resetsAt: new Date(endOfBusinessDay(now).getTime() + 1), items: stateRows, nextCursor: offset + page.limit < rows.length ? Buffer.from(String(offset + page.limit)).toString("base64url") : null };
  }

  async listCallsByProcess(tenantId: string, processId: string, page: ExternalLookupPage): Promise<ExternalLookupCallPage> {
    const ordered = this.calls
      .filter((call) => call.tenantId === tenantId && call.processId === processId)
      .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
    let start = 0;
    if (page.cursor) {
      const [time, id] = Buffer.from(page.cursor, "base64url").toString("utf8").split("|");
      const at = Number(time);
      if (!id || !Number.isSafeInteger(at)) throw new ExternalLookupError(422, "VALIDATION_ERROR", "invalid_cursor", "cursor is invalid.");
      start = ordered.findIndex((call) => call.occurredAt.getTime() < at || (call.occurredAt.getTime() === at && call.id < id));
      if (start < 0) start = ordered.length;
    }
    const slice = ordered.slice(start, start + page.limit);
    const last = slice.at(-1);
    const items: ExternalLookupCallItem[] = slice.map((call) => ({
      id: call.id, occurredAt: call.occurredAt, status: call.status, source: call.source,
      failureReason: call.status === "FAILED" ? publicFailureReason(call.failureReason ?? "") : null,
      application: call.application, contactsAdded: call.contactsAdded, partyId: call.partyId ?? null,
      performedBy: { userId: call.userId, name: this.users.get(`${call.tenantId}:${call.userId}`) ?? "" },
    }));
    return { items, nextCursor: start + page.limit < ordered.length && last ? Buffer.from(`${last.occurredAt.getTime()}|${last.id}`).toString("base64url") : null };
  }

  usageCount(tenantId: string, userId: string, usageDate: string): number {
    return this.usage.get(`${tenantId}:${userId}:${usageDate}`) ?? 0;
  }

  /** t1-10: compensação idempotente identificada pela reserva — só RESERVED transiciona; repetição não devolve outra cota. */
  private transitionReservation(reservation: ExternalLookupReservation, status: "CONSUMED" | "RELEASED"): boolean {
    const current = this.reservations.get(reservation.id);
    if (!current || current.status !== "RESERVED") return false;
    current.status = status;
    return true;
  }

  async recordResult(input: RecordLookupInput) {
    // Emenda 1 §E1.1.2 — transição única: quem perde não grava nada.
    const process = this.processes.get(input.processId);
    if (!process || process.tenantId !== input.tenantId) throw new ExternalLookupError(404, "IMPOUND_PROCESS_NOT_FOUND", "not_found", "Process was not found.");
    if (!this.transitionReservation(input.reservation, "CONSUMED")) throw this.settled(input.reservation);
    let partyCreated = false;
    let contactsAdded = 0;
    let partyId = process.ownerPartyId;
    let ownerSuggestion: ExternalLookupOwnerSuggestion | undefined;
    let application = null as ExternalLookupOutcome["application"];
    if (input.result.status === "FOUND") {
      const owner = input.result.owner;
      const linkedParty = partyId ? this.parties.get(partyId) : undefined;
      if (partyId && linkedParty) {
        // t1-14: com proprietário já vinculado, o contato externo só entra se o documento CONFIRMA
        // a mesma pessoa; senão, nada é gravado e o operador recebe uma sugestão mascarada.
        const comparison = compareOwnerIdentity(linkedParty, owner);
        if (comparison === "MATCH") {
          contactsAdded = mergeContacts(linkedParty, owner);
          application = "CONTACTS_MERGED";
        } else {
          ownerSuggestion = buildOwnerSuggestion(partyId, comparison, owner);
          application = comparison === "MISMATCH" ? "SUGGESTION_MISMATCH" : "SUGGESTION_UNCONFIRMED";
        }
      } else {
        if (owner.documentKey) {
          // N-2: a procura usa tipo + chave normalizada (o mesmo índice único do Prisma).
          const candidate = [...this.parties.values()].find((party) => party.tenantId === input.tenantId && party.documentType === owner.documentType && party.documentKey === owner.documentKey);
          if (candidate && compareOwnerIdentity(candidate, owner) === "MATCH") { partyId = candidate.id; application = "OWNER_LINKED"; }
        }
        if (!partyId) {
          partyId = randomUUID();
          this.parties.set(partyId, { id: partyId, tenantId: input.tenantId, displayName: owner.displayName, documentType: owner.documentType, documentKey: owner.documentKey, documentCountry: owner.documentCountry, contacts: [] });
          partyCreated = true;
          application = "OWNER_CREATED";
        }
        contactsAdded = mergeContacts(this.parties.get(partyId)!, owner);
        process.ownerPartyId = partyId;
        this.ownerSnapshots.set(input.processId, buildOwnerSnapshot(owner, new Date()));
      }
      this.privateResults.push(input.result.opaqueResult);
    }
    const found = input.result.status === "FOUND";
    const outcome: ExternalLookupOutcome = { id: randomUUID(), status: input.result.status, source: input.source, occurredAt: new Date(), partyId, partyCreated, contactsAdded: found ? contactsAdded : null, application, ...(ownerSuggestion ? { ownerSuggestion } : {}) };
    this.outcomes.push(outcome);
    this.calls.push({ ...outcome, tenantId: input.tenantId, userId: input.userId, processId: input.processId, reservationId: input.reservation.id, failureReason: null, resultOpaque: input.result.opaqueResult });
    return outcome;
  }

  async recordUnappliedResult(input: RecordLookupInput) {
    if (!this.transitionReservation(input.reservation, "CONSUMED")) throw this.settled(input.reservation);
    if (input.result.status === "FOUND") this.privateResults.push(input.result.opaqueResult);
    const outcome: ExternalLookupOutcome = { id: randomUUID(), status: input.result.status, source: input.source, occurredAt: new Date(), partyCreated: false, contactsAdded: null, application: input.result.status === "FOUND" ? "NOT_APPLIED" : null };
    this.outcomes.push(outcome);
    this.calls.push({ ...outcome, tenantId: input.tenantId, userId: input.userId, processId: input.processId, reservationId: input.reservation.id, failureReason: null, resultOpaque: input.result.opaqueResult });
    return outcome;
  }

  async recordFailure(input: Omit<RecordLookupInput, "result">, reason: string) {
    if (this.transitionReservation(input.reservation, "RELEASED")) {
      const key = `${input.tenantId}:${input.userId}:${input.reservation.usageDate}`;
      const used = this.usage.get(key) ?? 0;
      this.usage.set(key, Math.max(0, used - 1));
    }
    const outcome: ExternalLookupOutcome = { id: randomUUID(), status: "FAILED", source: input.source, occurredAt: new Date(), partyCreated: false, contactsAdded: null, application: null };
    this.outcomes.push(outcome);
    this.calls.push({ ...outcome, tenantId: input.tenantId, userId: input.userId, processId: input.processId, reservationId: input.reservation.id, failureReason: reason });
    return outcome;
  }

  private settled(reservation: ExternalLookupReservation): ExternalLookupReservationSettledError {
    return new ExternalLookupReservationSettledError(this.reservations.get(reservation.id)?.status === "RELEASED" ? "RELEASED" : "CONSUMED");
  }
}

function mergeContacts(party: MemoryParty, owner: ExternalOwner): number {
  const additions: Array<Record<string, unknown>> = [];
  if (owner.address) additions.push({ kind: "ADDRESS", source: "external_lookup", ...owner.address });
  if (owner.phone) additions.push({ kind: "PHONE", source: "external_lookup", phone: owner.phone });
  if (owner.email) additions.push({ kind: "EMAIL", source: "external_lookup", email: owner.email });
  let added = 0;
  for (const contact of additions) {
    if (!party.contacts.some((current) => JSON.stringify(current) === JSON.stringify(contact))) { party.contacts.push(contact); added += 1; }
  }
  return added;
}
