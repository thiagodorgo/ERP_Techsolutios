import type { Prisma } from "@prisma/client";
import type { AuctionEligibilityCandidateData } from "./auction.service.js";
import { buildAccrualParams, computeDuePeriods, localDateStr, type AccrualSuspension } from "../charging/charge.accrual.js";
import { AUCTION_DAILY_REVERSAL_TEXT, dailyNetCents, type ChargeRepository } from "../charging/charge.repository.js";
import { computeReleaseChargeState, publicDueCents } from "../charging/charge.service.js";
import type { AccrueProcessResult, AccrualContext, ProcessCharge } from "../charging/charge.types.js";
import { centsToMoney } from "../charging/charge.validators.js";
import { assertMemoryFiscalRito } from "../fiscal/fiscal-reversal.guard.js";
import { assertSameRecordedAuctionDay, auctionDailyStop, requireAuctionOn, type AuctionSaleCalendar } from "./auction-daily-stop.js";
import { assertRecyclingTerm } from "./auction.recycling-term.js";
import { assertWinnerCorrectionReason, assertWinnerMatchesAuthorization, assertWinnerRecorderIsDifferent, type AuctionWinnerVersion, type RecordAuctionWinnerInput, type RecordAuctionWinnerResult } from "./auction-winner-version.js";
import { randomUUID } from "node:crypto";
import { canReadBranchResource, resolveReadableBranchResourceScope, type ReadableBranchResourceScope, type YardBranchReader } from "../core-saas/access-scope/branch-resource-scope.js";
import { canAccessRequiredYard, canAccessScopedResource, resolveActorAccessScope, resolveEffectiveActorAccessScope, type EffectiveUserAccessScope, type ScopedResource, type UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import { AUCTION_ELIGIBILITY_REASONS, auctionRestrictionReasons, hasRegisteredOwnerNotice } from "./auction.eligibility.js";
import { auctionDateReasons, refuseAuctionDate } from "./auction-date-eligibility.js";
import { MemoryAuctionWinnerRepository } from "./auction-winner.repository.js";
import { requireNewAuctionLotClassification } from "./auction-readiness-error.js";
import type { AuctionClassification, AuctionLotCreationFields, AuctionEventChangeRecord, AuctionEventFields, AuctionEventListQuery, AuctionEventRecord, AuctionEventSummary, AuctionLotListResult, AuctionLotProcessSnapshot, AuctionLotRecord, AuctionResultDifferenceDecision, AuctionResultDifferenceProposal, AuctionResultDifferenceRecord, AuctionResultDifferenceRepository, AuctionResultImportRecord, AuctionResultImportRowRecord } from "./auction.types.js";
import { AUCTION_CLASSIFICATIONS } from "./auction.types.js";

import type { EntryCorrectionScope } from "../impound/impound-entry-correction.js";
import { isActiveRenajud, physicalExitBlockedError } from "../impound/impound-renajud.js";
import { isIntakeComplete } from "../impound/impound.intake.js";
import type { LegacyInspectionRepository } from "../impound/impound.legacy-inspection.service.js";
import type { ImpoundRepository, InMemoryImpoundRepository, MemoryImpoundAuctionDep } from "../impound/impound.repository.js";
import { FEDERAL_DEFAULTS } from "../jurisdiction/jurisdiction.defaults.js";
import type { ImpoundProcess, ImpoundStatus } from "../impound/impound.types.js";
import {
  AuctionError,
  AuctionLotsNotEligibleError,
  type AuctionDebtsSettledPort,
  type AuctionAttempt,
  type AuctionEdict,
  type AuctionProfile,
  type AuctionStateSnapshot,
  type CloseAuctionInput,
  type DefaultAuctionInput,
  type DefaultAuctionResult,
  type DesertAfterLotInput,
  type LotAuctionInput,
  type MarkEligibleInput,
  type PrepareAuctionInput,
  type ReclaimAuctionInput,
  type RelotForResaleInput,
  type RecordAttemptInput,
  type RecordAttemptResult,
  type RecordSaleInput,
  type RecordSaleWinnerInput,
  type RecordSaleResult,
  type RegisterEdictInput,
  type RegisterEdictResult,
  type ReclassifyScrapInput,
  type ReclassifyUnrecoverableInput,
  type SetAppraisalInput,
  type WithdrawSettledInput,
  type WithdrawSettledSnapshot,
  AUCTION_PICKUP_TERM_TEMPLATE_VERSION,
  type AuctionPickupAuthorizationFields,
  type AuctionPickupAuthorizationRecord,
  type AuctionPickupRecord,
  type AuctionPickupRestrictionAlert,
  type AuctionPickupRevocationRecord,
  type AuctionPickupState,
  type AuthorizeAuctionPickupInput,
  type AuthorizeAuctionPickupResult,
  type PickupReplacementResult,
  type RecordAuctionPickupInput,
  type RecordAuctionPickupResult,
  type ReplacePickupAuthorizationInput,
} from "./auction.types.js";
import { resolveTransition } from "../impound/impound.transitions.js";
import { assertSameSale } from "./auction-result-compare.js";
import {
  isBelowInternalSaleMinimum,
  isBelowMinBid,
  isPositiveMoney,
  maskEdictReference,
  MINIMUM_AUCTION_SALE_AMOUNT,
} from "./auction.validators.js";
import { LEGAL_RESTRICTION_TYPE_LABELS } from "../impound/impound.dto.js";

// Piso do prazo do edital em dias úteis (Lei 14.133/2021) — fonte única FEDERAL_DEFAULTS. A SUCATA (mais destrutiva
// que a venda) exige o MESMO piso que a venda (sucata >= venda em rigor): um edital que embasa a sucata só é COMPLETO
// com referência + published_at + business_days >= este piso.
export const AUCTION_EDICT_MIN_BUSINESS_DAYS = FEDERAL_DEFAULTS.auctionEdictBusinessDays;

// Estados em que um edital pode ser REGISTRADO: AUCTION_ELIGIBLE (caminho de leilão/sucata por 2 strikes) e
// ACTIVE_CUSTODY (a classificação-via-edital do inservível §§16-18 é lida enquanto o processo está em custódia ativa).
// Fora disso ⇒ 409 auction_edict_wrong_state (não poluir a cadeia com AUCTION_LOTTED em RECEPTION/RELEASED/CLOSED/…).
export const EDICT_REGISTRABLE_STATES: readonly ImpoundStatus[] = ["ACTIVE_CUSTODY", "AUCTION_ELIGIBLE"];

// Ω5P PR-13b (MÉDIO-2) — a AVALIAÇÃO/min_bid (a RESERVA) só é editável ANTES do lote: a reserva CONGELA no lote.
// Tentar alterá-la em LOTTED+ ⇒ 409 appraisal_locked_after_lot (barra rebaixar a reserva pós-lote sem trilha).
export const APPRAISAL_EDITABLE_STATES: readonly ImpoundStatus[] = ["ACTIVE_CUSTODY", "AUCTION_ELIGIBLE", "AUCTION_PREP"];

// Ω5P PR-13b (MÉDIO-3) — a SOLD EFETIVA (base de I7 do PR-14): a linha SOLD cuja round_number NÃO é referenciada por
// nenhum NO_PAYMENT.defaultedSaleRound (i.e., não foi superada por inadimplência). Devolve a rodada da SOLD ativa (a
// mais recente não-superada) ou undefined. PURA — reusada por service/InMemory/Prisma (coerência).
export function findActiveSoldRound(attempts: readonly AuctionAttempt[]): number | undefined {
  const defaulted = new Set(
    attempts
      .filter((attempt) => attempt.outcome === "NO_PAYMENT" && attempt.defaultedSaleRound !== undefined)
      .map((attempt) => attempt.defaultedSaleRound),
  );
  const active = attempts
    .filter((attempt) => attempt.outcome === "SOLD" && !defaulted.has(attempt.roundNumber))
    .sort((left, right) => left.roundNumber - right.roundNumber);
  return active.length > 0 ? active[active.length - 1].roundNumber : undefined;
}

// B-GRV-LEILAO-SEGREGACAO — quem registrou o arremate vigente não confirma o pagamento dele. O autor vem do registro
// (recorded_by), nunca do pedido, e a rodada do pedido não escolhe com quem comparar. Sem autor, ou sem usuário no pedido,
// não há o que comparar: recusa. PURA — a mesma função no serviço, na memória e no Prisma (sob a trava do processo).
export function assertSecondPerson(
  attempts: readonly AuctionAttempt[],
  actorId: string | undefined,
  reason: "self_confirmation_forbidden" | "self_pickup_forbidden",
): void {
  if (!actorId) throw saleAuthorUnknownError();
  const sale = findActiveSale(attempts);
  if (!sale?.recordedBy) throw saleAuthorUnknownError();
  if (sale.recordedBy === actorId) throw samePersonError(reason);
}

export type SamePersonRequest = { readonly reason?: string };

// A exceção não concede acesso: só autor, sessão admitida e marca ativa chegam a precisar do motivo.
export async function resolveSecondPerson(
  attempts: readonly AuctionAttempt[],
  actorId: string | undefined,
  refusal: "self_confirmation_forbidden" | "self_pickup_forbidden",
  request: SamePersonRequest | undefined,
  isGroupManager: () => Promise<boolean>,
): Promise<string | null> {
  if (!request || !isSaleAuthor(attempts, actorId)) {
    assertSecondPerson(attempts, actorId, refusal);
    return null;
  }
  if (findActiveSale(attempts)?.origin === "LEGACY_IMPORT") throw samePersonError(refusal);
  if (!(await isGroupManager())) throw samePersonError(refusal);
  if (!request.reason) throw samePersonReasonRequiredError();
  return request.reason;
}

function samePersonReasonRequiredError(): AuctionError {
  return new AuctionError(422, "AUCTION_INVALID", "same_person_reason_required", "A valid reason is required for this exception.");
}

export function isSaleAuthor(attempts: readonly AuctionAttempt[], userId: string | undefined): boolean {
  return userId !== undefined && findActiveSale(attempts)?.recordedBy === userId;
}

export function findActiveSale(attempts: readonly AuctionAttempt[]): AuctionAttempt | undefined {
  const saleRound = findActiveSoldRound(attempts);
  return attempts.find((attempt) => attempt.outcome === "SOLD" && attempt.roundNumber === saleRound);
}

function saleAuthorUnknownError(): AuctionError {
  return new AuctionError(409, "AUCTION_CONFLICT", "sale_author_unknown", "The author of the recorded sale could not be verified.");
}

function samePersonError(reason: string): AuctionError {
  return new AuctionError(403, "AUCTION_PERMISSION_DENIED", reason, "Whoever recorded the sale cannot perform this act; another person must do it.");
}

// Resultado pelo evento só para processo em lote ativo DAQUELE evento. Uma resposta só para processo sem lote, de outra
// organização ou inexistente: a linha não revela que o processo existe.
export const LOT_NOT_IN_EVENT_MESSAGE =
  "Este veículo não está em um lote ativo deste leilão. Inclua o veículo no leilão ou registre o resultado pela tela do processo.";

export function lotNotInEventError(): AuctionError {
  return new AuctionError(409, "AUCTION_CONFLICT", "LOT_NOT_IN_EVENT", LOT_NOT_IN_EVENT_MESSAGE);
}

// Referência a um lote do evento: pelo lote, pelo processo ou pelos dois.
export type AuctionEventLotRef = { readonly lotId?: string; readonly processId?: string; readonly includeClosed?: boolean };

type AuctionLotProcessScope = Pick<ScopedResource, "yardId" | "authorityId">;

export type AuctionLotWriteScope = {
  readonly reader: UserAccessScopeReader;
  readonly yards?: YardBranchReader;
  readonly expectedYards: ReadonlyMap<string, string | null | undefined>;
  readonly eventBranch: string | null;
  readonly readiness?: {
    readonly candidates: ReadonlyMap<string, AuctionEligibilityCandidateData>;
  };
};

export type AuctionEventReadScope = {
  readonly events: ReadableBranchResourceScope;
  readonly processes: EffectiveUserAccessScope;
};

export function auctionEventNotFound(): AuctionError {
  return new AuctionError(404, "AUCTION_EVENT_NOT_FOUND", "event_not_found", "Auction event was not found.");
}


export function canAccessAuctionLotProcess(scope: EffectiveUserAccessScope, process: AuctionLotProcessScope): boolean {
  const { yardId, authorityId } = process;
  return scope.organizationWide || (Boolean(yardId) && canAccessScopedResource(scope, { yardId, authorityId }));
}

export async function assertLotEventReach(
  scope: EffectiveUserAccessScope, branchId: string | null, tenantId: string, yards: YardBranchReader,
): Promise<void> {
  const readable = await resolveReadableBranchResourceScope(scope, yards, tenantId);
  if (!canReadBranchResource(readable, branchId)) throw auctionEventNotFound();
}

export function auctionLotProcessNotFound(): AuctionError {
  return new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
}

export function formatAuctionLotNumber(number: bigint): string {
  return number.toString().padStart(3, "0");
}

export interface AuctionEventRepository {
  create(tenantId: string, actorId: string, actionId: string, fields: AuctionEventFields, checkBranchScope?: boolean): Promise<{ event: AuctionEventRecord; created: boolean }>;
  list(tenantId: string, query: AuctionEventListQuery, scope?: AuctionEventReadScope): Promise<{ items: Array<{ event: AuctionEventRecord; lotCount: number }>; total: number }>;
  get(tenantId: string, eventId: string): Promise<AuctionEventRecord | undefined>;
  changes(tenantId: string, eventId: string): Promise<AuctionEventChangeRecord[]>;
  update(tenantId: string, eventId: string, actorId: string, expectedVersion: number, fields: AuctionEventFields, reason: string | null, checkBranchScope?: boolean): Promise<AuctionEventRecord>;
  cancel(tenantId: string, eventId: string, actorId: string, expectedVersion: number, reason: string, checkBranchScope?: boolean): Promise<AuctionEventRecord>;
  addLot(tenantId: string, eventId: string, processId: string, actorId: string, classification: AuctionLotRecord["classification"], legacyLabel: string | null): Promise<{ lot: AuctionLotRecord; created: boolean }>;
  // B-LEG-M06-02: inclusão em massa com snapshot de saldo — transacional, idempotente, lock em ordem
  addLots(tenantId: string, eventId: string, processIds: string[], actorId: string,
    snapshots: Map<string, { balanceSnapshot: string; balanceAsOf: string; balanceAsOfSource: string }>,
    fields?: AuctionLotCreationFields,
    writeScope?: AuctionLotWriteScope): Promise<{ items: Array<{ lot: AuctionLotRecord; created: boolean }>; created_count: number; skipped_count: number }>;
  // B-LEG-M06-02: retorna evento + processos ACTIVE_CUSTODY para elegibilidade (leitura paginada, opcionalmente filtrada)
  getEventForEligible(tenantId: string, eventId: string): Promise<AuctionEventRecord | undefined>;
  listLots(tenantId: string, eventId: string, offset: number, limit: number, scope?: AuctionEventReadScope): Promise<AuctionLotListResult>;
  // B-LEG-M06-02: processos com lote PLANNED em qualquer evento (para check de already_lotted)
  hasActiveLot(tenantId: string, processId: string): Promise<boolean>;
  // P-ISOLAMENTO-LOTE: o processo pertence ao tenant do ator? (addLot avulso: cross-tenant responde 404, não 422)
  processExists(tenantId: string, processId: string): Promise<boolean>;
  findProcessScope(tenantId: string, processId: string): Promise<AuctionLotProcessScope | undefined>;
  // Veículo em remoção entre pátios: 409 yard_transfer_in_transit. A inclusão avulsa confere antes da elegibilidade.
  assertNoOpenYardTransfer(tenantId: string, processId: string): Promise<void>;
  summary(tenantId: string, query: { today: string; month: string }, scope: AuctionEventReadScope): Promise<AuctionEventSummary>;
  publishByEvent(tenantId: string, eventId: string, actorId: string, expectedVersion: number, edictOn: Date): Promise<AuctionEventRecord>;
  publish(tenantId: string, eventId: string, actorId: string, publishedAt: Date): Promise<void>;
  // B-LEG-M06-02: active lot count for a given process and event (for single-mode check)
  findActiveLotForProcess(tenantId: string, processId: string): Promise<{ eventId: string; lotId: string } | undefined>;
  hasWithdrawnLotInEvent?(tenantId: string, eventId: string, processId: string): Promise<boolean>;
  // B-LEI-RETIRADA-QUITADO — marca os lotes ativos do processo (memória; optional p/ compat retroativa).
  captureSettlementLots?(tenantId: string, processId: string): () => void;
  withdrawActiveLotsForProcess?(tenantId: string, processId: string, actorId: string | undefined, occurredAt: Date): string[];
}

// O repositório padrão de lotes usa o mesmo armazenamento de custódia do runtime de memória.
// O callback pode ser substituído por testes que constroem um armazenamento próprio.
async function assertMemoryTransferClear(tenantId: string, processId: string): Promise<void> {
  const { getMemoryImpoundRepositoryForTests } = await import("../impound/impound.service.js");
  getMemoryImpoundRepositoryForTests().assertNoOpenYardTransfer(tenantId, processId);
}

export function auctionLotDebtsSettledError(processId: string, single: boolean): AuctionError {
  if (single) {
    return new AuctionError(422, "AUCTION_INVALID", "process_not_eligible", `Process ${processId} debts are already settled.`);
  }
  return new AuctionLotsNotEligibleError([{ process_id: processId, reasons: [AUCTION_ELIGIBILITY_REASONS.debtsSettled] }]);
}

export class InMemoryAuctionEventRepository implements AuctionEventRepository {
  private readonly events: AuctionEventRecord[] = [];
  private readonly changesRows: AuctionEventChangeRecord[] = [];
  private readonly lots: AuctionLotRecord[] = [];
  constructor(private readonly processExistsFn: (tenantId: string, processId: string) => Promise<boolean>,
    private readonly hasSale: (tenantId: string, processId: string) => Promise<boolean>,
    private readonly branchExists: (tenantId: string, branchId: string) => Promise<boolean> = async () => false,
    private readonly processSnapshots?: (tenantId: string, processIds: readonly string[]) => Promise<Map<string, AuctionLotProcessSnapshot>>,
    private readonly branchNames?: (tenantId: string, branchIds: readonly string[]) => Promise<Map<string, string>>,
    private readonly assertTransferClear: (tenantId: string, processId: string) => Promise<void> = assertMemoryTransferClear,
    readonly findProcessScope: AuctionEventRepository["findProcessScope"] = async () => undefined,
    private readonly debtsSettled?: AuctionDebtsSettledPort) {}

  private async assertBranch(tenantId: string, branchId: string | null): Promise<void> {
    if (branchId && !await this.branchExists(tenantId, branchId))
      throw new AuctionError(404, "AUCTION_BRANCH_NOT_FOUND", "branch_not_found", "Branch was not found.");
  }

  async create(tenantId: string, actorId: string, actionId: string, fields: AuctionEventFields) {
    const existing = this.events.find((row) => row.tenantId === tenantId && row.createdBy === actorId && row.clientActionId === actionId);
    if (existing) return { event: existing, created: false };
    await this.assertBranch(tenantId, fields.branchId);
    const branchName = fields.branchId ? await this.branchNameFor(tenantId, fields.branchId) : null;
    const now = new Date();
    const event: AuctionEventRecord = { id: randomUUID(), tenantId, ...fields, branchName, status: "DRAFT", version: 1,
      publishedAt: null, cancelledAt: null, cancelledBy: null, cancelledReason: null,
      createdBy: actorId, updatedBy: actorId, clientActionId: actionId, createdAt: now, updatedAt: now };
    this.events.push(event);
    this.changesRows.push({ id: randomUUID(), tenantId, eventId: event.id, version: 1, actorId, reason: null,
      before: null, after: publicEventFields(event), createdAt: now });
    return { event, created: true };
  }

  async list(tenantId: string, query: AuctionEventListQuery, scope?: AuctionEventReadScope) {
    const rows = this.events.filter((row) => row.tenantId === tenantId && matchesAuctionEventFilter(row, query)
      && (!scope || canReadBranchResource(scope.events, row.branchId)));
    const direction = query.order === "asc" ? 1 : -1;
    rows.sort((a, b) => {
      if (query.sort === "id") return direction * compareText(a.id, b.id);
      const left = auctionEventSortValue(a, query.sort);
      const right = auctionEventSortValue(b, query.sort);
      if (left === null || right === null) return left === right ? compareText(a.id, b.id) : left === null ? 1 : -1;
      return direction * compareText(left, right) || compareText(a.id, b.id);
    });
    const items = await Promise.all(rows.slice(query.offset, query.offset + query.limit).map(async (event) => ({
      event,
      lotCount: (await this.visibleLots(tenantId, event.id, scope?.processes))
        .filter((lot) => (lot.status === "PLANNED" || lot.closeReason === "DESERTED") && !lot.withdrawnAt).length,
    })));
    return { items, total: rows.length };
  }

  async get(tenantId: string, eventId: string) { return this.events.find((row) => row.tenantId === tenantId && row.id === eventId); }
  async changes(tenantId: string, eventId: string) { return this.changesRows.filter((row) => row.tenantId === tenantId && row.eventId === eventId); }

  async update(tenantId: string, eventId: string, actorId: string, expectedVersion: number, fields: AuctionEventFields, reason: string | null) {
    const index = this.events.findIndex((row) => row.tenantId === tenantId && row.id === eventId);
    if (index < 0) throw new AuctionError(404, "AUCTION_EVENT_NOT_FOUND", "event_not_found", "Auction event was not found.");
    const before = this.events[index];
    if (before.version !== expectedVersion || before.status === "CANCELLED") throw new AuctionError(409, "AUCTION_CONFLICT", "version_conflict", "Auction event version changed.");
    if (before.status === "PUBLISHED" && !reason) throw new AuctionError(422, "AUCTION_INVALID", "reason_required", "A reason is required after publication.");
    if (fields.branchId !== before.branchId) await this.assertBranch(tenantId, fields.branchId);
    if (fields.auctionOn.getTime() !== before.auctionOn.getTime()) {
      const { getMemoryAuctionRepositoryForTests } = await import("./auction.service.js");
      const rejected = [];
      for (const lot of this.lots.filter((row) => row.tenantId === tenantId && row.eventId === eventId && row.status === "PLANNED" && !row.withdrawnAt && !row.closedAt)) {
        const checked = await getMemoryAuctionRepositoryForTests().checkAuctionDate(tenantId, lot.processId, fields.auctionOn.toISOString().slice(0, 10), false);
        if (checked.reasons.length) rejected.push(checked);
      }
      refuseAuctionDate(rejected);
    }
    const branchName = fields.branchId !== before.branchId ? await this.branchNameFor(tenantId, fields.branchId) : before.branchName ?? null;
    const event = { ...before, ...fields, branchName, version: before.version + 1, updatedBy: actorId, updatedAt: new Date() };
    this.events[index] = event;
    this.changesRows.push({ id: randomUUID(), tenantId, eventId, version: event.version, actorId, reason,
      before: publicEventFields(before), after: publicEventFields(event), createdAt: event.updatedAt });
    return event;
  }

  async cancel(tenantId: string, eventId: string, actorId: string, expectedVersion: number, reason: string) {
    const index = this.events.findIndex((row) => row.tenantId === tenantId && row.id === eventId);
    if (index < 0) throw new AuctionError(404, "AUCTION_EVENT_NOT_FOUND", "event_not_found", "Auction event was not found.");
    const before = this.events[index];
    if (before.version !== expectedVersion || before.status === "CANCELLED") throw new AuctionError(409, "AUCTION_CONFLICT", "version_conflict", "Auction event version changed.");
    for (const lot of this.lots.filter((row) => row.tenantId === tenantId && row.eventId === eventId && !row.withdrawnAt)) {
      if (await this.hasSale(tenantId, lot.processId)) throw new AuctionError(409, "AUCTION_CONFLICT", "effective_sale", "An effective sale prevents cancellation.");
    }
    const now = new Date();
    const event: AuctionEventRecord = { ...before, status: "CANCELLED", version: before.version + 1, cancelledAt: now,
      cancelledBy: actorId, cancelledReason: reason, updatedBy: actorId, updatedAt: now };
    this.events[index] = event;
    for (const lot of this.lots) if (lot.tenantId === tenantId && lot.eventId === eventId && lot.status === "PLANNED" && !lot.withdrawnAt) lot.status = "CANCELLED";
    this.changesRows.push({ id: randomUUID(), tenantId, eventId, version: event.version, actorId, reason,
      before: publicEventFields(before), after: publicEventFields(event), createdAt: now });
    return event;
  }

  async addLot(tenantId: string, eventId: string, processId: string, actorId: string, classification: AuctionLotRecord["classification"], legacyLabel: string | null) {
    const event = await this.get(tenantId, eventId);
    if (!event) throw new AuctionError(404, "AUCTION_EVENT_NOT_FOUND", "event_not_found", "Auction event was not found.");
    if (event.status === "CANCELLED") throw new AuctionError(409, "AUCTION_CONFLICT", "event_cancelled", "Cancelled event cannot receive lots.");
    if (!await this.processExistsFn(tenantId, processId)) throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    await this.assertTransferClear(tenantId, processId);
    const existing = this.lots.find((row) => row.tenantId === tenantId && row.eventId === eventId && row.processId === processId && row.status === "PLANNED" && !row.withdrawnAt);
    if (existing) return { lot: existing, created: false };
    if (this.lots.some((row) => row.tenantId === tenantId && row.eventId === eventId && row.processId === processId && row.closedAt)) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "lot_already_closed_in_event", "Process already has a closed lot in this event.");
    }
    if (this.lots.some((row) => row.tenantId === tenantId && row.processId === processId && row.status === "PLANNED" && !row.withdrawnAt)) throw new AuctionError(409, "AUCTION_CONFLICT", "process_already_lotted", "Process already has an active lot.");
    requireNewAuctionLotClassification([processId], { classification, legacyLabel });
    const now = new Date();
    const lotNumber = formatAuctionLotNumber(this.lastLotNumber(tenantId, eventId) + 1n);
    const lot: AuctionLotRecord = { id: randomUUID(), tenantId, eventId, processId, lotNumber, classification, legacyClassificationLabel: legacyLabel,
      status: "PLANNED", createdBy: actorId, updatedBy: actorId,
      balanceSnapshot: null, balanceAsOf: null, balanceAsOfSource: null,
      createdAt: now, updatedAt: now };
    this.lots.push(lot);
    return { lot, created: true };
  }

  async getEventForEligible(tenantId: string, eventId: string) { return this.get(tenantId, eventId); }

  async hasActiveLot(tenantId: string, processId: string): Promise<boolean> {
    return this.lots.some((row) => row.tenantId === tenantId && row.processId === processId && row.status === "PLANNED" && !row.withdrawnAt);
  }

  assertNoOpenYardTransfer(tenantId: string, processId: string): Promise<void> {
    return this.assertTransferClear(tenantId, processId);
  }

  async processExists(tenantId: string, processId: string): Promise<boolean> {
    return this.processExistsFn(tenantId, processId);
  }

  async hasWithdrawnLotInEvent(tenantId: string, eventId: string, processId: string): Promise<boolean> {
    return this.lots.some((lot) => lot.tenantId === tenantId && lot.eventId === eventId
      && lot.processId === processId && Boolean(lot.withdrawnAt || lot.closedAt));
  }

  async findActiveLotForProcess(tenantId: string, processId: string): Promise<{ eventId: string; lotId: string } | undefined> {
    const lot = this.lots.find((row) => row.tenantId === tenantId && row.processId === processId && row.status === "PLANNED" && !row.withdrawnAt);
    return lot ? { eventId: lot.eventId, lotId: lot.id } : undefined;
  }

  // B-LEI-RETIRADA-QUITADO — marca os lotes ativos do processo (PLANNED e não retirado) e devolve os ids.
  captureSettlementLots(tenantId: string, processId: string): () => void {
    const saved = new Map(this.lots.filter((lot) => lot.tenantId === tenantId && lot.processId === processId)
      .map((lot) => [lot.id, { ...lot }]));
    return () => {
      for (const [index, lot] of this.lots.entries()) {
        const previous = saved.get(lot.id);
        if (previous) this.lots[index] = previous;
      }
    };
  }

  withdrawActiveLotsForProcess(tenantId: string, processId: string, actorId: string | undefined, occurredAt: Date): string[] {
    const marked: string[] = [];
    for (const lot of this.lots) {
      if (lot.tenantId === tenantId && lot.processId === processId && lot.status === "PLANNED" && !lot.withdrawnAt) {
        lot.withdrawnAt = occurredAt;
        lot.withdrawReason = "owner_settled_before_auction";
        lot.withdrawnBy = actorId;
        lot.updatedAt = occurredAt;
        marked.push(lot.id);
      }
    }
    return marked;
  }

  closeDesertedLot(input: RecordAttemptInput | DesertAfterLotInput | DefaultAuctionInput, eventId: string | undefined, allEvents = false): void {
    for (const lot of this.lots) {
      if (lotMatchesDesertedResult(lot, input, eventId, allEvents)) markLotDeserted(lot, input);
    }
  }

  private lastLotNumber(tenantId: string, eventId: string): bigint {
    let last = 0n;
    for (const lot of this.lots) {
      if (lot.tenantId !== tenantId || lot.eventId !== eventId || !lot.lotNumber || !/^\d+$/.test(lot.lotNumber)) continue;
      const number = BigInt(lot.lotNumber);
      if (number > last) last = number;
    }
    return last;
  }

  // B-LEG-M06-02: inclusão em massa — tudo-ou-nada (transacional em memória: validação antes do insert)
  async addLots(tenantId: string, eventId: string, processIds: string[], actorId: string,
    snapshots: Map<string, { balanceSnapshot: string; balanceAsOf: string; balanceAsOfSource: string }>,
    fields?: AuctionLotCreationFields,
    writeScope?: AuctionLotWriteScope): Promise<{ items: Array<{ lot: AuctionLotRecord; created: boolean }>; created_count: number; skipped_count: number }> {
    const event = await this.get(tenantId, eventId);
    if (!event) throw new AuctionError(404, "AUCTION_EVENT_NOT_FOUND", "event_not_found", "Auction event was not found.");
    if (event.status === "CANCELLED") throw new AuctionError(409, "AUCTION_CONFLICT", "event_cancelled", "Cancelled event cannot receive lots.");
    for (const pid of processIds) {
      if (!await this.processExistsFn(tenantId, pid)) throw auctionLotProcessNotFound();
    }
    for (const pid of processIds) await this.assertTransferClear(tenantId, pid);
    if (writeScope) {
      const scope = await resolveEffectiveActorAccessScope(writeScope.reader, { tenantId, userId: actorId });
      if (!scope.organizationWide) {
        const processes = await Promise.all(processIds.map((pid) => this.findProcessScope(tenantId, pid)));
        if (processes.some((process, index) => !process || !canAccessRequiredYard(scope, process.yardId)
          || process.yardId !== writeScope.expectedYards.get(processIds[index]))) {
          throw auctionLotProcessNotFound();
        }
        const current = await this.get(tenantId, eventId);
        if (!current || current.branchId !== writeScope.eventBranch || !writeScope.yards) throw auctionEventNotFound();
        await assertLotEventReach(scope, current.branchId, tenantId, writeScope.yards);
      }
    }
    // Determine created vs skipped (all-or-nothing: reject if any has lot in another event)
    const debtsSettled = this.debtsSettled;
    const settlements = debtsSettled && await Promise.all(processIds.map((pid) => debtsSettled(tenantId, pid)));
    const items: Array<{ lot: AuctionLotRecord; created: boolean }> = [];
    const toCreate: string[] = [];
    for (const [index, pid] of processIds.entries()) {
      if (settlements?.[index]) throw auctionLotDebtsSettledError(pid, fields !== undefined && fields.mode !== "batch");
      const same = this.lots.find((r) => r.tenantId === tenantId && r.eventId === eventId && r.processId === pid && r.status === "PLANNED" && !r.withdrawnAt);
      if (same) { items.push({ lot: same, created: false }); continue; }
      const withdrawn = this.lots.some((r) => r.tenantId === tenantId && r.eventId === eventId
        && r.processId === pid && Boolean(r.withdrawnAt || r.closedAt));
      if (withdrawn) {
        throw new AuctionError(409, "AUCTION_CONFLICT", "lot_already_closed_in_event", `Process ${pid} has a closed lot in this event.`);
      }
      const other = this.lots.find((r) => r.tenantId === tenantId && r.processId === pid && r.status === "PLANNED" && !r.withdrawnAt);
      if (other) throw new AuctionError(409, "AUCTION_CONFLICT", "process_already_lotted", `Process ${pid} already has an active lot.`);
      toCreate.push(pid);
    }
    requireNewAuctionLotClassification(toCreate, fields);
    const now = new Date();
    let last = this.lastLotNumber(tenantId, eventId);
    for (const pid of toCreate) {
      const snap = snapshots.get(pid);
      const lot: AuctionLotRecord = {
        id: randomUUID(), tenantId, eventId, processId: pid, lotNumber: formatAuctionLotNumber(++last),
        classification: fields!.classification, legacyClassificationLabel: fields!.legacyLabel,
        status: "PLANNED", createdBy: actorId, updatedBy: actorId,
        balanceSnapshot: snap?.balanceSnapshot ?? null, balanceAsOf: snap?.balanceAsOf ?? null, balanceAsOfSource: snap?.balanceAsOfSource ?? null,
        createdAt: now, updatedAt: now };
      this.lots.push(lot);
      items.push({ lot, created: true });
    }
    return { items, created_count: toCreate.length, skipped_count: items.length - toCreate.length };
  }

  private async visibleLots(tenantId: string, eventId: string | undefined, scope?: EffectiveUserAccessScope) {
    const rows = this.lots.filter((row) => row.tenantId === tenantId && (eventId === undefined || row.eventId === eventId));
    if (!scope || scope.organizationWide) return rows;
    const visible = await Promise.all(rows.map(async (row) => {
      const process = await this.findProcessScope(tenantId, row.processId);
      return process !== undefined && canAccessAuctionLotProcess(scope, process);
    }));
    return rows.filter((_row, index) => visible[index]);
  }

  getLotById(tenantId: string, eventId: string, lotId: string): AuctionLotRecord | undefined {
    return this.lots.find((lot) => lot.tenantId === tenantId && lot.eventId === eventId && lot.id === lotId);
  }


  async listLots(tenantId: string, eventId: string, offset: number, limit: number, scope?: AuctionEventReadScope) {
    if (scope) {
      const event = await this.get(tenantId, eventId);
      if (!event || !canReadBranchResource(scope.events, event.branchId)) throw auctionEventNotFound();
    }
    const rows = await this.visibleLots(tenantId, eventId, scope?.processes);
    const page = rows.slice(offset, offset + limit);
    const snapshots = this.processSnapshots ? await this.processSnapshots(tenantId, page.map((lot) => lot.processId)) : undefined;
    const items = page.map((lot) => {
      const process = snapshots?.get(lot.processId) ?? null;
      return { lot, process, process_restricted: false };
    });
    return { items, total: rows.length };
  }

  async publish(tenantId: string, eventId: string, actorId: string, publishedAt: Date) {
    const event = await this.get(tenantId, eventId);
    if (!event) throw new AuctionError(404, "AUCTION_EVENT_NOT_FOUND", "event_not_found", "Auction event was not found.");
    if (event.status === "CANCELLED") throw new AuctionError(409, "AUCTION_CONFLICT", "event_cancelled", "Cancelled event cannot be published.");
    if (event.status === "PUBLISHED") return;
    const index = this.events.indexOf(event);
    const next: AuctionEventRecord = { ...event, status: "PUBLISHED", publishedAt, version: event.version + 1, updatedBy: actorId, updatedAt: new Date() };
    this.events[index] = next;
    this.changesRows.push({ id: randomUUID(), tenantId, eventId, version: next.version, actorId, reason: null,
      before: publicEventFields(event), after: publicEventFields(next), createdAt: next.updatedAt });
  }

  async publishByEvent(tenantId: string, eventId: string, actorId: string, expectedVersion: number, edictOn: Date): Promise<AuctionEventRecord> {
    const event = await this.get(tenantId, eventId);
    if (!event) throw new AuctionError(404, "AUCTION_EVENT_NOT_FOUND", "event_not_found", "Auction event was not found.");
    if (event.status === "CANCELLED") throw new AuctionError(409, "AUCTION_CONFLICT", "event_cancelled", "Cancelled event cannot be published.");
    if (event.status === "PUBLISHED") throw new AuctionError(409, "AUCTION_CONFLICT", "already_published", "Auction event is already published.");
    if (event.version !== expectedVersion) throw new AuctionError(409, "AUCTION_CONFLICT", "version_conflict", "Auction event version changed.");
    if (!event.classification) throw new AuctionError(422, "AUCTION_INVALID", "publish_requires_classification", "Classify the auction before publishing.");
    const plannedLots = this.plannedLotCount(tenantId, eventId);
    if (plannedLots === 0) throw new AuctionError(422, "AUCTION_INVALID", "publish_requires_lots", "Add vehicles before publishing.");
    const index = this.events.indexOf(event);
    const now = new Date();
    const next: AuctionEventRecord = { ...event, status: "PUBLISHED", edictOn, publishedAt: now, version: event.version + 1, updatedBy: actorId, updatedAt: now };
    this.events[index] = next;
    this.changesRows.push({ id: randomUUID(), tenantId, eventId, version: next.version, actorId, reason: null,
      before: publicEventFields(event), after: publicEventFields(next), createdAt: now });
    return next;
  }

  async summary(tenantId: string, query: { today: string; month: string }, scope: AuctionEventReadScope): Promise<AuctionEventSummary> {
    const base: AuctionEventListQuery = { search: "", sort: "auction_on", order: "asc", offset: 0, limit: Number.MAX_SAFE_INTEGER, includeCancelled: false, today: query.today };
    const eventIsVisible = (row: AuctionEventRecord) => canReadBranchResource(scope.events, row.branchId);
    const lotCounts = new Map<string, number>();
    for (const lot of await this.visibleLots(tenantId, undefined, scope.processes)) {
      if ((lot.status === "PLANNED" || lot.closeReason === "DESERTED") && !lot.withdrawnAt) {
        lotCounts.set(lot.eventId, (lotCounts.get(lot.eventId) ?? 0) + 1);
      }
    }
    const countLots = (id: string) => lotCounts.get(id) ?? 0;
    const countRows = (extra: Partial<AuctionEventListQuery>) =>
      this.events.filter((row) => row.tenantId === tenantId && eventIsVisible(row) && matchesAuctionEventFilter(row, { ...base, ...extra })).length;
    const filterRows = (extra: Partial<AuctionEventListQuery>) =>
      this.events.filter((row) => row.tenantId === tenantId && eventIsVisible(row) && matchesAuctionEventFilter(row, { ...base, ...extra }));
    const active = filterRows({});
    const upcoming = filterRows({ auctionOnFrom: query.today });
    const monthEnd = businessDateEndOfMonth(query.month);
    const monthlyUpcoming = upcoming.filter((row) => row.auctionOn.toISOString().slice(0, 10) <= monthEnd);
    const nextEvent = active
      .filter((row) => row.auctionOn.toISOString().slice(0, 10) >= query.today)
      .sort((left, right) => compareText(left.auctionOn.toISOString().slice(0, 10), right.auctionOn.toISOString().slice(0, 10)) || compareText(left.id, right.id))[0] ?? null;
    const todayMonth = query.today.slice(0, 7);
    const byMonth = Array.from({ length: 6 }, (_, index) => {
      const shifted = new Date(Date.UTC(Number(todayMonth.slice(0, 4)), Number(todayMonth.slice(5, 7)) - 1 + (index - 2), 1));
      const month = shifted.toISOString().slice(0, 7);
      const start = month + "-01";
      const end = businessDateEndOfMonth(month);
      const rows = active.filter((row) => {
        const day = row.auctionOn.toISOString().slice(0, 10);
        return day >= start && day <= end;
      });
      return { month, events: rows.length, lots: rows.reduce((sum, row) => sum + countLots(row.id), 0) };
    });
    const byClassification = [...AUCTION_CLASSIFICATIONS, null].map((classification) => ({
      classification: classification as AuctionClassification | null,
      events: active.filter((row) => row.classification === classification).length,
    }));
    const branchGroups = new Map<string | null, { name: string | null; events: number }>();
    for (const row of active) {
      const bucket = branchGroups.get(row.branchId) ?? { name: row.branchName ?? null, events: 0 };
      bucket.events += 1;
      branchGroups.set(row.branchId, bucket);
    }
    const branches = [...branchGroups.entries()].filter(([id]) => id !== null).map(([id, value]) => ({ id, name: value.name, events: value.events }));
    const days = this.calendarDays(active, query.month);
    const restrictionAlertCount = nextEvent ? await this.restrictionAlertCount(tenantId, nextEvent.id,
      (process) => canAccessAuctionLotProcess(scope.processes, { yardId: process.yardId, authorityId: process.profileId })) : 0;
    const createdLast30 = active.filter((row) => row.createdAt.getTime() >= new Date().getTime() - 30 * 24 * 60 * 60 * 1000).length;
    const publishedLast7 = active.filter((row) => row.status === "PUBLISHED" && row.publishedAt && row.publishedAt.getTime() >= new Date().getTime() - 7 * 24 * 60 * 60 * 1000).length;
    const upcomingCounts = {
        lotsUpcoming: upcoming.reduce((sum, row) => sum + countLots(row.id), 0),
    };
    return {
      today: query.today,
      active: countRows({}),
      cancelled: countRows({ situation: "cancelled" }),
      draft: countRows({ situation: "draft" }),
      published: countRows({ situation: "published" }),
      passed: countRows({ situation: "passed" }),
      next_30: countRows({ window: "next_30" }),
      next_7: countRows({ auctionOnFrom: query.today, auctionOnTo: businessDateAddDays(query.today, 7) }),
      no_classification: countRows({ classification: "none" }),
      lots_upcoming: upcomingCounts.lotsUpcoming,
      last_upcoming_month: monthlyUpcoming.reduce((sum, row) => sum + countLots(row.id), 0),
      created_last_30: createdLast30,
      published_last_7: publishedLast7,
      by_month: byMonth,
      by_classification: byClassification,
      branches,
      calendar: { month: query.month, days },
      next_event: nextEvent ? {
        id: nextEvent.id,
        name: nextEvent.name,
        auction_on: nextEvent.auctionOn.toISOString().slice(0, 10),
        edict_on: nextEvent.edictOn?.toISOString().slice(0, 10) ?? null,
        published_at: nextEvent.publishedAt?.toISOString() ?? null,
        status: nextEvent.status,
        classification: nextEvent.classification,
        lot_count: countLots(nextEvent.id),
        restriction_alert_count: restrictionAlertCount,
      } : null,
    };
  }

  reset(): void {
    this.events.length = 0;
    this.changesRows.length = 0;
    this.lots.length = 0;
  }

  activeAuctionEventFor(tenantId: string, processId: string): { id: string; name: string; lotId: string } | null {
    const lot = this.lots.find((row) => row.tenantId === tenantId && row.processId === processId && row.status === "PLANNED" && !row.withdrawnAt);
    if (!lot) return null;
    const event = this.events.find((row) => row.tenantId === tenantId && row.id === lot.eventId);
    return event && event.status !== "CANCELLED" ? { id: event.id, name: event.name, lotId: lot.id } : null;
  }

  private plannedLotCount(tenantId: string, eventId: string): number {
    return this.lots.filter((lot) => lot.tenantId === tenantId && lot.eventId === eventId && lot.status === "PLANNED" && !lot.withdrawnAt).length;
  }

  private plannedLotProcessIds(tenantId: string, eventId: string): readonly string[] {
    return this.lots.filter((lot) => lot.tenantId === tenantId && lot.eventId === eventId && lot.status === "PLANNED" && !lot.withdrawnAt).map((lot) => lot.processId);
  }

  private async branchNameFor(tenantId: string, branchId: string | null): Promise<string | null> {
    if (!branchId || !this.branchNames) return null;
    const names = await this.branchNames(tenantId, [branchId]);
    return names.get(branchId) ?? null;
  }

  private calendarDays(rows: readonly AuctionEventRecord[], month: string): { date: string; auctions: number; edicts: number }[] {
    const start = month + "-01";
    const end = businessDateEndOfMonth(month);
    const days: { date: string; auctions: number; edicts: number }[] = [];
    for (let cursor = start; cursor <= end; cursor = businessDateAddDays(cursor, 1)) {
      days.push({
        date: cursor,
        auctions: rows.filter((row) => row.auctionOn.toISOString().slice(0, 10) === cursor).length,
        edicts: rows.filter((row) => row.edictOn?.toISOString().slice(0, 10) === cursor).length,
      });
    }
    return days;
  }

  private async restrictionAlertCount(tenantId: string, eventId: string, isVisible: (process: { yardId?: string | null; profileId?: string }) => boolean): Promise<number> {
    const processIds = this.plannedLotProcessIds(tenantId, eventId);
    if (processIds.length === 0 || !this.processSnapshots) return 0;
    const snapshots = await this.processSnapshots(tenantId, processIds);
    let count = 0;
    for (const processId of processIds) {
      const snapshot = snapshots.get(processId);
      if (!snapshot || !isVisible({ yardId: snapshot.yardId, profileId: snapshot.profileId })) continue;
      if (snapshot.restrictionAlerts.length > 0) count += 1;
    }
    return count;
  }
}

// Busca da lista (A3), com a MESMA semântica no Prisma: id exato (UUID), data exata (AAAA-MM-DD) do leilão ou do edital,
// e trecho sem caixa de nome, status ou classe.
export const AUCTION_EVENT_SEARCH_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const AUCTION_EVENT_SEARCH_DATE = /^\d{4}-\d{2}-\d{2}$/;

function matchesAuctionEventSearch(row: AuctionEventRecord, search: string): boolean {
  if (!search) return true;
  const query = search.toLowerCase();
  if (AUCTION_EVENT_SEARCH_UUID.test(search) && row.id.toLowerCase() === query) return true;
  if (AUCTION_EVENT_SEARCH_DATE.test(search)
    && (row.auctionOn.toISOString().slice(0, 10) === search || row.edictOn?.toISOString().slice(0, 10) === search)) return true;
  return [row.name, row.status, row.classification].some((value) => value?.toLowerCase().includes(query));
}

function auctionEventSortValue(row: AuctionEventRecord, sort: Exclude<AuctionEventListQuery["sort"], "id">): string | null {
  if (sort === "auction_on") return row.auctionOn.toISOString().slice(0, 10);
  if (sort === "edict_on") return row.edictOn?.toISOString().slice(0, 10) ?? null;
  if (sort === "name") return row.name;
  if (sort === "classification") return row.classification;
  return row.status;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function publicEventFields(event: AuctionEventRecord): Record<string, unknown> {
  return { name: event.name, auctionOn: event.auctionOn.toISOString().slice(0, 10),
    edictOn: event.edictOn?.toISOString().slice(0, 10) ?? null, classification: event.classification,
    status: event.status };
}

export function businessDateAddDays(value: string, days: number): string {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

export function businessDateEndOfMonth(value: string): string {
  const [year, month] = value.split("-").map(Number);
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

export function auctionLotVehicleLabel(brand: string | undefined, model: string | undefined): string | null {
  const parts = [brand, model].map((value) => value?.trim()).filter((value): value is string => Boolean(value));
  return parts.length ? parts.join(" ") : null;
}

export function matchesAuctionEventFilter(row: AuctionEventRecord, query: AuctionEventListQuery): boolean {
  if (!matchesAuctionEventSearch(row, query.search)) return false;
  const auctionOn = row.auctionOn.toISOString().slice(0, 10);
  const edictOn = row.edictOn?.toISOString().slice(0, 10) ?? null;
  if (query.situation !== undefined) {
    switch (query.situation) {
      case "draft":
        if (row.status !== "DRAFT") return false;
        break;
      case "published":
        if (row.status !== "PUBLISHED" || auctionOn < query.today) return false;
        break;
      case "passed":
        if (row.status !== "PUBLISHED" || auctionOn >= query.today) return false;
        break;
      case "cancelled":
        if (row.status !== "CANCELLED") return false;
        break;
    }
  } else if (!query.includeCancelled && row.status === "CANCELLED") {
    return false;
  }
  if (query.window === "next_30") {
    if (!(auctionOn >= query.today && auctionOn <= businessDateAddDays(query.today, 30))) return false;
  }
  if (query.classification !== undefined) {
    if (query.classification === "none") return row.classification === null;
    if (row.classification !== query.classification) return false;
  }
  if (query.branchId !== undefined && row.branchId !== query.branchId) return false;
  if (query.auctionOnFrom !== undefined && auctionOn < query.auctionOnFrom) return false;
  if (query.auctionOnTo !== undefined && auctionOn > query.auctionOnTo) return false;
  if (query.onDate !== undefined && auctionOn !== query.onDate && edictOn !== query.onDate) return false;
  return true;
}


// B-LEILAO-REVENDA (E2.1.5): revenda pendente = processo em LOTTED, sem venda efetiva, e com uma venda na rodada do
// edital em lote (a venda que foi inadimplida). Depois do relote a rodada em lote é a nova, sem resultado, e a pendência acaba.
export function isResalePending(status: ImpoundStatus, attempts: readonly AuctionAttempt[], edicts: readonly AuctionEdict[]): boolean {
  const lottedRound = edicts.find((edict) => edict.status === "LOTTED")?.roundNumber;
  return status === "LOTTED" && findActiveSoldRound(attempts) === undefined && lottedRound !== undefined && attempts.some((attempt) => attempt.roundNumber === lottedRound && attempt.outcome === "SOLD");
}

// B-LEILAO-REVENDA (§3.3, E2.1.6 passo 5): a rodada da revenda tem de ser MAIOR que toda rodada com resultado.
export function isRoundNotNew(attempts: readonly AuctionAttempt[], roundNumber: number): boolean {
  return attempts.some((attempt) => attempt.roundNumber >= roundNumber);
}

// Um edital é COMPLETO (prova de um certame REAL) quando tem referência não-vazia + published_at + business_days >=
// piso (15 d.u.). Editais nus ({round_number}) ou incompletos NÃO embasam a SUCATA (I8, tolerância-zero).
export function isEdictComplete(edict: AuctionEdict): boolean {
  return (
    typeof edict.edictReference === "string" &&
    edict.edictReference.trim().length > 0 &&
    edict.publishedAt !== undefined &&
    typeof edict.businessDays === "number" &&
    edict.businessDays >= AUCTION_EDICT_MIN_BUSINESS_DAYS
  );
}

// Flags PURAS do gate de SUCATA por 2 strikes edict-backed (I8). As rodadas 1..maxAttempts (SEQUENCIAL a partir de 1)
// devem TODAS ter um strike DESERTED + um edital COMPLETO — não pares arbitrários (round 7/42) nem editais vazios.
// Ordem de precedência dos reasons: strikes → edital-ausente → edital-incompleto (a cadeia I2 é checada à parte).
export type ScrapEdictGateFlags = {
  readonly strikesInsufficient: boolean;
  readonly edictMissingForRound: boolean;
  readonly edictIncompleteForRound: boolean;
};

export function evaluateScrapEdictGate(
  desertedRounds: readonly number[],
  edicts: readonly AuctionEdict[],
  maxAttempts: number,
): ScrapEdictGateFlags {
  const desertedSet = new Set(desertedRounds);
  const edictByRound = new Map(edicts.map((edict) => [edict.roundNumber, edict] as const));
  const required = Array.from({ length: Math.max(maxAttempts, 0) }, (_, index) => index + 1); // 1..maxAttempts
  return {
    strikesInsufficient: required.some((round) => !desertedSet.has(round)),
    edictMissingForRound: required.some((round) => desertedSet.has(round) && !edictByRound.has(round)),
    edictIncompleteForRound: required.some((round) => {
      const edict = edictByRound.get(round);
      return desertedSet.has(round) && edict !== undefined && !isEdictComplete(edict);
    }),
  };
}

export function checkedSaleStop(input: RecordSaleInput, auctionedOn: string, timezone: string): Date {
  const stop = auctionDailyStop({ auctionOn: auctionedOn, timezone });
  if (input.saleStopAt && input.saleStopAt.getTime() !== stop.getTime()) {
    throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "Auction date or yard timezone changed; retry.");
  }
  return input.saleStopAt ?? stop;
}

export function auctionSuspensionEnd(stop: Date, suspensions: readonly AccrualSuspension[]): Date {
  const open = suspensions.find((period) => period.to === undefined && !period.restartOnReturn);
  // Se houver inadimplência, LEGACY_FREEZE começa no corte. O período anterior não pode se sobrepor a ele.
  return open && open.from > stop ? open.from : stop;
}

export async function auctionDailiesAfterStop(
  charges: ChargeRepository, input: RecordSaleInput, stop: Date, context: AccrualContext | undefined,
): Promise<readonly ProcessCharge[]> {
  if (!context?.enteredAt || context.legacyHold) return [];
  // A quitação para a emissão, mas não muda os dias da venda usados para identificar pagamentos posteriores.
  const periods = computeDuePeriods(buildAccrualParams({ ...context, dailyPaidStopAt: undefined }, stop));
  const lastDueDate = periods.at(-1)?.refDate ?? localDateStr(stop, context.timezone);
  const allowedOnLastDate = periods.filter((period) => period.refDate === lastDueDate).length;
  const book = await charges.listCharges(input);
  const active = book.filter((line) => line.kind === "DAILY" && dailyNetCents(line.id, book) !== 0);
  // A data civil determina a cobertura. Quando o relógio repete uma hora, duas ocorrências
  // podem ter a mesma data: o ordinal só desempata essa data, sem favorecer a linha quitada.
  const lastDay = active.filter((line) => line.refDate === lastDueDate).sort((left, right) =>
    (left.periodSeq ?? 0) - (right.periodSeq ?? 0));
  return [
    ...lastDay.slice(allowedOnLastDate),
    ...active.filter((line) => line.refDate === undefined
      ? (line.periodSeq ?? 0) > periods.length
      : line.refDate > lastDueDate),
  ];
}

export async function reverseAuctionDailies(
  charges: ChargeRepository, input: RecordSaleInput, lines: readonly ProcessCharge[], fiscalCheck?: () => Promise<void>,
): Promise<void> {
  if (lines.length === 0) return;
  const blocked = () => new AuctionError(409, "AUCTION_CONFLICT", "auction_daily_reversal_blocked", "Uma diária posterior ao leilão está paga ou tem documento fiscal que impede o estorno.");
  if (lines.some((line) => line.settledAt !== undefined)) throw blocked();
  try {
    await fiscalCheck?.();
    await charges.reverseDailyCharges({
      tenantId: input.tenantId,
      processId: input.processId,
      actorId: input.actorId,
      occurredAt: input.occurredAt,
      description: AUCTION_DAILY_REVERSAL_TEXT,
      estornos: lines.map((line) => ({ dailyChargeId: line.id, currency: line.currency })),
    });
  } catch (error) {
    if (error && typeof error === "object" && "reason" in error && error.reason === "fiscal_rito_required") throw blocked();
    throw error;
  }
}

export function saleDailiesUnpostable(): AuctionError {
  return new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_daily_charges_unpostable", "Daily charges could not be posted for this process.");
}

// O opt-in só vem do chamador de servidor. As portas atuais não o acionam antes da L6.
export function allowsAuctioneerSale(
  edict: AuctionEdict | undefined, allowExternalSale: boolean | undefined, eventId: string | undefined,
): boolean {
  if (edict?.conduct !== "AUCTIONEER") return false;
  if (allowExternalSale !== true) {
    throw new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_external_sale_disabled", "Auctioneer sales are disabled.");
  }
  if (eventId !== undefined && edict.eventId !== eventId) throw lotNotInEventError();
  return true;
}

// A rodada externa é dispensada da reserva do edital.
export function requireAuctioneerSaleAmount(soldAmount: string | undefined): string {
  if (soldAmount === undefined || isBelowMinBid(soldAmount, MINIMUM_AUCTION_SALE_AMOUNT)) {
    throw new AuctionError(409, "AUCTION_GUARD_FAILED", "sale_below_min_bid", `The sold amount must be at least BRL ${MINIMUM_AUCTION_SALE_AMOUNT}.`);
  }
  return soldAmount;
}

export function requireLottedSaleAmount(
  edict: AuctionEdict | undefined, input: RecordSaleInput, auctioneerSale: boolean,
): string {
  if (!auctioneerSale && !input.winnerRef) {
    throw new AuctionError(409, "AUCTION_GUARD_FAILED", "sale_winner_missing", "The sale requires the winning bidder reference (winner_ref).");
  }
  if (edict?.status !== "LOTTED") {
    throw new AuctionError(409, "AUCTION_GUARD_FAILED", "sale_round_not_lotted", "Only the currently lotted round can be sold.");
  }
  if (auctioneerSale) return requireAuctioneerSaleAmount(input.soldAmount);
  if (edict.classification !== "CONSERVED") {
    throw new AuctionError(409, "AUCTION_GUARD_FAILED", "sale_round_not_conserved", "The sold round must be CONSERVED (art. §§16-18).");
  }
  if (!isEdictComplete(edict)) {
    throw new AuctionError(409, "AUCTION_GUARD_FAILED", "sale_round_edict_incomplete", "The sold round edict must be complete (reference + published_at + business_days >= 15).");
  }
  const soldAmount = input.soldAmount;
  if (soldAmount === undefined || isBelowInternalSaleMinimum(soldAmount, edict.minBidAmount)) {
    throw new AuctionError(409, "AUCTION_GUARD_FAILED", "sale_below_min_bid", "The sold amount must be at least the minimum bid of the lotted round (art. 328).");
  }
  if (!input.saleNoteReference) {
    throw new AuctionError(409, "AUCTION_GUARD_FAILED", "sale_note_missing", "The sale requires the auction note reference (art. 34).");
  }
  return soldAmount;
}

export function assertSaleDailiesAccrued(result: AccrueProcessResult): void {
  if (result.errors > 0) throw saleDailiesUnpostable();
}

export type AuctionSaleAccrualCheck = typeof assertSaleDailiesAccrued;
export type AuctionSaleWriteInput = RecordSaleInput & {
  readonly checkLegalRestrictions?: boolean;
  /** Autor da venda quando não é quem grava: no retorno do leilão, quem lançou o valor. */
  readonly recordedBy?: string;
  /** Roda na MESMA transação da venda nova. Se lançar, nada fica gravado. */
  readonly onSold?: (tx: Prisma.TransactionClient | undefined, saleId: string) => Promise<void>;
};

/** Venda que nasce de um lançamento conferido nunca se apoia numa venda que já existia. */
export function assertNoStandingSale(input: Pick<AuctionSaleWriteInput, "onSold">): void {
  if (input.onSold) throw new AuctionError(409, "AUCTION_CONFLICT", "auction_round_already_sold", "Este lote já tem uma venda registrada.");
}

export function assertAuctionRestrictions(restrictions: readonly { type: string }[]): void {
  const [reason] = auctionRestrictionReasons(restrictions);
  if (reason) {
    throw new AuctionError(409, "AUCTION_GUARD_FAILED", reason, "An active legal restriction blocks this auction act.");
  }
}

export function assertSaleChargeContext(context: AccrualContext | undefined): asserts context is AccrualContext {
  if (!context || context.legacyHold) {
    throw new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_gate_unresolved", "Charge state could not be resolved for this process; retry.");
  }
}

export function saleDebtSnapshot(context: AccrualContext, book: readonly ProcessCharge[], saleStopAt: Date): string {
  if (computeReleaseChargeState(context, book, saleStopAt).dailyShortfall > 0) {
    throw new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_daily_charges_missing", "Daily charges are still missing for this process; retry.");
  }
  return centsToMoney(publicDueCents(book, context, saleStopAt));
}

// Deps compostas (auction DEPENDE de impound; jamais o contrário). Só os métodos usados — sem acoplar o resto. O
// auction encadeia o CustodyEvent na cadeia EXISTENTE via impound.appendEvent/applyTransition (reusa o código
// probatório mergeado — NÃO duplica a lógica de hash).
export type AuctionImpoundDep = Pick<ImpoundRepository, "findProcessById" | "applyTransition" | "appendEvent"> & MemoryImpoundAuctionDep
  & Partial<Pick<ImpoundRepository, "listLegalRestrictions" | "listActiveLegalRestrictions" | "listEvents">>
  & Partial<Pick<InMemoryImpoundRepository, "assertNoOpenYardTransfer" | "runEntryCorrection" | "releaseBillingEntry" | "captureOnlineSettlementState">>;

// Port da checagem de liberação em curso (dono = release), re-verificada sob o lock em markEligibleAtomic (anti-TOCTOU
// do for-repair-montar, que cria dossiê SEM transicionar o processo). Injetado por DI (testável).
export type AuctionActiveReleaseCheck = (tenantId: string, processId: string) => Promise<boolean>;

export type AuctionSaleAccrual = (
  tenantId: string, processId: string, cutoff: Date, actorId?: string, excludedDailyIds?: ReadonlySet<string>,
) => Promise<AccrueProcessResult>;

export interface AuctionRepository {
  isActiveGroupManager(tenantId: string, userId: string, at: Date): Promise<boolean>;
  // Estado consultável (GET): status do processo + tentativas + editais ordenados por round_number.
  getState(tenantId: string, processId: string): Promise<AuctionStateSnapshot | undefined>;
  // B-LEG-M06-01c-P2 (P2-1.3) — leitura isolada do evento para a guarda de filial/organização antes de escrever.
  getEvent(tenantId: string, eventId: string): Promise<AuctionEventRecord | undefined>;
  // Elegibilidade ATÔMICA: lock (expectedFrom ACTIVE_CUSTODY) + re-verifica (expectedFrom + sem liberação em curso) +
  // transição→AUCTION_ELIGIBLE (setFrozenAt=false) + STATUS_CHANGE na cadeia — tudo numa operação.
  markEligibleAtomic(input: MarkEligibleInput): Promise<AuctionStateSnapshot>;
  // Ω5P PR-13a — REGISTRO do edital da rodada ATÔMICO: INSERT auction_edicts + AUCTION_LOTTED na cadeia (appendEvent
  // PURO — NÃO muda o status). Idempotente por round_number (partial-unique; pré-check sob lock).
  registerEdictAtomic(input: RegisterEdictInput): Promise<RegisterEdictResult>;
  // Ω5P PR-13a — editais designados do processo (metadados; a leitura consultável do gate).
  listEdicts(tenantId: string, processId: string): Promise<readonly AuctionEdict[]>;
  // Fecho de rodada ATÔMICO (Ω5P PR-13a — EDICT-GATED): PRÉ-CHECA o auction_edicts da round_number sob lock (409
  // auction_edict_missing se ausente) + INSERT auction_attempts(round_number, DESERTED) + AUCTION_CLOSED na cadeia
  // (payload ganha edictRef mascarado) + COUNT sob lock. NÃO transiciona (a reciclagem é um ATO EXPLÍCITO).
  // Idempotente por round_number.
  recordAttemptAtomic(input: RecordAttemptInput): Promise<RecordAttemptResult>;
  // Ω5P PR-13a — RECICLAGEM por 2 strikes edict-backed ATÔMICA (AUCTION_ELIGIBLE→DIRECT_RECYCLING, I8): lock
  // (expectedFrom) + re-verifica COUNT(DESERTED)>=maxAttempts + cada rodada deserta com edital + transição
  // (setFrozenAt=true) + STATUS_CHANGE two_strikes_scrap — tudo numa operação. IRREVERSÍVEL.
  reclassifyScrapAtomic(input: ReclassifyScrapInput): Promise<AuctionStateSnapshot>;
  // Ω5P PR-13a — RECICLAGEM por INSERVIBILIDADE ATÔMICA (ACTIVE_CUSTODY→DIRECT_RECYCLING, §§16-18): lock
  // (expectedFrom) + re-verifica sem liberação em curso + transição (setFrozenAt=true) + STATUS_CHANGE
  // unrecoverable_direct. A classificação/reason já foram validados no serviço (guarda PURA).
  reclassifyUnrecoverableAtomic(input: ReclassifyUnrecoverableInput): Promise<AuctionStateSnapshot>;
  // ── Ω5P PR-13b — máquina de VENDA (cada método: FOR UPDATE + RE-VERIFICA a guarda PURA sob o lock + transição +
  // CustodyEvent na MESMA tx). setAppraisal NÃO encadeia (sigilo art. 28).
  setAppraisalAtomic(input: SetAppraisalInput): Promise<AuctionEdict>;                 // UPDATE edital: appraisal+min_bid (sigilosos)
  prepareAuctionAtomic(input: PrepareAuctionInput): Promise<AuctionStateSnapshot>;     // AUCTION_ELIGIBLE→AUCTION_PREP
  lotAuctionAtomic(input: LotAuctionInput, checkDebts?: () => Promise<void>): Promise<AuctionStateSnapshot>;             // AUCTION_PREP→LOTTED
  recordSaleWinnerAtomic(input: RecordSaleWinnerInput): Promise<RecordSaleResult>;
  getSaleCalendar(tenantId: string, processId: string, eventId?: string): Promise<AuctionSaleCalendar>;
  recordSaleAtomic(input: AuctionSaleWriteInput, accrue?: AuctionSaleAccrual, checkAccrual?: AuctionSaleAccrualCheck): Promise<RecordSaleResult>;                 // LOTTED→AUCTIONED (grava SOLD)
  closeAuctionAtomic(input: CloseAuctionInput): Promise<AuctionStateSnapshot>;         // AUCTIONED→AUCTION_CLOSED
  findReturnReplay?(tenantId: string, processId: string, requestKey: string, outcome: "NO_PAYMENT" | "DESERTED"): Promise<AuctionAttempt | undefined>;
  defaultAuctionAtomic(input: DefaultAuctionInput): Promise<DefaultAuctionResult>;     // AUCTIONED→ACTIVE_CUSTODY (NO_PAYMENT)
  desertAfterLotAtomic(input: DesertAfterLotInput): Promise<AuctionStateSnapshot>;     // LOTTED→ACTIVE_CUSTODY (DESERTED)
  reclaimAtomic(input: ReclaimAuctionInput): Promise<AuctionStateSnapshot>;            // LOTTED→ACTIVE_CUSTODY
  relotAtomic(input: RelotForResaleInput): Promise<AuctionStateSnapshot>;
  withdrawSettledAtomic(input: WithdrawSettledInput): Promise<WithdrawSettledSnapshot>;    // AUCTION_ELIGIBLE/AUCTION_PREP→ACTIVE_CUSTODY
  // B-LEI-RETIRADA-QUITADO — porta da quitação: marca o lote ativo na MESMA tx (opcional p/ compat retroativa).
  withdrawAfterFullSettlementAtomic?(input: { tenantId: string; processId: string; actorId?: string; occurredAt: Date }): Promise<{ withdrawn: boolean; lotIds: readonly string[] }>;
  // Recusa a reciclagem de veículo com Renajud ANTES de descongelar e de lançar diárias, que gravam em transações próprias.
  assertRecyclingAllowed(tenantId: string, processId: string, from: ImpoundStatus): Promise<void>;
  // `onlyFrom`: só descongela se, sob a trava, o processo ainda estiver neste estado.
  thawLegacyFreezeAtomic(tenantId: string, processId: string, onlyFrom?: ImpoundStatus): Promise<boolean>;       // descongelamento legado em estados não-terminais
  // B-GRV-LEILAO-SEGREGACAO — lote ATIVO (PLANNED e não retirado) do evento. Obrigatória: opcional viraria passagem livre.
  findActiveLotInEvent(tenantId: string, eventId: string, ref: AuctionEventLotRef): Promise<AuctionLotRecord | undefined>;
  // B-LEG-M06-04 — resultado do certame e retirada de lote (optional para compatibilidade retroativa)
  getLotById?(tenantId: string, eventId: string, lotId: string): Promise<import("./auction.types.js").AuctionLotRecord | undefined>;
  withdrawLotAtomic(input: WithdrawAuctionLotInput): Promise<AuctionLotRecord>;
  listResultImports?(tenantId: string, eventId: string, limit: number, offset: number): Promise<readonly import("./auction.types.js").AuctionResultImportHistoryItem[]>;
  getResultImportBySha256?(tenantId: string, eventId: string, fileSha256: string): Promise<import("./auction.types.js").AuctionResultImportRecord | undefined>;
  // R2-1886 G2 — import por linha idempotente (recibos)
  createResultImport?(record: import("./auction.types.js").AuctionResultImportRecord): Promise<void>;
  listResultImportRows?(tenantId: string, importId: string): Promise<readonly import("./auction.types.js").AuctionResultImportRowRecord[]>;
  saveResultImportRow?(record: import("./auction.types.js").AuctionResultImportRowRecord): Promise<void>;
  finalizeResultImport?(input: { tenantId: string; importId: string; status: import("./auction.types.js").AuctionResultImportStatus; appliedCount: number; replayedCount: number; rejectedCount: number }): Promise<void>;
  saveResultImport?(record: import("./auction.types.js").AuctionResultImportRecord): Promise<void>;
  // B-LEG-M06-05a — retirada física pelo arrematante (autorização imutável, correção com outro aprovador, saída).
  authorizeAuctionPickupAtomic?(input: AuthorizeAuctionPickupInput): Promise<AuthorizeAuctionPickupResult>;
  recordAuctionPickupAtomic?(input: RecordAuctionPickupInput): Promise<RecordAuctionPickupResult>;
  replacePickupAuthorizationAtomic?(input: ReplacePickupAuthorizationInput): Promise<PickupReplacementResult>;
  getPickupState?(tenantId: string, processId: string): Promise<AuctionPickupState>;
  getSaleWinner?(tenantId: string, processId: string): Promise<AuctionWinnerVersion | undefined>;
  recordWinnerPartyAtomic?(input: RecordAuctionWinnerInput): Promise<RecordAuctionWinnerResult>;
  reset?(): void;
}

// Payload canônico do CustodyEvent AUCTION_CLOSED (I2). §allowlist §2.8 ESTRITA: { event, round, outcome, attemptId,
// edictRef } — ZERO PII/notes/tenant_id. round é inteiro (canonicalJson exige number inteiro finito); edictRef é o
// sufixo MASCARADO do edital da rodada (amarra o strike ao seu certame na cadeia) ou null. Reutilizado por InMemory
// e Prisma (fonte única do payload — mesma disciplina de buildNotificationEventPayload).
export function buildAuctionClosedEventPayload(
  attempt: AuctionAttempt,
  maskedEdictRef: string | null,
): { readonly [key: string]: string | number | null } {
  return {
    event: "auction_closed",
    round: attempt.roundNumber,
    outcome: attempt.outcome,
    attemptId: attempt.id,
    edictRef: maskedEdictRef,
  };
}

// Payload canônico do CustodyEvent AUCTION_LOTTED (I2 — registro do edital). §allowlist §2.8 ESTRITA: { event, round,
// edictRef, businessDays } — ZERO PII/auctioneerRef/notes/tenant_id. businessDays só quando presente (canonicalJson
// exige number inteiro finito). edictRef é o sufixo MASCARADO ou null.
export function buildAuctionLottedEventPayload(
  edict: AuctionEdict,
): { readonly [key: string]: string | number | null } {
  const payload: { [key: string]: string | number | null } = {
    event: "auction_lotted",
    round: edict.roundNumber,
    edictRef: maskEdictReference(edict.edictReference),
  };
  if (edict.businessDays !== undefined) payload.businessDays = edict.businessDays;
  return payload;
}

// ── Ω5P PR-13b — payloads da máquina de VENDA (§2.8 ESTRITA; SIGILO art. 28: avaliação/min_bid NUNCA na cadeia) ──
// AUCTION_PREP: { event, round } — o preparo NÃO carrega a avaliação sigilosa.
export function buildAuctionPrepEventPayload(roundNumber: number): { readonly [key: string]: string | number } {
  return { event: "auction_prep", round: roundNumber };
}

// AUCTION_LOTTED (lote): { event, round, edictRef(masc) } — o min_bid sigiloso NUNCA entra; só a designação pública.
export function buildAuctionLotEventPayload(edict: AuctionEdict): { readonly [key: string]: string | number | null } {
  return { event: "auction_lotted", round: edict.roundNumber, edictRef: maskEdictReference(edict.edictReference) };
}

// AUCTION_SOLD (arremate): { event, round, soldAmount(STRING), noteRef(masc), attemptId } — o soldAmount é o resultado
// PÚBLICO (base de I7), string Decimal (canonicalJson rejeita não-inteiro); ZERO winner CPF/nome (§2.8). noteRef mascarado.
export function buildAuctionSoldEventPayload(
  attempt: AuctionAttempt,
  soldAmount: string,
  maskedNoteRef: string | null,
): { readonly [key: string]: string | number | null } {
  return {
    event: "auction_sold",
    round: attempt.roundNumber,
    soldAmount,
    noteRef: maskedNoteRef,
    attemptId: attempt.id,
  };
}

// AUCTION_CLOSED (consumação da venda): { event, round, outcome:"SOLD" } — distinto do AUCTION_CLOSED da rodada
// DESERTA (outcome:"DESERTED"). §2.8: sem valores/PII.
export function buildAuctionSaleClosedEventPayload(roundNumber: number): { readonly [key: string]: string | number } {
  return { event: "auction_closed", round: roundNumber, outcome: "SOLD" };
}

function lotMatchesDesertedResult(
  lot: AuctionLotRecord, input: RecordAttemptInput | DesertAfterLotInput | DefaultAuctionInput, eventId: string | undefined, allEvents = false,
): boolean {
  return lot.tenantId === input.tenantId && lot.processId === input.processId
    && (allEvents || lot.eventId === eventId)
    && lot.status === "PLANNED" && !lot.withdrawnAt && lot.createdAt <= input.occurredAt;
}

function markLotDeserted(lot: AuctionLotRecord, input: RecordAttemptInput | DesertAfterLotInput | DefaultAuctionInput): void {
  lot.status = "CANCELLED";
  lot.closeReason = "DESERTED";
  lot.closedAt = input.occurredAt;
  lot.updatedAt = input.occurredAt;
  lot.updatedBy = input.actorId ?? lot.updatedBy;
}

export function auctionLotNotFound(): AuctionError {
  return new AuctionError(404, "AUCTION_LOT_NOT_FOUND", "lot_not_found", "Auction lot was not found.");
}

export type WithdrawAuctionLotInput = {
  tenantId: string;
  eventId: string;
  lotId: string;
  processId: string;
  expectedProcessStatus: ImpoundStatus;
  reclaimExpectedCustodySeq?: number;
  reason: string;
  actorId: string;
  occurredAt: Date;
};

// ── B-LEG-M06-05a — retirada física pelo arrematante: política comum a memória e Prisma ──
// Escopo do processo (G-01): pátio OU autoridade do processo dentro do alcance do ator; fora dele o MESMO 404 de
// processo inexistente (nenhum dado de veículo, pessoa ou ato). Precede replay, conflito e qualquer leitura de negócio.
export function assertAuctionPickupScope(
  scope: EffectiveUserAccessScope,
  process: { readonly yardId?: string | null; readonly profileId?: string | null },
): void {
  if (!canAccessScopedResource(scope, { yardId: process.yardId, authorityId: process.profileId })) {
    throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
  }
}

function pickupErrorCode(status: number): string {
  if (status === 403) return "AUCTION_FORBIDDEN";
  if (status === 404) return "AUCTION_PROCESS_NOT_FOUND";
  if (status === 422) return "AUCTION_INVALID";
  return "AUCTION_CONFLICT";
}

// Erros dos atos de retirada (autorização e saída): reason estável, mensagem sem dado do processo.
export function pickupError(status: number, reason: string): AuctionError {
  return new AuctionError(status, pickupErrorCode(status), reason, "The auction pickup could not be recorded.");
}

// Erros da correção da autorização (DONO): 403 autoaprovação/concessão, 422 motivo, 409 versão/saída.
export function pickupReplacementError(status: number, reason: string): AuctionError {
  return new AuctionError(status, pickupErrorCode(status), reason, "The pickup authorization could not be replaced.");
}

// Igualdade semântica do corpo (reentrega idêntica = 200; divergente = 409). Compara só o que o cliente controla.
export function samePickupAuthorizationFields(left: AuctionPickupAuthorizationFields, right: AuctionPickupAuthorizationFields): boolean {
  return left.winnerPartyId === right.winnerPartyId
    && left.collectorPartyId === right.collectorPartyId
    && left.collectorRelationship === right.collectorRelationship
    && left.authorizationDocumentReference === right.authorizationDocumentReference
    && left.observation === right.observation
    && left.transport.modality === right.transport.modality
    && left.transport.plate === right.transport.plate
    && left.transport.carrierName === right.transport.carrierName;
}

// Restrições comuns ativas viram ALERTA fotografado (tipo, rótulo, referência opaca = id da restrição). Nunca o número
// do processo judicial nem o motivo livre (§2.8). JUDICIAL_HOLD é status do processo e já foi recusado antes.
export function buildPickupRestrictionAlerts(
  rows: readonly { readonly id: string; readonly type: string; readonly validTo?: Date | null }[],
  at: Date,
): AuctionPickupRestrictionAlert[] {
  return rows
    .filter((row) => !row.validTo || row.validTo.getTime() > at.getTime())
    .map((row) => ({ type: row.type, label: (LEGAL_RESTRICTION_TYPE_LABELS as Record<string, string>)[row.type] ?? row.type, ref: row.id }))
    .sort((left, right) => left.ref.localeCompare(right.ref));
}

// Pessoa elegível ao ato: existe na organização (senão o 404 de pessoa) e está ativa.
export function assertPickupParty<T extends { readonly isActive: boolean }>(party: T | undefined): T {
  if (!party) throw new AuctionError(404, "AUCTION_PARTY_NOT_FOUND", "party_not_found", "Person was not found.");
  if (!party.isActive) throw pickupError(409, "pickup_party_inactive");
  return party;
}

// Retirante com documento válido (§3.4 item 7): sem tipo/numero de documento a saída não é autorizada.
export function assertPickupCollectorDocument(party: { readonly documentType: string; readonly documentKey?: string | null }): void {
  if (party.documentType === "NONE" || !party.documentKey || party.documentKey.trim().length === 0) {
    throw pickupError(422, "collector_document_required");
  }
}

// Papel fotografado na autorização tem de pertencer ao processo, à pessoa e ao tipo certo (T-A25). A FK tenant/id
// sozinha admite papel de outro processo; aqui a inconsistência falha fechado antes de qualquer escrita.
export function assertPickupRoleBinding(
  role: { readonly processId: string; readonly partyId: string; readonly role: string } | undefined,
  expected: { readonly processId: string; readonly partyId: string; readonly roles: readonly string[] },
): void {
  if (!role || role.processId !== expected.processId || role.partyId !== expected.partyId || !expected.roles.includes(role.role)) {
    throw pickupError(409, "pickup_role_inconsistent");
  }
}

// Dependências de memória da retirada (paridade com o Prisma, injetadas pela fábrica do serviço).
export type MemorySamePersonDeps = {
  readonly isGroupManager: (tenantId: string, userId: string, at: Date) => Promise<boolean>;
  readonly listAdministrators: (tenantId: string, actorId: string) => Promise<readonly string[]>;
  readonly notify: (notice: unknown) => Promise<void>;
  readonly audit: (event: unknown) => Promise<void>;
  // O adaptador precisa desfazer os efeitos externos se qualquer passo do ato falhar.
  readonly transaction?: <T>(work: () => Promise<T>) => Promise<T>;
};

type MemorySamePersonException = {
  readonly id: string; readonly tenantId: string; readonly processId: string; readonly soldRound: number;
  readonly act: "PAYMENT_CONFIRMATION" | "PICKUP_AUTHORIZATION" | "PICKUP" | "PICKUP_AUTHORIZATION_REPLACEMENT";
  readonly reason: string; readonly actorId: string; readonly occurredAt: Date; readonly authorizationId?: string;
};

export type MemoryAuctionPickupDeps = {
  readonly endRole?: (tenantId: string, roleId: string, actorId: string) => Promise<unknown>;
  readonly winnerTransaction?: <T>(tenantId: string, processId: string, work: () => Promise<T>) => Promise<T>;
  readonly findParty: (tenantId: string, partyId: string) => Promise<MemoryPickupParty | undefined>;
  readonly findActiveRoles: (tenantId: string, processId: string, role: string) => Promise<readonly MemoryPickupRole[]>;
  readonly findRoleById: (tenantId: string, roleId: string) => Promise<MemoryPickupRole | undefined>;
  readonly createRole: (input: { tenantId: string; processId: string; partyId: string; role: string; snapshot: unknown; source: string; actorId?: string }) => Promise<MemoryPickupRole>;
  readonly snapshotOf: (party: MemoryPickupParty, extras: { authorization?: string; recordedAt: Date }) => unknown;
  readonly listLegalRestrictions: (tenantId: string, processId: string) => Promise<readonly { readonly id: string; readonly type: string; readonly validTo?: Date | null }[]>;
  readonly hasActiveHold: (tenantId: string, processId: string) => Promise<boolean>;
  readonly vacateSpots: (tenantId: string, processId: string, actorId?: string) => Promise<void>;
};
export type MemoryPickupParty = { readonly id: string; readonly isActive: boolean; readonly documentType: string; readonly documentKey?: string | null };
export type MemoryPickupRole = { readonly id: string; readonly processId: string; readonly partyId: string; readonly role: string };

const NO_PICKUP_SCOPE: EffectiveUserAccessScope = { organizationWide: false, branchIds: new Set(), yardIds: new Set(), teamIds: new Set(), authorityIds: new Set() };

// InMemory (espelha a lógica do Prisma repo 1:1; a corrida/atomicidade REAL roda no teste DB-gated). Compõe o impound
// repo de MEMÓRIA (ler o processo + transicionar/encadear a cadeia) + a checagem de liberação em curso. Perfis são
// injetados por teste (auction.service os lê via port, não por aqui).
export class InMemoryAuctionRepository implements AuctionRepository, AuctionResultDifferenceRepository {
  private readonly winnerVersions: AuctionWinnerVersion[] = [];
  private readonly winnerLocks = new Map<string, Promise<void>>();

  async getSaleWinner(tenantId: string, processId: string): Promise<AuctionWinnerVersion | undefined> {
    const sale = findActiveSale(this.attemptsFor(tenantId, processId));
    if (!sale) return undefined;
    return this.winnerVersions.filter((item) => item.tenantId === tenantId && item.saleId === sale.id).at(-1);
  }

  async recordWinnerPartyAtomic(input: RecordAuctionWinnerInput): Promise<RecordAuctionWinnerResult> {
    const key = JSON.stringify([input.tenantId, input.processId]);
    const previousLock = this.winnerLocks.get(key) ?? Promise.resolve();
    let unlock!: () => void;
    const nextLock = new Promise<void>((resolve) => { unlock = resolve; });
    this.winnerLocks.set(key, nextLock);
    await previousLock;
    try {
      const process = await this.lockedPickupProcess(input.tenantId, input.processId, input.scope);
      if (!["AUCTIONED", "AUCTION_CLOSED"].includes(process.status)) throw pickupError(409, "pickup_already_departed");
      const sale = findActiveSale(this.attemptsFor(input.tenantId, input.processId));
      if (!sale) throw pickupError(409, "pickup_sale_missing");
      if (this.pickups.some((item) => item.tenantId === input.tenantId && item.processId === input.processId)) throw pickupError(409, "pickup_already_departed");
      const deps = this.requirePickupDeps();
      if (!deps.winnerTransaction || !deps.endRole) throw new Error("auction_winner_transaction_unavailable");
      const party = assertPickupParty(await deps.findParty(input.tenantId, input.partyId));
      assertPickupCollectorDocument(party);
      const current = await this.getSaleWinner(input.tenantId, input.processId);
      if (current?.partyId === input.partyId && current.recordedBy === input.actorId) return { winner: current, created: false };
      const active = await deps.findActiveRoles(input.tenantId, input.processId, "AUCTION_WINNER");
      assertWinnerCorrectionReason(current, input, active.some((role) => role.partyId !== input.partyId));
      return await deps.winnerTransaction(input.tenantId, input.processId, async () => {
        for (const role of active) await deps.endRole!(input.tenantId, role.id, input.actorId);
        const role = await deps.createRole({ tenantId: input.tenantId, processId: input.processId, partyId: party.id, role: "AUCTION_WINNER", snapshot: deps.snapshotOf(party, { recordedAt: input.occurredAt }), source: "AUCTION_WINNER_CORRECTION", actorId: input.actorId });
        const winner: AuctionWinnerVersion = { id: randomUUID(), tenantId: input.tenantId, processId: input.processId, saleId: sale.id, partyId: party.id, roleId: role.id, previousId: current?.id ?? null, reason: input.reason, recordedBy: input.actorId, recordedAt: input.occurredAt };
        this.winnerVersions.push(winner);
        return { winner, created: true };
      });
    } finally {
      unlock();
      if (this.winnerLocks.get(key) === nextLock) this.winnerLocks.delete(key);
    }
  }
  readonly winners = new MemoryAuctionWinnerRepository();
  private samePersonDeps?: MemorySamePersonDeps;
  private readonly samePersonExceptions: MemorySamePersonException[] = [];
  private readonly samePersonAuditEvents: unknown[] = [];
  setSamePersonDeps(deps: MemorySamePersonDeps): void { this.samePersonDeps = deps; }
  setSamePersonDefaultDeps(deps: MemorySamePersonDeps): void { this.samePersonDeps ??= deps; }
  listSamePersonExceptionsForTests(): readonly MemorySamePersonException[] { return [...this.samePersonExceptions]; }
  listSamePersonAuditEventsForTests(): readonly unknown[] { return [...this.samePersonAuditEvents]; }
  isActiveGroupManager(tenantId: string, userId: string, at: Date): Promise<boolean> {
    return this.samePersonDeps?.isGroupManager(tenantId, userId, at) ?? Promise.resolve(false);
  }

  private eventRepository?: InMemoryAuctionEventRepository;
  setEventRepository(repository: InMemoryAuctionEventRepository): void { this.eventRepository = repository; }

  // B-LEG-M06-01c-P2 (P2-1.3) — leitura do evento delegada ao eventRepository ligado por composição, sem duplicar o store.
  getEvent(tenantId: string, eventId: string): Promise<AuctionEventRecord | undefined> {
    return this.eventRepository?.get(tenantId, eventId) ?? Promise.resolve(undefined);
  }
  private readonly attempts: AuctionAttempt[] = [];
  private readonly edicts: AuctionEdict[] = [];
  // B-LEG-M06-04 — in-memory lots store (for getLotById/withdrawLotAtomic tests)
  private readonly lotsById = new Map<string, AuctionLotRecord>();
  private readonly resultImports = new Map<string, AuctionResultImportRecord>();
  private readonly resultImportRows = new Map<string, AuctionResultImportRowRecord>();
  private readonly profiles = new Map<string, AuctionProfile>();
  private readonly regimeByProcess = new Map<string, AuctionProfile>();

  constructor(
    private readonly impound: AuctionImpoundDep,
    private readonly hasActiveReleaseCheck: AuctionActiveReleaseCheck,
    // B-LEG-M03-CONFERENCIA-PERIODO: estado do livro relido na venda (espelha assertDailiesClosedTx no que a memória tem
    // de reproduzir: sem estado apurável, por conferência pendente, a venda recusa).
    private readonly readChargeState?: (tenantId: string, processId: string, now: Date) => Promise<unknown>,
    private readonly accessScopes?: UserAccessScopeReader,
    private readonly saleCharges?: {
      repository: ChargeRepository;
      accrue: AuctionSaleAccrual;
    },
  ) {}

  private async withSamePersonException<T>(record: MemorySamePersonException, work: () => Promise<T>): Promise<T> {
    const deps = this.samePersonDeps;
    if (!deps?.transaction) throw new Error("auction_memory_exception_transaction_unavailable");
    const previousLength = this.samePersonExceptions.length;
    const previousAuditLength = this.samePersonAuditEvents.length;
    try {
      return await deps.transaction(async () => {
        const administrators = [...new Set(await deps.listAdministrators(record.tenantId, record.actorId))].filter((id) => id !== record.actorId);
        const message = {
          PAYMENT_CONFIRMATION: "O gestor do grupo confirmou o pagamento de um arremate que ele mesmo registrou.",
          PICKUP_AUTHORIZATION: "O gestor do grupo autorizou a retirada de um veículo cujo arremate ele mesmo registrou.",
          PICKUP: "O gestor do grupo registrou a saída de um veículo cujo arremate ele mesmo registrou.",
          PICKUP_AUTHORIZATION_REPLACEMENT: "O gestor do grupo corrigiu a autorização de retirada de um veículo cujo arremate ele mesmo registrou.",
        }[record.act];
        for (const recipientUserId of administrators) {
          await deps.notify({ tenantId: record.tenantId, recipientUserId, type: "auction.same_person_exception",
            title: "Leilão: a mesma pessoa registrou e confirmou", message, severity: "warning", sourceType: "impound_process",
            sourceId: record.processId, actionUrl: `/patios/processos/${record.processId}`,
            idempotencyKey: `auction_same_person:${record.id}`, metadata: { processId: record.processId, act: record.act } });
        }
        const event = { tenantId: record.tenantId, actorUserId: record.actorId, action: "auction.same_person_exception",
          entity: "auction_same_person_exception", entityId: record.id,
          metadata: { processId: record.processId, act: record.act, soldRound: record.soldRound, notifiedCount: administrators.length } };
        await deps.audit(event);
        this.samePersonAuditEvents.push(event);
        this.samePersonExceptions.push(record);
        return work();
      });
    } catch (error) {
      this.samePersonExceptions.length = previousLength;
      this.samePersonAuditEvents.length = previousAuditLength;
      throw error;
    }
  }

  // Perfil injetado por teste (o service o lê via port). Prisma lê jurisdiction_profiles; aqui é o store de memória.
  async getAuctionProfile(tenantId: string, processId: string): Promise<AuctionProfile | undefined> {
    const process = await this.impound.findProcessById(tenantId, processId);
    if (!process) return undefined;
    const key = `${tenantId}:${processId}`;
    const captured = this.regimeByProcess.get(key);
    if (captured) return captured;
    const profile = this.profiles.get(`${tenantId}:${process.profileId}`);
    if (profile) this.regimeByProcess.set(key, profile);
    return profile;
  }

  async checkAuctionDate(tenantId: string, processId: string, auctionOn: string, recordingSale = true) {
    const { createMemoryNotificationService, getMemoryNotificationRepositoryForTests } = await import("../impound/impound.notifications.service.js");
    const { getMemoryYardRepositoryForTests } = await import("../yard/yard.service.js");
    const process = await this.impound.findProcessById(tenantId, processId);
    const profile = await this.getAuctionProfile(tenantId, processId);
    const notices = await getMemoryNotificationRepositoryForTests().listNotifications({ tenantId, processId });
    const ar = await createMemoryNotificationService().dispatchService!.getOwnerArSummary(tenantId, processId);
    const yard = process?.yardId ? await getMemoryYardRepositoryForTests().findYardById(tenantId, process.yardId) : undefined;
    return { process_id: processId, plate: process?.vehiclePlate ?? null, reasons: auctionDateReasons({
      enteredAt: process?.enteredAt, ownerArAt: ar.deliveryOrAttemptAt,
      registeredNotice: hasRegisteredOwnerNotice(notices), auctionEligibleDay: profile?.auctionEligibleDay ?? Number.NaN,
    }, auctionOn, yard?.timezone ?? "America/Sao_Paulo", new Date(), recordingSale) };
  }

  setAuctionProfileForTests(tenantId: string, profileId: string, profile: AuctionProfile): void {
    this.profiles.set(`${tenantId}:${profileId}`, profile);
  }

  // Test-only: remove o edital de uma rodada (auction_edicts é MUTÁVEL — a prova vive na cadeia). Simula a projeção
  // perdendo uma designação para provar que a reciclagem RE-VERIFICA edital-por-rodada (scrap_edict_missing_for_round).
  removeEdictForTests(tenantId: string, processId: string, roundNumber: number): void {
    const index = this.edicts.findIndex(
      (edict) => edict.tenantId === tenantId && edict.processId === processId && edict.roundNumber === roundNumber,
    );
    if (index >= 0) this.edicts.splice(index, 1);
  }

  // Test-only (CRÍTICO-1): adultera o edital de uma rodada JÁ lotada (auction_edicts é projeção MUTÁVEL) para provar
  // que recordSale RE-VERIFICA sob o lock (CONSERVED + completude) — não confia no estado do momento do lote.
  mutateEdictForTests(tenantId: string, processId: string, roundNumber: number, patch: Partial<AuctionEdict>): void {
    const index = this.edicts.findIndex(
      (edict) => edict.tenantId === tenantId && edict.processId === processId && edict.roundNumber === roundNumber,
    );
    if (index >= 0) this.edicts[index] = { ...this.edicts[index], ...patch };
  }

  async getState(tenantId: string, processId: string): Promise<AuctionStateSnapshot | undefined> {
    const process = await this.impound.findProcessById(tenantId, processId);
    if (!process) return undefined;
    return { status: process.status, attempts: this.attemptsFor(tenantId, processId), edicts: this.edictsFor(tenantId, processId), custodySeqHead: process.custodySeqHead };
  }

  async listEdicts(tenantId: string, processId: string): Promise<readonly AuctionEdict[]> {
    return this.edictsFor(tenantId, processId);
  }

  async markEligibleAtomic(input: MarkEligibleInput): Promise<AuctionStateSnapshot> {
    const process = await this.impound.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    this.impound.assertNoOpenYardTransfer?.(input.tenantId, input.processId);
    // Anti-corrida (single-thread InMemory prova a LÓGICA; a corrida real = teste DB-gated). expectedFrom deixa
    // exatamente 1 vencer entre eligibility×release/start (ambas partem de ACTIVE_CUSTODY).
    if (process.status !== input.expectedFrom) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    }
    // RE-VERIFICAÇÃO sob lock (anti-TOCTOU): o for-repair-montar cria um dossiê SEM transicionar o processo, então a
    // aresta poderia abrir sobre uma liberação recém-criada. hasActiveRelease === true ⇒ não elegível.
    if (await this.hasActiveReleaseCheck(input.tenantId, input.processId)) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_release_in_progress", "A release is in progress; the vehicle cannot become auction-eligible.");
    }
    // Elegibilidade NÃO congela (setFrozenAt=false — as diárias correm até a reciclagem/venda).
    await this.impound.applyTransition({
      tenantId: input.tenantId,
      processId: input.processId,
      expectedFrom: input.expectedFrom,
      to: "AUCTION_ELIGIBLE",
      setEnteredAt: false,
      setFrozenAt: false,
      event: {
        type: "STATUS_CHANGE",
        payload: { from: input.expectedFrom, to: "AUCTION_ELIGIBLE", reason: "auction_eligible" },
        occurredAt: input.occurredAt,
        actorId: input.actorId,
      },
    });
    return { status: "AUCTION_ELIGIBLE", attempts: this.attemptsFor(input.tenantId, input.processId), edicts: this.edictsFor(input.tenantId, input.processId) };
  }

  // Ω5P PR-13a — REGISTRO do edital da rodada (INSERT auction_edicts + AUCTION_LOTTED na cadeia). appendEvent é PURO:
  // NÃO transiciona o processo (o edital pode ser registrado com o processo em AUCTION_ELIGIBLE). Idempotente por
  // round_number (espelha o partial-unique; 2º registro da MESMA rodada = no-op, sem novo AUCTION_LOTTED).
  async registerEdictAtomic(input: RegisterEdictInput): Promise<RegisterEdictResult> {
    const linkedEvent = input.eventId ? await this.eventRepository?.get(input.tenantId, input.eventId) : undefined;
    if (input.eventId && !linkedEvent)
      throw new AuctionError(404, "AUCTION_EVENT_NOT_FOUND", "event_not_found", "Auction event was not found.");
    if (linkedEvent?.status === "CANCELLED")
      throw new AuctionError(409, "AUCTION_CONFLICT", "event_cancelled", "Cancelled event cannot be published.");
    const process = await this.impound.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    // Pré-condição de estado (BAIXO-C): registrar edital só em ACTIVE_CUSTODY/AUCTION_ELIGIBLE — não poluir a cadeia
    // com AUCTION_LOTTED em RECEPTION/RELEASED/DIRECT_RECYCLING/CLOSED (re-verificado sob FOR UPDATE no Prisma).
    // B-LEILAO-REVENDA (§3.3): em revenda pendente, o edital de uma rodada NOVA também é aceito em LOTTED.
    const memoryEdictAttempts = this.attemptsFor(input.tenantId, input.processId);
    const memoryEdictResalePending = isResalePending(process.status, memoryEdictAttempts, this.edictsFor(input.tenantId, input.processId));
    if (!EDICT_REGISTRABLE_STATES.includes(process.status) && !memoryEdictResalePending) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "auction_edict_wrong_state", "An auction edict can only be registered while the process is in active custody or auction-eligible.");
    }
    if (isRoundNotNew(memoryEdictAttempts, input.roundNumber)) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "resale_round_not_new", "A resale must use a round newer than every recorded outcome.");
    }
    const existing = this.edicts.find(
      (edict) => edict.tenantId === input.tenantId && edict.processId === input.processId && edict.roundNumber === input.roundNumber,
    );
    if (existing) {
      return { edict: existing, created: false };
    }
    const now = new Date();
    const edict: AuctionEdict = {
      id: randomUUID(),
      tenantId: input.tenantId,
      processId: input.processId,
      eventId: input.eventId,
      roundNumber: input.roundNumber,
      classification: input.classification,
      edictReference: input.edictReference,
      edictPlatform: input.edictPlatform,
      publishedAt: input.publishedAt,
      auctioneerRef: input.auctioneerRef,
      pncpUrl: input.pncpUrl,
      businessDays: input.businessDays,
      status: "DESIGNATED",
      notes: input.notes,
      createdBy: input.actorId,
      updatedBy: input.actorId,
      createdAt: now,
      updatedAt: now,
    };
    this.edicts.push(edict);
    // AUCTION_LOTTED encadeado (prova I2) — §2.8 { event, round, edictRef(masc), businessDays? }, sem PII. PURO: o
    // status do processo NÃO muda.
    await this.impound.appendEvent({
      tenantId: input.tenantId,
      processId: input.processId,
      event: { type: "AUCTION_LOTTED", payload: buildAuctionLottedEventPayload(edict), occurredAt: input.occurredAt, actorId: input.actorId },
    });
    if (linkedEvent && input.publishedAt) await this.eventRepository?.publish(input.tenantId, linkedEvent.id, input.actorId ?? linkedEvent.updatedBy, input.publishedAt);
    return { edict, created: true };
  }

  async recordAttemptAtomic(input: RecordAttemptInput): Promise<RecordAttemptResult> {
    const process = await this.impound.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    // O fecho de rodada só ocorre com o processo AUCTION_ELIGIBLE. expectedFrom re-verifica sob lock no Prisma.
    if (process.status !== input.expectedFrom) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "auction_not_eligible", "The process is not auction-eligible.");
    }
    // Ω5P PR-13a — EDICT-GATE: um strike só conta se houve um certame REAL designado (edital registrado) para aquela
    // rodada (fecha R-omega5p-pr12-ciclo1). Re-verifica sob o lock ANTES do INSERT do strike + AUCTION_CLOSED.
    const edict = this.edicts.find(
      (candidate) => candidate.tenantId === input.tenantId && candidate.processId === input.processId && candidate.roundNumber === input.roundNumber,
    );
    if (!edict) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_edict_missing", "An auction edict must be registered for this round before recording a deserted attempt.");
    }
    // IDEMPOTÊNCIA por round_number (espelha o partial-unique raw-only). 2º registro da MESMA rodada = no-op: não
    // dupla-conta o strike nem dupla-transiciona (23505 engolido sob o lock no Prisma).
    const existing = this.attempts.find(
      (attempt) => attempt.tenantId === input.tenantId && attempt.processId === input.processId && attempt.roundNumber === input.roundNumber,
    );
    if (existing) {
      return {
        attempt: existing,
        strikeCount: this.strikeCountFor(input.tenantId, input.processId),
        reclassified: false,
        created: false,
        status: process.status,
      };
    }
    const memoryAttemptRoundNotNew = isRoundNotNew(this.attemptsFor(input.tenantId, input.processId), input.roundNumber);
    if (memoryAttemptRoundNotNew) throw new AuctionError(409, "AUCTION_CONFLICT", "attempt_round_not_new", "A recorded outcome already exists for an equal or newer round.");
    const now = new Date();
    const attempt: AuctionAttempt = {
      id: randomUUID(),
      tenantId: input.tenantId,
      processId: input.processId,
      roundNumber: input.roundNumber,
      outcome: "DESERTED",
      notes: input.notes,
      recordedBy: input.actorId,
      createdAt: now,
      updatedAt: now,
    };
    this.attempts.push(attempt);
    // AUCTION_CLOSED encadeado (prova I2) — §2.8 { event, round, outcome, attemptId, edictRef(masc) }, sem PII/notes.
    // O edictRef mascarado AMARRA o strike ao seu edital na cadeia.
    await this.impound.appendEvent({
      tenantId: input.tenantId,
      processId: input.processId,
      event: { type: "AUCTION_CLOSED", payload: buildAuctionClosedEventPayload(attempt, maskEdictReference(edict.edictReference)), occurredAt: input.occurredAt, actorId: input.actorId },
    });
    if (edict.eventId) this.closeDesertedLot(input, edict.eventId);
    // PR-12 SÓ mantém o ledger de strikes — NÃO auto-reclassifica a sucata (D-Ω5P-AUC / R-omega5p-pr12-ciclo1: a
    // reciclagem AUCTION_ELIGIBLE→DIRECT_RECYCLING destrói patrimônio de 3º ⇒ tolerância-zero; fica p/ o PR-13, gated
    // no AUCTION_EDICT >= 15 d.u. por rodada). O processo SEGUE AUCTION_ELIGIBLE mesmo com strikeCount >= maxAttempts.
    const strikeCount = this.strikeCountFor(input.tenantId, input.processId);
    return { attempt, strikeCount, reclassified: false, created: true, status: process.status };
  }

  // Ω5P PR-13a — RECICLAGEM por 2 strikes edict-backed (AUCTION_ELIGIBLE→DIRECT_RECYCLING, I8, sucata IRREVERSÍVEL).
  // Re-verifica sob o lock: expectedFrom + COUNT(DESERTED)>=maxAttempts + CADA rodada deserta com edital (prova de 2
  // certames REAIS). setFrozenAt=true (T_stop §5) + STATUS_CHANGE two_strikes_scrap — na MESMA operação.
  async reclassifyScrapAtomic(input: ReclassifyScrapInput): Promise<AuctionStateSnapshot> {
    const process = await this.impound.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    if (process.status !== input.expectedFrom) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    }
    // Re-verificação sob o lock (anti-TOCTOU; espelha o Prisma FOR UPDATE): rodadas 1..maxAttempts com strike DESERTED
    // + edital COMPLETO (sequencial). Mesma função PURA que o serviço usa p/ a guarda — InMemory/Prisma/service coerentes.
    const desertedRounds = this.attemptsFor(input.tenantId, input.processId)
      .filter((attempt) => attempt.outcome === "DESERTED")
      .map((attempt) => attempt.roundNumber);
    const gate = evaluateScrapEdictGate(desertedRounds, this.edictsFor(input.tenantId, input.processId), input.maxAttempts);
    if (gate.strikesInsufficient) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "scrap_strikes_insufficient", "Scrap reclassification requires deserted rounds 1..maxAttempts (sequential).");
    }
    if (gate.edictMissingForRound) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "scrap_edict_missing_for_round", "Every deserted round (1..maxAttempts) must have a registered auction edict before scrap reclassification.");
    }
    if (gate.edictIncompleteForRound) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "scrap_edict_incomplete_for_round", "Every edict backing the scrap must be complete (reference + published_at + business_days >= 15).");
    }
    await this.impound.applyTransition({
      tenantId: input.tenantId,
      processId: input.processId,
      expectedFrom: input.expectedFrom,
      to: "DIRECT_RECYCLING",
      setEnteredAt: false,
      setFrozenAt: true,
      event: {
        type: "STATUS_CHANGE",
        payload: { from: input.expectedFrom, to: "DIRECT_RECYCLING", reason: "two_strikes_scrap" },
        occurredAt: input.occurredAt,
        actorId: input.actorId,
      },
    });
    return { status: "DIRECT_RECYCLING", attempts: this.attemptsFor(input.tenantId, input.processId), edicts: this.edictsFor(input.tenantId, input.processId) };
  }

  // Ω5P PR-13a — RECICLAGEM por INSERVIBILIDADE (ACTIVE_CUSTODY→DIRECT_RECYCLING, §§16-18). A classificação/reason já
  // foram validados no serviço (guarda PURA); aqui re-verifica sob o lock: expectedFrom + sem liberação em curso
  // (anti-TOCTOU, como markEligible). setFrozenAt=true + STATUS_CHANGE unrecoverable_direct.
  async reclassifyUnrecoverableAtomic(input: ReclassifyUnrecoverableInput): Promise<AuctionStateSnapshot> {
    const { createMemoryChargeService, getMemoryChargeRepositoryForTests } = await import("../charging/charge.service.js");
    const restoreCharges = getMemoryChargeRepositoryForTests().captureProcessCharges(input.tenantId, input.processId);
    if (!this.impound.captureOnlineSettlementState) throw saleDailiesUnpostable();
    const restoreProcess = this.impound.captureOnlineSettlementState(input.tenantId, input.processId);
    try {
    const { createMemoryNotificationService, getMemoryNotificationRepositoryForTests } = await import("../impound/impound.notifications.service.js");
    const { isOwnerInitialSatisfied } = await import("./auction.eligibility.js");
    const process = await this.impound.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    if (process.status !== input.expectedFrom) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    }
    if (await this.hasActiveReleaseCheck(input.tenantId, input.processId)) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "recycling_release_in_progress", "A release is in progress; the vehicle cannot be sent to direct recycling.");
    }
    const [notices, ar] = await Promise.all([
      getMemoryNotificationRepositoryForTests().listNotifications(input),
      createMemoryNotificationService().dispatchService!.getOwnerArSummary(input.tenantId, input.processId),
    ]);
    const legalBasis = assertRecyclingTerm({ enteredAt: process.enteredAt, ownerNotified: isOwnerInitialSatisfied(notices), ownerArAt: ar.deliveryOrAttemptAt, registeredNotice: hasRegisteredOwnerNotice(notices) }, input.legalAct, input.occurredAt);
    await this.thawLegacyFreezeAtomic(input.tenantId, input.processId);
    const chargeService = createMemoryChargeService();
    const closing = await chargeService.accrueProcess(input.tenantId, input.processId, input.occurredAt, input.actorId);
    if (closing.errors > 0) throw saleDailiesUnpostable();
    const state = await chargeService.getReleaseChargeState(input.tenantId, input.processId, input.occurredAt);
    // Mesmos motivos do PostgreSQL (assertDailiesClosedTx).
    if (!state) throw new AuctionError(409, "AUCTION_CONFLICT", "auction_gate_unresolved", "Charge state could not be resolved for this process; retry.");
    if (state.dailyShortfall > 0) throw new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_daily_charges_missing", "Daily charges are still missing for this process; retry.");
    await this.impound.applyTransition({
      tenantId: input.tenantId,
      processId: input.processId,
      expectedFrom: input.expectedFrom,
      to: "DIRECT_RECYCLING",
      setEnteredAt: false,
      setFrozenAt: true,
      event: {
        type: "STATUS_CHANGE",
        payload: { from: input.expectedFrom, to: "DIRECT_RECYCLING", reason: "unrecoverable_direct", legalBasis, authorityReference: maskEdictReference(typeof input.legalAct.authorityReference === "string" ? input.legalAct.authorityReference : undefined) },
        occurredAt: input.occurredAt,
        actorId: input.actorId,
      },
    });
    return { status: "DIRECT_RECYCLING", attempts: this.attemptsFor(input.tenantId, input.processId), edicts: this.edictsFor(input.tenantId, input.processId) };
    } catch (error) { restoreCharges(); restoreProcess(); throw error; }
  }

  // ── Ω5P PR-13b — máquina de VENDA (InMemory espelha o Prisma 1:1; a corrida/atomicidade REAL = teste DB-gated) ──
  // setAppraisal (auction:appraise, art. 28): UPDATE do edital da rodada com appraisal_amount + min_bid_amount
  // SIGILOSOS. NÃO encadeia CustodyEvent (a avaliação NUNCA entra na cadeia — §2.8/art. 28). Exige o edital registrado.
  async setAppraisalAtomic(input: SetAppraisalInput): Promise<AuctionEdict> {
    const process = await this.impound.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    // MÉDIO-2: a reserva CONGELA no lote — appraisal/min_bid imutáveis a partir de LOTTED.
    // B-LEILAO-REVENDA (§3.3 e E2.4): em revenda pendente, a avaliação só vale no edital da rodada NOVA (a régua do
    // registro de edital: maior que toda rodada com resultado) ainda não posto em lote.
    const memoryAppraisalEdict = this.edictFor(input.tenantId, input.processId, input.roundNumber);
    const memoryAppraisalAttempts = this.attemptsFor(input.tenantId, input.processId);
    const memoryAppraisalResalePending = isResalePending(process.status, memoryAppraisalAttempts, this.edictsFor(input.tenantId, input.processId));
    const memoryAppraisalRoundNotNew = isRoundNotNew(memoryAppraisalAttempts, input.roundNumber);
    if (memoryAppraisalEdict?.status !== "LOTTED" && memoryAppraisalRoundNotNew) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "appraisal_round_has_result", "This round already has a recorded outcome; its appraisal can no longer change.");
    }
    if (memoryAppraisalResalePending && memoryAppraisalEdict === undefined) {
      throw new AuctionError(404, "AUCTION_EDICT_NOT_FOUND", "auction_edict_not_found", "No auction edict is registered for this round; register the edict before the appraisal.");
    }
    const memoryAppraisalResaleRound = memoryAppraisalResalePending && memoryAppraisalEdict?.status === "DESIGNATED";
    if (!APPRAISAL_EDITABLE_STATES.includes(process.status) && !memoryAppraisalResaleRound) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "appraisal_locked_after_lot", "The appraisal/minimum bid is frozen once the round is lotted; it can only be set before LOTTED.");
    }
    const index = this.edicts.findIndex(
      (edict) => edict.tenantId === input.tenantId && edict.processId === input.processId && edict.roundNumber === input.roundNumber,
    );
    if (index < 0) {
      throw new AuctionError(404, "AUCTION_EDICT_NOT_FOUND", "auction_edict_not_found", "No auction edict is registered for this round; register the edict before the appraisal.");
    }
    const current = this.edicts[index];
    const updated: AuctionEdict = {
      ...current,
      appraisalAmount: input.appraisalAmount ?? current.appraisalAmount,
      minBidAmount: input.minBidAmount ?? current.minBidAmount,
      updatedBy: input.actorId ?? current.updatedBy,
      updatedAt: new Date(),
    };
    this.edicts[index] = updated;
    return updated;
  }

  // PREPARO (AUCTION_ELIGIBLE→AUCTION_PREP): re-verifica sob o lock (classification=CONSERVED + appraisal>0) + AUCTION_PREP.
  async prepareAuctionAtomic(input: PrepareAuctionInput): Promise<AuctionStateSnapshot> {
    const process = await this.impound.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    if (process.status !== input.expectedFrom) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    }
    const memoryPrepRoundNotNew = isRoundNotNew(this.attemptsFor(input.tenantId, input.processId), input.roundNumber);
    if (memoryPrepRoundNotNew) throw new AuctionError(409, "AUCTION_CONFLICT", "prep_round_has_result", "This auction round is not newer than every recorded outcome.");
    const edict = this.edictFor(input.tenantId, input.processId, input.roundNumber);
    if (edict?.classification !== "CONSERVED") {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "prep_classification_not_conserved", "Auction preparation requires a CONSERVED classification in the round edict.");
    }
    if (!isPositiveMoney(edict.appraisalAmount)) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "prep_appraisal_missing", "Auction preparation requires the confidential appraisal amount (> 0, art. 28).");
    }
    // DAILY_COUNT_CONTINUES: o preparo nao abre pausa
    await this.impound.applyTransition({
      tenantId: input.tenantId,
      processId: input.processId,
      expectedFrom: input.expectedFrom,
      to: "AUCTION_PREP",
      setEnteredAt: false,
      setFrozenAt: false,
      event: { type: "AUCTION_PREP", payload: buildAuctionPrepEventPayload(input.roundNumber), occurredAt: input.occurredAt, actorId: input.actorId },
    });
    return { status: "AUCTION_PREP", attempts: this.attemptsFor(input.tenantId, input.processId), edicts: this.edictsFor(input.tenantId, input.processId) };
  }

  private async assertProcessAuctionRestrictions({ tenantId, processId }: { tenantId: string; processId: string }): Promise<void> {
    assertAuctionRestrictions(await this.impound.listActiveLegalRestrictions?.(tenantId, [processId]) ?? []);
  }

  // LOTE (AUCTION_PREP→LOTTED): re-verifica sob o lock (edital COMPLETO + min_bid>0) + AUCTION_LOTTED.
  async lotAuctionAtomic(input: LotAuctionInput, checkDebts?: () => Promise<void>): Promise<AuctionStateSnapshot> {
    const process = await this.impound.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    if (process.status !== input.expectedFrom) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    }
    const memoryLotRoundNotNew = isRoundNotNew(this.attemptsFor(input.tenantId, input.processId), input.roundNumber);
    if (memoryLotRoundNotNew) throw new AuctionError(409, "AUCTION_CONFLICT", "lot_round_has_result", "This auction round is not newer than every recorded outcome.");
    const edict = this.edictFor(input.tenantId, input.processId, input.roundNumber);
    if (!edict || !isEdictComplete(edict)) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "lot_edict_incomplete", "Lotting requires a complete round edict (reference + published_at + business_days >= 15).");
    }
    if (edict.classification !== "CONSERVED") {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "prep_classification_not_conserved", "Lotting requires a CONSERVED classification in the round edict.");
    }
    if (!isPositiveMoney(edict.minBidAmount)) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "lot_min_bid_missing", "Lotting requires the minimum bid amount (> 0, art. 28).");
    }
    await this.assertProcessAuctionRestrictions(input);
    await checkDebts?.();
    // CRÍTICO-1: marca ESTA rodada como LOTADA e demota qualquer outra LOTTED do processo (no máx. 1 LOTTED/processo —
    // a AMARRA que recordSale re-verifica). A reserva desta rodada fica congelada (MÉDIO-2).
    this.markLottedEdict(input.tenantId, input.processId, input.roundNumber);
    await this.impound.applyTransition({
      tenantId: input.tenantId,
      processId: input.processId,
      expectedFrom: input.expectedFrom,
      to: "LOTTED",
      setEnteredAt: false,
      setFrozenAt: false,
      event: { type: "AUCTION_LOTTED", payload: buildAuctionLotEventPayload(edict), occurredAt: input.occurredAt, actorId: input.actorId },
    });
    return { status: "LOTTED", attempts: this.attemptsFor(input.tenantId, input.processId), edicts: this.edictsFor(input.tenantId, input.processId) };
  }

  async recordSaleWinnerAtomic(input: RecordSaleWinnerInput): Promise<RecordSaleResult> {
    const process = await this.impound.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    if (input.eventId && !(await this.findActiveLotInEvent(input.tenantId, input.eventId, { processId: input.processId }))) throw lotNotInEventError();
    const attempts = this.attemptsFor(input.tenantId, input.processId);
    const sale = attempts.find((attempt) => attempt.roundNumber === input.roundNumber && attempt.outcome === "SOLD");
    if (!sale) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "auction_sale_not_standing", "A rodada não tem uma venda confirmada.");
    }
    assertSameSale(sale, attempts, input);
    await this.winners.save(undefined, {
      ...input.winner, tenantId: input.tenantId, saleId: sale.id, recordedBy: input.actorId,
    });
    return { attempt: sale, created: false, status: process.status, frozenAt: process.frozenAt };
  }

  async getSaleCalendar(tenantId: string, processId: string, eventId?: string): Promise<AuctionSaleCalendar> {
    const context = await this.saleCharges?.repository.loadAccrualContext(tenantId, processId);
    const process = await this.impound.findProcessById(tenantId, processId);
    const seededLot = [...this.lotsById.values()].find((lot) =>
      lot.tenantId === tenantId && lot.processId === processId && lot.status === "PLANNED" && !lot.withdrawnAt);
    const linked = await this.eventRepository?.findActiveLotForProcess(tenantId, processId);
    const linkedEventId = eventId ?? linked?.eventId ?? seededLot?.eventId;
    const event = linkedEventId ? await this.getEvent(tenantId, linkedEventId) : undefined;
    const attempts = this.attemptsFor(tenantId, processId);
    const defaultedRounds = new Set(attempts.filter((row) => row.outcome === "NO_PAYMENT").map((row) => row.defaultedSaleRound));
    const previousSaleOn = attempts.filter((row) => row.outcome === "SOLD" && defaultedRounds.has(row.roundNumber))
      .flatMap((row) => row.auctionedOn ? [row.auctionedOn] : []).sort().at(-1);
    return {
      timezone: context?.timezone ?? "America/Sao_Paulo",
      enteredAt: context?.enteredAt ?? process?.enteredAt,
      eventDate: event?.auctionOn.toISOString().slice(0, 10),
      previousSaleOn,
    };
  }

  // Revalida a condução sob a trava do processo e grava um único arremate por rodada.
  async recordSaleAtomic(input: AuctionSaleWriteInput, accrue?: AuctionSaleAccrual, checkAccrual = assertSaleDailiesAccrued): Promise<RecordSaleResult> {
    const work = () => this.recordSaleInMemory(input, accrue, checkAccrual);
    return this.impound.runEntryCorrection
      ? this.impound.runEntryCorrection(input.tenantId, input.processId, work)
      : work();
  }

  private async recordSaleInMemory(
    input: AuctionSaleWriteInput, accrue: AuctionSaleAccrual | undefined, checkAccrual: AuctionSaleAccrualCheck,
  ): Promise<RecordSaleResult> {
    if (input.winner && !input.actorId) throw new Error("auction_winner_author_required");
    const process = await this.impound.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    if (input.eventId && !(await this.findActiveLotInEvent(input.tenantId, input.eventId, { processId: input.processId }))) throw lotNotInEventError();
    const edict = this.edictFor(input.tenantId, input.processId, input.roundNumber);
    const auctioneerSale = allowsAuctioneerSale(edict, input.allowExternalSale, input.eventId);
    const existing = this.attemptForRound(input.tenantId, input.processId, input.roundNumber);
    if (existing) {
      if (existing.outcome === "SOLD") {
        assertNoStandingSale(input);
        assertSameSale(existing, this.attemptsFor(input.tenantId, input.processId), input);
        if (input.auctionOn !== undefined && input.auctionOn !== existing.auctionedOn) {
          const linkedEvent = input.eventId ?? edict?.eventId;
          const calendar = await this.getSaleCalendar(input.tenantId, input.processId, linkedEvent);
          assertSameRecordedAuctionDay(existing.auctionedOn, requireAuctionOn(calendar, input.auctionOn, input.acceptAuctionDate, input.occurredAt));
        }
        if (input.winner && input.actorId) {
          await this.winners.save(undefined, {
            ...input.winner, tenantId: input.tenantId, saleId: existing.id, recordedBy: input.actorId,
          });
        }
        return { attempt: existing, created: false, status: process.status, frozenAt: process.frozenAt };
      }
      throw new AuctionError(409, "AUCTION_CONFLICT", "auction_round_conflict", "This round already has a recorded outcome; the sale cannot overwrite it.");
    }
    if (process.status !== input.expectedFrom) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    }
    const soldAmount = requireLottedSaleAmount(edict, input, auctioneerSale);
    if (input.checkLegalRestrictions) await this.assertProcessAuctionRestrictions(input);
    const calendar = await this.getSaleCalendar(input.tenantId, input.processId, input.eventId ?? edict?.eventId);
    const auctionedOn = requireAuctionOn(calendar, input.auctionOn, input.acceptAuctionDate, input.occurredAt);
    const dateCheck = await this.checkAuctionDate(input.tenantId, input.processId, auctionedOn);
    refuseAuctionDate(dateCheck.reasons.length ? [dateCheck] : []);
    const saleStopAt = checkedSaleStop(input, auctionedOn, calendar.timezone);
    if (this.readChargeState && !await this.readChargeState(input.tenantId, input.processId, saleStopAt)) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "auction_gate_unresolved", "Charge state could not be resolved for this process; retry.");
    }
    await this.thawLegacyFreezeAtomic(input.tenantId, input.processId, "LOTTED");
    let debtSnapshotAmount = "0.00";
    if (this.saleCharges) {
      const { tenantId, processId, actorId } = input;
      const charges = this.saleCharges.repository;
      const context = await charges.loadAccrualContext(tenantId, processId);
      assertSaleChargeContext(context);
      const pending = await auctionDailiesAfterStop(charges, input, saleStopAt, context);
      const closeDailies = accrue ?? this.saleCharges.accrue;
      checkAccrual(await closeDailies(tenantId, processId, saleStopAt, actorId, new Set(pending.map((line) => line.id))));
      await reverseAuctionDailies(charges, input, pending, () => assertMemoryFiscalRito(tenantId, processId));
      const book = await charges.listCharges({ tenantId, processId });
      debtSnapshotAmount = saleDebtSnapshot(context, book, saleStopAt);
    }
    const now = new Date();
    const attempt: AuctionAttempt = {
      id: randomUUID(),
      tenantId: input.tenantId,
      processId: input.processId,
      roundNumber: input.roundNumber,
      outcome: "SOLD",
      winnerRef: input.winnerRef,
      soldAmount,
      saleNoteReference: input.saleNoteReference,
      // B-LEG-M06-04 — resultado e fotografia da dívida no arremate (espelha o repo Prisma)
      lotNumber: input.lotNumber ?? undefined,
      origin: input.origin ?? "MANUAL",
      externalRef: input.externalRef ?? undefined,
      auctionedOn,
      debtSnapshotAmount,
      debtSnapshotAt: input.occurredAt,
      recordedBy: input.recordedBy ?? input.actorId,
      createdAt: now,
      updatedAt: now,
    };
    try {
      if (input.winner && input.actorId) {
        await this.winners.save(undefined, {
          ...input.winner, tenantId: input.tenantId, saleId: attempt.id, recordedBy: input.recordedBy ?? input.actorId,
        });
      }
      await input.onSold?.(undefined, attempt.id);
      // B-LEG-M06-04 §2.2: fecha a suspensão AUCTION no arremate (espelha o repo Prisma recordSaleAtomic) — a diária
      // deixa de ser suspensa no mesmo instante em que a dívida congela (não no fechamento).
      const suspensions = await this.impound.listDailySuspensions(input.tenantId, input.processId);
      await this.impound.closeDailySuspension(input.tenantId, input.processId, auctionSuspensionEnd(saleStopAt, suspensions));
      await this.impound.applyTransition({
        tenantId: input.tenantId,
        processId: input.processId,
        expectedFrom: input.expectedFrom,
        to: "AUCTIONED",
        setEnteredAt: false,
        setFrozenAt: true,
        freezeAt: saleStopAt,
        event: { type: "AUCTION_SOLD", payload: buildAuctionSoldEventPayload(attempt, soldAmount, maskEdictReference(input.saleNoteReference)), occurredAt: input.occurredAt, actorId: input.actorId },
      });
    } catch (error) {
      if (input.winner) this.winners.discardNewSale(input.tenantId, attempt.id);
      throw error;
    }
    this.attempts.push(attempt);
    return { attempt, created: true, status: "AUCTIONED", frozenAt: saleStopAt };
  }

  // CONSUMAÇÃO (AUCTIONED→AUCTION_CLOSED): a confirmação de pagamento/nota é validada no serviço (guarda PURA — sem
  // fonte persistida em 13b, o pagamento é manual/externo). O repo aplica a transição + AUCTION_CLOSED (outcome SOLD).
  async closeAuctionAtomic(input: CloseAuctionInput): Promise<AuctionStateSnapshot> {
    const process = await this.impound.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    // Só com leitor de alcance ligado: o serviço já conferiu o pátio, e aqui se repete junto da gravação.
    if (input.enforceActorYard && this.accessScopes) {
      if (!input.actorId) throw auctionLotProcessNotFound();
      const scope = await resolveEffectiveActorAccessScope(this.accessScopes, { tenantId: input.tenantId, userId: input.actorId });
      if (!canAccessRequiredYard(scope, process.yardId)) throw auctionLotProcessNotFound();
    }
    if (process.status !== input.expectedFrom) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    }
    const attempts = this.attemptsFor(input.tenantId, input.processId);
    const exceptionReason = await resolveSecondPerson(attempts, input.actorId, "self_confirmation_forbidden", input.samePerson,
      () => this.isActiveGroupManager(input.tenantId, input.actorId ?? "", input.occurredAt));
    // B-LEILAO V2 (CA-E07): com diferença pendente, o pagamento NÃO se confirma (espelha o assertNoPendingDifferenceTx do Prisma).
    if (await this.hasPendingForProcess(input.tenantId, input.processId)) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "result_difference_pending", "Payment cannot be confirmed while a result difference is pending.");
    }
    // B-LEG-M06-04 §2.2: o frozen_at já foi setado no arremate — o close NÃO recongela nem descongela; exige o do arremate.
    if (!process.frozenAt) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "auction_not_frozen_at_sale", "Process was not frozen at sale time; ensure recordSale was called first.");
    }
    const close = async (): Promise<AuctionStateSnapshot> => {
      const edictsBefore = [...this.edicts];
      try {
        this.closeLottedEdicts(input.tenantId, input.processId);
        await this.impound.applyTransition({
          tenantId: input.tenantId, processId: input.processId, expectedFrom: input.expectedFrom,
          to: "AUCTION_CLOSED", setEnteredAt: false, setFrozenAt: false,
          event: { type: "AUCTION_CLOSED", payload: buildAuctionSaleClosedEventPayload(input.roundNumber), occurredAt: input.occurredAt, actorId: input.actorId },
        });
        return { status: "AUCTION_CLOSED", attempts: this.attemptsFor(input.tenantId, input.processId), edicts: this.edictsFor(input.tenantId, input.processId) };
      } catch (error) {
        this.edicts.splice(0, this.edicts.length, ...edictsBefore);
        throw error;
      }
    };
    if (exceptionReason === null) return close();
    const soldRound = findActiveSoldRound(attempts);
    if (!input.actorId || soldRound === undefined) throw saleAuthorUnknownError();
    return this.withSamePersonException({ id: randomUUID(), tenantId: input.tenantId, processId: input.processId,
      soldRound, act: "PAYMENT_CONFIRMATION", reason: exceptionReason, actorId: input.actorId, occurredAt: input.occurredAt }, close);
  }

  // INADIMPLÊNCIA (AUCTIONED→ACTIVE_CUSTODY, art. 42): idempotente por round_number (NO_PAYMENT da rodada de reintegração).
  // Re-verifica a existência de um arremate SOLD (belt-and-suspenders) + REGISTRA NO_PAYMENT (a linha SOLD original
  // permanece imutável — I2/append-only) + STATUS_CHANGE default_reintegrated. Descongela o legado congelado (frozen_at
  // vira período LEGACY_FREEZE; a diária volta a contar no retorno à custódia).
  async findReturnReplay(tenantId: string, processId: string, requestKey: string, outcome: "NO_PAYMENT" | "DESERTED"): Promise<AuctionAttempt | undefined> {
    for (const event of await this.impound.listEvents?.(tenantId, processId) ?? []) {
      const payload = event.payload;
      if (!payload || typeof payload !== "object" || !("returnRequestKey" in payload) || payload.returnRequestKey !== requestKey || !("returnRound" in payload)) continue;
      return this.attemptsFor(tenantId, processId).find((attempt) => attempt.roundNumber === payload.returnRound && attempt.outcome === outcome);
    }
    return undefined;
  }

  async defaultAuctionAtomic(input: DefaultAuctionInput): Promise<DefaultAuctionResult> {
    const process = await this.impound.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    if (process.custodySeqHead !== input.expectedCustodySeq) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "auction_reading_stale", "A leitura do leilão mudou. Atualize a tela e tente novamente.");
    }
    const existing = this.attemptForRound(input.tenantId, input.processId, input.roundNumber);
    if (existing) {
      if (existing.outcome === "NO_PAYMENT") {
        return { attempt: existing, created: false, status: process.status };
      }
      throw new AuctionError(409, "AUCTION_CONFLICT", input.readingFromRound ? "auction_reading_stale" : "auction_round_conflict", "A rodada do leilão mudou. Atualize a tela e tente novamente.");
    }
    if (process.status !== input.expectedFrom) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    }
    const memoryDefaultRoundNotNew = input.roundNumber !== Math.max(0, ...this.attemptsFor(input.tenantId, input.processId).map((attempt) => attempt.roundNumber)) + 1;
    if (memoryDefaultRoundNotNew) throw new AuctionError(409, "AUCTION_CONFLICT", input.readingFromRound ? "auction_reading_stale" : "default_round_not_new", "A rodada do leilão mudou. Atualize a tela e tente novamente.");
    // MÉDIO-3: a SOLD EFETIVA superada (a que ainda não foi inadimplida). NO_PAYMENT amarra-se a ela via defaultedSaleRound.
    const defaultedSaleRound = findActiveSoldRound(this.attemptsFor(input.tenantId, input.processId));
    if (defaultedSaleRound === undefined) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "default_sale_missing", "Reintegration by default requires a recorded sale (SOLD) to default on (art. 42).");
    }
    const now = new Date();
    const attempt: AuctionAttempt = {
      id: randomUUID(),
      tenantId: input.tenantId,
      processId: input.processId,
      roundNumber: input.roundNumber,
      outcome: "NO_PAYMENT",
      defaultedSaleRound,
      recordedBy: input.actorId,
      createdAt: now,
      updatedAt: now,
    };
    this.attempts.push(attempt);
    await this.impound.applyTransition({
      tenantId: input.tenantId,
      processId: input.processId,
      expectedFrom: input.expectedFrom,
      to: "ACTIVE_CUSTODY",
      setEnteredAt: false,
      setFrozenAt: false,
      event: { type: "STATUS_CHANGE", payload: { from: input.expectedFrom, to: "ACTIVE_CUSTODY", reason: "default_reintegrated", returnRequestKey: input.requestKey ?? null, returnRound: input.roundNumber }, occurredAt: input.occurredAt, actorId: input.actorId },
    });
    this.closeLottedEdicts(input.tenantId, input.processId);
    await this.impound.clearLegacyFreeze(input.tenantId, input.processId, process.status);
    await this.impound.closeDailySuspension(input.tenantId, input.processId, input.occurredAt, { cancelFutureLegacyFreeze: true });
    this.closeDesertedLot(input, this.edictFor(input.tenantId, input.processId, defaultedSaleRound)?.eventId, true);
    return { attempt, created: true, status: "ACTIVE_CUSTODY" };
  }

  // RECLAMADO antes da venda (LOTTED→ACTIVE_CUSTODY, art. 26 §1º): o reason (fundamento) é validado no serviço (guarda
  // PURA). setFrozenAt=false (nunca congelou). STATUS_CHANGE reclaimed_before_sale (reason CODIFICADO na cadeia).
  async reclaimAtomic(input: ReclaimAuctionInput): Promise<AuctionStateSnapshot> {
    if (input.actorId && !this.accessScopes) {
      throw new AuctionError(503, "AUCTION_SCOPE_UNAVAILABLE", "scope_reader_unavailable", "Access scope is unavailable.");
    }
    const process = await this.impound.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    if (input.actorId) await this.assertReclaimYardScope(input.tenantId, input.actorId, process);
    return this.reclaimInMemory(input, process);
  }

  private async assertReclaimYardScope(tenantId: string, actorId: string, process: ImpoundProcess): Promise<void> {
    if (!this.accessScopes) {
      throw new AuctionError(503, "AUCTION_SCOPE_UNAVAILABLE", "scope_reader_unavailable", "Access scope is unavailable.");
    }
    const scope = await resolveActorAccessScope(this.accessScopes, { tenantId, userId: actorId });
    // Este ato de custódia exige o pátio, como o portão externo de reclaim.
    assertAuctionPickupScope(scope, { yardId: process.yardId });
  }

  private async reclaimInMemory(input: ReclaimAuctionInput, process: ImpoundProcess): Promise<AuctionStateSnapshot> {
    if (process.status !== input.expectedFrom) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    }
    const memoryReclaimSeqMatches = process.custodySeqHead === input.expectedCustodySeq;
    if (!memoryReclaimSeqMatches) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "auction_reading_stale", "The auction reading is stale; reload and retry.");
    }
    await this.impound.applyTransition({
      tenantId: input.tenantId,
      processId: input.processId,
      expectedFrom: input.expectedFrom,
      to: "ACTIVE_CUSTODY",
      setEnteredAt: false,
      setFrozenAt: false,
      event: { type: "STATUS_CHANGE", payload: { from: input.expectedFrom, to: "ACTIVE_CUSTODY", reason: "reclaimed_before_sale" }, occurredAt: input.occurredAt, actorId: input.actorId },
    });
    // A transição pode falhar. Só depois dela encerre o edital lotado e a suspensão de diárias.
    this.closeLottedEdicts(input.tenantId, input.processId);
    await this.impound.clearLegacyFreeze(input.tenantId, input.processId, process.status);
    await this.impound.closeDailySuspension(input.tenantId, input.processId, input.occurredAt, { cancelFutureLegacyFreeze: true });
    return { status: "ACTIVE_CUSTODY", attempts: this.attemptsFor(input.tenantId, input.processId), edicts: this.edictsFor(input.tenantId, input.processId) };
  }

  async desertAfterLotAtomic(input: DesertAfterLotInput): Promise<AuctionStateSnapshot> {
    const desertProcess = await this.impound.findProcessById(input.tenantId, input.processId);
    if (!desertProcess) throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    if (desertProcess.status !== input.expectedFrom) throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    const memoryDesertSeqMatches = desertProcess.custodySeqHead === input.expectedCustodySeq;
    if (!memoryDesertSeqMatches) throw new AuctionError(409, "AUCTION_CONFLICT", "auction_reading_stale", "The auction reading is stale; reload and retry.");
    const memoryDesertLottedRound = this.edictsFor(input.tenantId, input.processId).find((edict) => edict.status === "LOTTED")?.roundNumber;
    const memoryDesertRoundIsLotted = memoryDesertLottedRound === input.roundNumber;
    if (!memoryDesertRoundIsLotted) throw new AuctionError(409, "AUCTION_CONFLICT", input.readingFromRound ? "auction_reading_stale" : "deserted_round_not_lotted", "A rodada do leilão mudou. Atualize a tela e tente novamente.");
    const memoryDesertRoundHasResult = this.attemptsFor(input.tenantId, input.processId).some((attempt) => attempt.roundNumber === input.roundNumber);
    if (memoryDesertRoundHasResult) throw new AuctionError(409, "AUCTION_CONFLICT", "deserted_round_has_result", "The lotted round already has a recorded outcome.");
    const now = new Date();
    const attempt: AuctionAttempt = {
      id: randomUUID(), tenantId: input.tenantId, processId: input.processId, roundNumber: input.roundNumber,
      outcome: "DESERTED", notes: input.notes, recordedBy: input.actorId, createdAt: now, updatedAt: now,
    };
    this.attempts.push(attempt);
    const lottedEdict = this.edictFor(input.tenantId, input.processId, input.roundNumber);
    this.closeLottedEdicts(input.tenantId, input.processId);
    await this.impound.appendEvent({
      tenantId: input.tenantId,
      processId: input.processId,
      event: { type: "AUCTION_CLOSED", payload: buildAuctionClosedEventPayload(attempt, maskEdictReference(lottedEdict?.edictReference)), occurredAt: input.occurredAt, actorId: input.actorId },
    });
    await this.impound.clearLegacyFreeze(input.tenantId, input.processId);
    const memoryDesertClosedAt = input.occurredAt;
    await this.impound.closeDailySuspension(input.tenantId, input.processId, memoryDesertClosedAt);
    await this.impound.applyTransition({
      tenantId: input.tenantId,
      processId: input.processId,
      expectedFrom: input.expectedFrom,
      to: "ACTIVE_CUSTODY",
      setEnteredAt: false,
      setFrozenAt: false,
      event: { type: "STATUS_CHANGE", payload: { from: input.expectedFrom, to: "ACTIVE_CUSTODY", reason: "deserted_after_lot", returnRequestKey: input.requestKey ?? null, returnRound: input.roundNumber }, occurredAt: input.occurredAt, actorId: input.actorId },
    });
    this.closeDesertedLot(input, lottedEdict?.eventId);
    return { status: "ACTIVE_CUSTODY", attempts: this.attemptsFor(input.tenantId, input.processId), edicts: this.edictsFor(input.tenantId, input.processId) };
  }

  private closeDesertedLot(input: RecordAttemptInput | DesertAfterLotInput | DefaultAuctionInput, eventId: string | undefined, allEvents = false): void {
    this.eventRepository?.closeDesertedLot(input, eventId, allEvents);
    for (const lot of this.lotsById.values()) {
      if (lotMatchesDesertedResult(lot, input, eventId, allEvents)) markLotDeserted(lot, input);
    }
  }

  async relotAtomic(input: RelotForResaleInput): Promise<AuctionStateSnapshot> {
    const relotProcess = await this.impound.findProcessById(input.tenantId, input.processId);
    if (!relotProcess) throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    if (relotProcess.status !== input.expectedFrom) throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    const memoryRelotSeqMatches = relotProcess.custodySeqHead === input.expectedCustodySeq;
    if (!memoryRelotSeqMatches) throw new AuctionError(409, "AUCTION_CONFLICT", "auction_reading_stale", "The auction reading is stale; reload and retry.");
    const attempts = this.attemptsFor(input.tenantId, input.processId);
    if (!isResalePending(relotProcess.status, attempts, this.edictsFor(input.tenantId, input.processId))) throw new AuctionError(409, "AUCTION_CONFLICT", "resale_not_pending", "This vehicle is not pending resale.");
    if (isRoundNotNew(attempts, input.roundNumber)) throw new AuctionError(409, "AUCTION_CONFLICT", "resale_round_not_new", "A resale must use a round newer than every recorded outcome.");
    const edict = this.edictFor(input.tenantId, input.processId, input.roundNumber);
    if (!edict || !isEdictComplete(edict)) throw new AuctionError(409, "AUCTION_GUARD_FAILED", "lot_edict_incomplete", "Lotting requires a complete round edict.");
    if (edict.classification !== "CONSERVED") throw new AuctionError(409, "AUCTION_GUARD_FAILED", "prep_classification_not_conserved", "Lotting requires a conserved vehicle.");
    if (!isPositiveMoney(edict.appraisalAmount)) throw new AuctionError(409, "AUCTION_GUARD_FAILED", "prep_appraisal_missing", "Lotting requires an appraisal.");
    if (!isPositiveMoney(edict.minBidAmount)) throw new AuctionError(409, "AUCTION_GUARD_FAILED", "lot_min_bid_missing", "Lotting requires a minimum bid.");
    this.markLottedEdict(input.tenantId, input.processId, input.roundNumber);
    await this.impound.appendEvent({
      tenantId: input.tenantId,
      processId: input.processId,
      event: {
        type: "AUCTION_LOTTED",
        payload: buildAuctionLotEventPayload(edict),
        occurredAt: input.occurredAt,
        actorId: input.actorId,
      },
    });
    return this.getState(input.tenantId, input.processId) as Promise<AuctionStateSnapshot>;
  }


  async withdrawSettledAtomic(input: WithdrawSettledInput): Promise<WithdrawSettledSnapshot> {
    const process = await this.impound.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    if (process.status !== input.expectedFrom) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    }
    if (findActiveSoldRound(this.attemptsFor(input.tenantId, input.processId)) !== undefined) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_already_sold", "An effective auction sale cannot be withdrawn.");
    }
    await this.impound.applyTransition({
      tenantId: input.tenantId,
      processId: input.processId,
      expectedFrom: input.expectedFrom,
      to: "ACTIVE_CUSTODY",
      setEnteredAt: false,
      setFrozenAt: false,
      event: { type: "STATUS_CHANGE", payload: { from: input.expectedFrom, to: "ACTIVE_CUSTODY", reason: "settled_before_auction" }, occurredAt: input.occurredAt, actorId: input.actorId },
    });
    await this.impound.closeDailySuspension(input.tenantId, input.processId, input.occurredAt);
    // B-LEI-RETIRADA-QUITADO — a retirada à mão também marca o lote.
    const withdrawnLotIds = this.markActiveLotsWithdrawn(input.tenantId, input.processId, input.actorId, input.occurredAt);
    return { status: "ACTIVE_CUSTODY", attempts: this.attemptsFor(input.tenantId, input.processId), edicts: this.edictsFor(input.tenantId, input.processId), withdrawnLotIds };
  }

  // B-LEI-RETIRADA-QUITADO — porta da quitação (memória). Espelha a situação: em AUCTION_ELIGIBLE/AUCTION_PREP
  // devolve à custódia; caso contrário só marca os lotes ativos. Nunca abre segunda transação (não há, em memória).
  captureSettlementLots(tenantId: string, processId: string): () => void {
    const saved = [...this.lotsById].filter(([, lot]) => lot.tenantId === tenantId && lot.processId === processId);
    const restoreEventLots = this.eventRepository?.captureSettlementLots?.(tenantId, processId);
    return () => {
      for (const [id, lot] of saved) this.lotsById.set(id, lot);
      restoreEventLots?.();
    };
  }

  async withdrawAfterFullSettlementAtomic(input: { tenantId: string; processId: string; actorId?: string; occurredAt: Date }): Promise<{ withdrawn: boolean; lotIds: readonly string[] }> {
    const process = await this.impound.findProcessById(input.tenantId, input.processId);
    if (!process) return { withdrawn: false, lotIds: [] };
    // Arremate vigente (não superado por inadimplência): o lote fica como está — espelha o repositório Prisma.
    if (findActiveSoldRound(this.attemptsFor(input.tenantId, input.processId)) !== undefined) return { withdrawn: false, lotIds: [] };
    const isAuctionSituation = process.status === "AUCTION_ELIGIBLE" || process.status === "AUCTION_PREP";
    if (isAuctionSituation) {
      await this.impound.applyTransition({
        tenantId: input.tenantId,
        processId: input.processId,
        expectedFrom: process.status as ImpoundStatus,
        to: "ACTIVE_CUSTODY",
        setEnteredAt: false,
        setFrozenAt: false,
        event: { type: "STATUS_CHANGE", payload: { from: process.status, to: "ACTIVE_CUSTODY", reason: "settled_before_auction" }, occurredAt: input.occurredAt, actorId: input.actorId },
      });
      await this.impound.closeDailySuspension(input.tenantId, input.processId, input.occurredAt);
    }
    const lotIds = this.markActiveLotsWithdrawn(input.tenantId, input.processId, input.actorId, input.occurredAt);
    return { withdrawn: lotIds.length > 0, lotIds };
  }

  // B-LEI-RETIRADA-QUITADO — marca (PLANNED e não retirado) nos dois stores de memória.
  private markActiveLotsWithdrawn(tenantId: string, processId: string, actorId: string | undefined, occurredAt: Date): string[] {
    const fromEvents = this.eventRepository?.withdrawActiveLotsForProcess?.(tenantId, processId, actorId, occurredAt) ?? [];
    const fromOwn: string[] = [];
    for (const [id, lot] of this.lotsById) {
      if (lot.tenantId === tenantId && lot.processId === processId && lot.status === "PLANNED" && !lot.withdrawnAt) {
        this.lotsById.set(id, { ...lot, withdrawnAt: occurredAt, withdrawReason: "owner_settled_before_auction", withdrawnBy: actorId, updatedAt: occurredAt });
        fromOwn.push(id);
      }
    }
    return [...new Set([...fromEvents, ...fromOwn])];
  }

  async assertRecyclingAllowed(tenantId: string, processId: string, _from: ImpoundStatus): Promise<void> {
    const restrictions = (await this.impound.listLegalRestrictions?.(tenantId, processId)) ?? [];
    if (restrictions.some((restriction) => isActiveRenajud(restriction, new Date()))) throw physicalExitBlockedError("DIRECT_RECYCLING");
  }

  async thawLegacyFreezeAtomic(tenantId: string, processId: string, onlyFrom?: ImpoundStatus): Promise<boolean> {
    if (onlyFrom && (await this.impound.findProcessById(tenantId, processId))?.status !== onlyFrom) return false;
    return this.impound.clearLegacyFreeze(tenantId, processId);
  }

  // B-GRV-LEILAO-SEGREGACAO — olha os lotes semeados por teste e os do repositório de eventos ligado por composição.
  async findActiveLotInEvent(tenantId: string, eventId: string, ref: AuctionEventLotRef): Promise<AuctionLotRecord | undefined> {
    if (!ref.lotId && !ref.processId) return undefined;
    const fromEvents = await this.eventRepository?.listLots(tenantId, eventId, 0, Number.MAX_SAFE_INTEGER);
    return [...this.lotsById.values(), ...(fromEvents?.items ?? []).map((item) => item.lot)].find((lot) =>
      lot.tenantId === tenantId && lot.eventId === eventId && (lot.status === "PLANNED" || ref.includeClosed && lot.status === "CANCELLED" && lot.closeReason === "DESERTED") && !lot.withdrawnAt
      && (ref.lotId === undefined || lot.id === ref.lotId) && (ref.processId === undefined || lot.processId === ref.processId));
  }

  // B-LEG-M06-04 — in-memory getLotById (delega ao store local ou ao eventRepository)
  async getLotById(tenantId: string, eventId: string, lotId: string): Promise<AuctionLotRecord | undefined> {
    const lot = this.lotsById.get(lotId);
    if (lot && lot.tenantId === tenantId && lot.eventId === eventId) return lot;
    return this.eventRepository?.getLotById(tenantId, eventId, lotId);
  }

  // B-LEG-M06-04 — in-memory withdrawLotAtomic
  async withdrawLotAtomic(input: WithdrawAuctionLotInput): Promise<AuctionLotRecord> {
    if (!this.accessScopes) {
      throw new AuctionError(503, "AUCTION_SCOPE_UNAVAILABLE", "scope_reader_unavailable", "Access scope is unavailable.");
    }
    if (!input.actorId) throw auctionLotNotFound();
    const process = await this.impound.findProcessById(input.tenantId, input.processId);
    if (!process) throw auctionLotNotFound();
    const scope = await resolveEffectiveActorAccessScope(this.accessScopes, { tenantId: input.tenantId, userId: input.actorId });
    if (!canAccessRequiredYard(scope, process.yardId)) throw auctionLotNotFound();
    const lot = await this.getLotById(input.tenantId, input.eventId, input.lotId);
    if (!lot || lot.tenantId !== input.tenantId || lot.eventId !== input.eventId || lot.processId !== input.processId) {
      throw auctionLotNotFound();
    }
    if (lot.withdrawnAt || lot.closedAt) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "lot_already_withdrawn", "This lot was already withdrawn.");
    }
    if (process.status !== input.expectedProcessStatus) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    }
    const updated: AuctionLotRecord = {
      ...lot, withdrawnAt: input.occurredAt, withdrawReason: input.reason,
      withdrawnBy: input.actorId, updatedAt: input.occurredAt,
    };
    // A marcação é preparada antes de devolver e publicada só quando a devolução termina.
    if (input.reclaimExpectedCustodySeq !== undefined) {
      await this.reclaimInMemory({
        tenantId: input.tenantId,
        processId: input.processId,
        expectedFrom: "LOTTED",
        expectedCustodySeq: input.reclaimExpectedCustodySeq,
        actorId: input.actorId,
        occurredAt: input.occurredAt,
      }, process);
    }
    if (this.lotsById.has(input.lotId)) this.lotsById.set(input.lotId, updated);
    else Object.assign(lot, updated);
    return updated;
  }

  // B-LEILAO-ENVIO-E-RETORNO (V2) — proposta pendente por processo e rodada, com decisão do conjunto integrada
  // à custódia e ao razão. O PostgreSQL prova a transação real e a memória exercita as regras do ato.
  private readonly resultDifferences: Array<{ -readonly [K in keyof AuctionResultDifferenceRecord]: AuctionResultDifferenceRecord[K] }> = [];

  async createPending(proposal: AuctionResultDifferenceProposal): Promise<AuctionResultDifferenceRecord> {
    const pending = this.resultDifferences.find((row) => row.tenantId === proposal.tenantId && row.processId === proposal.processId
      && row.roundNumber === proposal.roundNumber && row.status === "PENDING");
    if (pending) return pending;
    const now = proposal.proposedAt;
    const record = {
      id: randomUUID(), tenantId: proposal.tenantId, eventId: proposal.eventId, processId: proposal.processId,
      roundNumber: proposal.roundNumber, importId: proposal.importId, importRowNumber: proposal.importRowNumber,
      savedOutcome: proposal.saved.outcome, savedSoldAmount: proposal.saved.soldAmount, savedWinnerRef: proposal.saved.winnerRef,
      savedSaleNoteReference: proposal.saved.saleNoteReference,
      proposedOutcome: proposal.proposed.outcome, proposedSoldAmount: proposal.proposed.soldAmount,
      proposedWinnerRef: proposal.proposed.winnerRef, proposedSaleNoteReference: proposal.proposed.saleNoteReference,
      changedFields: [...proposal.changedFields], status: "PENDING" as const, proposedBy: proposal.proposedBy,
      proposedAt: now, decidedBy: undefined, decidedAt: undefined, decisionReason: undefined, samePersonReason: undefined,
    };
    this.resultDifferences.push(record);
    return record;
  }

  async listPendingByEvent(tenantId: string, eventId: string): Promise<readonly AuctionResultDifferenceRecord[]> {
    return this.resultDifferences
      .filter((row) => row.tenantId === tenantId && row.eventId === eventId && row.status === "PENDING")
      .sort((left, right) => left.processId.localeCompare(right.processId) || left.roundNumber - right.roundNumber);
  }

  async listByIds(tenantId: string, ids: readonly string[]): Promise<readonly AuctionResultDifferenceRecord[]> {
    const wanted = new Set(ids);
    return this.resultDifferences
      .filter((row) => row.tenantId === tenantId && wanted.has(row.id))
      .sort((left, right) => left.processId.localeCompare(right.processId) || left.roundNumber - right.roundNumber);
  }

  async hasPendingForProcess(tenantId: string, processId: string): Promise<boolean> {
    return this.resultDifferences.some((row) => row.tenantId === tenantId && row.processId === processId && row.status === "PENDING");
  }

  async decideAllTx(ordered: readonly AuctionResultDifferenceRecord[], decision: AuctionResultDifferenceDecision): Promise<void> {
    const rows = [...ordered].sort((left, right) => left.processId.localeCompare(right.processId) || left.roundNumber - right.roundNumber);
    const tenantId = rows[0]?.tenantId;
    if (!tenantId) return;
    // A unidade de custódia em memória restaura a cadeia e o razão na exceção. Mantém todas as
    // travas até o conjunto terminar; as tentativas e as decisões só são publicadas no sucesso.
    const run = this.impound.runEntryCorrection?.bind(this.impound);
    if (!run) throw new Error("auction_result_difference_transaction_unavailable");
    const processIds = [...new Set(rows.map((row) => row.processId))];
    const lockFrom = (index: number): Promise<void> => run(tenantId, processIds[index]!, (scope) =>
      index + 1 < processIds.length ? lockFrom(index + 1) : this.decideResultDifferencesInMemory(rows, decision, scope));
    await lockFrom(0);
  }

  private async decideResultDifferencesInMemory(
    rows: readonly AuctionResultDifferenceRecord[], decision: AuctionResultDifferenceDecision, scope: EntryCorrectionScope,
  ): Promise<void> {
    const pending = rows.map((difference) => {
      const stored = this.resultDifferences.find((row) => row.id === difference.id);
      if (!stored || stored.status !== "PENDING") {
        throw new AuctionError(409, "AUCTION_CONFLICT", "result_difference_not_pending", "The result difference was already decided; reload and retry.");
      }
      return stored;
    });

    const updates = new Map<number, AuctionAttempt>();
    if (decision.decision === "confirm") {
      for (const difference of pending) {
        const index = this.attempts.findIndex((attempt) => attempt.tenantId === difference.tenantId
          && attempt.processId === difference.processId && attempt.roundNumber === difference.roundNumber);
        const attempt = this.attempts[index];
        if (!attempt || attempt.outcome !== difference.savedOutcome || attempt.soldAmount !== (difference.savedSoldAmount ?? undefined)
          || attempt.winnerRef !== (difference.savedWinnerRef ?? undefined)
          || attempt.saleNoteReference !== (difference.savedSaleNoteReference ?? undefined)) {
          throw new AuctionError(409, "AUCTION_CONFLICT", "result_difference_stale", "The recorded result changed since the proposal; resend the sheet.");
        }
        updates.set(index, await this.correctResultInMemory(attempt, difference, decision, scope));
      }
    }

    for (const [index, attempt] of updates) this.attempts[index] = attempt;
    for (const stored of pending) {
      stored.status = decision.decision === "confirm" ? "CONFIRMED" : "REJECTED";
      stored.decidedBy = decision.actorId;
      stored.decidedAt = decision.occurredAt;
      stored.decisionReason = decision.reason;
      stored.samePersonReason = decision.samePersonReason;
    }
  }

  private async correctResultInMemory(
    attempt: AuctionAttempt, difference: AuctionResultDifferenceRecord, decision: AuctionResultDifferenceDecision, scope: EntryCorrectionScope,
  ): Promise<AuctionAttempt> {
    const { tenantId, processId, roundNumber } = difference;
    const from = attempt.outcome;
    const to = difference.proposedOutcome;
    if (to !== "SOLD" && !(from === "SOLD" && to === "DESERTED")) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "result_difference_unsupported", "This correction is not supported; resend the sheet.");
    }
    const process = await this.impound.findProcessById(tenantId, processId);
    if (!process) throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    if (from === "SOLD" && to === "DESERTED" && process.status !== "AUCTIONED" && process.status !== "AUCTION_CLOSED") {
      throw new AuctionError(409, "AUCTION_CONFLICT", "vehicle_moved_on", "The vehicle moved on; the correction cannot be confirmed.");
    }
    const event = {
      type: "AUCTION_RESULT_CORRECTED" as const,
      payload: {
        round: roundNumber, difference_id: difference.id, changed: [...difference.changedFields],
        from: { outcome: from, sold_amount: difference.savedSoldAmount ?? null },
        to: { outcome: to, sold_amount: difference.proposedSoldAmount ?? null },
        reason: decision.reason,
      },
      occurredAt: decision.occurredAt,
      actorId: decision.actorId,
    };
    const chargeInput = { tenantId, processId, roundNumber, expectedFrom: process.status, occurredAt: decision.occurredAt, actorId: decision.actorId };
    let auctionedOn = attempt.auctionedOn;
    if (from !== "SOLD" && to === "SOLD") {
      const statusAllowsSale = process.status === "LOTTED" || (from === "DESERTED" && process.status === "ACTIVE_CUSTODY");
      const activeLot = await this.eventRepository?.findActiveLotForProcess(tenantId, processId);
      const otherLot = [...this.lotsById.values()].some((lot) => lot.tenantId === tenantId && lot.processId === processId
        && lot.eventId !== difference.eventId && lot.status === "PLANNED" && !lot.withdrawnAt);
      if (!statusAllowsSale || process.frozenAt || otherLot || (activeLot && activeLot.eventId !== difference.eventId)
        || this.attemptsFor(tenantId, processId).some((row) => row.roundNumber > roundNumber)
        || await this.hasActiveReleaseCheck(tenantId, processId)) {
        throw new AuctionError(409, "AUCTION_CONFLICT", "vehicle_moved_on", "The vehicle moved on; the correction cannot be confirmed.");
      }
      const calendar = await this.getSaleCalendar(tenantId, processId, difference.eventId);
      auctionedOn ??= calendar.eventDate;
      if (!auctionedOn) {
        throw new AuctionError(409, "AUCTION_CONFLICT", "vehicle_moved_on", "The auction day is unknown; the correction cannot be confirmed.");
      }
      // Corrigir para vendido também registra uma venda: vale a mesma conferência do prazo legal.
      const dateCheck = await this.checkAuctionDate(tenantId, processId, auctionedOn);
      refuseAuctionDate(dateCheck.reasons.length ? [dateCheck] : []);
      const stop = auctionDailyStop({ auctionOn: auctionedOn, timezone: calendar.timezone });
      const billing = this.saleCharges;
      if (!billing) throw saleDailiesUnpostable();
      const context = await billing.repository.loadAccrualContext(tenantId, processId);
      assertSaleChargeContext(context);
      const excess = await auctionDailiesAfterStop(billing.repository, chargeInput, stop, context);
      await reverseAuctionDailies(billing.repository, chargeInput, excess, () => assertMemoryFiscalRito(tenantId, processId));
      assertSaleDailiesAccrued(await billing.accrue(tenantId, processId, stop, decision.actorId));
      await this.impound.applyTransition({ ...chargeInput, to: "AUCTIONED", setEnteredAt: false, setFrozenAt: true, freezeAt: stop, event });
    } else if (to === "DESERTED") {
      await this.impound.applyTransition({ ...chargeInput, to: "LOTTED", setEnteredAt: false, setFrozenAt: false, event });
      if (process.frozenAt) {
        const hadOpenSuspension = (await this.impound.listDailySuspensions(tenantId, processId)).some((period) => !period.to);
        // O descongelamento compartilhado pode abrir um período legado. A correção remove o
        // corte da venda, por isso encerra esse período no instante em que ele foi criado.
        const thawed = await this.impound.clearLegacyFreeze(tenantId, processId);
        if (thawed && !hadOpenSuspension) await this.impound.closeDailySuspension(tenantId, processId, process.frozenAt);
      }
      // Venda encerrada que reabre solta a data presa da cobrança; as diárias se acertam da data presa para a corrigida.
      if (process.billingEntryLockedAt) {
        await this.impound.releaseBillingEntry!(tenantId, processId);
        await scope.reconcileDailyAccrual({ tenantId, processId, actorId: decision.actorId, previousEnteredAt: process.billingEnteredAt });
      }
      const billing = this.saleCharges;
      if (!billing) throw saleDailiesUnpostable();
      assertSaleDailiesAccrued(await billing.accrue(tenantId, processId, decision.occurredAt, decision.actorId));
    } else {
      await this.impound.appendEvent({ tenantId, processId, event });
    }
    return {
      ...attempt, outcome: to, auctionedOn,
      soldAmount: to === "SOLD" ? difference.proposedSoldAmount ?? undefined : undefined,
      winnerRef: to === "SOLD" ? difference.proposedWinnerRef ?? undefined : undefined,
      saleNoteReference: to === "SOLD" ? difference.proposedSaleNoteReference ?? undefined : undefined,
      updatedAt: decision.occurredAt,
    };
  }

  async listResultImports(tenantId: string, eventId: string, limit: number, offset: number): Promise<readonly import("./auction.types.js").AuctionResultImportHistoryItem[]> {
    return [...this.resultImports.values()]
      .filter((row) => row.tenantId === tenantId && row.eventId === eventId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id))
      .slice(offset, offset + limit)
      .map(({ id, rowCount, appliedCount, replayedCount, rejectedCount, status, createdAt }) =>
        ({ id, rowCount, appliedCount, replayedCount, rejectedCount, status, createdAt }));
  }

  // B-LEG-M06-04 — in-memory getResultImportBySha256
  async getResultImportBySha256(tenantId: string, eventId: string, fileSha256: string): Promise<AuctionResultImportRecord | undefined> {
    for (const record of this.resultImports.values()) {
      if (record.tenantId === tenantId && record.eventId === eventId && record.fileSha256 === fileSha256) return record;
    }
    return undefined;
  }

  // B-LEG-M06-04 — in-memory createResultImport (batch)
  async createResultImport(record: AuctionResultImportRecord): Promise<void> {
    this.resultImports.set(record.id, record);
  }

  // B-LEG-M06-04 — in-memory saveResultImport (compat; alias de createResultImport)
  async saveResultImport(record: AuctionResultImportRecord): Promise<void> {
    this.resultImports.set(record.id, record);
  }

  // B-LEG-M06-04 — in-memory listResultImportRows
  async listResultImportRows(tenantId: string, importId: string): Promise<readonly AuctionResultImportRowRecord[]> {
    return [...this.resultImportRows.values()]
      .filter((row) => row.tenantId === tenantId && row.importId === importId)
      .sort((left, right) => left.rowNumber - right.rowNumber);
  }

  // B-LEG-M06-04 — in-memory saveResultImportRow (upsert por row_number)
  async saveResultImportRow(record: AuctionResultImportRowRecord): Promise<void> {
    const key = `${record.importId}:${record.rowNumber}`;
    this.resultImportRows.set(key, record);
  }

  // B-LEG-M06-04 — in-memory finalizeResultImport (contagens derivadas dos recibos)
  async finalizeResultImport(input: { tenantId: string; importId: string; status: "PROCESSING" | "COMPLETE" | "PARTIAL" | "INTERRUPTED"; appliedCount: number; replayedCount: number; rejectedCount: number }): Promise<void> {
    const existing = this.resultImports.get(input.importId);
    if (!existing) return;
    this.resultImports.set(input.importId, {
      ...existing,
      status: input.status,
      appliedCount: input.appliedCount,
      replayedCount: input.replayedCount,
      rejectedCount: input.rejectedCount,
      updatedAt: new Date(),
    });
  }

  // Test-only helpers for B-LEG-M06-04
  addLotForTests(lot: AuctionLotRecord): void { this.lotsById.set(lot.id, lot); }
  addResultImportForTests(record: AuctionResultImportRecord): void { this.resultImports.set(record.id, record); }

  // ── helpers ─────────────────────────────────────────────────────────────────────────────────────────────────
  // ── B-LEG-M06-05a — retirada física (memória espelha o Prisma; corrida/atomicidade reais no -db) ──
  private pickupDeps?: MemoryAuctionPickupDeps;
  private readonly pickupAuthorizations: AuctionPickupAuthorizationRecord[] = [];
  private readonly pickupRevocations: (AuctionPickupRevocationRecord & { readonly tenantId: string; readonly processId: string })[] = [];
  private readonly pickups: AuctionPickupRecord[] = [];
  setPickupDeps(deps: MemoryAuctionPickupDeps): void { this.pickupDeps = deps; }
  // Semente de teste: rodada já registrada (a venda efetiva que a retirada exige), sem refazer o certame inteiro.
  seedAttemptForTests(attempt: AuctionAttempt): void { this.attempts.push(attempt); }

  private requirePickupDeps(): MemoryAuctionPickupDeps {
    if (!this.pickupDeps) throw new Error("auction_pickup_memory_deps_missing");
    return this.pickupDeps;
  }

  private currentPickupAuthorization(tenantId: string, processId: string): AuctionPickupAuthorizationRecord | undefined {
    const chain = this.pickupAuthorizations.filter((row) => row.tenantId === tenantId && row.processId === processId);
    return chain.find((row) => !chain.some((other) => other.supersedesId === row.id));
  }

  private async lockedPickupProcess(tenantId: string, processId: string, scope: EffectiveUserAccessScope | undefined) {
    const process = await this.impound.findProcessById(tenantId, processId);
    if (!process) throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    assertAuctionPickupScope(scope ?? NO_PICKUP_SCOPE, process);
    return process;
  }

  private async assertPickupSaleConsummated(tenantId: string, processId: string, actorId: string, process: { readonly status: string; readonly frozenAt?: Date }, samePerson: SamePersonRequest | undefined, occurredAt: Date): Promise<{ soldRound: number; exceptionReason: string | null }> {
    if (process.status !== "AUCTION_CLOSED") throw pickupError(409, "pickup_requires_auction_closed");
    const attempts = this.attemptsFor(tenantId, processId);
    const soldRound = findActiveSoldRound(attempts);
    if (soldRound === undefined) throw pickupError(409, "pickup_sale_missing");
    if (!process.frozenAt) throw pickupError(409, "pickup_payment_unconfirmed");
    assertWinnerRecorderIsDifferent(await this.getSaleWinner(tenantId, processId), actorId);
    const exceptionReason = await resolveSecondPerson(attempts, actorId, "self_pickup_forbidden", samePerson,
      () => this.isActiveGroupManager(tenantId, actorId, occurredAt));
    return { soldRound, exceptionReason };
  }

  private async buildPickupAuthorization(
    input: { tenantId: string; processId: string; actorId: string; fields: AuctionPickupAuthorizationFields; occurredAt: Date },
    soldRound: number,
    supersedesId: string | null,
    authorizationId = randomUUID(),
  ): Promise<AuctionPickupAuthorizationRecord> {
    const deps = this.requirePickupDeps();
    const winner = assertPickupParty(await deps.findParty(input.tenantId, input.fields.winnerPartyId));
    const collector = assertPickupParty(await deps.findParty(input.tenantId, input.fields.collectorPartyId));
    assertPickupCollectorDocument(collector);
    assertWinnerMatchesAuthorization(await this.getSaleWinner(input.tenantId, input.processId), input.fields.winnerPartyId);
    const activeWinners = await deps.findActiveRoles(input.tenantId, input.processId, "AUCTION_WINNER");
    if (activeWinners.some((role) => role.partyId !== winner.id)) throw pickupError(409, "pickup_winner_mismatch");
    const winnerRole = activeWinners[0] ?? await deps.createRole({ tenantId: input.tenantId, processId: input.processId, partyId: winner.id, role: "AUCTION_WINNER", snapshot: deps.snapshotOf(winner, { recordedAt: input.occurredAt }), source: "AUCTION_PICKUP", actorId: input.actorId });
    let collectorRole = winnerRole;
    if (collector.id !== winner.id) {
      const recipients = (await deps.findActiveRoles(input.tenantId, input.processId, "RECIPIENT")).filter((role) => role.partyId === collector.id);
      collectorRole = recipients[0] ?? await deps.createRole({ tenantId: input.tenantId, processId: input.processId, partyId: collector.id, role: "RECIPIENT", snapshot: deps.snapshotOf(collector, { authorization: input.fields.authorizationDocumentReference ?? undefined, recordedAt: input.occurredAt }), source: "AUCTION_PICKUP", actorId: input.actorId });
    }
    const restrictions = await deps.listLegalRestrictions(input.tenantId, input.processId);
    return {
      ...input.fields,
      id: authorizationId,
      tenantId: input.tenantId,
      processId: input.processId,
      soldRound,
      winnerRoleId: winnerRole.id,
      collectorRoleId: collectorRole.id,
      partySnapshot: {
        version: 1,
        winner: deps.snapshotOf(winner, { recordedAt: input.occurredAt }),
        collector: deps.snapshotOf(collector, { authorization: input.fields.authorizationDocumentReference ?? undefined, recordedAt: input.occurredAt }),
        relationship: input.fields.collectorRelationship,
      },
      restrictionAlerts: buildPickupRestrictionAlerts(restrictions, input.occurredAt),
      supersedesId,
      authorizedAt: input.occurredAt,
      authorizedBy: input.actorId,
      termTemplateVersion: AUCTION_PICKUP_TERM_TEMPLATE_VERSION,
    };
  }

  async authorizeAuctionPickupAtomic(input: AuthorizeAuctionPickupInput): Promise<AuthorizeAuctionPickupResult> {
    const process = await this.lockedPickupProcess(input.tenantId, input.processId, input.scope);
    const current = this.currentPickupAuthorization(input.tenantId, input.processId);
    if (current) {
      const root = this.pickupAuthorizations.find((row) => row.tenantId === input.tenantId && row.processId === input.processId && row.supersedesId === null);
      if (root && samePickupAuthorizationFields(root, input.fields)) return { authorization: root, created: false };
      throw pickupError(409, "pickup_authorization_conflict");
    }
    const { soldRound, exceptionReason } = await this.assertPickupSaleConsummated(input.tenantId, input.processId, input.actorId, process, input.samePerson, input.occurredAt);
    const work = async (): Promise<AuthorizeAuctionPickupResult> => {
      const authorization = await this.buildPickupAuthorization(input, soldRound, null);
      this.pickupAuthorizations.push(authorization);
      return { authorization, created: true };
    };
    if (exceptionReason === null) return work();
    return this.withSamePersonException({ id: randomUUID(), tenantId: input.tenantId, processId: input.processId, soldRound, act: "PICKUP_AUTHORIZATION", reason: exceptionReason, actorId: input.actorId, occurredAt: input.occurredAt }, work);
  }

  async recordAuctionPickupAtomic(input: RecordAuctionPickupInput): Promise<RecordAuctionPickupResult> {
    const { getMemoryImpoundDocumentRepositoryForTests } = await import("../impound/impound.document.service.js");
    const documents = getMemoryImpoundDocumentRepositoryForTests();
    const deps = this.requirePickupDeps();
    const process = await this.lockedPickupProcess(input.tenantId, input.processId, input.scope);
    const existing = this.pickups.find((row) => row.tenantId === input.tenantId && row.processId === input.processId);
    if (existing) return { pickup: existing, created: false };
    const authorization = this.currentPickupAuthorization(input.tenantId, input.processId);
    if (!authorization) throw pickupError(409, "pickup_authorization_missing");
    const { soldRound, exceptionReason } = await this.assertPickupSaleConsummated(input.tenantId, input.processId, input.actorId, process, input.samePerson, input.occurredAt);
    assertWinnerMatchesAuthorization(await this.getSaleWinner(input.tenantId, input.processId), authorization.winnerPartyId);
    assertPickupRoleBinding(await deps.findRoleById(input.tenantId, authorization.winnerRoleId), { processId: input.processId, partyId: authorization.winnerPartyId, roles: ["AUCTION_WINNER"] });
    assertPickupRoleBinding(await deps.findRoleById(input.tenantId, authorization.collectorRoleId), { processId: input.processId, partyId: authorization.collectorPartyId, roles: ["AUCTION_WINNER", "RECIPIENT"] });
    assertPickupCollectorDocument(assertPickupParty(await deps.findParty(input.tenantId, authorization.collectorPartyId)));
    if (await deps.hasActiveHold(input.tenantId, input.processId)) throw pickupError(409, "pickup_judicial_order_active");
    const decision = resolveTransition(process, "TRANSFERRED_OUT", { auctionPickup: { authorizationId: authorization.id } });
    const pickup: AuctionPickupRecord = {
      id: randomUUID(),
      tenantId: input.tenantId,
      processId: input.processId,
      authorizationId: authorization.id,
      processExitId: randomUUID(),
      pickedUpByPartyId: authorization.collectorPartyId,
      pickedUpAt: input.occurredAt,
      recordedBy: input.actorId,
      termTemplateVersion: AUCTION_PICKUP_TERM_TEMPLATE_VERSION,
    };
    const act = {
      pickupId: pickup.id,
      authorizationId: authorization.id,
      collectorPartyId: pickup.pickedUpByPartyId,
      roundNumber: authorization.soldRound,
      pickedUpAt: pickup.pickedUpAt,
    };
    const releasePayload = documents.buildReleasePayloadAtPickup(input.tenantId, input.processId, act, authorization);
    const work = async (): Promise<RecordAuctionPickupResult> => {
      await this.impound.applyTransition({
        tenantId: input.tenantId, processId: input.processId, expectedFrom: decision.from, to: decision.to,
        setEnteredAt: decision.setEnteredAt, setFrozenAt: decision.setFrozenAt,
        event: { type: "STATUS_CHANGE", payload: { from: decision.from, to: decision.to, reason: "auction_pickup", exitId: pickup.processExitId, pickupId: pickup.id }, occurredAt: input.occurredAt, actorId: input.actorId },
      });
      await deps.vacateSpots(input.tenantId, input.processId, input.actorId);
      this.pickups.push(pickup);
      documents.registerProcessForTests(input.tenantId, input.processId, { yardId: process.yardId ?? null });
      documents.createAuctionReleaseTermAtPickup(input.tenantId, input.processId, input.actorId, act, releasePayload);
      return { pickup, created: true };
    };
    if (exceptionReason === null) return work();
    return this.withSamePersonException({ id: randomUUID(), tenantId: input.tenantId, processId: input.processId, soldRound, act: "PICKUP", reason: exceptionReason, actorId: input.actorId, occurredAt: input.occurredAt }, work);
  }

  async replacePickupAuthorizationAtomic(input: ReplacePickupAuthorizationInput): Promise<PickupReplacementResult> {
    const process = await this.lockedPickupProcess(input.tenantId, input.processId, input.scope);
    const target = this.pickupAuthorizations.find((row) => row.tenantId === input.tenantId && row.processId === input.processId && row.id === input.authorizationId);
    if (!target) throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    if (this.pickups.some((row) => row.tenantId === input.tenantId && row.processId === input.processId)) {
      throw pickupReplacementError(409, "pickup_already_departed");
    }
    const previous = this.pickupRevocations.find((row) => row.tenantId === input.tenantId && row.revokedAuthorizationId === target.id);
    if (previous) {
      const successor = this.pickupAuthorizations.find((row) => row.id === previous.replacementAuthorizationId);
      if (successor && previous.revokedBy === input.actorId && previous.reason === input.reason && samePickupAuthorizationFields(successor, input.fields)) {
        return { authorization: successor, revocation: previous, created: false };
      }
      throw pickupReplacementError(409, "pickup_authorization_superseded");
    }
    if (target.authorizedBy === input.actorId) throw pickupReplacementError(403, "self_revocation_forbidden");
    const { soldRound, exceptionReason } = await this.assertPickupSaleConsummated(input.tenantId, input.processId, input.actorId, process, input.samePerson, input.occurredAt);
    const replacementId = randomUUID();
    const work = async (): Promise<PickupReplacementResult> => {
      const replacement = await this.buildPickupAuthorization(input, soldRound, target.id, replacementId);
      const revocation = { id: randomUUID(), tenantId: input.tenantId, processId: input.processId, revokedAuthorizationId: target.id, replacementAuthorizationId: replacement.id, reason: input.reason, revokedBy: input.actorId, revokedAt: input.occurredAt };
      this.pickupAuthorizations.push(replacement);
      this.pickupRevocations.push(revocation);
      return { authorization: replacement, revocation, created: true };
    };
    if (exceptionReason === null) return work();
    return this.withSamePersonException({ id: randomUUID(), tenantId: input.tenantId, processId: input.processId, soldRound, act: "PICKUP_AUTHORIZATION_REPLACEMENT", authorizationId: replacementId, reason: exceptionReason, actorId: input.actorId, occurredAt: input.occurredAt }, work);
  }

  findRecordedPickup(tenantId: string, processId: string) {
    const pickup = this.pickups.find((row) => row.tenantId === tenantId && row.processId === processId);
    if (!pickup) return undefined;
    const authorization = this.pickupAuthorizations.find((row) =>
      row.tenantId === tenantId && row.processId === processId && row.id === pickup.authorizationId);
    if (!authorization) throw new Error("auction_pickup_authorization_missing");
    return { pickup, authorization };
  }

  async getPickupState(tenantId: string, processId: string): Promise<AuctionPickupState> {
    return {
      authorization: this.currentPickupAuthorization(tenantId, processId),
      versionCount: this.pickupAuthorizations.filter((row) => row.tenantId === tenantId && row.processId === processId).length,
      pickup: this.pickups.find((row) => row.tenantId === tenantId && row.processId === processId),
    };
  }

  private edictFor(tenantId: string, processId: string, roundNumber: number): AuctionEdict | undefined {
    return this.edicts.find(
      (edict) => edict.tenantId === tenantId && edict.processId === processId && edict.roundNumber === roundNumber,
    );
  }

  private attemptForRound(tenantId: string, processId: string, roundNumber: number): AuctionAttempt | undefined {
    return this.attempts.find(
      (attempt) => attempt.tenantId === tenantId && attempt.processId === processId && attempt.roundNumber === roundNumber,
    );
  }

  // CRÍTICO-1: marca a rodada como LOTADA e demota qualquer OUTRA LOTTED do processo p/ CLOSED (no máx. 1 LOTTED).
  private markLottedEdict(tenantId: string, processId: string, roundNumber: number): void {
    for (let i = 0; i < this.edicts.length; i += 1) {
      const edict = this.edicts[i];
      if (edict.tenantId !== tenantId || edict.processId !== processId) continue;
      if (edict.roundNumber === roundNumber) {
        this.edicts[i] = { ...edict, status: "LOTTED", updatedAt: new Date() };
      } else if (edict.status === "LOTTED") {
        this.edicts[i] = { ...edict, status: "CLOSED", updatedAt: new Date() };
      }
    }
  }

  // Encerra a(s) rodada(s) LOTADA(s) do processo (consumação / reclamado) → status honesto, no máx. 1 LOTTED/processo.
  private closeLottedEdicts(tenantId: string, processId: string): void {
    for (let i = 0; i < this.edicts.length; i += 1) {
      const edict = this.edicts[i];
      if (edict.tenantId === tenantId && edict.processId === processId && edict.status === "LOTTED") {
        this.edicts[i] = { ...edict, status: "CLOSED", updatedAt: new Date() };
      }
    }
  }

  private attemptsFor(tenantId: string, processId: string): readonly AuctionAttempt[] {
    return this.attempts
      .filter((attempt) => attempt.tenantId === tenantId && attempt.processId === processId)
      .sort((left, right) => left.roundNumber - right.roundNumber);
  }

  private edictsFor(tenantId: string, processId: string): readonly AuctionEdict[] {
    return this.edicts
      .filter((edict) => edict.tenantId === tenantId && edict.processId === processId)
      .sort((left, right) => left.roundNumber - right.roundNumber);
  }

  private strikeCountFor(tenantId: string, processId: string): number {
    return this.attemptsFor(tenantId, processId).filter((attempt) => attempt.outcome === "DESERTED").length;
  }

  reset(): void {
    this.winnerVersions.length = 0;
    this.winnerLocks.clear();
    this.attempts.length = 0;
    this.edicts.length = 0;
    this.profiles.clear();
    this.regimeByProcess.clear();
    this.lotsById.clear();
    this.resultImports.clear();
    this.resultImportRows.clear();
    this.pickupAuthorizations.length = 0;
    this.pickupRevocations.length = 0;
    this.pickups.length = 0;
    this.samePersonDeps = undefined;
    this.samePersonExceptions.length = 0;
    this.samePersonAuditEvents.length = 0;
  }
}

export function createAuctionInspectionComplete(
  impound: Pick<ImpoundRepository, "getIntakeState">,
  legacy: Pick<LegacyInspectionRepository, "findCurrent">,
): (tenantId: string, processId: string) => Promise<boolean> {
  return async (tenantId, processId) => {
    const state = await impound.getIntakeState(tenantId, processId);
    if (state && isIntakeComplete(state.inspection, state.storedSets, state.profileRequiredSets ?? [])) return true;
    return Boolean((await legacy.findCurrent(tenantId, processId))?.confirmation);
  };
}
