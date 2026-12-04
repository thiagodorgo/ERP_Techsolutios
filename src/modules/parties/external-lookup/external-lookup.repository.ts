import { randomUUID } from "node:crypto";
import { deriveBusinessDate } from "../../../config/business-time.js";
import type { ExternalLookupContext, ExternalLookupOutcome, ExternalLookupOwnerSuggestion, ExternalLookupReservation, ExternalLookupRepository, ExternalOwner, RecordLookupInput } from "./external-lookup.types.js";
import { ExternalLookupError } from "./external-lookup.types.js";
import { buildOwnerSuggestion, compareOwnerIdentity } from "./external-lookup.identity.js";

type MemoryParty = { id: string; tenantId: string; displayName: string; documentType?: "CPF" | "CNPJ" | "FOREIGN" | "NONE"; documentKey?: string; documentCountry?: string; contacts: Array<Record<string, unknown>> };
type MemoryProcess = Omit<ExternalLookupContext, "yardId" | "authorityId"> & { tenantId: string; yardId?: string | null; authorityId?: string | null; ownerPartyId?: string };
type MemoryReservation = { id: string; tenantId: string; userId: string; usageDate: string; status: "RESERVED" | "CONSUMED" | "RELEASED" };

export class InMemoryExternalLookupRepository implements ExternalLookupRepository {
  readonly outcomes: ExternalLookupOutcome[] = [];
  readonly privateResults: Readonly<Record<string, unknown>>[] = [];
  readonly parties = new Map<string, MemoryParty>();
  readonly reservations = new Map<string, MemoryReservation>();
  private readonly processes = new Map<string, MemoryProcess>();
  private readonly limits = new Map<string, number>();
  private readonly usage = new Map<string, number>();

  seedProcess(input: MemoryProcess): void { this.processes.set(input.processId, input); }
  seedParty(input: MemoryParty): void { this.parties.set(input.id, input); }

  async getContext(tenantId: string, processId: string) {
    const process = this.processes.get(processId);
    return process?.tenantId === tenantId ? { processId: process.processId, plate: process.plate, yardId: process.yardId ?? null, authorityId: process.authorityId ?? null } : undefined;
  }

  async setDailyLimit(tenantId: string, userId: string, dailyLimit: number | null, _actorId: string) {
    const key = `${tenantId}:${userId}`;
    if (dailyLimit === null) this.limits.delete(key); else this.limits.set(key, dailyLimit);
  }

  async reserve(tenantId: string, userId: string, now: Date) {
    const limit = this.limits.get(`${tenantId}:${userId}`);
    if (limit === undefined) throw new ExternalLookupError(403, "EXTERNAL_LOOKUP_DISABLED", "daily_limit_not_configured", "External lookup is not enabled for this user.");
    // t1-08 (E-M08-10-achados-do-designer): o dia da cota é o dia de NEGÓCIO (America/Sao_Paulo), nunca UTC.
    const usageDate = deriveBusinessDate(now);
    const key = `${tenantId}:${userId}:${usageDate}`;
    const used = this.usage.get(key) ?? 0;
    if (used >= limit) throw new ExternalLookupError(429, "EXTERNAL_LOOKUP_DAILY_LIMIT", "daily_limit_reached", "The daily external lookup limit was reached.");
    this.usage.set(key, used + 1);
    const reservation: MemoryReservation = { id: randomUUID(), tenantId, userId, usageDate, status: "RESERVED" };
    this.reservations.set(reservation.id, reservation);
    return { id: reservation.id, remaining: limit - used - 1, usageDate };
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
    this.transitionReservation(input.reservation, "CONSUMED");
    const process = this.processes.get(input.processId);
    if (!process || process.tenantId !== input.tenantId) throw new ExternalLookupError(404, "IMPOUND_PROCESS_NOT_FOUND", "not_found", "Process was not found.");
    let partyCreated = false;
    let contactsAdded = 0;
    let partyId = process.ownerPartyId;
    let ownerSuggestion: ExternalLookupOwnerSuggestion | undefined;
    if (input.result.status === "FOUND") {
      const owner = input.result.owner;
      const linkedParty = partyId ? this.parties.get(partyId) : undefined;
      if (partyId && linkedParty) {
        // t1-14: com proprietário já vinculado, o contato externo só entra se o documento CONFIRMA
        // a mesma pessoa; senão, nada é gravado e o operador recebe uma sugestão mascarada.
        const comparison = compareOwnerIdentity(linkedParty, owner);
        if (comparison === "MATCH") {
          contactsAdded = mergeContacts(linkedParty, owner);
        } else {
          ownerSuggestion = buildOwnerSuggestion(partyId, comparison, owner);
        }
      } else {
        if (owner.documentKey) {
          const candidate = [...this.parties.values()].find((party) => party.tenantId === input.tenantId && party.documentKey === owner.documentKey);
          if (candidate && compareOwnerIdentity(candidate, owner) === "MATCH") partyId = candidate.id;
        }
        if (!partyId) {
          partyId = randomUUID();
          this.parties.set(partyId, { id: partyId, tenantId: input.tenantId, displayName: owner.displayName, documentType: owner.documentType, documentKey: owner.documentKey, documentCountry: owner.documentCountry, contacts: [] });
          partyCreated = true;
        }
        contactsAdded = mergeContacts(this.parties.get(partyId)!, owner);
        process.ownerPartyId = partyId;
      }
      this.privateResults.push(input.result.opaqueResult);
    }
    const outcome: ExternalLookupOutcome = { id: randomUUID(), status: input.result.status, source: input.source, occurredAt: new Date(), partyId, partyCreated, contactsAdded, ...(ownerSuggestion ? { ownerSuggestion } : {}) };
    this.outcomes.push(outcome);
    return outcome;
  }

  async recordFailure(input: Omit<RecordLookupInput, "result">, _reason: string) {
    if (this.transitionReservation(input.reservation, "RELEASED")) {
      const key = `${input.tenantId}:${input.userId}:${input.reservation.usageDate}`;
      const used = this.usage.get(key) ?? 0;
      this.usage.set(key, Math.max(0, used - 1));
    }
    const outcome: ExternalLookupOutcome = { id: randomUUID(), status: "FAILED", source: input.source, occurredAt: new Date(), partyCreated: false, contactsAdded: 0 };
    this.outcomes.push(outcome);
    return outcome;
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
