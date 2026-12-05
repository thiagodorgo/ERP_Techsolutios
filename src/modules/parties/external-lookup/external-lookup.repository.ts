import { randomUUID } from "node:crypto";
import { deriveBusinessDate, endOfBusinessDay } from "../../../config/business-time.js";
import type { PartyRoleSnapshot } from "../process-party.types.js";
import type { ExternalLookupCallItem, ExternalLookupCallPage, ExternalLookupContext, ExternalLookupKind, ExternalLookupOutcome, ExternalLookupOwnerSuggestion, ExternalLookupPage, ExternalLookupReservation, ExternalLookupRepository, ExternalOwner, RecordLookupInput } from "./external-lookup.types.js";
import { ExternalLookupError, ExternalLookupReservationSettledError, publicFailureReason } from "./external-lookup.types.js";
import { buildOwnerSuggestion, compareOwnerIdentity } from "./external-lookup.identity.js";
import { buildOwnerSnapshot } from "./external-lookup.normalize.js";
import { buildVehicleResultJson, planVehicleFill } from "./external-vehicle-lookup.apply.js";
import type { ExternalVehicleLookupRepository, RecordVehicleLookupInput, VehicleFichaCurrent, VehicleLookupApplication, VehicleLookupCallItem, VehicleLookupCallPage, VehicleLookupContext, VehicleLookupOutcome, VehicleResultJson } from "./external-vehicle-lookup.types.js";

type MemoryParty = { id: string; tenantId: string; displayName: string; documentType?: "CPF" | "CNPJ" | "FOREIGN" | "NONE"; documentKey?: string; documentCountry?: string; contacts: Array<Record<string, unknown>> };
type MemoryProcess = Omit<ExternalLookupContext, "yardId" | "authorityId"> & {
  tenantId: string;
  yardId?: string | null;
  authorityId?: string | null;
  ownerPartyId?: string;
  /** B-LEG-M01-13a1 — a ficha que a consulta de veículo lê e preenche (§3.3); ausente = campo vazio. */
  status?: string;
  vehicleUnidentified?: boolean;
  vehicleChassis?: string | null;
  vehicleRenavam?: string | null;
  vehicleBrand?: string | null;
  vehicleModel?: string | null;
  vehicleColor?: string | null;
  vehicleYear?: number | null;
};
type MemoryReservation = { id: string; tenantId: string; userId: string; processId: string; usageDate: string; status: "RESERVED" | "CONSUMED" | "RELEASED" };
/** Espelho em memória de uma linha de `external_lookup_calls` (para L2 e para a conferência A13′). */
export type MemoryCall = ExternalLookupOutcome & {
  tenantId: string;
  userId: string;
  processId: string;
  reservationId: string;
  failureReason: string | null;
  resultOpaque?: Readonly<Record<string, unknown>>;
  /** B-LEG-M01-13a1 — tipo da chamada; ausente = OWNER. Os dois históricos são separados por ele (§3.6, A1.13). */
  lookupKind?: ExternalLookupKind;
  vehicleApplication?: VehicleLookupApplication | null;
  vehicleResult?: VehicleResultJson | null;
};

export class InMemoryExternalLookupRepository implements ExternalLookupRepository, ExternalVehicleLookupRepository {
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
  /** B-LEG-M01-13a1 §3.2 portão 7 — tentativas já reivindicadas por (organização, usuário, client_action_id). */
  private readonly claimedActions = new Set<string>();
  /** Espelho em memória do evento ADJUSTMENT que o preenchimento da ficha apensa (§3.3, A1.5). */
  readonly fichaEvents: Array<{ processId: string; fields: readonly string[]; reason: string; lookupCallId: string; actorId: string }> = [];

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

  async reserve(tenantId: string, userId: string, now: Date, processId: string, clientActionId?: string) {
    const limit = this.limits.get(`${tenantId}:${userId}`);
    if (limit === undefined) throw new ExternalLookupError(403, "EXTERNAL_LOOKUP_DISABLED", "daily_limit_not_configured", "External lookup is not enabled for this user.");
    // t1-08 (E-M08-10-achados-do-designer): o dia da cota é o dia de NEGÓCIO (America/Sao_Paulo), nunca UTC.
    const usageDate = deriveBusinessDate(now);
    const key = `${tenantId}:${userId}:${usageDate}`;
    const used = this.usage.get(key) ?? 0;
    if (used >= limit) throw new ExternalLookupError(429, "EXTERNAL_LOOKUP_DAILY_LIMIT", "daily_limit_reached", "The daily external lookup limit was reached.");
    // B-LEG-M01-13a1 §3.2 portão 7 — a idempotência da tentativa vive na RESERVA (não na chamada): a
    // segunda requisição com o mesmo client_action_id cai em 409 ANTES do provedor e NÃO incrementa o
    // uso do dia. Sem client_action_id (consulta de proprietário) a chave nunca é reivindicada.
    const actionKey = `${tenantId}:${userId}:${clientActionId ?? ""}`;
    if (this.claimedActions.has(actionKey)) {
      throw new ExternalLookupError(409, "EXTERNAL_LOOKUP_DUPLICATE_ACTION", "duplicate_client_action_id", "The client_action_id was already used for an external lookup reservation.");
    }
    this.usage.set(key, used + 1);
    if (clientActionId !== undefined) this.claimedActions.add(actionKey);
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
      // B-LEG-M01-13a1 §3.6 — o histórico de proprietário lista SÓ chamadas de proprietário (§0.2 N3).
      .filter((call) => call.tenantId === tenantId && call.processId === processId && (call.lookupKind ?? "OWNER") === "OWNER")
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
    this.calls.push({ ...outcome, tenantId: input.tenantId, userId: input.userId, processId: input.processId, reservationId: input.reservation.id, failureReason: reason, lookupKind: input.lookupKind ?? "OWNER" });
    return outcome;
  }

  // ---------------------------------------------------------------------------------------------
  // B-LEG-M01-13a1 §3.1 — consulta de VEÍCULO: a MESMA classe implementa a interface nova, com a mesma
  // cota, as mesmas reservas e a mesma tabela de chamadas (uma integração, uma credencial). A identidade
  // agregadora não é lida nem escrita aqui (§3.3, A1.6, [S11]).
  // ---------------------------------------------------------------------------------------------

  async getVehicleContext(tenantId: string, processId: string): Promise<VehicleLookupContext | undefined> {
    const process = this.processes.get(processId);
    if (process?.tenantId !== tenantId) return undefined;
    return {
      processId: process.processId,
      plate: normalizeMemoryPlate(process.plate),
      yardId: process.yardId ?? null,
      authorityId: process.authorityId ?? null,
      status: process.status ?? "ACTIVE_CUSTODY",
      ...memoryFicha(process),
    };
  }

  /** Retrato da ficha em memória — é por ele que o [S7] prova que NOT_FOUND não toca a ficha. */
  readVehicleFicha(processId: string): VehicleFichaCurrent | undefined {
    const process = this.processes.get(processId);
    return process ? memoryFicha(process) : undefined;
  }

  async recordVehicleResult(input: RecordVehicleLookupInput): Promise<VehicleLookupOutcome> {
    const process = this.processes.get(input.processId);
    if (!process || process.tenantId !== input.tenantId) {
      throw new ExternalLookupError(404, "IMPOUND_PROCESS_NOT_FOUND", "not_found", "Process was not found.");
    }
    if (!this.transitionReservation(input.reservation, "CONSUMED")) throw this.settled(input.reservation);
    // §3.4 — o id da chamada é gerado ANTES para o evento da cadeia poder citá-lo.
    const callId = randomUUID();
    let vehicleApplication: VehicleLookupApplication | null = null;
    let vehicleResult: VehicleResultJson | null = null;
    if (input.result.status === "FOUND") {
      const plan = planVehicleFill(memoryFicha(process), input.result.vehicle);
      vehicleResult = buildVehicleResultJson(input.result, plan.fields);
      vehicleApplication = plan.fields.length > 0 ? "FILLED" : "NO_EMPTY_FIELD";
      if (plan.fields.length > 0) {
        // §3.3 — só os campos vazios mudam; o evento leva NOMES de campo, nunca valores nem custo.
        Object.assign(process, plan.patch);
        this.fichaEvents.push({ processId: input.processId, fields: [...plan.fields], reason: "external_lookup_filled", lookupCallId: callId, actorId: input.userId });
      }
    }
    return this.pushVehicleCall(input, callId, vehicleApplication, vehicleResult);
  }

  async recordUnappliedVehicleResult(input: RecordVehicleLookupInput): Promise<VehicleLookupOutcome> {
    if (!this.transitionReservation(input.reservation, "CONSUMED")) throw this.settled(input.reservation);
    // §3.5 destino (ii): consome a reserva e grava o custo, SEM tocar ficha nem cadeia.
    const vehicleApplication: VehicleLookupApplication | null = input.result.status === "FOUND" ? "NOT_APPLIED" : null;
    const vehicleResult: VehicleResultJson | null = input.result.status === "FOUND" ? buildVehicleResultJson(input.result, []) : null;
    return this.pushVehicleCall(input, randomUUID(), vehicleApplication, vehicleResult);
  }

  async listVehicleCallsByProcess(tenantId: string, processId: string, page: ExternalLookupPage): Promise<VehicleLookupCallPage> {
    const ordered = this.calls
      .filter((call) => call.tenantId === tenantId && call.processId === processId && call.lookupKind === "VEHICLE")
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
    const items: VehicleLookupCallItem[] = slice.map((call) => ({
      id: call.id, occurredAt: call.occurredAt, status: call.status, source: call.source,
      failureReason: call.status === "FAILED" ? publicFailureReason(call.failureReason ?? "") : null,
      vehicleApplication: call.vehicleApplication ?? null,
      filledFields: call.vehicleResult?.filledFields ?? [],
      vehicle: call.vehicleResult?.vehicle ?? null,
      restrictions: call.vehicleResult?.restrictions ?? null,
      observedAt: call.vehicleResult?.observedAt ?? null,
      performedBy: { userId: call.userId, name: this.users.get(`${call.tenantId}:${call.userId}`) ?? "" },
    }));
    return { items, nextCursor: start + page.limit < ordered.length && last ? Buffer.from(`${last.occurredAt.getTime()}|${last.id}`).toString("base64url") : null };
  }

  /** §3.4 passo 4 — a linha de chamada por último, com os campos de proprietário nulos em linha de veículo. */
  private pushVehicleCall(input: RecordVehicleLookupInput, callId: string, vehicleApplication: VehicleLookupApplication | null, vehicleResult: VehicleResultJson | null): VehicleLookupOutcome {
    this.calls.push({
      id: callId, status: input.result.status, source: input.source, occurredAt: new Date(),
      partyCreated: false, contactsAdded: null, application: null,
      tenantId: input.tenantId, userId: input.userId, processId: input.processId,
      reservationId: input.reservation.id, failureReason: null,
      lookupKind: "VEHICLE", vehicleApplication, vehicleResult,
    });
    return {
      id: callId, status: input.result.status, source: input.source, occurredAt: this.calls.at(-1)!.occurredAt,
      vehicleApplication,
      filledFields: vehicleResult?.filledFields ?? [],
      vehicle: vehicleResult?.vehicle ?? null,
      restrictions: vehicleResult?.restrictions ?? null,
      observedAt: vehicleResult?.observedAt ?? null,
    };
  }

  private settled(reservation: ExternalLookupReservation): ExternalLookupReservationSettledError {
    return new ExternalLookupReservationSettledError(this.reservations.get(reservation.id)?.status === "RELEASED" ? "RELEASED" : "CONSUMED");
  }
}

/** Mesma regra de placa do repositório Prisma: sem placa válida não há consulta (§3.2 portão 5). */
function normalizeMemoryPlate(value: string | null | undefined): string | null {
  if (!value) return null;
  const plate = value.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return /^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/.test(plate) ? plate : null;
}

function memoryFicha(process: MemoryProcess): VehicleFichaCurrent {
  return {
    vehicleUnidentified: process.vehicleUnidentified ?? false,
    vehicleChassis: process.vehicleChassis ?? null,
    vehicleRenavam: process.vehicleRenavam ?? null,
    vehicleBrand: process.vehicleBrand ?? null,
    vehicleModel: process.vehicleModel ?? null,
    vehicleColor: process.vehicleColor ?? null,
    vehicleYear: process.vehicleYear ?? null,
  };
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
