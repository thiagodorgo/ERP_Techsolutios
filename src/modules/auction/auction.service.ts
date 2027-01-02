import { summarizeOpenCharges } from "../charging/charge.repository.js";
import { parseCsv } from "../../infra/csv.js";
import { formatCents, parseCents } from "../reports/billing/billing.money.js";
import { createHash, randomUUID } from "node:crypto";
import { notifySettledLotsAfterCommit, type SettledLotNotifier } from "./auction-settled-notice.js";
import type { RecordAuctionWinnerResult } from "./auction-winner-version.js";
import { assertRecyclingTerm } from "./auction.recycling-term.js";
import { env } from "../../config/env.js";
import { deriveBusinessDate } from "../../config/business-time.js";
import { canAccessRequiredYard, canAccessScopedResource, resolveActorAccessScope, resolveEffectiveActorAccessScope, scopeFromPersistedRows, type EffectiveUserAccessScope, type UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import { canReadNonDebtMoney } from "../core-saas/permissions/money-visibility.js";
import { canReadBranchResource, canWriteBranchResource, resolveReadableBranchResourceScope, RlsYardBranchReader, type ReadableBranchResourceScope, type YardBranchReader } from "../core-saas/access-scope/branch-resource-scope.js";
import { LEGAL_RESTRICTION_TYPE_LABELS } from "../impound/impound.dto.js";
import { getMemoryVehicleTypeRepositoryForTests } from "../vehicle-types/vehicle-types.service.js";
import { ChargeError, type AccrueProcessResult, type ChargeStatement, type ReleaseChargeState } from "../charging/charge.types.js";
import { createMemoryChargeService, getMemoryChargeRepositoryForTests } from "../charging/charge.service.js";
import { verifyChain, type VerifyChainResult } from "../impound/impound.hashchain.js";
import { isNotificationTrailComplete } from "../impound/impound.notifications.js";
import type { ProcessNotification } from "../impound/impound.notifications.types.js";
import { createDefaultNotificationService, createMemoryNotificationService, getMemoryNotificationRepositoryForTests } from "../impound/impound.notifications.service.js";
import type { OwnerArSummary } from "../impound/impound.notification-dispatch.types.js";
import type { ImpoundRepository } from "../impound/impound.repository.js";
import { getMemoryImpoundRepositoryForTests } from "../impound/impound.service.js";
import { getMemoryLegacyInspectionRepository, resetMemoryLegacyInspectionRepositoryForTests } from "../impound/impound.legacy-inspection.service.js";
import { resolveTransition } from "../impound/impound.transitions.js";
import { AUCTION_MAX_ATTEMPTS } from "../jurisdiction/jurisdiction.defaults.js";
import { getMemoryReleaseRepositoryForTests } from "../release/release.service.js";
import { getMemoryBranchRepositoryForTests } from "../branches/branch.service.js";
import { getMemoryUserAccessScopeStoreForTests } from "../core-saas/services/user-access-scope.service.js";
import { getMemoryYardRepositoryForTests } from "../yard/yard.service.js";
import type { ReleaseChargeBasis } from "../release/release.types.js";
import { AUCTION_ELIGIBILITY_REASONS, activeLotEligibilityReason, auctionDateIsPast, auctionReadiness, auctionRestrictionReasons, hasRegisteredOwnerNotice, isOwnerInitialSatisfied, AUCTION_LISTABLE_STATUSES, type AuctionReadinessCandidate } from "./auction.eligibility.js";
import { assertAuctionPickupScope, auctionLotNotFound, createAuctionInspectionComplete, pickupError, pickupReplacementError } from "./auction.repository.js";
import { buildPartySnapshot, getMemoryProcessPartyRoleRepositoryForTests } from "../parties/process-party.service.js";
import { getMemoryPartyRepositoryForTests } from "../parties/party.service.js";
import { ImpoundError, type ImpoundProcess } from "../impound/impound.types.js";
import { AUCTION_PICKUP_TRANSPORT_MODALITIES, type AuctionPickupAuthorizationFields, type AuctionPickupTransportModality, type AuthorizeAuctionPickupResult, type PickupReplacementResult, type RecordAuctionPickupResult } from "./auction.types.js";
import { auctionLotVehicleLabel, evaluateScrapEdictGate, findActiveSoldRound, isEdictComplete, isResalePending, isRoundNotNew, InMemoryAuctionRepository, type AuctionRepository } from "./auction.repository.js";
import { InMemoryAuctionEventRepository, assertLotEventReach, auctionEventNotFound, auctionLotProcessNotFound, canAccessAuctionLotProcess, type AuctionEventReadScope, type AuctionEventRepository } from "./auction.repository.js";
import { AUCTION_EVENT_SITUATIONS, AUCTION_EVENT_SORT_FIELDS, AUCTION_EVENT_WINDOWS, type AddLotsBody, type AddLotsResult, type AuctionActorContext, type AuctionEventFields, type AuctionEventListQuery, type AuctionEventRecord, type AuctionEventSituation, type AuctionEventSummary, type AuctionEventWindow, type AuctionLotProcessSnapshot, type EligibleListQuery, type EligibleProcessItem, type PreviewLotsResult } from "./auction.types.js";
import { auctionReadinessLotError, markAuctionReadinessError, requireNewAuctionLotClassification } from "./auction-readiness-error.js";
import { custodyDocumentationGap as resolveCustodyDocumentationGap } from "./auction.custody-documentation.js";
import { assertSameRecordedAuctionDay, auctionDailyStop, requireAuctionOn } from "./auction-daily-stop.js";
import { readAuctionDate, assertSameSale, changedResultFields, resultDiffersError, resultLineCode, standingResult, RESULT_DIFFERS_LINE_CODE } from "./auction-result-compare.js";
import { assertSeesSaleMoney, AuctionResultDifferenceService, resultReasonInvalid } from "./auction-result-difference.service.js";
import { allowsAuctioneerSale, requireAuctioneerSaleAmount, assertSecondPerson, findActiveSale, isSaleAuthor, resolveSecondPerson, LOT_NOT_IN_EVENT_MESSAGE, saleDailiesUnpostable, assertNoStandingSale, type AuctionEventLotRef, type AuctionSaleAccrual, type AuctionSaleWriteInput } from "./auction.repository.js";
import { parseSamePersonReason } from "../release/release-approval.js";
import { createMemoryNotificationService as createMemoryRecipientNotificationService } from "../notifications/notification.service.js";
import type { CreateNotificationInput } from "../notifications/notification.types.js";
import {
  AuctionError,
  AuctionLotsNotEligibleError,
  type AuctionDebtsSettledPort,
  type AuctionLotCreationFields,
  type AuctionLotRejection,
  RECYCLABLE_CLASSIFICATIONS,
  type AuctionClassification,
  type AuctionEdict,
  type AuctionOutcome,
  type AuctionProfile,
  type AuctionLotRecord,
  type AuctionResultImportRecord,
  type AuctionResultImportRowRecord,
  type AuctionStateSnapshot,
  type AuctionView,
  type RecordAttemptResult,
  type RecordSaleResult,
  type RegisterEdictResult,
} from "./auction.types.js";
import {
  isBelowInternalSaleMinimum,
  isPositiveMoney,
  parseClassification,
  parseCustodySeq,
  parseLegacyClassificationLabel,
  mapLegacyAuctionClassification,
  parseNotes,
  parseNewEdictRequirements,
  parseOptionalLabel,
  parseOptionalMoney,
  parseRequiredEdictReference,
  parseRequiredUuid,
  parseRoundNumber,
} from "./auction.validators.js";

type RawRecord = Record<string, unknown>;

// Ports injetados (testáveis por DI; espelha ReleaseChargeStatePort). O serviço ORQUESTRA a leitura das 4 fontes
// (perfil / trilha I6 / cadeia I2 / liberação em curso), computa as 6 flags e as injeta em TransitionInputs; as
// guardas de impound.transitions são PURAS.
export type AuctionProfilePort = (tenantId: string, processId: string) => Promise<AuctionProfile | undefined>;
export type AuctionNotificationsPort = (tenantId: string, processId: string) => Promise<readonly ProcessNotification[]>;
export type AuctionVerifyChainPort = (tenantId: string, processId: string) => Promise<VerifyChainResult | undefined>;
export type AuctionActiveReleasePort = (tenantId: string, processId: string) => Promise<boolean>;
export type AuctionCloseDailiesPort = AuctionSaleAccrual;
export type AuctionChargeStatePort = (tenantId: string, processId: string, now: Date) => Promise<ReleaseChargeState | undefined>;
export type AuctionGetStatementPort = (tenantId: string, processId: string, now: Date, userId: string) => Promise<ChargeStatement | undefined>;
export type AuctionInspectionCompletePort = (tenantId: string, processId: string) => Promise<boolean>;
export type AuctionRemovalPostedPort = (tenantId: string, processId: string) => Promise<boolean>;
export type AuctionOwnerArSummaryPort = (tenantId: string, processId: string) => Promise<OwnerArSummary>;

type EventLotLineCode = "LOT_NOT_FOUND" | "LOT_NOT_IN_EVENT" | "LOT_PROCESS_MISMATCH";
const EVENT_LOT_LINE_REASONS: Record<EventLotLineCode, string> = {
  LOT_NOT_FOUND: "Lote não encontrado ou pertence a outra organização.",
  LOT_NOT_IN_EVENT: LOT_NOT_IN_EVENT_MESSAGE,
  LOT_PROCESS_MISMATCH: "O lote e o processo desta linha não são do mesmo veículo. Confira a linha.",
};

// Linha devolvida pela importação (§2.8: sem arrematante, sem nota; `changed` leva só nomes de campo).
type ImportLine = { readonly row: number; readonly status: string; readonly code?: string; readonly reason?: string; readonly attempt_id?: string; readonly changed?: readonly string[] };

export function toPublicReceipt(row: AuctionResultImportRowRecord): ImportLine {
  return { row: row.rowNumber, status: row.status, code: row.errorCode, reason: row.errorReason, attempt_id: row.attemptId };
}

// B-LEILAO V2 (CA-E19) — o batch terminal enriquecido com o contexto de replay: o atalho do arquivo repetido só vale
// enquanto TODO recibo guardado ainda confere com o que está gravado HOJE.
type ResultImportReplay = AuctionResultImportRecord & {
  readonly replayActor: AuctionActorContext;
  readonly replayLine: (rowNumber: number) => (name: string) => string | undefined;
  readonly replayInvalid: ReadonlyMap<number, ImportLine>;
  readonly replayRows: readonly AuctionResultImportRowRecord[];
};

// Repetição pura: o recibo conta o que aconteceu naquele dia, sem re-conferência (a conferência é o receiptsStillMatch).
function replayedImport(existing: ResultImportReplay) {
  const lines: ImportLine[] = [...existing.replayInvalid.values()];
  for (const receipt of existing.replayRows) {
    if (!existing.replayInvalid.has(receipt.rowNumber)) lines.push(toPublicReceipt(receipt));
  }
  lines.sort((a, b) => a.row - b.row);
  return { importId: existing.id, fileSha256: existing.fileSha256, rowCount: existing.rowCount, ...tallyImport(lines), rows: lines, created: false };
}

function tallyImport(lines: readonly ImportLine[]) {
  const count = (status: string) => lines.filter((line) => line.status === status).length;
  const rejectedCount = count("REJECTED");
  return { appliedCount: count("APPLIED"), replayedCount: count("REPLAYED"), rejectedCount, status: rejectedCount > 0 ? "PARTIAL" : "COMPLETE" };
}

// B-RECICLAGEM-DIRETA-DESLIGA — a reciclagem direta está desativada até ordem do dono. Vem antes de qualquer leitura ou
// gravação: o ato lança diárias e desfaz congelamento antes de mudar a situação, e a resposta não revela o veículo.
function assertDirectRecyclingEnabled(): void {
  if (env.AUCTION_DIRECT_RECYCLING_ENABLED === true) return;
  throw new AuctionError(409, "AUCTION_GUARD_FAILED", "direct_recycling_disabled", "A reciclagem direta está desativada. O veículo continua no pátio.");
}

function parseSaleWinner(body: RawRecord, actorId: string | undefined) {
  const fields = [
    ["winner_name", "nome"],
    ["winner_document_type", "tipo do documento"],
    ["winner_document_number", "número do documento"],
  ] as const;
  const values = fields.map(([key]) => body[key]);
  if (values.every((value) => value == null || (typeof value === "string" && value.trim() === ""))) return undefined;
  const missing = fields.filter(([key]) => {
    const value = body[key];
    return typeof value !== "string" || !value.trim();
  });
  if (missing.length > 0) {
    const labels = missing.map(([, label]) => label).join(", ");
    throw new AuctionError(422, "AUCTION_INVALID", "winner_incomplete", `Preencha os campos do arrematante: ${labels}.`);
  }
  if (!actorId) {
    throw new AuctionError(422, "AUCTION_INVALID", "auction_winner_author_required", "Identifique o usuário responsável pelo registro do arrematante.");
  }
  const [name, documentType, documentNumber] = fields.map(([key, label]) => {
    const value = (body[key] as string).trim();
    if (value.length > 200) {
      throw new AuctionError(422, "AUCTION_INVALID", `${key}_too_long`, `O campo ${label} do arrematante deve ter até 200 caracteres.`);
    }
    return value;
  });
  return { actorId, winner: { name, documentType, documentNumber } };
}

export class AuctionService {
  constructor(
    private readonly repository: AuctionRepository,
    private readonly impound: Pick<ImpoundRepository, "findProcessById" | "getIntakeState" | "listActiveLegalRestrictions">,
    private readonly profile: AuctionProfilePort,
    private readonly notifications: AuctionNotificationsPort,
    private readonly verifyChainPort: AuctionVerifyChainPort,
    private readonly hasActiveRelease: AuctionActiveReleasePort,
    private readonly closeDailies: AuctionCloseDailiesPort,
    private readonly chargeState: AuctionChargeStatePort,
    private readonly inspectionComplete: AuctionInspectionCompletePort,
    private readonly removalPosted: AuctionRemovalPostedPort,
    _getStatement?: AuctionGetStatementPort,
    private readonly accessScopes?: UserAccessScopeReader,
    private readonly ownerArSummary?: AuctionOwnerArSummaryPort,
    private readonly notifySettledLots: SettledLotNotifier = notifySettledLotsAfterCommit,
    private readonly lotYardBranches?: YardBranchReader,
    private readonly eligibilityFacts?: {
      readonly custodyGap?: (tenantId: string, processId: string, yardId?: string) => Promise<string | undefined>;
      readonly debtsSettled: AuctionDebtsSettledPort;
    },
    // B-LEILAO-ENVIO-E-RETORNO (V2) — correção do resultado confirmada por outra pessoa.
    private readonly differences?: AuctionResultDifferenceService,
  ) {}

  // B-LEG-M06-01c-P2 (P2-1.2) — guarda única de filial/organização antes de qualquer escrita em results/import/withdraw.
  // Serializa o mesmo predicado de AuctionEventService.publish: evento ausente OU filial fora do escopo ⇒ 404 indistinguível,
  // ANTES de consultar lote/processo ou gravar. Não escreve; falha fechada (sem reader ⇒ organização toda, legado direto).
  private async requireEventInScope(actor: AuctionActorContext, eventId: string): Promise<AuctionEventRecord> {
    const event = await this.repository.getEvent(actor.tenantId, eventId);
    if (!event) throw new AuctionError(404, "AUCTION_EVENT_NOT_FOUND", "event_not_found", "Auction event was not found.");
    const scope = await resolveScope(this.accessScopes, actor);
    if (!scope.organizationWide && !canAccessScopedResource(scope, { branchId: event.branchId })) {
      throw new AuctionError(404, "AUCTION_EVENT_NOT_FOUND", "event_not_found", "Auction event was not found.");
    }
    return event;
  }

  // Atos por lote (retirada, confirmação de pagamento): quem só tem pátio alcança o leilão da filial do pátio dele e o
  // leilão sem filial. O veículo é conferido à parte, pelo pátio, em cada linha.
  private async requireLotEventInScope(actor: AuctionActorContext, eventId: string) {
    if (!this.accessScopes) {
      throw new AuctionError(503, "AUCTION_SCOPE_UNAVAILABLE", "scope_reader_unavailable", "Access scope is unavailable.");
    }
    const event = await this.repository.getEvent(actor.tenantId, eventId);
    if (!event) throw auctionEventNotFound();
    const scope = await resolveEffectiveActorAccessScope(this.accessScopes, actor);
    if (!scope.organizationWide && !canAccessScopedResource(scope, { branchId: event.branchId })) {
      if (!this.lotYardBranches) throw auctionEventNotFound();
      await assertLotEventReach(scope, event.branchId, actor.tenantId, this.lotYardBranches);
    }
    return { event, scope };
  }

  // GET /impound-processes/:id/auction — tentativas + strikeCount derivado + editais designados (impound:read).
  // B-LEG-M06-05a (G-01) — o GET passa a aplicar o alcance do ator (pátio/autoridade do processo) ANTES de projetar;
  // fora do alcance = o mesmo 404 de inexistente. Só aqui a retirada (versão vigente + saída) entra na visão.
  async get(actor: { tenantId: string; userId?: string }, processId: string, viaJwt = false): Promise<AuctionView> {
    const normalizedId = parseRequiredUuid(processId, "processId");
    const [snapshot, process] = await Promise.all([
      this.repository.getState(actor.tenantId, normalizedId),
      this.impound.findProcessById(actor.tenantId, normalizedId),
    ]);
    if (!snapshot || !process) {
      throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    assertAuctionPickupScope(await this.pickupScope(actor), process);
    const pickupState = await this.repository.getPickupState?.(actor.tenantId, normalizedId);
    const saleWinner = await this.repository.getSaleWinner?.(actor.tenantId, normalizedId);
    const closeBlocked = snapshot.status === "AUCTIONED" && isSaleAuthor(snapshot.attempts, actor.userId);
    const samePersonExceptionAvailable = viaJwt && !!actor.userId &&
      (snapshot.status === "AUCTIONED" || snapshot.status === "AUCTION_CLOSED") &&
      isSaleAuthor(snapshot.attempts, actor.userId) &&
      findActiveSale(snapshot.attempts)?.origin !== "LEGACY_IMPORT" &&
      await this.repository.isActiveGroupManager(actor.tenantId, actor.userId, new Date());
    return {
      ...this.toView(snapshot, process.financialInstitutionId, process.financialInstitutionName),
      pickupState,
      ...(saleWinner ? { saleWinner: { partyId: saleWinner.partyId, blockedForReader: saleWinner.recordedBy === actor.userId } } : {}),
      closeBlockedReason: closeBlocked ? "self_confirmation_forbidden" : null,
      samePersonExceptionAvailable,
      pickupReplacementBlockedForReader: !actor.userId || !pickupState?.authorization || pickupState.authorization.authorizedBy === actor.userId,
    };
  }

  // ── B-LEG-M06-05a — retirada física pelo arrematante ──
  // Relógio do servidor: um instante por ato (T-A08). Campos temporais do corpo nunca governam o tempo.
  private pickupClock: () => Date = () => new Date();
  setPickupClockForTests(clock: () => Date): void { this.pickupClock = clock; }

  private pickupScope(actor: { tenantId: string; userId?: string }): Promise<EffectiveUserAccessScope> {
    return resolveScope(this.accessScopes, { tenantId: actor.tenantId, userId: actor.userId ?? "", roles: [], permissions: [] });
  }

  private requirePickupRepository() {
    const repository = this.repository;
    if (!repository.authorizeAuctionPickupAtomic || !repository.recordAuctionPickupAtomic || !repository.replacePickupAuthorizationAtomic) {
      throw new Error("auction_pickup_repository_unavailable");
    }
    return repository as Required<Pick<AuctionRepository, "authorizeAuctionPickupAtomic" | "recordAuctionPickupAtomic" | "replacePickupAuthorizationAtomic">>;
  }

  // Ordem das guardas: permissão (403) → processo e alcance (404 uniforme) → condição/corpo (409/422) → ato atômico,
  // que rederiva tudo sob o lock (inclusive o alcance pelo leitor transacional no Prisma).
  private async requirePickupProcess(actor: AuctionActorContext, processId: string, keys: readonly string[]) {
    assertPickupPermissions(actor, keys);
    const normalizedId = parseRequiredUuid(processId, "processId");
    const process = await this.impound.findProcessById(actor.tenantId, normalizedId);
    if (!process) throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    const scope = await this.pickupScope(actor);
    assertAuctionPickupScope(scope, process);
    return { process, scope, normalizedId };
  }

  async recordWinner(actor: AuctionActorContext, processId: string, body: RawRecord): Promise<RecordAuctionWinnerResult> {
    const { scope, normalizedId } = await this.requirePickupProcess(actor, processId, ["auction:record_result", "impound:transition"]);
    const partyId = parseRequiredUuid(body.winner_party_id, "winner_party_id");
    const reason = typeof body.reason === "string" ? body.reason.trim() : null;
    if (reason && reason.length > 1000) throw new AuctionError(422, "AUCTION_INVALID", "winner_reason_too_long", "O motivo deve ter até 1.000 caracteres.");
    if (!this.repository.recordWinnerPartyAtomic) throw new Error("auction_winner_repository_unavailable");
    return this.repository.recordWinnerPartyAtomic({ tenantId: actor.tenantId, processId: normalizedId, partyId, actorId: actor.userId, reason, occurredAt: this.pickupClock(), scope });
  }

  // POST .../auction/pickup-authorization (auction:pickup + impound:transition). 201 nova; 200 reentrega idêntica.
  async authorizePickup(actor: AuctionActorContext, processId: string, body: RawRecord, viaJwt = false): Promise<AuthorizeAuctionPickupResult> {
    const { scope, normalizedId } = await this.requirePickupProcess(actor, processId, PICKUP_WRITE_PERMISSIONS);
    const fields = parsePickupAuthorizationFields(body);
    const samePerson = viaJwt ? { reason: parseSamePersonReason(body.same_person_reason ?? body.samePersonReason) } : undefined;
    return this.requirePickupRepository().authorizeAuctionPickupAtomic({ tenantId: actor.tenantId, processId: normalizedId, actorId: actor.userId, fields, occurredAt: this.pickupClock(), scope, samePerson });
  }

  // POST .../auction/pickup (auction:pickup + impound:transition). Corpo ignorado: identidade, autorização, documento,
  // transporte e hora vêm da autorização vigente e do servidor.
  async recordPickup(actor: AuctionActorContext, processId: string, body: RawRecord = {}, viaJwt = false): Promise<RecordAuctionPickupResult> {
    const { scope, normalizedId } = await this.requirePickupProcess(actor, processId, PICKUP_WRITE_PERMISSIONS);
    const samePerson = viaJwt ? { reason: parseSamePersonReason(body.same_person_reason ?? body.samePersonReason) } : undefined;
    return this.requirePickupRepository().recordAuctionPickupAtomic({ tenantId: actor.tenantId, processId: normalizedId, actorId: actor.userId, occurredAt: this.pickupClock(), scope, samePerson });
  }

  // POST .../auction/pickup-authorizations/:authorizationId/replace — correção antes da saída, por OUTRO aprovador com
  // concessão individual de auction:pickup_authorization_revoke (o Prisma rederiva a concessão e o autor sob o lock).
  async replacePickupAuthorization(actor: AuctionActorContext, processId: string, authorizationId: string, body: RawRecord, viaJwt = false): Promise<PickupReplacementResult> {
    const { scope, normalizedId } = await this.requirePickupProcess(actor, processId, PICKUP_REPLACE_PERMISSIONS);
    const normalizedAuthorizationId = parseRequiredUuid(authorizationId, "authorizationId");
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (reason.length === 0) {
      throw pickupReplacementError(422, "replacement_reason_required");
    }
    if (reason.length > PICKUP_TEXT_MAX) throw pickupReplacementError(422, "replacement_reason_too_long");
    const fields = parsePickupAuthorizationFields(body);
    const samePerson = viaJwt ? { reason: parseSamePersonReason(body.same_person_reason ?? body.samePersonReason) } : undefined;
    return this.requirePickupRepository().replacePickupAuthorizationAtomic({ tenantId: actor.tenantId, processId: normalizedId, authorizationId: normalizedAuthorizationId, actorId: actor.userId, reason, fields, occurredAt: this.pickupClock(), scope, samePerson });
  }

  // O dossiê usa a régua na data atual. A inclusão usa a data do evento.
  async markEligible(actor: { tenantId: string; userId?: string }, processId: string): Promise<AuctionView> {
    if (!this.accessScopes) {
      throw new AuctionError(503, "AUCTION_SCOPE_UNAVAILABLE", "scope_reader_unavailable", "Access scope is unavailable.");
    }
    const normalizedId = parseRequiredUuid(processId, "processId");
    const process = await this.impound.findProcessById(actor.tenantId, normalizedId);
    if (!process) {
      throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    // Marcar para leilão é ato do pátio: só o pátio do processo conta; alcance de autoridade não substitui.
    if (!canAccessRequiredYard(await this.pickupScope(actor), process.yardId)) { // segrecorte:F04a-eligibility predicate
      throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    if (process.status !== "ACTIVE_CUSTODY") {
      throw new ImpoundError(409, "IMPOUND_TRANSITION_INVALID", "invalid_transition",
        `Cannot transition custody process from ${process.status} to AUCTION_ELIGIBLE.`);
    }
    const [profile, notifications, chain, hasActiveRelease, ownerAr, restrictionAlerts, custodyGap, debtsSettled] = await Promise.all([
      this.profile(actor.tenantId, normalizedId),
      this.notifications(actor.tenantId, normalizedId),
      this.verifyChainPort(actor.tenantId, normalizedId),
      this.hasActiveRelease(actor.tenantId, normalizedId),
      this.ownerArSummary?.(actor.tenantId, normalizedId),
      this.impound.listActiveLegalRestrictions(actor.tenantId, [normalizedId]),
      this.eligibilityFacts?.custodyGap
        ? this.eligibilityFacts.custodyGap(actor.tenantId, normalizedId, process.yardId)
        : this.custodyDocumentationGap(actor.tenantId, process),
      this.eligibilityFacts?.debtsSettled(actor.tenantId, normalizedId),
    ]);
    const now = new Date();
    const fromEntryEnabled = env.AUCTION_TERM_FROM_ENTRY_ENABLED;
    const candidate: AuctionReadinessCandidate = {
      status: process.status,
      enteredAt: process.enteredAt,
      ownerArAt: ownerAr?.deliveryOrAttemptAt,
      registeredNotice: hasRegisteredOwnerNotice(notifications),
      auctionEligibleDay: profile?.auctionEligibleDay ?? 0,
      scopeNotPublic: profile?.scope !== "PUBLIC_AGREEMENT",
      notificationTrailComplete: profile !== undefined && isNotificationTrailComplete(profile, notifications),
      ownerInitialSatisfied: isOwnerInitialSatisfied(notifications),
      chainOk: chain?.valid === true,
      hasActiveRelease,
      restrictionAlerts,
      custodyGap,
      debtsSettled,
    };
    const context = { now, fromEntryEnabled };
    const { reasons } = auctionReadiness(candidate, context);
    if (reasons.length > 0) throw markAuctionReadinessError(normalizedId, reasons, fromEntryEnabled);
    try {
      await this.assertDebtsNotSettled(actor.tenantId, normalizedId, "auction_debts_settled", actor.userId);
    } catch (error) {
      if (!(error instanceof AuctionError) || error.reason !== "auction_debts_settled") throw error;
      const settled = auctionReadiness({ ...candidate, debtsSettled: true }, context);
      throw markAuctionReadinessError(normalizedId, settled.reasons, fromEntryEnabled);
    }
    const eligibilityClosing = await this.closeDailies(actor.tenantId, normalizedId, now, actor.userId);
    if (eligibilityClosing.errors > 0) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_daily_charges_unpostable", "Daily charges could not be posted for this process.");
    }
    const eligibilityChargeState = await this.chargeState(actor.tenantId, normalizedId, now);
    if (!eligibilityChargeState) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_gate_unresolved", "Charge state could not be resolved for this process; retry.");
    }
    if (eligibilityChargeState.dailyShortfall > 0) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_daily_charges_missing", "Daily charges are still missing for this process; retry.");
    }
    const snapshot = await this.repository.markEligibleAtomic({
      tenantId: actor.tenantId,
      processId: normalizedId,
      expectedFrom: process.status,
      actorId: actor.userId,
      occurredAt: now,
      readiness: { candidate, fromEntryEnabled },
    });
    return this.toView(snapshot);
  }

  // B-SEG-RECORTE-PATIO F04a corte 2 — portão de processo comum às 14 ações de leilão, mesmo contrato do
  // markEligible: 503 sem leitor de alcance, ANTES de qualquer consulta ou escrita; processo inexistente ou fora
  // do alcance do pátio = 404 process_not_found idêntico. Marcar para leilão é ato do pátio: alcance só de
  // autoridade não substitui o pátio do processo.
  private async assertAuctionProcessScope(actor: { tenantId: string; userId?: string }, processId: string, lotScope?: EffectiveUserAccessScope) {
    if (!this.accessScopes) {
      throw new AuctionError(503, "AUCTION_SCOPE_UNAVAILABLE", "scope_reader_unavailable", "Access scope is unavailable.");
    }
    const process = await this.impound.findProcessById(actor.tenantId, processId);
    if (!process) {
      throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    if (!canAccessRequiredYard(lotScope ?? await this.pickupScope(actor), process.yardId)) { // segrecorte:F04a predicate
      throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    return process;
  }

  // POST /impound-processes/:id/auction/edicts — REGISTRO do edital da rodada (impound:transition). INSERT
  // auction_edicts + AUCTION_LOTTED na cadeia (PURO: NÃO transiciona; o edital é registrado com o processo em
  // AUCTION_ELIGIBLE). Idempotente por round_number. Em 13a NÃO aceita appraisal/min_bid (sigilosos art. 28 — 13b).
  async registerEdict(actor: { tenantId: string; userId?: string }, processId: string, body: RawRecord): Promise<RegisterEdictResult> {
    const normalizedId = parseRequiredUuid(processId, "processId");
    await this.assertAuctionProcessScope(actor, normalizedId);
    const edictReference = parseRequiredEdictReference(body.edict_reference ?? body.edictReference);
    const requirements = parseNewEdictRequirements(body);
    return this.repository.registerEdictAtomic({
      tenantId: actor.tenantId,
      processId: normalizedId,
      eventId: body.event_id === undefined || body.event_id === null ? undefined : parseRequiredUuid(body.event_id, "event_id"),
      roundNumber: await this.resolveRoundNumber(actor.tenantId, normalizedId, body, "new"),
      classification: requirements.classification,
      // MÉDIO-A: edict_reference OBRIGATÓRIA (piso mínimo de designação REAL — barra o edital vazio/round nu).
      edictReference,
      edictPlatform: parseOptionalLabel(body.edict_platform ?? body.edictPlatform, "edict_platform"),
      publishedAt: requirements.publishedAt,
      auctioneerRef: parseOptionalLabel(body.auctioneer_ref ?? body.auctioneerRef, "auctioneer_ref"),
      pncpUrl: parseOptionalLabel(body.pncp_url ?? body.pncpUrl, "pncp_url", 500),
      businessDays: requirements.businessDays,
      notes: parseNotes(body.notes),
      actorId: actor.userId,
      occurredAt: new Date(),
    });
  }

  // POST /impound-processes/:id/auction/reclassify-scrap — RECICLAGEM por 2 strikes edict-backed (impound:transition).
  // ATO EXPLÍCITO (nunca efeito colateral do recordAttempt — R-omega5p-pr12-ciclo1; a sucata é IRREVERSÍVEL). O serviço
  // computa as 3 flags REAIS (COUNT strikes / edital-por-rodada / cadeia I2), chama resolveTransition (guardAuction
  // Reclassify PURA, 3 reasons 409 DISTINTOS) e, se passam, aciona reclassifyScrapAtomic (re-verifica sob FOR UPDATE,
  // expectedFrom=AUCTION_ELIGIBLE). setFrozenAt=true (T_stop §5). AUCTION_ELIGIBLE→DIRECT_RECYCLING.
  async reclassifyScrap(actor: { tenantId: string; userId?: string }, processId: string): Promise<AuctionView> {
    assertDirectRecyclingEnabled(); // RECYCLE_SCRAP_OFF
    const normalizedId = parseRequiredUuid(processId, "processId");
    const process = await this.assertAuctionProcessScope(actor, normalizedId);
    const [state, chain] = await Promise.all([
      this.repository.getState(actor.tenantId, normalizedId),
      this.verifyChainPort(actor.tenantId, normalizedId),
    ]);
    const desertedRounds = (state?.attempts ?? [])
      .filter((attempt) => attempt.outcome === "DESERTED")
      .map((attempt) => attempt.roundNumber);
    // MÉDIO-A: rodadas 1..maxAttempts SEQUENCIAIS com strike DESERTED + edital COMPLETO (ref+published_at+business_days>=15).
    const scrap = evaluateScrapEdictGate(desertedRounds, state?.edicts ?? [], AUCTION_MAX_ATTEMPTS);
    const gate = {
      strikesInsufficient: scrap.strikesInsufficient,
      edictMissingForRound: scrap.edictMissingForRound,
      edictIncompleteForRound: scrap.edictIncompleteForRound,
      chainBroken: !(chain?.valid === true),
    };
    const now = new Date();
    const decision = resolveTransition(process, "DIRECT_RECYCLING", { auctionReclassify: gate });
    await this.repository.assertRecyclingAllowed(actor.tenantId, normalizedId, decision.from); // renajud antes do efeito scrap
    const scrapThawed = await this.repository.thawLegacyFreezeAtomic(actor.tenantId, normalizedId);
    const scrapChargeBasis = await this.freezeChargeBasis(actor.tenantId, normalizedId, now, actor.userId);
    const snapshot = await this.repository.reclassifyScrapAtomic({
      tenantId: actor.tenantId,
      processId: normalizedId,
      expectedFrom: decision.from,
      maxAttempts: AUCTION_MAX_ATTEMPTS,
      chargeBasis: scrapChargeBasis,
      actorId: actor.userId,
      occurredAt: now,
    });
    return this.toView(snapshot);
  }

  // POST /impound-processes/:id/auction/reclassify-unrecoverable — RECICLAGEM por INSERVIBILIDADE (impound:transition,
  // §§16-18). ATO EXPLÍCITO. Guarda: classification ∈ {SCRAP, UNRECOVERABLE} (do body OU de um edital registrado) +
  // reason (fundamento) + sem liberação em curso. ACTIVE_CUSTODY→DIRECT_RECYCLING; setFrozenAt=true. O reason
  // (fundamento) é EXIGIDO pela guarda (reason_required) mas NÃO entra no payload da cadeia (§2.8 — a cadeia carrega
  // só o reason CODIFICADO unrecoverable_direct); vai ao audit best-effort (trilha interna do ato).
  async reclassifyUnrecoverable(actor: { tenantId: string; userId?: string }, processId: string, body: RawRecord): Promise<AuctionView> {
    assertDirectRecyclingEnabled(); // RECYCLE_UNRECOVERABLE_OFF
    const normalizedId = parseRequiredUuid(processId, "processId");
    const process = await this.assertAuctionProcessScope(actor, normalizedId);
    // Classificação: do body OU de um edital registrado (art. §§16-18: "registrada"). reason parseado leniente (a
    // ORDEM dos 409 — classificação antes de reason — é decidida pela guarda PURA, não pelo parse).
    const bodyClassification = parseClassification(body.classification);
    const [classification, releaseInProgress, chain] = await Promise.all([
      bodyClassification !== undefined
        ? Promise.resolve(bodyClassification)
        : this.resolveRecyclableEdictClassification(actor.tenantId, normalizedId),
      this.hasActiveRelease(actor.tenantId, normalizedId),
      this.verifyChainPort(actor.tenantId, normalizedId),
    ]);
    const reason = parseNotes(body.reason);
    // MÉDIO-B: o inservível TAMBÉM re-verifica a cadeia I2 (o bem destruído precisa da prova íntegra, como a sucata).
    const gate = {
      classificationMissing: classification === undefined || !RECYCLABLE_CLASSIFICATIONS.includes(classification),
      releaseInProgress,
      chainBroken: !(chain?.valid === true),
    };
    const now = new Date();
    const decision = resolveTransition(process, "DIRECT_RECYCLING", { unrecoverable: gate, reason });
    await this.repository.assertRecyclingAllowed(actor.tenantId, normalizedId, decision.from); // renajud antes do efeito unrecoverable
    if (!process.enteredAt) throw saleDailiesUnpostable();
    const legalAct = { legalBasis: body.legal_basis, authorityReference: body.authority_reference, reason };
    const [notices, ar] = await Promise.all([
      this.notifications(actor.tenantId, normalizedId),
      this.ownerArSummary?.(actor.tenantId, normalizedId),
    ]);
    assertRecyclingTerm({ enteredAt: process.enteredAt, ownerNotified: isOwnerInitialSatisfied(notices), ownerArAt: ar?.deliveryOrAttemptAt, registeredNotice: hasRegisteredOwnerNotice(notices), fromEntryEnabled: env.AUCTION_TERM_FROM_ENTRY_ENABLED }, legalAct, now);
    const snapshot = await this.repository.reclassifyUnrecoverableAtomic({
      legalAct,
      tenantId: actor.tenantId,
      processId: normalizedId,
      expectedFrom: decision.from,
      actorId: actor.userId,
      occurredAt: now,
    });
    return this.toView(snapshot);
  }

  // Classificação recyclável (SCRAP/UNRECOVERABLE) resolvida a partir de um edital registrado (fallback quando não
  // vem no body). Devolve a primeira classificação recyclável encontrada, senão undefined.
  private async resolveRecyclableEdictClassification(tenantId: string, processId: string): Promise<AuctionClassification | undefined> {
    const edicts = await this.repository.listEdicts(tenantId, processId);
    return edicts
      .map((edict) => edict.classification)
      .find((classification): classification is AuctionClassification => classification !== undefined && RECYCLABLE_CLASSIFICATIONS.includes(classification));
  }

  // POST /impound-processes/:id/auction/attempts — REGISTRO de rodada deserta (impound:transition). O processo deve
  // estar AUCTION_ELIGIBLE. recordAttemptAtomic SÓ registra a tentativa (DESERTED) + AUCTION_CLOSED na cadeia + conta o
  // strike sob lock; NÃO transiciona (D-Ω5P-AUC / R-omega5p-pr12-ciclo1: a reciclagem a sucata AUCTION_ELIGIBLE→
  // DIRECT_RECYCLING + o gate de edital por rodada [AUCTION_EDICT >= 15 d.u.] = PR-13). Idempotente por round_number.
  async recordAttempt(actor: { tenantId: string; userId?: string }, processId: string, body: RawRecord): Promise<RecordAttemptResult> {
    const normalizedId = parseRequiredUuid(processId, "processId");
    const process = await this.assertAuctionProcessScope(actor, normalizedId);
    // Barra cedo (reason claro p/ a UI): o fecho de rodada exige o processo AUCTION_ELIGIBLE (o repo re-verifica sob
    // lock via expectedFrom).
    if (process.status !== "AUCTION_ELIGIBLE") {
      throw new AuctionError(409, "AUCTION_CONFLICT", "auction_not_eligible", "Only an auction-eligible process can record an auction attempt.");
    }
    const roundNumber = parseRoundNumber(body.round_number ?? body.roundNumber);
    // Ω5P PR-13a — EDICT-GATE (fecha R-omega5p-pr12-ciclo1): um strike só conta com um certame REAL designado (edital
    // registrado) p/ a rodada. Pré-check early (409 claro p/ a UI); o repo RE-VERIFICA sob FOR UPDATE antes do INSERT.
    const edicts = await this.repository.listEdicts(actor.tenantId, normalizedId);
    if (!edicts.some((edict) => edict.roundNumber === roundNumber)) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_edict_missing", "An auction edict must be registered for this round before recording a deserted attempt.");
    }
    return this.repository.recordAttemptAtomic({
      tenantId: actor.tenantId,
      processId: normalizedId,
      expectedFrom: "AUCTION_ELIGIBLE",
      roundNumber,
      notes: parseNotes(body.notes),
      actorId: actor.userId,
      occurredAt: new Date(),
    });
  }

  // ── Ω5P PR-13b — máquina de VENDA ────────────────────────────────────────────────────────────────────────────
  // POST /impound-processes/:id/auction/appraisal (auction:appraise — SIGILO art. 28). Registra a AVALIAÇÃO +
  // min_bid na designação da rodada (UPDATE do edital; NUNCA na cadeia). Exige o edital registrado (404). Os valores
  // sigilosos só são LIDOS/gravados por quem tem auction:appraise (o guard da rota); o DTO os OMITE aos demais.
  async setAppraisal(actor: { tenantId: string; userId?: string }, processId: string, body: RawRecord): Promise<AuctionEdict> {
    const normalizedId = parseRequiredUuid(processId, "processId");
    await this.assertAuctionProcessScope(actor, normalizedId);
    return this.repository.setAppraisalAtomic({
      tenantId: actor.tenantId,
      processId: normalizedId,
      roundNumber: await this.resolveRoundNumber(actor.tenantId, normalizedId, body, "designated"),
      appraisalAmount: parseOptionalMoney(body.appraisal_amount ?? body.appraisalAmount, "appraisal_amount"),
      minBidAmount: parseOptionalMoney(body.min_bid_amount ?? body.minBidAmount, "min_bid_amount"),
      actorId: actor.userId,
    });
  }

  // POST .../auction/prep (impound:transition). AUCTION_ELIGIBLE→AUCTION_PREP. Gate: classification=CONSERVED E
  // appraisal>0 (sigilosa, lida do edital da rodada). O serviço computa as flags e chama resolveTransition (guardAuctionPrep).
  async prepareForAuction(actor: { tenantId: string; userId?: string }, processId: string, body: RawRecord): Promise<AuctionView> {
    const normalizedId = parseRequiredUuid(processId, "processId");
    const process = await this.assertAuctionProcessScope(actor, normalizedId);
    const roundNumber = await this.resolveRoundNumber(actor.tenantId, normalizedId, body, "designated");
    const edict = await this.readRoundEdict(actor.tenantId, normalizedId, roundNumber);
    const gate = {
      classificationNotConserved: edict?.classification !== "CONSERVED",
      appraisalMissing: !isPositiveMoney(edict?.appraisalAmount),
    };
    const decision = resolveTransition(process, "AUCTION_PREP", { auctionPrep: gate });
    await this.assertDebtsNotSettled(actor.tenantId, normalizedId, "auction_debts_settled", actor.userId);
    const snapshot = await this.repository.prepareAuctionAtomic({
      tenantId: actor.tenantId,
      processId: normalizedId,
      expectedFrom: decision.from,
      roundNumber,
      actorId: actor.userId,
      occurredAt: new Date(),
    });
    return this.toView(snapshot);
  }

  // POST .../auction/lot (impound:transition). AUCTION_PREP→LOTTED. Gate: edital COMPLETO da rodada (ref+published_at+
  // business_days>=15) E min_bid>0 (sigiloso).
  async lotForAuction(actor: { tenantId: string; userId?: string }, processId: string, body: RawRecord): Promise<AuctionView> {
    const normalizedId = parseRequiredUuid(processId, "processId");
    const process = await this.assertAuctionProcessScope(actor, normalizedId);
    const roundNumber = await this.resolveRoundNumber(actor.tenantId, normalizedId, body, "designated");
    const edict = await this.readRoundEdict(actor.tenantId, normalizedId, roundNumber);
    const gate = {
      edictIncomplete: edict === undefined || !isEdictComplete(edict),
      minBidMissing: !isPositiveMoney(edict?.minBidAmount),
    };
    const decision = resolveTransition(process, "LOTTED", { auctionLot: gate });
    const lotCustodyGap = await this.custodyDocumentationGap(actor.tenantId, process);
    if (lotCustodyGap) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", lotCustodyGap, "Custody documentation is incomplete for auction lotting.");
    }
    const snapshot = await this.repository.lotAuctionAtomic({
      tenantId: actor.tenantId,
      processId: normalizedId,
      expectedFrom: decision.from,
      roundNumber,
      actorId: actor.userId,
      occurredAt: new Date(),
    }, () => this.assertDebtsNotSettled(actor.tenantId, normalizedId, "auction_debts_settled", actor.userId));
    return this.toView(snapshot);
  }

  // LOTTED→AUCTIONED. O repositório relê a rodada e o lote sob a trava e congela as diárias no arremate.
  async recordSale(
    actor: { tenantId: string; userId?: string }, processId: string, body: RawRecord,
    eventId?: string,
    { allowExternalSale = false, recordedBy, onSold }: Pick<AuctionSaleWriteInput, "allowExternalSale" | "recordedBy" | "onSold"> = {},
  ): Promise<RecordSaleResult> {
    const normalizedId = parseRequiredUuid(processId, "processId");
    const process = await this.assertAuctionProcessScope(actor, normalizedId);
    const roundNumber = await this.resolveRoundNumber(actor.tenantId, normalizedId, body, "lotted");
    const fileDate = readAuctionDate(body);
    const acceptAuctionDate = body.accept_auction_date === true;
    const winnerRef = parseOptionalLabel(body.winner_ref ?? body.winnerRef, "winner_ref");
    const winner = parseSaleWinner(body, actor.userId);
    const soldAmount = parseOptionalMoney(body.sold_amount ?? body.soldAmount, "sold_amount");
    const saleNoteReference = parseOptionalLabel(body.sale_note_reference ?? body.saleNoteReference, "sale_note_reference");
    const edict = await this.readRoundEdict(actor.tenantId, normalizedId, roundNumber);
    const auctioneerSale = allowsAuctioneerSale(edict, allowExternalSale, eventId);
    // Rodada que já arrematou: a mesma venda, ainda de pé, é repetição; qualquer diferença recusa antes de tocar em
    // congelamento ou diária. O repositório compara de novo sob a trava.
    const saved = await this.repository.getState(actor.tenantId, normalizedId);
    const existing = saved?.attempts.find((attempt) => attempt.roundNumber === roundNumber);
    if (saved && existing?.outcome === "SOLD") {
      assertNoStandingSale({ onSold });
      const declaredSale = { soldAmount, winnerRef, saleNoteReference };
      assertSameSale(existing, saved.attempts, declaredSale);
      if (fileDate !== undefined && fileDate !== existing.auctionedOn) {
        const linkedEvent = eventId ?? saved.edicts.find((edict) => edict.roundNumber === roundNumber)?.eventId;
        const calendar = await this.repository.getSaleCalendar(actor.tenantId, normalizedId, linkedEvent);
        const date = requireAuctionOn(calendar, fileDate, acceptAuctionDate, new Date());
        assertSameRecordedAuctionDay(existing.auctionedOn, date);
      }
      if (winner) {
        return this.repository.recordSaleWinnerAtomic({
          tenantId: actor.tenantId, processId: normalizedId, roundNumber, eventId, ...declaredSale, ...winner,
        });
      }
      const current = await this.assertAuctionProcessScope(actor, normalizedId);
      return { attempt: existing, created: false, status: current.status, frozenAt: current.frozenAt };
    }
    const gate = {
      winnerMissing: !auctioneerSale && winnerRef === undefined,
      roundNotLotted: edict?.status !== "LOTTED",
      roundNotConserved: !auctioneerSale && edict?.classification !== "CONSERVED",
      roundEdictIncomplete: !auctioneerSale && (edict === undefined || !isEdictComplete(edict)),
      belowMinBid: !auctioneerSale && isBelowInternalSaleMinimum(soldAmount, edict?.minBidAmount),
      noteMissing: !auctioneerSale && saleNoteReference === undefined,
    };
    const decision = resolveTransition(process, "AUCTIONED", { auctionSale: gate });
    if (auctioneerSale) requireAuctioneerSaleAmount(soldAmount);
    const saleCustodyGap = await this.custodyDocumentationGap(actor.tenantId, process);
    if (saleCustodyGap) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", saleCustodyGap, "Custody documentation is incomplete for auction sale.");
    }
    const saleOccurredAt = new Date();
    const calendar = await this.repository.getSaleCalendar(actor.tenantId, normalizedId, eventId ?? edict?.eventId);
    const auctionOn = requireAuctionOn(calendar, fileDate, acceptAuctionDate, saleOccurredAt);
    const { timezone } = calendar;
    const saleStopAt = auctionDailyStop({ auctionOn, timezone });
    const lotNumber = typeof body.lot_number === "string" ? body.lot_number.trim() || undefined : undefined;
    const externalRef = typeof body.external_ref === "string" ? body.external_ref.trim() || undefined : undefined;
    const origin = typeof body.origin === "string" ? body.origin.trim() || "MANUAL" : "MANUAL";
    return this.repository.recordSaleAtomic({
      tenantId: actor.tenantId,
      processId: normalizedId,
      expectedFrom: decision.from,
      eventId,
      roundNumber,
      winnerRef,
      winner: winner?.winner,
      soldAmount,
      saleNoteReference,
      lotNumber,
      externalRef,
      origin,
      auctionOn: fileDate,
      acceptAuctionDate,
      saleStopAt,
      actorId: actor.userId,
      occurredAt: saleOccurredAt,
      checkLegalRestrictions: eventId === undefined,
      allowExternalSale,
      recordedBy,
      onSold,
    }, this.closeDailies, (result) => {
      if (result.errors > 0) throw saleDailiesUnpostable();
    });
  }

  // POST .../auction/close (impound:transition). AUCTIONED→AUCTION_CLOSED (consumação: pagamento ≤3d + nota, art. 34).
  // A confirmação de pagamento é uma asserção do operador (payment_confirmed) — o pagamento é manual/externo (PD-SIGN).
  async closeAuction(actor: { tenantId: string; userId?: string }, processId: string, body: RawRecord, viaJwt = false, enforceActorYard = false): Promise<AuctionView> {
    const normalizedId = parseRequiredUuid(processId, "processId");
    const process = await this.assertAuctionProcessScope(actor, normalizedId);
    const roundNumber = parseRoundNumber(body.round_number ?? body.roundNumber);
    const paymentConfirmed = body.payment_confirmed === true || body.paymentConfirmed === true;
    const closeOccurredAt = new Date();
    const decision = resolveTransition(process, "AUCTION_CLOSED", { auctionClose: { paymentUnconfirmed: !paymentConfirmed } });
    // Antes de fechar as diárias, para a recusa não lançar nada; a conferência que vale é a do repositório, sob a trava.
    const saleState = await this.repository.getState(actor.tenantId, normalizedId);
    const samePerson = viaJwt ? { reason: parseSamePersonReason(body.same_person_reason ?? body.samePersonReason) } : undefined;
    await resolveSecondPerson(saleState?.attempts ?? [], actor.userId, "self_confirmation_forbidden", samePerson,
      () => this.repository.isActiveGroupManager(actor.tenantId, actor.userId ?? "", closeOccurredAt));
    // B-LEG-M06-04 §2.2: NÃO descongela e NÃO recomputa congelamento — reusa o frozen_at setado no arremate.
    // O chargeBasis do close = {enteredAt, frozenAt} do processo (já gravados) + nAccrueAtFreeze da chargeState naquele instante.
    const closeFrozenAt = process.frozenAt ?? closeOccurredAt;
    const closeClosing = await this.closeDailies(actor.tenantId, normalizedId, closeFrozenAt, actor.userId);
    if (closeClosing.errors > 0) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_daily_charges_unpostable", "Daily charges could not be posted for this process.");
    }
    const closeChargeStateRaw = await this.chargeState(actor.tenantId, normalizedId, closeFrozenAt);
    if (!closeChargeStateRaw) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_gate_unresolved", "Charge state could not be resolved for this process; retry.");
    }
    if (closeChargeStateRaw.dailyShortfall > 0) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_daily_charges_missing", "Daily charges are still missing for this process; retry.");
    }
    const closeChargeBasis: ReleaseChargeBasis = {
      expectedDailyCount: closeChargeStateRaw.nAccrueAtFreeze,
      enteredAt: closeChargeStateRaw.enteredAt ?? null,
      frozenAt: closeFrozenAt,
    };
    const snapshot = await this.repository.closeAuctionAtomic({
      tenantId: actor.tenantId,
      processId: normalizedId,
      expectedFrom: decision.from,
      roundNumber,
      chargeBasis: closeChargeBasis,
      actorId: actor.userId,
      occurredAt: closeOccurredAt,
      samePerson,
      enforceActorYard,
    });
    return this.toView(snapshot);
  }

  // POST .../auction/default (impound:transition). AUCTIONED→ACTIVE_CUSTODY (inadimplência art. 42). Limpa congelamento legado antes da reintegração. Registra
  // NO_PAYMENT (rodada de reintegração; a linha SOLD original permanece imutável) + STATUS_CHANGE default_reintegrated.
  async defaultAuction(actor: { tenantId: string; userId?: string }, processId: string, body: RawRecord, allowRoundReading = false): Promise<RecordSaleResult> {
    const normalizedId = parseRequiredUuid(processId, "processId");
    const process = await this.assertAuctionProcessScope(actor, normalizedId);
    const reading = await this.returnReading(actor, normalizedId, "NO_PAYMENT", body);
    if (!allowRoundReading) parseCustodySeq(body.custody_seq ?? body.custodySeq);
    const { roundNumber, expectedCustodySeq, requestKey } = reading;
    if (reading.replay) return { attempt: reading.replay, created: false, status: process.status };
    if (process.custodySeqHead !== expectedCustodySeq) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "auction_reading_stale", "A leitura do leilão mudou. Atualize a tela e tente novamente.");
    }
    // Idempotência: se a rodada de reintegração já tem NO_PAYMENT, devolve-a (evita o self-loop numa reentrega).
    if (process.status !== "AUCTIONED") {
      const state = await this.repository.getState(actor.tenantId, normalizedId);
      const existing = state?.attempts.find((attempt) => attempt.roundNumber === roundNumber);
      if (existing?.outcome === "NO_PAYMENT") {
        return { attempt: existing, created: false, status: state?.status ?? process.status };
      }
    }
    // MÉDIO-3: só inadimple se há uma SOLD EFETIVA (não já superada). O repo re-computa/vincula sob o lock.
    const state = await this.repository.getState(actor.tenantId, normalizedId);
    const gate = { saleMissing: findActiveSoldRound(state?.attempts ?? []) === undefined };
    const decision = resolveTransition(process, "ACTIVE_CUSTODY", { auctionDefault: gate });
    return this.repository.defaultAuctionAtomic({
      tenantId: actor.tenantId,
      processId: normalizedId,
      expectedFrom: decision.from,
      requestKey,
      expectedCustodySeq,
      readingFromRound: reading.readingFromRound,
      roundNumber,
      actorId: actor.userId,
      occurredAt: new Date(),
    });
  }

  private async returnReading(actor: { tenantId: string; userId?: string }, processId: string, outcome: "NO_PAYMENT" | "DESERTED", body: RawRecord) {
    const seq = body.custody_seq ?? body.custodySeq;
    const round = body.round_number ?? body.roundNumber;
    if (seq == null && round == null) throw new AuctionError(409, "AUCTION_CONFLICT", "auction_reading_stale", "Atualize a tela do leilão antes de confirmar a volta ao pátio.");
    const requestKey = createHash("sha256").update(JSON.stringify([actor.userId ?? null, outcome, round ?? null, seq ?? null, body.client_action_id ?? null, body.notes ?? null])).digest("hex");
    const receipt = await this.repository.findReturnReplay?.(actor.tenantId, processId, requestKey, outcome);
    const state = await this.repository.getState(actor.tenantId, processId);
    const replayRound = receipt?.roundNumber ?? (seq == null && round != null ? parseRoundNumber(round) : undefined);
    const replay = state?.attempts.find((attempt) => attempt.roundNumber === replayRound && attempt.outcome === outcome);
    const roundNumber = replay?.roundNumber ?? await this.resolveRoundNumber(actor.tenantId, processId, body, outcome === "NO_PAYMENT" ? "default" : "lotted");
    // Uma rodada explícita também identifica a leitura. Sequência enviada nunca é substituída.
    const expectedCustodySeq = seq == null ? state?.custodySeqHead ?? 0 : parseCustodySeq(seq);
    return { requestKey, roundNumber, expectedCustodySeq, readingFromRound: seq == null, replay, state };
  }

  // POST .../auction/reclaim (impound:transition). LOTTED→ACTIVE_CUSTODY (reclamado art. 26 §1º, antes da consumação).
  // reason (fundamento) obrigatório; reabre a liberação (PR-10). O reason livre vai ao audit; a cadeia leva o CODIFICADO.
  async reclaim(actor: { tenantId: string; userId?: string }, processId: string, body: RawRecord): Promise<AuctionView> {
    const normalizedId = parseRequiredUuid(processId, "processId");
    const process = await this.assertAuctionProcessScope(actor, normalizedId); // segrecorte:F04a:reclaim predicate
    if (!actor.userId) {
      throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    const reason = parseNotes(body.reason);
    const reclaimExpectedSeq = parseCustodySeq(body.custody_seq ?? body.custodySeq);
    const reclaimReadingFresh = process.custodySeqHead === reclaimExpectedSeq;
    if (!reclaimReadingFresh) throw new AuctionError(409, "AUCTION_CONFLICT", "auction_reading_stale", "The auction reading is stale; reload and retry.");
    const decision = resolveTransition(process, "ACTIVE_CUSTODY", { auctionReclaim: { reasonMissing: reason === undefined }, reason });
    const snapshot = await this.repository.reclaimAtomic({
      tenantId: actor.tenantId,
      processId: normalizedId,
      expectedFrom: decision.from,
      expectedCustodySeq: reclaimExpectedSeq,
      actorId: actor.userId,
      occurredAt: new Date(),
    });
    return this.toView(snapshot);
  }

  async recordDesertedAfterLot(actor: { tenantId: string; userId?: string }, processId: string, body: RawRecord, allowRoundReading = false): Promise<AuctionView> {
    const normalizedId = parseRequiredUuid(processId, "processId");
    const process = await this.assertAuctionProcessScope(actor, normalizedId);
    const reading = await this.returnReading(actor, normalizedId, "DESERTED", body);
    if (!allowRoundReading) parseCustodySeq(body.custody_seq ?? body.custodySeq);
    const { roundNumber, requestKey } = reading;
    if (reading.replay && reading.state && (allowRoundReading || process.custodySeqHead === reading.expectedCustodySeq)) return this.toView(reading.state);
    const notes = parseNotes(body.notes);
    const desertExpectedSeq = reading.expectedCustodySeq;
    const desertReadingFresh = process.custodySeqHead === desertExpectedSeq;
    if (!desertReadingFresh) throw new AuctionError(409, "AUCTION_CONFLICT", "auction_reading_stale", "The auction reading is stale; reload and retry.");
    const decision = resolveTransition(process, "ACTIVE_CUSTODY", { auctionReclaim: { reasonMissing: false }, reason: "deserted_after_lot" });
    const desertOccurredAt = new Date();
    const snapshot = await this.repository.desertAfterLotAtomic({
      tenantId: actor.tenantId,
      processId: normalizedId,
      expectedFrom: decision.from,
      roundNumber,
      expectedCustodySeq: desertExpectedSeq,
      readingFromRound: reading.readingFromRound,
      requestKey,
      notes,
      actorId: actor.userId,
      occurredAt: desertOccurredAt,
    });
    return this.toView(snapshot);
  }

  async relotForResale(actor: { tenantId: string; userId?: string }, processId: string, body: RawRecord): Promise<AuctionView> {
    const normalizedId = parseRequiredUuid(processId, "processId");
    const process = await this.assertAuctionProcessScope(actor, normalizedId);
    const roundNumber = parseRoundNumber(body.round_number ?? body.roundNumber);
    const relotExpectedSeq = parseCustodySeq(body.custody_seq ?? body.custodySeq);
    const state = await this.repository.getState(actor.tenantId, normalizedId);
    if (!state) throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    const relotReadingFresh = state.custodySeqHead === relotExpectedSeq;
    if (!relotReadingFresh) throw new AuctionError(409, "AUCTION_CONFLICT", "auction_reading_stale", "The auction reading is stale; reload and retry.");
    // E1.3/E2.1.6 passo 3: a guarda da revenda pendente vem ANTES de qualquer gravação (descongelar, fechar diárias).
    const relotPending = isResalePending(state.status, state.attempts, state.edicts);
    if (!relotPending) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "resale_not_pending", "This vehicle is not pending resale.");
    }
    const edict = state.edicts.find((candidate) => candidate.roundNumber === roundNumber);
    if (!edict || !isEdictComplete(edict)) throw new AuctionError(409, "AUCTION_GUARD_FAILED", "lot_edict_incomplete", "Lotting requires a complete round edict.");
    if (edict.classification !== "CONSERVED") throw new AuctionError(409, "AUCTION_GUARD_FAILED", "prep_classification_not_conserved", "Lotting requires a conserved vehicle.");
    if (!isPositiveMoney(edict.appraisalAmount)) throw new AuctionError(409, "AUCTION_GUARD_FAILED", "prep_appraisal_missing", "Lotting requires an appraisal.");
    if (!isPositiveMoney(edict.minBidAmount)) throw new AuctionError(409, "AUCTION_GUARD_FAILED", "lot_min_bid_missing", "Lotting requires a minimum bid.");
    if (isRoundNotNew(state.attempts, roundNumber)) throw new AuctionError(409, "AUCTION_CONFLICT", "resale_round_not_new", "A resale must use a round newer than every recorded outcome.");
    const relotCustodyGap = await this.custodyDocumentationGap(actor.tenantId, process);
    if (relotCustodyGap) throw new AuctionError(409, "AUCTION_GUARD_FAILED", relotCustodyGap, "Custody documentation is incomplete for auction relotting.");
    const relotOccurredAt = new Date();
    const thawed = await this.repository.thawLegacyFreezeAtomic(actor.tenantId, normalizedId);
    void thawed;
    const relotClosing = await this.closeDailies(actor.tenantId, normalizedId, relotOccurredAt, actor.userId);
    if (relotClosing.errors > 0) throw new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_daily_charges_unpostable", "Daily charges could not be posted for this process.");
    const chargeState = await this.chargeState(actor.tenantId, normalizedId, relotOccurredAt);
    if (!chargeState) throw new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_gate_unresolved", "Charge state could not be resolved for this process; retry.");
    if (chargeState.dailyShortfall > 0) throw new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_daily_charges_missing", "Daily charges are still missing for this process; retry.");
    if (chargeState.debtsSettled) throw new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_debts_settled", "Auction flow is blocked while debts are fully settled.");
    const snapshot = await this.repository.relotAtomic({
      tenantId: actor.tenantId,
      processId: normalizedId,
      expectedFrom: "LOTTED",
      roundNumber,
      expectedCustodySeq: relotExpectedSeq + relotClosing.accrued,
      actorId: actor.userId,
      occurredAt: relotOccurredAt,
    });
    return this.toView(snapshot);
  }

  async withdrawSettled(actor: { tenantId: string; userId?: string }, processId: string, _body: RawRecord): Promise<AuctionView> {
    const normalizedId = parseRequiredUuid(processId, "processId");
    const process = await this.assertAuctionProcessScope(actor, normalizedId);
    if (process.status !== "AUCTION_ELIGIBLE" && process.status !== "AUCTION_PREP") {
      throw new AuctionError(409, "AUCTION_CONFLICT", "invalid_transition", "The requested transition is not allowed for the current state.");
    }
    await this.assertDebtsSettled(actor.tenantId, normalizedId);
    const snapshot = await this.repository.withdrawSettledAtomic({
      tenantId: actor.tenantId,
      processId: normalizedId,
      expectedFrom: process.status,
      actorId: actor.userId,
      occurredAt: new Date(),
    });
    if (actor.userId && snapshot.withdrawnLotIds.length > 0) {
      await this.notifySettledLots({
        tenantId: actor.tenantId, lotIds: snapshot.withdrawnLotIds, actorId: actor.userId, skipActingSender: true,
      });
    }
    return this.toView(snapshot);
  }

  private async assertDebtsNotSettled(tenantId: string, processId: string, reason: string, actorId?: string): Promise<void> {
    const now = new Date();
    const closing = await this.closeDailies(tenantId, processId, now, actorId);
    if (closing.errors > 0) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_daily_charges_unpostable", "Daily charges could not be posted for this process.");
    }
    const state = await this.chargeState(tenantId, processId, now);
    if (!state) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_gate_unresolved", "Charge state could not be resolved for this process; retry.");
    }
    if (state.dailyShortfall > 0) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_daily_charges_missing", "Daily charges are still missing for this process; retry.");
    }
    if (state.debtsSettled) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", reason, "Auction flow is blocked while debts are fully settled.");
    }
  }

  private async assertDebtsSettled(tenantId: string, processId: string): Promise<void> {
    const state = await this.chargeState(tenantId, processId, new Date());
    if (!state) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_gate_unresolved", "Charge state could not be resolved for this process; retry.");
    }
    if (!state.debtsSettled) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_withdraw_not_settled", "Auction withdrawal requires all custody debts settled.");
    }
  }

  private async custodyDocumentationGap(
    tenantId: string,
    process: { readonly id: string; readonly yardId?: string },
  ): Promise<string | undefined> {
    const [inspectionComplete, removalPosted] = await Promise.all([
      this.inspectionComplete(tenantId, process.id),
      this.removalPosted(tenantId, process.id),
    ]);
    return resolveCustodyDocumentationGap({
      inspectionComplete,
      yardAssigned: process.yardId !== undefined,
      removalPosted,
    });
  }

  // B-GRV-LEILAO-SEGREGACAO — o processo de uma linha de resultado, só quando está em lote ATIVO deste evento. Com lote e
  // processo na linha, os dois têm de casar. O número do lote no certame é informativo e não decide.
  private async resolveEventLot(
    actor: AuctionActorContext,
    eventId: string,
    input: { readonly lotId?: string; readonly processId?: string },
    returnBody?: RawRecord,
  ): Promise<{ readonly processId: string } | { readonly code: EventLotLineCode }> {
    const ref: AuctionEventLotRef = {
      ...(input.lotId ? { lotId: parseRequiredUuid(input.lotId, "lot_id").toLowerCase() } : {}),
      ...(input.processId ? { processId: parseRequiredUuid(input.processId, "process_id").toLowerCase() } : {}),
    };
    let eventLot = await this.repository.findActiveLotInEvent(actor.tenantId, eventId, ref.lotId ? { lotId: ref.lotId } : ref);
    // Venda antiga de lote devolvido só consulta o histórico para recusar a diferença; nunca reabre o lote.
    if (!eventLot && returnBody?.outcome === "SOLD") {
      const historical = await this.repository.findActiveLotInEvent(actor.tenantId, eventId, { ...ref, includeClosed: true });
      if (historical && (!ref.processId || ref.processId === historical.processId)) {
        await this.assertAuctionProcessScope(actor, historical.processId);
        const state = await this.repository.getState(actor.tenantId, historical.processId);
        const roundNumber = Number(returnBody.round_number ?? returnBody.roundNumber);
        const attempt = state?.attempts.find((candidate) => candidate.roundNumber === roundNumber);
        if (state && attempt?.outcome === "SOLD" && standingResult(attempt, state.attempts).outcome !== "SOLD") {
          throw resultDiffersError({ outcome: "NO_PAYMENT" }, { outcome: "SOLD" }, state.attempts.some((other) => other.roundNumber > roundNumber));
        }
      }
    }
    if (!eventLot && returnBody && ["NO_PAYMENT", "DESERTED"].includes(String(returnBody.outcome))) {
      const historical = await this.repository.findActiveLotInEvent(actor.tenantId, eventId, { ...ref, includeClosed: true });
      if (historical) {
        await this.assertAuctionProcessScope(actor, historical.processId);
        const reading = await this.returnReading(actor, historical.processId, returnBody.outcome as "NO_PAYMENT" | "DESERTED", returnBody);
        if (!reading.replay) throw new AuctionError(409, "AUCTION_CONFLICT", "auction_reading_stale", "A leitura do leilão mudou. Atualize a tela e tente novamente.");
        eventLot = historical;
      }
    }
    // Linha só com o lote e lote que não existe neste evento: o código de sempre.
    if (!eventLot && ref.lotId && !ref.processId && !(await this.repository.getLotById?.(actor.tenantId, eventId, ref.lotId))) return { code: "LOT_NOT_FOUND" };
    if (!eventLot) return { code: "LOT_NOT_IN_EVENT" };
    if (ref.processId && ref.processId !== eventLot.processId) return { code: "LOT_PROCESS_MISMATCH" };
    return { processId: eventLot.processId };
  }

  // Lista e importação: a rodada que já tem outro resultado recusa a linha dizendo o que mudou.
  private async assertSameOutcome(tenantId: string, processId: string, roundNumber: number, outcome: AuctionOutcome): Promise<void> {
    const state = await this.repository.getState(tenantId, processId);
    const existing = state?.attempts.find((attempt) => attempt.roundNumber === roundNumber);
    if (existing && existing.outcome !== outcome) {
      throw resultDiffersError({ outcome: existing.outcome }, { outcome }, state!.attempts.some((attempt) => attempt.roundNumber > roundNumber));
    }
  }

  // Arquivo já processado: o recibo conta o que aconteceu naquele dia. A venda dele que hoje não vale mais (não paga, ou
  // gravada diferente) não pode voltar como concluída. Só lê: o recibo guardado não muda.
  private async receiptLine(tenantId: string, row: AuctionResultImportRowRecord, line: (name: string) => string | undefined): Promise<ImportLine> {
    const receipt = toPublicReceipt(row);
    const stored = receipt;
    const settled = row.status === "APPLIED" || row.status === "REPLAYED";
    if (!row.processId || (!settled && row.errorCode !== RESULT_DIFFERS_LINE_CODE)) return stored;
    const outcome = line("outcome") as AuctionOutcome;
    const state = await this.repository.getState(tenantId, row.processId);
    const attempt = state?.attempts.find((candidate) => candidate.roundNumber === Number(line("round_number")));
    if (!state || !attempt) return stored;
    try {
      if (outcome !== "SOLD" || attempt.outcome !== "SOLD") {
        await this.assertSameOutcome(tenantId, row.processId, attempt.roundNumber, outcome);
      } else {
        assertSameSale(attempt, state.attempts, {
          soldAmount: parseOptionalMoney(line("sold_amount"), "sold_amount"),
          winnerRef: parseOptionalLabel(line("winner_ref"), "winner_ref"),
          saleNoteReference: parseOptionalLabel(line("sale_note_reference"), "sale_note_reference"),
        });
      }
    } catch (error) {
      if (!(error instanceof AuctionError) || !error.changed) throw error;
      return { ...stored, status: "REJECTED", code: RESULT_DIFFERS_LINE_CODE, reason: error.message, changed: error.changed };
    }
    return stored;
  }

  async listResultImportHistory(actor: AuctionActorContext, eventId: string, query: RawRecord) {
    const required = ["screen:patios.auctions", "auction:record_result", "impound:transition"] as const;
    if (!required.every((permission) => actor.permissions.includes(permission))) {
      throw new AuctionError(403, "AUCTION_FORBIDDEN", "permission_required", "Acesso não permitido.");
    }
    const normalizedEventId = parseRequiredUuid(eventId, "eventId");
    await this.requireEventInScope(actor, normalizedEventId);
    const limit = query.limit === undefined ? 20 : Number(query.limit);
    const offset = query.offset === undefined ? 0 : Number(query.offset);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200 || !Number.isSafeInteger(offset) || offset < 0) {
      throw new AuctionError(422, "AUCTION_INVALID", "invalid_pagination", "Paginação inválida.");
    }
    if (!this.repository.listResultImports) throw new AuctionError(503, "AUCTION_UNAVAILABLE", "history_unavailable", "Histórico indisponível.");
    const rows = await this.repository.listResultImports(actor.tenantId, normalizedEventId, limit + 1, offset);
    return { items: rows.slice(0, limit), hasMore: rows.length > limit, limit, offset };
  }

  async confirmPayments(actor: AuctionActorContext, eventId: string, body: RawRecord) {
    assertPickupPermissions(actor, ["impound:read", "auction:record_result", "impound:transition"]);
    const id = parseRequiredUuid(eventId, "eventId").toLowerCase();
    const { event } = await this.requireLotEventInScope(actor, id);
    if (event.status === "CANCELLED") throw new AuctionError(409, "AUCTION_CONFLICT", "event_cancelled", "O leilão foi cancelado.");
    if (body.payment_confirmed !== true || Object.keys(body).some(key => !["process_ids", "payment_confirmed"].includes(key)) || !Array.isArray(body.process_ids) || body.process_ids.length === 0 || body.process_ids.length > 100) {
      throw new AuctionError(422, "AUCTION_INVALID", "payment_batch_invalid", "Confirme o recebimento e selecione de 1 a 100 veículos.");
    }
    const processIds = body.process_ids.map(value => parseRequiredUuid(value, "process_id").toLowerCase());
    if (new Set(processIds).size !== processIds.length) throw new AuctionError(422, "AUCTION_INVALID", "payment_batch_invalid", "Selecione cada veículo uma única vez.");
    const rows: { processId: string; status: "APPLIED" | "REPLAYED" | "WAITING"; reason?: string }[] = [];
    let interrupted = false;
    for (const processId of processIds) {
      if (interrupted) { rows.push({ processId, status: "WAITING", reason: "payment_confirmation_not_attempted" }); continue; }
      try {
        const ref = await this.resolveEventLot(actor, id, { processId });
        if ("code" in ref) { rows.push({ processId, status: "WAITING", reason: ref.code }); continue; }
        await this.assertAuctionProcessScope(actor, processId);
        const state = await this.repository.getState(actor.tenantId, processId), sale = findActiveSale(state?.attempts ?? []);
        if (!sale || !state?.edicts.some(edict => edict.roundNumber === sale.roundNumber && edict.eventId === id)) {
          rows.push({ processId, status: "WAITING", reason: "payment_sale_not_in_event" }); continue;
        }
        if (["AUCTION_CLOSED", "TRANSFERRED_OUT"].includes(state.status)) {
          rows.push({ processId, status: "REPLAYED" }); continue;
        }
        await this.closeAuction(actor, processId, { round_number: sale.roundNumber, payment_confirmed: true }, false, true);
        rows.push({ processId, status: "APPLIED" });
      } catch (error) {
        if (error instanceof AuctionError || error instanceof ImpoundError || error instanceof ChargeError) {
          // Veículo de outro pátio responde como o que não está no leilão: o motivo não diz que ele existe.
          rows.push({ processId, status: "WAITING", reason: error.reason === "process_not_found" ? "LOT_NOT_IN_EVENT" : error.reason });
        }
        else { interrupted = true; rows.push({ processId, status: "WAITING", reason: "payment_confirmation_interrupted" }); }
      }
    }
    return { rows, interrupted };
  }

  // B-LEG-M06-04 §2.4 — POST /auction-events/:eventId/results (resultado em lote)
  async recordResults(actor: AuctionActorContext, eventId: string, body: RawRecord): Promise<{ readonly rows: unknown[]; readonly appliedCount: number; readonly failedCount: number }> {
    const normalizedEventId = parseRequiredUuid(eventId, "eventId");
    await this.requireEventInScope(actor, normalizedEventId);
    const rawResults = Array.isArray((body as { results?: unknown }).results) ? (body as { results: unknown[] }).results : [];
    if (rawResults.length === 0) {
      throw new AuctionError(422, "AUCTION_INVALID", "results_empty", "At least one result must be provided.");
    }
    const rows: unknown[] = [];
    let appliedCount = 0;
    let failedCount = 0;
    for (let i = 0; i < rawResults.length; i++) {
      const item = rawResults[i] as RawRecord;
      try {
        const outcome = String(item.outcome ?? "");
        if (!["SOLD", "DESERTED", "NO_PAYMENT"].includes(outcome)) {
          rows.push({ row: i + 1, code: "OUTCOME_INVALID", reason: `Resultado inválido: ${outcome}` });
          failedCount++;
          continue;
        }
        const lotId = typeof item.lot_id === "string" ? item.lot_id.trim() : undefined;
        const processId = typeof item.process_id === "string" ? item.process_id.trim() : typeof item.processId === "string" ? item.processId.trim() : undefined;
        if (!processId && !lotId) {
          rows.push({ row: i + 1, code: "PROCESS_MISSING", reason: "process_id ou lot_id obrigatório." });
          failedCount++;
          continue;
        }
        const target = await this.resolveEventLot(actor, normalizedEventId, { lotId, processId }, { ...item, client_action_id: item.client_action_id ?? body.client_action_id });
        if ("code" in target) {
          rows.push({ row: i + 1, code: target.code, reason: EVENT_LOT_LINE_REASONS[target.code] });
          failedCount++;
          continue;
        }
        const resolvedProcessId = target.processId;
        const roundNumber = await this.resolveRoundNumber(actor.tenantId, resolvedProcessId, item, outcome === "NO_PAYMENT" ? "default" : "lotted");
        const itemBody: RawRecord = {
          round_number: outcome === "SOLD" ? roundNumber : item.round_number ?? item.roundNumber,
          custody_seq: item.custody_seq ?? item.custodySeq,
          client_action_id: item.client_action_id ?? body.client_action_id,
          outcome: item.outcome,
          sold_amount: item.sold_amount,
          winner_ref: item.winner_ref,
          winner_name: item.winner_name,
          winner_document_type: item.winner_document_type,
          winner_document_number: item.winner_document_number,
          sale_note_reference: item.sale_note_reference,
          lot_number: item.lot_number,
          external_ref: item.external_ref,
          origin: item.origin ?? "MANUAL",
          auction_on: readAuctionDate(item),
          accept_auction_date: item.accept_auction_date,
        };
        if (outcome !== "NO_PAYMENT" || item.sold_amount !== undefined) await this.assertSameOutcome(actor.tenantId, resolvedProcessId, roundNumber, outcome as AuctionOutcome);
        let result: unknown;
        let created = true;
        if (outcome === "SOLD") {
          const sale = await this.recordSale(actor, resolvedProcessId, itemBody, normalizedEventId);
          created = sale.created;
          result = sale;
        } else if (outcome === "DESERTED") {
          // A volta usa a rodada ou a leitura recebida, sem fabricar uma leitura para o cliente.
          const desertProcess = await this.impound.findProcessById(actor.tenantId, resolvedProcessId);
          // R2-1886 §1 (A-R1.2): DESERTED sobre processo LOTTED reusa recordDesertedAfterLot, cuja rota dedicada
          // exige auction:reclaim. Ato por outcome+estado → exige a MESMA autoridade; sem ela, erro de linha e ZERO escrita.
          if (desertProcess?.status === "LOTTED" && !(actor.permissions ?? []).includes("auction:reclaim")) {
            rows.push({ row: i + 1, code: "AUC_PERMISSAO_INSUFICIENTE", reason: "O registro de deserto sobre lote lotado exige a permissão auction:reclaim." });
            failedCount++;
            continue;
          }
          const desertItemBody: RawRecord = itemBody;
          created = !(await this.returnReading(actor, resolvedProcessId, "DESERTED", desertItemBody)).replay;
          result = await this.recordDesertedAfterLot(actor, resolvedProcessId, desertItemBody, true);
        } else {
          const defaulted = await this.defaultAuction(actor, resolvedProcessId, itemBody, true);
          created = defaulted.created;
          result = defaulted;
        }
        rows.push({ row: i + 1, processId: resolvedProcessId, result, created });
        appliedCount++;
      } catch (err) {
        // Handle both AuctionError and ImpoundError (thrown by resolveTransition guards)
        const ae = (err instanceof AuctionError || (err instanceof Error && "reason" in err)) ? (err as { reason?: string; message?: string; changed?: readonly string[] }) : null;
        rows.push({ row: i + 1, code: resultLineCode(ae?.reason) ?? "ERROR", reason: ae?.message ?? String(err), ...(ae?.changed ? { changed: ae.changed } : {}) });
        failedCount++;
      }
    }
    return { rows, appliedCount, failedCount };
  }

  // B-LEG-M06-04 §2.3 (R2-1886 G2) — POST /auction-events/:eventId/result-import (importação de arquivo CSV).
  // Semântica POR LINHA: cada linha é uma unidade transacional e idempotente; o arquivo é um lote rastreável de
  // recibos (PENDING/APPLIED/REPLAYED/REJECTED/INTERRUPTED). Retirado o "tudo-ou-nada por arquivo" (R2 §2.1).
  async importResults(actor: AuctionActorContext, eventId: string, body: RawRecord): Promise<{ readonly importId?: string; readonly fileSha256?: string; readonly rowCount: number; readonly appliedCount: number; readonly replayedCount: number; readonly rejectedCount: number; readonly status: string; readonly rows: unknown[]; readonly created: boolean }> {
    const normalizedEventId = parseRequiredUuid(eventId, "eventId");
    await this.requireEventInScope(actor, normalizedEventId);
    const fileContent = typeof body.content === "string" ? body.content : typeof body.file_content === "string" ? body.file_content : "";
    const fileName = typeof body.file_name === "string" ? body.file_name.trim() : "import.csv";
    if (!fileContent) {
      throw new AuctionError(422, "AUCTION_INVALID", "file_empty", "File content is required.");
    }
    const { createHash } = await import("node:crypto");
    const fileSha256 = createHash("sha256").update(fileContent, "utf8").digest("hex");

    // Parse estrutural (422 antes de QUALQUER linha de negócio): cabeçalho e enumeração de linhas.
    const nonblankRecords = (delimiter: "," | ";") => parseCsv(fileContent, delimiter)
      .filter(({ cells, closedQuotes }) => !closedQuotes || cells.length > 1 || cells[0]?.trim());
    let [header, ...dataLines] = nonblankRecords(",");
    if (header?.cells.length === 1 && header.cells[0]?.includes(";")) {
      [header, ...dataLines] = nonblankRecords(";");
    }
    const headers = header?.closedQuotes ? header.cells.map((cell) => cell.trim()) : [];
    if (headers.filter((h) => h.length > 0).length === 0 || !headers.includes("outcome") || !headers.includes("round_number")) {
      throw new AuctionError(422, "AUCTION_INVALID", "import_header_invalid", "CSV header must include outcome and round_number columns.");
    }
    if (dataLines.length === 0) {
      throw new AuctionError(422, "AUCTION_INVALID", "import_empty", "CSV file has no data lines.");
    }
    const getCol = (cols: string[], name: string): string | undefined => {
      const idx = headers.indexOf(name);
      return idx >= 0 ? (cols[idx] ?? "").trim() : undefined;
    };
    const lineReader = (rowNumber: number) => (name: string) => getCol(dataLines[rowNumber - 2]?.cells ?? [], name);
    const invalidLines = new Map<number, ImportLine>();
    for (const [index, { cells, closedQuotes }] of dataLines.entries()) {
      const row = index + 2;
      if (!closedQuotes) {
        invalidLines.set(row, { row, status: "REJECTED", code: "CSV_INVALID_QUOTES", reason: "A linha contém um campo com aspas não fechadas." });
      } else if (cells.length !== headers.length) {
        invalidLines.set(row, { row, status: "REJECTED", code: "CSV_COLUMN_COUNT", reason: "A quantidade de colunas da linha difere do cabeçalho." });
      }
    }

    // Idempotência de arquivo (a): replay do MESMO sha em batch TERMINAL (COMPLETE/PARTIAL) → MESMO batch + recibos já
    // persistidos, sem novo efeito. Batch PROCESSING/INTERRUPTED (janela de crash entre o commit do ato e a gravação do
    // recibo) cai na RECONCILIAÇÃO: as linhas pendentes são reprocessadas de forma idempotente (R2-1886 §2.5 / M-R6).
    const existingRecord = await this.repository.getResultImportBySha256?.(actor.tenantId, normalizedEventId, fileSha256);
    const reconcile = existingRecord !== undefined && (existingRecord.status === "PROCESSING" || existingRecord.status === "INTERRUPTED");
    const existing: ResultImportReplay | undefined = existingRecord === undefined ? undefined : {
      ...existingRecord,
      replayActor: actor,
      replayLine: lineReader,
      replayInvalid: invalidLines,
      replayRows: (await this.repository.listResultImportRows?.(actor.tenantId, existingRecord.id)) ?? [],
    };
    if (existing && !reconcile) {
      if (await this.receiptsStillMatch(existing)) return replayedImport(existing);
      // CA-E19: depois de uma correção confirmada, reenviar o arquivo antigo MOSTRA A DIFERENÇA (cria a pendente e
      // sai PARTIAL); nunca responde "completo" com o valor que já não vale, nem desfaz em silêncio.
      return this.replayWithDifferences(existing);
    }

    // Cria (ou REIVINDICA, se um import concorrente venceu a janela) o batch PROCESSING.
    const importId = existing ? existing.id : await this.claimImportBatch(actor, normalizedEventId, fileSha256, fileName, dataLines.length);

    // Recibos já persistidos (mapa por row_number) — usado para PRESERVAR vereditos terminais na reconciliação.
    const persistedReceipts = existing ? ((await this.repository.listResultImportRows?.(actor.tenantId, importId)) ?? []) : [];
    const receiptByRow = new Map(persistedReceipts.map((r) => [r.rowNumber, r]));

    // Materializa recibos PENDING por row_number (R2 §2.3.3; sem PII) — só para linhas SEM recibo persistido.
    for (let i = 0; i < dataLines.length; i++) {
      const lineNo = i + 2;
      if (receiptByRow.has(lineNo) || invalidLines.has(lineNo)) continue;
      const { cells: cols } = dataLines[i]!;
      const outcome = getCol(cols, "outcome") ?? "";
      await this.saveImportReceipt(actor.tenantId, importId, lineNo, {
        outcome: outcome || undefined, externalRef: getCol(cols, "external_ref"),
        processId: getCol(cols, "process_id"),
        status: "PENDING",
      });
    }

    // Contadores partem dos vereditos terminais JÁ persistidos (reconciliação não pode recontar um APPLIED como novo).
    let appliedCount = 0;
    let replayedCount = 0;
    let rejectedCount = invalidLines.size;
    const rows: ImportLine[] = [];
    for (const persisted of persistedReceipts) {
      if (invalidLines.has(persisted.rowNumber)) continue;
      if (persisted.status === "APPLIED") appliedCount++;
      else if (persisted.status === "REPLAYED") replayedCount++;
      else if (persisted.status === "REJECTED") rejectedCount++;
    }

    // Processa em ordem determinística (nunca paralelo)
    for (let i = 0; i < dataLines.length; i++) {
      const lineNo = i + 2;
      const invalid = invalidLines.get(lineNo);
      if (invalid) {
        rows.push(invalid);
        continue;
      }
      const { cells: cols } = dataLines[i]!;
      // Veredito terminal já persistido → preserva intocado (recibo + contador já contados acima).
      const persisted = receiptByRow.get(lineNo);
      if (persisted && (persisted.status === "APPLIED" || persisted.status === "REPLAYED" || persisted.status === "REJECTED")) {
        rows.push(await this.receiptLine(actor.tenantId, persisted, lineReader(lineNo)));
        continue;
      }
      const outcome = getCol(cols, "outcome") ?? "";
      const externalRef = getCol(cols, "external_ref");
      let targetProcessId: string | undefined;
      try {
        if (!["SOLD", "DESERTED", "NO_PAYMENT"].includes(outcome)) {
          rows.push({ row: lineNo, status: "REJECTED", code: "OUTCOME_INVALID", reason: `Resultado inválido: "${outcome}"` });
          rejectedCount++;
          await this.saveImportReceipt(actor.tenantId, importId, lineNo, { outcome: outcome || undefined, externalRef, status: "REJECTED", errorCode: "OUTCOME_INVALID", errorReason: `Resultado inválido: "${outcome}"` });
          continue;
        }
        const roundNumber = Number(getCol(cols, "round_number") ?? "0");
        if (!Number.isInteger(roundNumber) || roundNumber < 1) {
          rows.push({ row: lineNo, status: "REJECTED", code: "ROUND_INVALID", reason: "round_number deve ser inteiro >= 1." });
          rejectedCount++;
          await this.saveImportReceipt(actor.tenantId, importId, lineNo, { outcome: outcome || undefined, externalRef, status: "REJECTED", errorCode: "ROUND_INVALID", errorReason: "round_number deve ser inteiro >= 1." });
          continue;
        }
        const processId = getCol(cols, "process_id");
        const lotId = getCol(cols, "lot_id");
        if (!processId && !lotId) {
          rows.push({ row: lineNo, status: "REJECTED", code: "PROCESS_MISSING", reason: "process_id ou lot_id obrigatório na importação." });
          rejectedCount++;
          await this.saveImportReceipt(actor.tenantId, importId, lineNo, { outcome: outcome || undefined, externalRef, status: "REJECTED", errorCode: "PROCESS_MISSING", errorReason: "process_id ou lot_id obrigatório na importação." });
          continue;
        }
        const target = await this.resolveEventLot(actor, normalizedEventId, { lotId, processId }, { round_number: roundNumber, outcome });
        if ("code" in target) {
          const reason = EVENT_LOT_LINE_REASONS[target.code];
          rows.push({ row: lineNo, status: "REJECTED", code: target.code, reason });
          rejectedCount++;
          await this.saveImportReceipt(actor.tenantId, importId, lineNo, { outcome: outcome || undefined, externalRef, status: "REJECTED", errorCode: target.code, errorReason: reason });
          continue;
        }
        const resolvedProcessId = target.processId;
        const itemBody: RawRecord = {
          round_number: roundNumber, outcome,
          sold_amount: getCol(cols, "sold_amount"), winner_ref: getCol(cols, "winner_ref"),
          winner_name: getCol(cols, "winner_name"),
          winner_document_type: getCol(cols, "winner_document_type"),
          winner_document_number: getCol(cols, "winner_document_number"),
          sale_note_reference: getCol(cols, "sale_note_reference"), lot_number: getCol(cols, "lot_number") || undefined,
          external_ref: externalRef || undefined, origin: "FILE_IMPORT",
          auction_on: readAuctionDate(Object.fromEntries(headers.map((name, index) => [name, cols[index]]))),
          accept_auction_date: getCol(cols, "accept_auction_date")?.toLowerCase() === "true",
        };
        targetProcessId = resolvedProcessId;
        if (outcome !== "NO_PAYMENT" || getCol(cols, "sold_amount") !== undefined) await this.assertSameOutcome(actor.tenantId, resolvedProcessId, roundNumber, outcome as AuctionOutcome);
        let attemptId: string | undefined;
        let replayed = false;
        if (outcome === "SOLD") {
          const soldRes = await this.recordSale(actor, resolvedProcessId, itemBody, normalizedEventId);
          attemptId = soldRes.attempt.id;
          replayed = soldRes.created === false;
        } else if (outcome === "DESERTED") {
          // R2-1886 §1: DESERTED reusa recordDesertedAfterLot SÓ em LOTTED, e esse ato exige auction:reclaim.
          const desertProcess = await this.impound.findProcessById(actor.tenantId, resolvedProcessId);
          if (!desertProcess) throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
          const desertedReplay = (await this.returnReading(actor, resolvedProcessId, "DESERTED", itemBody)).replay;
          if (!desertedReplay && desertProcess.status !== "LOTTED") {
            const code = desertProcess.status === "ACTIVE_CUSTODY" ? "auction_already_returned" : "invalid_transition";
            const reason = desertProcess.status === "ACTIVE_CUSTODY" ? "Este veículo já voltou ao pátio. Atualize a tela antes de registrar outro resultado." : "O veículo não está aguardando resultado sem lance neste leilão.";
            rows.push({ row: lineNo, status: "REJECTED", code, reason });
            rejectedCount++;
            await this.saveImportReceipt(actor.tenantId, importId, lineNo, { outcome, externalRef, processId: resolvedProcessId, status: "REJECTED", errorCode: code, errorReason: reason });
            continue;
          }
          if (!(actor.permissions ?? []).includes("auction:reclaim")) {
            rows.push({ row: lineNo, status: "REJECTED", code: "AUC_PERMISSAO_INSUFICIENTE", reason: "O registro de deserto sobre lote lotado exige a permissão auction:reclaim." });
            rejectedCount++;
            await this.saveImportReceipt(actor.tenantId, importId, lineNo, { outcome, externalRef, processId: resolvedProcessId, status: "REJECTED", errorCode: "AUC_PERMISSAO_INSUFICIENTE", errorReason: "O registro de deserto sobre lote lotado exige a permissão auction:reclaim." });
            continue;
          }
          const desertItemBody: RawRecord = itemBody;
          await this.recordDesertedAfterLot(actor, resolvedProcessId, desertItemBody, true);
          replayed = Boolean(desertedReplay);
        } else {
          const defaultRes = await this.defaultAuction(actor, resolvedProcessId, itemBody, true);
          attemptId = defaultRes.attempt.id;
          replayed = defaultRes.created === false;
        }
        const finalStatus = replayed ? "REPLAYED" : "APPLIED";
        if (replayed) replayedCount++; else appliedCount++;
        rows.push({ row: lineNo, status: finalStatus, attempt_id: attemptId });
        await this.saveImportReceipt(actor.tenantId, importId, lineNo, { outcome, externalRef, processId: resolvedProcessId, attemptId, status: finalStatus });
      } catch (err) {
        const ae = err instanceof AuctionError ? err : null;
        rejectedCount++;
        const currentProcess = err instanceof ImpoundError && targetProcessId !== undefined
          ? await this.impound.findProcessById(actor.tenantId, targetProcessId) : undefined;
        const alreadyReturned = currentProcess?.status === "ACTIVE_CUSTODY";
        const code = alreadyReturned ? "auction_already_returned" : resultLineCode(ae?.reason) ?? "ERROR";
        const reason = alreadyReturned ? "Este veículo já voltou ao pátio. Atualize a tela antes de registrar outro resultado."
          : currentProcess?.status === "AUCTION_CLOSED" ? "A venda deste veículo já foi encerrada. Confira o processo antes de enviar outro resultado."
          : ae?.message ?? (err instanceof ImpoundError ? err.message : "Não foi possível registrar o resultado.");
        rows.push({ row: lineNo, status: "REJECTED", code, reason, ...(ae?.changed ? { changed: ae.changed } : {}) });
        await this.saveImportReceipt(actor.tenantId, importId, lineNo, { outcome: outcome || undefined, externalRef, processId: ae?.changed ? targetProcessId : undefined, status: "REJECTED", errorCode: code, errorReason: reason });
        // B-LEILAO V2: a importação que traz resultado diferente do gravado CRIA A DIFERENÇA PENDENTE (outra pessoa decide).
        if (code === RESULT_DIFFERS_LINE_CODE && targetProcessId) {
          await this.noteResultDifference(actor, normalizedEventId, targetProcessId, {
            round_number: getCol(cols, "round_number"), outcome: getCol(cols, "outcome"),
            sold_amount: getCol(cols, "sold_amount"), winner_ref: getCol(cols, "winner_ref"),
            sale_note_reference: getCol(cols, "sale_note_reference"),
          }, importId, lineNo);
        }
      }
    }

    const finalStatus = rejectedCount > 0 ? "PARTIAL" : "COMPLETE";
    if (this.repository.finalizeResultImport) {
      await this.repository.finalizeResultImport({ tenantId: actor.tenantId, importId, status: finalStatus, appliedCount, replayedCount, rejectedCount });
    }
    return { importId, fileSha256, rowCount: dataLines.length, ...tallyImport(rows), rows, created: !existing };
  }

  // CA-E19 (M-E22) — cada recibo terminal é conferido com o que vale HOJE; só leitura, o recibo guardado não muda.
  private async receiptsStillMatch(existing: ResultImportReplay): Promise<boolean> {
    for (const receipt of existing.replayRows) {
      if (existing.replayInvalid.has(receipt.rowNumber)) continue;
      const stored = toPublicReceipt(receipt);
      const line = await this.receiptLine(existing.replayActor.tenantId, receipt, existing.replayLine(receipt.rowNumber));
      if (line.status !== stored.status || line.code !== stored.code) return false;
    }
    return true;
  }

  // Estado derivou do arquivo: o reenvio antigo MOSTRA as diferenças (linhas RESULT_DIFFERS + pendências criadas).
  private async replayWithDifferences(existing: ResultImportReplay) {
    const actor = existing.replayActor;
    const lines: ImportLine[] = [...existing.replayInvalid.values()];
    for (const receipt of existing.replayRows) {
      if (existing.replayInvalid.has(receipt.rowNumber)) continue;
      const read = existing.replayLine(receipt.rowNumber);
      const line = await this.receiptLine(actor.tenantId, receipt, read);
      lines.push(line);
      if (line.code === RESULT_DIFFERS_LINE_CODE && receipt.processId) {
        await this.noteResultDifference(actor, existing.eventId, receipt.processId, {
          round_number: read("round_number"), outcome: read("outcome"), sold_amount: read("sold_amount"),
          winner_ref: read("winner_ref"), sale_note_reference: read("sale_note_reference"),
        }, existing.id, receipt.rowNumber);
      }
    }
    lines.sort((a, b) => a.row - b.row);
    return { importId: existing.id, fileSha256: existing.fileSha256, rowCount: existing.rowCount, ...tallyImport(lines), rows: lines, created: false };
  }

  // B-LEILAO V2 — cria a diferença pendente (uma por processo+rodada; reenvios repetidos não empilham). "Não pago"
  // não é correção: a falta de pagamento é registrada em rodada nova (V1), nunca vira diferença decidível.
  private async noteResultDifference(
    actor: AuctionActorContext,
    eventId: string,
    processId: string,
    body: { readonly round_number?: string; readonly outcome?: string; readonly sold_amount?: string; readonly winner_ref?: string; readonly sale_note_reference?: string },
    importId?: string,
    rowNumber?: number,
  ): Promise<void> {
    if (!this.differences) return;
    const roundNumber = Number(body.round_number ?? "0");
    if (!Number.isInteger(roundNumber) || roundNumber < 1) return;
    const outcome = body.outcome;
    if (outcome !== "SOLD" && outcome !== "DESERTED") return;
    const state = await this.repository.getState(actor.tenantId, processId);
    const attempt = state?.attempts.find((candidate) => candidate.roundNumber === roundNumber);
    if (!state || !attempt) return;
    if (state.attempts.some((candidate) => candidate.roundNumber > roundNumber)) return;
    const saved = standingResult(attempt, state.attempts);
    const money = (value: string | undefined): string | undefined => {
      const text = (value ?? "").trim();
      return /^\d+(\.\d{1,2})?$/.test(text) ? text : undefined;
    };
    const proposed = {
      outcome: outcome as AuctionOutcome,
      soldAmount: money(body.sold_amount),
      winnerRef: (body.winner_ref ?? "").trim() || undefined,
      saleNoteReference: (body.sale_note_reference ?? "").trim() || undefined,
    };
    const changed = changedResultFields(saved, proposed);
    if (changed.length === 0) return;
    await this.differences.createPending({
      tenantId: actor.tenantId, eventId, processId, roundNumber,
      ...(importId ? { importId } : {}),
      ...(rowNumber ? { importRowNumber: rowNumber } : {}),
      saved, proposed, changedFields: changed,
      ...(actor.userId ? { proposedBy: actor.userId } : {}),
      proposedAt: new Date(),
    });
  }

  // B-LEILAO V2 — GET /auction-events/:eventId/result-differences: lista as pendentes (só as dos pátios da pessoa).
  async listResultDifferences(actor: AuctionActorContext, eventId: string) {
    const normalizedEventId = parseRequiredUuid(eventId, "eventId");
    await this.requireEventInScope(actor, normalizedEventId);
    const can = (permission: string) => ((actor.permissions ?? []) as readonly string[]).includes(permission);
    const canCorrect = can("auction:record_result") && can("impound:transition") && canReadNonDebtMoney(actor.permissions ?? []);
    if (!this.differences) return { differences: [], can_correct: false };
    const scope = await resolveScope(this.accessScopes, actor);
    return { ...(await this.differences.list(actor, normalizedEventId, scope)), can_correct: canCorrect };
  }

  // B-LEILAO V2 — POST /auction-events/:eventId/result-differences: a correção pedida na tela, sem planilha. Só cria a
  // diferença pendente da venda em pé; nada muda na venda até outra pessoa confirmar.
  async proposeResultDifference(actor: AuctionActorContext, eventId: string, body: RawRecord) {
    const normalizedEventId = parseRequiredUuid(eventId, "eventId");
    if (Object.keys(body).some((key) => !["process_id", "outcome", "sold_amount"].includes(key))) {
      throw new AuctionError(400, "AUCTION_INVALID", "invalid_result_difference_body", "The request has a field that is not accepted here.");
    }
    const processId = parseRequiredUuid(body.process_id, "process_id");
    if (body.outcome !== "SOLD" && body.outcome !== "DESERTED") {
      throw new AuctionError(422, "AUCTION_INVALID", "outcome_invalid", "outcome must be SOLD or DESERTED.");
    }
    const soldAmount = body.sold_amount;
    const amountOk = body.outcome === "SOLD"
      ? typeof soldAmount === "string" && /^(0|[1-9]\d{0,9})\.\d{2}$/.test(soldAmount)
      : soldAmount === undefined;
    if (!amountOk) throw new AuctionError(422, "AUCTION_INVALID", "invalid_sale_amount", "Informe o valor da venda em reais, com duas casas.");
    assertSeesSaleMoney(actor);
    await this.requireEventInScope(actor, normalizedEventId);
    const process = await this.assertAuctionProcessScope(actor, processId);
    if (!this.differences) throw new AuctionError(503, "AUCTION_UNAVAILABLE", "result_difference_unavailable", "Result corrections are unavailable.");
    const state = await this.repository.getState(actor.tenantId, processId);
    const sale = state && findActiveSale(state.attempts);
    const edict = state?.edicts.find((candidate) => candidate.roundNumber === sale?.roundNumber);
    if (!state || !sale || edict?.eventId !== normalizedEventId) {
      throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    // Pagamento confirmado ou veículo entregue: a correção do dinheiro é no acerto, não aqui.
    if (process.status !== "AUCTIONED") {
      throw new AuctionError(409, "AUCTION_CONFLICT", "vehicle_moved_on", "The sale moved on; the correction cannot be requested.");
    }
    const saved = standingResult(sale, state.attempts);
    const proposed = body.outcome === "SOLD" ? { ...saved, soldAmount: soldAmount as string } : { outcome: "DESERTED" as AuctionOutcome };
    const changedFields = changedResultFields(saved, proposed);
    if (changedFields.length === 0) throw new AuctionError(422, "AUCTION_INVALID", "result_unchanged", "The corrected result is the same as the recorded one.");
    const result = await this.differences.propose({
      tenantId: actor.tenantId, eventId: normalizedEventId, processId, roundNumber: sale.roundNumber, saved, proposed, changedFields,
      ...(actor.userId ? { proposedBy: actor.userId } : {}), proposedAt: new Date(),
    });
    return { ...result, processId, eventId: normalizedEventId };
  }

  // B-LEILAO V2 — POST /auction-events/:eventId/result-differences/decide: confirma ou recusa o conjunto, com motivo.
  async decideResultDifferences(actor: AuctionActorContext, eventId: string, body: RawRecord): Promise<{ readonly decided: number; readonly status: string }> {
    const normalizedEventId = parseRequiredUuid(eventId, "eventId");
    await this.requireEventInScope(actor, normalizedEventId);
    if (!this.differences) throw new AuctionError(404, "AUCTION_RESULT_DIFFERENCE_NOT_FOUND", "result_difference_not_found", "Result difference was not found.");
    const rawIds = Array.isArray((body as { difference_ids?: unknown }).difference_ids) ? (body as { difference_ids: unknown[] }).difference_ids : [];
    const differenceIds = rawIds.map((id) => parseRequiredUuid(String(id ?? ""), "difference_ids"));
    const decisionRaw = String(body.decision ?? "").trim().toLowerCase();
    if (decisionRaw !== "confirm" && decisionRaw !== "reject") {
      throw new AuctionError(422, "AUCTION_INVALID", "decision_invalid", "decision must be confirm or reject.");
    }
    // Motivo em branco é recusado em `decide`, depois de "quem pediu não decide": sem motivo, essa recusa continua (E2.5).
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (reason.length > 500) throw resultReasonInvalid();
    assertSeesSaleMoney(actor);
    const scope = await resolveScope(this.accessScopes, actor);
    return this.differences.decide(actor, normalizedEventId, scope, { differenceIds, decision: decisionRaw as "confirm" | "reject", reason });
  }

  // Cria o batch PROCESSING; se outro import concorrente do MESMO sha venceu a corrida (unique event_id+file_sha256),
  // devolve o batch vencedor em vez de explodir — o chamador vira replay/reconciliação (R2-1886 T-12 "sem duplicata").
  private async claimImportBatch(
    actor: AuctionActorContext,
    eventId: string,
    fileSha256: string,
    fileName: string,
    rowCount: number,
  ): Promise<string> {
    const importId = randomUUID();
    if (!this.repository.createResultImport) return importId;
    try {
      await this.repository.createResultImport({
        id: importId, tenantId: actor.tenantId, eventId, fileSha256, fileName,
        rowCount, appliedCount: 0, replayedCount: 0, rejectedCount: 0,
        status: "PROCESSING", createdBy: actor.userId, createdAt: new Date(),
      });
      return importId;
    } catch (err) {
      if ((err as { code?: string })?.code === "P2002") {
        const raced = await this.getResultImportBatch(actor.tenantId, eventId, fileSha256);
        if (raced) return raced.id;
      }
      throw err;
    }
  }

  private async getResultImportBatch(tenantId: string, eventId: string, fileSha256: string): Promise<{ id: string } | undefined> {
    if (!this.repository.getResultImportBySha256) return undefined;
    return this.repository.getResultImportBySha256(tenantId, eventId, fileSha256);
  }

  // Grava/atualiza um recibo de linha (upsert por (tenant,import,row_number)). Sem PII na reason/code.
  private async saveImportReceipt(
    tenantId: string,
    importId: string,
    rowNumber: number,
    receipt: { outcome?: string; externalRef?: string; processId?: string; attemptId?: string; status: "PENDING" | "APPLIED" | "REPLAYED" | "REJECTED" | "INTERRUPTED"; errorCode?: string; errorReason?: string },
  ): Promise<void> {
    if (!this.repository.saveResultImportRow) return;
    await this.repository.saveResultImportRow({
      id: randomUUID(), tenantId, importId, rowNumber,
      outcome: receipt.outcome, externalRef: receipt.externalRef, processId: receipt.processId, attemptId: receipt.attemptId,
      status: receipt.status, errorCode: receipt.errorCode, errorReason: receipt.errorReason,
      createdAt: new Date(), completedAt: receipt.status === "PENDING" ? undefined : new Date(),
    });
  }

  // B-LEG-M06-04 §2.5 — POST /auction-events/:eventId/lots/:lotId/withdraw (retirada do lote)
  async withdrawLot(actor: AuctionActorContext, eventId: string, lotId: string, body: RawRecord): Promise<unknown> {
    const normalizedEventId = parseRequiredUuid(eventId, "eventId");
    const normalizedLotId = parseRequiredUuid(lotId, "lotId");
    const { scope } = await this.requireLotEventInScope(actor, normalizedEventId);
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (!reason) {
      throw new AuctionError(422, "AUCTION_INVALID", "withdraw_reason_missing", "O motivo da retirada é obrigatório.");
    }
    const lot = await this.repository.getLotById?.(actor.tenantId, normalizedEventId, normalizedLotId);
    if (!lot || lot.eventId !== normalizedEventId || !actor.userId) throw auctionLotNotFound();
    const process = await this.assertAuctionProcessScope(actor, lot.processId, scope).catch((error: unknown) => { // segrecorte:F04a:withdrawLot predicate
      if (error instanceof AuctionError && error.reason === "process_not_found") throw auctionLotNotFound();
      throw error;
    });
    if (lot.withdrawnAt || lot.closedAt) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "lot_already_withdrawn", "This lot was already withdrawn.");
    }
    // Venda efetiva: SOLD sem NO_PAYMENT superador → 409
    const state = await this.repository.getState(actor.tenantId, lot.processId);
    const activeSoldRound = state ? findActiveSoldRound(state.attempts) : undefined;
    if (activeSoldRound !== undefined) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "effective_sale", "Cannot withdraw a lot with an effective sale; use the default/reclaim flow.");
    }
    // LOTTED: dirige reclaim (LOTTED→ACTIVE_CUSTODY)
    let reclaimExpectedCustodySeq: number | undefined;
    if (process.status === "LOTTED") {
      // R2-1886 §1 (A-R1.3): o reclaim tem rota dedicada que exige auction:reclaim — reusar o ato por esta rota
      // exige a MESMA autoridade no backend (escalonamento de permissão = GRAVE). Sem a chave → 403, ZERO escrita.
      if (!(actor.permissions ?? []).includes("auction:reclaim")) {
        throw new AuctionError(403, "AUCTION_PERMISSION_DENIED", "AUC_PERMISSAO_INSUFICIENTE", "A retirada de um lote LOTTED dirige o reclaim e exige a permissão auction:reclaim.");
      }
      reclaimExpectedCustodySeq = typeof body.custody_seq === "number" ? body.custody_seq : (state?.custodySeqHead ?? 0);
    } else if (!["AUCTION_ELIGIBLE", "AUCTION_PREP", "ACTIVE_CUSTODY"].includes(process.status)) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "invalid_transition", `Cannot withdraw lot for process in status ${process.status}.`);
    }
    const updatedLot = await this.repository.withdrawLotAtomic({
      tenantId: actor.tenantId,
      eventId: normalizedEventId,
      lotId: normalizedLotId,
      processId: lot.processId,
      expectedProcessStatus: process.status,
      reclaimExpectedCustodySeq,
      reason,
      actorId: actor.userId,
      occurredAt: new Date(),
    });
    return { lot: updatedLot, processStatus: process.status };
  }

  private async freezeChargeBasis(
    tenantId: string,
    processId: string,
    occurredAt: Date,
    actorId?: string,
  ): Promise<ReleaseChargeBasis> {
    const freezeClosing = await this.closeDailies(tenantId, processId, occurredAt, actorId);
    if (freezeClosing.errors > 0) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_daily_charges_unpostable", "Daily charges could not be posted for this process.");
    }
    const freezeChargeState = await this.chargeState(tenantId, processId, occurredAt);
    if (!freezeChargeState) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_gate_unresolved", "Charge state could not be resolved for this process; retry.");
    }
    if (freezeChargeState.dailyShortfall > 0) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_daily_charges_missing", "Daily charges are still missing for this process; retry.");
    }
    return {
      expectedDailyCount: freezeChargeState.nAccrueAtFreeze,
      enteredAt: freezeChargeState.enteredAt ?? null,
      frozenAt: occurredAt,
    };
  }

  // O edital de uma rodada (metadados + SIGILOSOS appraisal/min_bid) p/ o gate da venda. undefined se ausente.
  // Resultados são imutáveis: SOLD(1), NO_PAYMENT(2), próxima disputa(3).
  // Sem número no gesto, o servidor escolhe a rodada atual ou a próxima livre.
  private async resolveRoundNumber(tenantId: string, processId: string, body: RawRecord, mode: "new" | "default" | "designated" | "lotted"): Promise<number> {
    const supplied = body.round_number ?? body.roundNumber;
    if (supplied !== undefined && supplied !== null) return parseRoundNumber(supplied);
    const state = await this.repository.getState(tenantId, processId);
    const next = Math.max(0, ...(state?.attempts ?? []).map((attempt) => attempt.roundNumber)) + 1;
    if (mode === "new") return next;
    // Reentrega sem número conserva o resultado, sem consumir uma nova rodada.
    if (mode === "default") {
      const last = state?.attempts.at(-1);
      return state?.status === "ACTIVE_CUSTODY" && last?.outcome === "NO_PAYMENT" ? last.roundNumber : next;
    }
    if (mode === "lotted") {
      const standingSale = findActiveSoldRound(state?.attempts ?? []);
      if (standingSale !== undefined) return standingSale;
      const lotted = state?.edicts.find((edict) => edict.status === "LOTTED" && edict.roundNumber >= next);
      if (lotted) return lotted.roundNumber;
    }
    return state?.edicts.filter((edict) => edict.status === "DESIGNATED" && edict.roundNumber >= next)
      .sort((a, b) => a.roundNumber - b.roundNumber)[0]?.roundNumber ?? next;
  }

  private async readRoundEdict(tenantId: string, processId: string, roundNumber: number): Promise<AuctionEdict | undefined> {
    const edicts = await this.repository.listEdicts(tenantId, processId);
    return edicts.find((edict) => edict.roundNumber === roundNumber);
  }

  private toView(snapshot: AuctionStateSnapshot, financialInstitutionId?: string, financialInstitutionName?: string): AuctionView {
    return {
      attempts: snapshot.attempts,
      edicts: snapshot.edicts,
      strikeCount: snapshot.attempts.filter((attempt) => attempt.outcome === "DESERTED").length,
      maxAttempts: AUCTION_MAX_ATTEMPTS,
      status: snapshot.status,
      nextRoundNumber: Math.max(0, ...snapshot.attempts.map((attempt) => attempt.roundNumber)) + 1,
      resalePending: isResalePending(snapshot.status, snapshot.attempts, snapshot.edicts),
      custodySeq: snapshot.custodySeqHead,
      ...(financialInstitutionId !== undefined ? { financialInstitutionId } : {}),
      ...(financialInstitutionName !== undefined ? { financialInstitutionName } : {}),
    };
  }
}

// ── runtime (env-gate memory×prisma), espelha release.service.ts / impound.notifications.service.ts ─────────────
const memoryAuctionScopes: UserAccessScopeReader = {
  async listByUserForTenant(userId, tenantId) {
    const grants = await getMemoryUserAccessScopeStoreForTests().listByUserForTenant(userId, tenantId);
    if (grants.some((grant) => grant.scope_type === "ORGANIZATION")) return grants;
    const branchIds = grants.flatMap((grant) => grant.scope_type === "BRANCH" && grant.branch_id ? [grant.branch_id] : []);
    // F8 — a segunda origem de pátios: o grupo, a par da filial (a MESMA derivação do leitor canônico).
    const yardGroupIds = grants.flatMap((grant) => grant.scope_type === "YARD_GROUP" && grant.yard_group_id ? [grant.yard_group_id] : []);
    if (!branchIds.length && !yardGroupIds.length) return grants;
    const { items } = await getMemoryYardRepositoryForTests().listYards({
      tenantId, allowedBranchIds: undefined, allowedYardIds: undefined, offset: 0, limit: Number.MAX_SAFE_INTEGER,
    });
    const derivedYards = items.filter((yard) =>
      (yard.branchId !== undefined && branchIds.includes(yard.branchId)) ||
      (yard.yardGroupId !== undefined && yardGroupIds.includes(yard.yardGroupId)),
    );
    return [...grants, ...derivedYards.map((yard) => ({ scope_type: "YARD", yard_id: yard.id }))];
  },
};

const memoryAuctionRepository = new InMemoryAuctionRepository(
  getMemoryImpoundRepositoryForTests(),
  (tenantId, processId) => getMemoryReleaseRepositoryForTests().hasActiveRelease(tenantId, processId),
  (tenantId, processId, now) => memoryChargeService.getReleaseChargeState(tenantId, processId, now),
  memoryAuctionScopes,
  {
    repository: getMemoryChargeRepositoryForTests(),
    accrue: (tenantId, processId, cutoff, actorId, excluded) =>
      memoryChargeService.accrueProcess(tenantId, processId, cutoff, actorId, undefined, excluded),
  },
);
const memoryChargeService = createMemoryChargeService();
let defaultAuctionServicePromise: Promise<AuctionService> | undefined;

async function memoryVerifyChain(tenantId: string, processId: string): Promise<VerifyChainResult | undefined> {
  const snapshot = await getMemoryImpoundRepositoryForTests().readChainSnapshot(tenantId, processId);
  if (!snapshot) return undefined;
  return verifyChain({ tenantId, processId, events: snapshot.events, head: snapshot.head, crossAnchors: snapshot.crossAnchors });
}

export function createMemoryAuctionService(): AuctionService {
  wireMemoryAuctionPickupDeps();
  memoryAuctionRepository.setSamePersonDefaultDeps({
    isGroupManager: async () => false,
    listAdministrators: async () => [],
    notify: async (input) => { await createMemoryRecipientNotificationService().createNotification(input as CreateNotificationInput); },
    audit: async () => {}, // A memória mantém a trilha saneada no próprio repositório de leilão.
    transaction: async () => { throw new Error("auction_memory_exception_transaction_unavailable"); },
  });
  return new AuctionService(
    memoryAuctionRepository,
    getMemoryImpoundRepositoryForTests(),
    (tenantId, processId) => memoryAuctionRepository.getAuctionProfile(tenantId, processId),
    (tenantId, processId) => getMemoryNotificationRepositoryForTests().listNotifications({ tenantId, processId }),
    (tenantId, processId) => memoryVerifyChain(tenantId, processId),
    (tenantId, processId) => getMemoryReleaseRepositoryForTests().hasActiveRelease(tenantId, processId),
    (tenantId, processId, now, actorId, excluded) => memoryChargeService.accrueProcess(tenantId, processId, now, actorId, undefined, excluded),
    (tenantId, processId, now) => memoryChargeService.getReleaseChargeState(tenantId, processId, now),
    createAuctionInspectionComplete(getMemoryImpoundRepositoryForTests(), getMemoryLegacyInspectionRepository()),
    async (tenantId, processId) => {
      const statement = await memoryChargeService.getStatement({ tenantId, userId: "system", roles: [], permissions: [] }, processId);
      return statement.lines.some((line) => line.kind === "REMOVAL");
    },
    undefined,
    memoryAuctionScopes,
    (tenantId, processId) => createMemoryNotificationService().dispatchService!.getOwnerArSummary(tenantId, processId),
    notifySettledLotsAfterCommit,
    memoryEventYardBranches,
    { debtsSettled: memoryDebtsSettled },
    new AuctionResultDifferenceService(memoryAuctionRepository, {
      processYard: async (tenantId, processId) => (await getMemoryImpoundRepositoryForTests().findProcessById(tenantId, processId))?.yardId,
      isGroupManager: (tenantId, userId, at) => memoryAuctionRepository.isActiveGroupManager(tenantId, userId, at),
      saleRules: async (tenantId, processId, roundNumber) =>
        (await memoryAuctionRepository.getState(tenantId, processId))?.edicts.find((edict) => edict.roundNumber === roundNumber),
      describeVehicle: async (tenantId, processId) => describeResultVehicle(await getMemoryImpoundRepositoryForTests().findProcessById(tenantId, processId)),
    }),
  );
}

// B-LEG-M06-05a — paridade de memória da retirada: pessoas, papéis, restrições, ordem M01 e vaga dos stores de memória.
function wireMemoryAuctionPickupDeps(): void {
  const impound = getMemoryImpoundRepositoryForTests();
  const roles = getMemoryProcessPartyRoleRepositoryForTests();
  memoryAuctionRepository.setPickupDeps({
    endRole: (tenantId, roleId, actorId) => roles.end(tenantId, roleId, actorId),
    winnerTransaction: (tenantId, processId, work) => roles.runProcessAtomic(tenantId, processId, work),
    findParty: (tenantId, partyId) => getMemoryPartyRepositoryForTests().findById(tenantId, partyId),
    findActiveRoles: (tenantId, processId, role) => roles.findActiveByRole(tenantId, processId, role),
    findRoleById: (tenantId, roleId) => roles.findById(tenantId, roleId),
    createRole: (input) => roles.create({ ...input, snapshot: input.snapshot as Parameters<typeof roles.create>[0]["snapshot"] }),
    snapshotOf: (party, extras) => buildPartySnapshot(party as Parameters<typeof buildPartySnapshot>[0], extras),
    listLegalRestrictions: (tenantId, processId) => impound.listLegalRestrictions(tenantId, processId),
    hasActiveHold: async (tenantId, processId) => {
      try {
        await impound.assertNoActiveExitHold(tenantId, processId);
        return false;
      } catch (error) {
        if (error instanceof ImpoundError && error.reason === "impound_exit_held") return true;
        throw error;
      }
    },
    vacateSpots: async (tenantId, processId, actorId) => {
      const process = await impound.findProcessById(tenantId, processId);
      if (!process?.yardId) return;
      const yard = getMemoryYardRepositoryForTests();
      const spots = await yard.listSpotsByYard({ tenantId, yardId: process.yardId });
      for (const spot of spots.filter((candidate) => candidate.currentProcessId === processId)) {
        await yard.vacate({ tenantId, spotId: spot.id, actorId, expectedProcessId: processId });
      }
    },
  });
}

export function getMemoryAuctionRepositoryForTests(): InMemoryAuctionRepository {
  return memoryAuctionRepository;
}

export async function createDefaultAuctionService(): Promise<AuctionService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryAuctionService();
  }
  defaultAuctionServicePromise ??= createPrismaAuctionService();
  return defaultAuctionServicePromise;
}

export function resetAuctionRuntimeForTests(): void {
  memoryAuctionRepository.reset();
  resetMemoryLegacyInspectionRepositoryForTests();
  defaultAuctionServicePromise = undefined;
}

async function createPrismaAuctionService(): Promise<AuctionService> {
  const { createPrismaAuctionRepository, createPrismaAuctionPorts } = await import("./auction-prisma.repository.js");
  const { createPrismaImpoundRepository } = await import("../impound/impound-prisma.repository.js");
  const { createDefaultChargeService } = await import("../charging/charge.service.js");
  const { prisma } = await import("../../database/prisma.js");
  const { RlsUserAccessScopeRepository } = await import("../core-saas/repositories/user-access-scope.repository.js");
  const [repository, impound, ports, charge, notificationService] = await Promise.all([
    createPrismaAuctionRepository(),
    createPrismaImpoundRepository(),
    createPrismaAuctionPorts(),
    createDefaultChargeService(),
    createDefaultNotificationService(),
  ]);
  const { PrismaAuctionResultDifferenceRepository } = await import("./auction-result-difference-prisma.repository.js");
  const differences = new AuctionResultDifferenceService(new PrismaAuctionResultDifferenceRepository(prisma), {
    processYard: async (tenantId, processId) => (await impound.findProcessById(tenantId, processId))?.yardId,
    isGroupManager: (tenantId, userId, at) => repository.isActiveGroupManager(tenantId, userId, at),
    saleRules: async (tenantId, processId, roundNumber) =>
      (await repository.getState(tenantId, processId))?.edicts.find((edict) => edict.roundNumber === roundNumber),
    describeVehicle: async (tenantId, processId) => describeResultVehicle(await impound.findProcessById(tenantId, processId)),
  });
  return new AuctionService(
    repository,
    impound,
    ports.profile,
    ports.notifications,
    ports.verifyChain,
    ports.hasActiveRelease,
    (tenantId, processId, now, actorId) => charge.accrueProcess(tenantId, processId, now, actorId),
    (tenantId, processId, now) => charge.getReleaseChargeState(tenantId, processId, now),
    ports.inspectionComplete,
    ports.removalPosted,
    undefined,
    new RlsUserAccessScopeRepository(prisma),
    (tenantId, processId) => notificationService.dispatchService!.getOwnerArSummary(tenantId, processId),
    notifySettledLotsAfterCommit,
    new RlsYardBranchReader(prisma),
    ports,
    differences,
  );
}

function readEventFields(body: RawRecord): AuctionEventFields {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (name.length < 1 || name.length > 50) throw new AuctionError(422, "AUCTION_INVALID", "name_invalid", "Name must have 1 to 50 characters.");
  const date = (value: unknown, required: boolean, field: string): Date | null => {
    if ((value === undefined || value === null || value === "") && !required) return null;
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new AuctionError(422, "AUCTION_INVALID", `${field}_invalid`, "Date must be YYYY-MM-DD.");
    const parsed = new Date(`${value}T00:00:00.000Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw new AuctionError(422, "AUCTION_INVALID", `${field}_invalid`, "Date is invalid.");
    return parsed;
  };
  const legacyClassificationLabel = parseLegacyClassificationLabel(body.legacy_classification_label);
  return {
    branchId: body.branch_id === undefined || body.branch_id === null ? null : parseRequiredUuid(body.branch_id, "branch_id"),
    name, auctionOn: date(body.auction_on, true, "auction_on")!, edictOn: date(body.edict_on, false, "edict_on"),
    // Classe explícita vale; sem ela, só o mapa APROVADO decide (vazio hoje → null = espera, E6/D5).
    classification: parseClassification(body.classification) ?? mapLegacyAuctionClassification(legacyClassificationLabel),
    legacyClassificationLabel,
  };
}

function expectedVersion(body: RawRecord): number {
  const value = body.expectedVersion;
  if (!Number.isInteger(value) || (value as number) < 1) throw new AuctionError(422, "AUCTION_INVALID", "expected_version_invalid", "expectedVersion must be a positive integer.");
  return value as number;
}

function requiredReason(body: RawRecord): string {
  const value = typeof body.reason === "string" ? body.reason.trim() : "";
  if (!value || value.length > 500) throw new AuctionError(422, "AUCTION_INVALID", "reason_invalid", "Reason must have 1 to 500 characters.");
  return value;
}

function page(query: RawRecord) {
  const pageValue = query.page === undefined ? 1 : Number(query.page);
  const limit = query.limit === undefined ? 25 : Number(query.limit);
  if (!Number.isInteger(pageValue) || pageValue < 1 || !Number.isInteger(limit) || limit < 1 || limit > 100)
    throw new AuctionError(422, "AUCTION_INVALID", "page_invalid", "Pagination is invalid.");
  return { offset: (pageValue - 1) * limit, limit, page: pageValue };
}

function parseEventSituation(value: unknown): AuctionEventSituation | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!(AUCTION_EVENT_SITUATIONS as readonly string[]).includes(normalized)) {
    throw new AuctionError(422, "AUCTION_INVALID", "situation_invalid", "situation must be one of draft, published, passed or cancelled.");
  }
  return normalized as AuctionEventSituation;
}

function parseEventWindow(value: unknown): AuctionEventWindow | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!(AUCTION_EVENT_WINDOWS as readonly string[]).includes(normalized)) {
    throw new AuctionError(422, "AUCTION_INVALID", "window_invalid", "window must be next_30.");
  }
  return normalized as AuctionEventWindow;
}

function parseDateOnlyFilter(value: unknown, reason: "auction_on_from_invalid" | "auction_on_to_invalid" | "on_date_invalid"): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized) || Number.isNaN(new Date(normalized + "T00:00:00.000Z").getTime())) {
    throw new AuctionError(422, "AUCTION_INVALID", reason, "Date must be in YYYY-MM-DD format.");
  }
  return normalized;
}

function parseEventClassificationFilter(value: unknown): AuctionEventListQuery["classification"] {
  if (value === undefined || value === null || value === "") return undefined;
  const normalized = typeof value === "string" ? value.trim() : "";
  if (normalized === "none") return "none";
  return parseClassification(normalized);
}

function parseSummaryMonth(value: unknown): string {
  const fallback = deriveBusinessDate(new Date()).slice(0, 7);
  if (value === undefined || value === null || value === "") return fallback;
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!/^\d{4}-\d{2}$/.test(normalized) || Number.isNaN(new Date(normalized + "-01T00:00:00.000Z").getTime())) {
    throw new AuctionError(422, "AUCTION_INVALID", "month_invalid", "month must be in YYYY-MM format.");
  }
  return normalized;
}

function parseRequiredEdictOn(body: RawRecord): Date {
  const value = body.edict_on;
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized) || Number.isNaN(new Date(normalized + "T00:00:00.000Z").getTime())) {
    throw new AuctionError(422, "AUCTION_INVALID", "edict_on_invalid", "edict_on must be a valid date (YYYY-MM-DD).");
  }
  return new Date(normalized + "T00:00:00.000Z");
}

function listQuery(query: RawRecord): AuctionEventListQuery {
  const { offset, limit } = page(query);
  const sort = query.sort === undefined ? "auction_on" : query.sort;
  if (typeof sort !== "string" || !(AUCTION_EVENT_SORT_FIELDS as readonly string[]).includes(sort))
    throw new AuctionError(422, "AUCTION_INVALID", "sort_invalid", "Sort field is invalid.");
  const branchId = query.branch_id === undefined && query.branchId === undefined
    ? undefined
    : parseRequiredUuid(query.branch_id ?? query.branchId, "branch_id");
  return {
    search: typeof query.search === "string" ? query.search.trim().slice(0, 100) : "",
    sort: sort as AuctionEventListQuery["sort"],
    order: query.order === "asc" ? "asc" : "desc",
    offset, limit,
    includeCancelled: query.includeCancelled === "true",
    today: deriveBusinessDate(new Date()),
    situation: parseEventSituation(query.situation),
    window: parseEventWindow(query.window),
    classification: parseEventClassificationFilter(query.classification),
    branchId,
    auctionOnFrom: parseDateOnlyFilter(query.auction_on_from ?? query.auctionOnFrom, "auction_on_from_invalid"),
    auctionOnTo: parseDateOnlyFilter(query.auction_on_to ?? query.auctionOnTo, "auction_on_to_invalid"),
    onDate: parseDateOnlyFilter(query.on_date ?? query.onDate, "on_date_invalid"),
  };
}

function readLotSelection(
  body: AddLotsBody & { readonly process_id?: unknown },
  mode: "include" | "preview" = "include",
): string[] {
  if (body.process_id !== undefined) {
    throw new AuctionError(400, "AUCTION_BODY_INVALID", "lot_body_ambiguous", "Use exactly one of process_id or process_ids.");
  }
  if (!Array.isArray(body.process_ids) || body.process_ids.length === 0) {
    throw new AuctionError(400, "PROCESS_IDS_REQUIRED", "process_ids_required", "process_ids must be a non-empty array.");
  }
  if (body.process_ids.length > 500) {
    throw new AuctionError(400, "PROCESS_IDS_INVALID", "process_ids_limit", "process_ids must contain at most 500 items.");
  }
  const processIds = body.process_ids.map((pid: unknown, i: number) => {
    const id = parseRequiredUuid(pid, `process_ids[${i}]`);
    return mode === "preview" ? id.toLowerCase() : id;
  });
  if (new Set(processIds).size !== processIds.length) {
    throw new AuctionError(400, "PROCESS_IDS_INVALID", "process_ids_duplicate", "process_ids must contain unique UUIDs.");
  }
  return processIds;
}

// B-LEG-M06-02 — Dados de um processo candidato à elegibilidade (pré-computados pelo port para evitar N+1 no service).
export type AuctionEligibilityCandidateData = AuctionReadinessCandidate & {
  readonly processId: string;
  readonly yardId: string | null;
  readonly authorityId: string;
  readonly enteredAt: Date | null;
  readonly branchId: string | null;
  readonly plate: string | null;
  readonly vehicleLabel: string | null;
  readonly timezone: string;                // do pátio (yard.timezone); default "America/Sao_Paulo"
  readonly restrictionAlerts: readonly { type: string; label: string }[];
  readonly notificationTrailComplete: boolean;
  readonly chainOk: boolean;
  readonly hasActiveRelease: boolean;
  readonly eventLots?: { readonly activeEventId?: string; readonly withdrawn: boolean };
};
// O recorte é aplicado à consulta de custódia antes do limite de candidatos.
type AuctionCandidateSelection = { readonly processIds?: readonly string[]; readonly plate?: string; readonly eventId?: string };

export type AuctionEligibilityCandidatesPort = (
  tenantId: string, scope?: EffectiveUserAccessScope, selection?: AuctionCandidateSelection,
) => Promise<readonly AuctionEligibilityCandidateData[]>;

export type AuctionEligibilityPagesPort = (
  tenantId: string, scope?: EffectiveUserAccessScope, selection?: AuctionCandidateSelection,
) => AsyncIterable<readonly AuctionEligibilityCandidateData[]>;
// Port de fotografia do saldo na data do leilão (projection.balance do M03 getStatement com asOfDate=auctionOn).
// O ator é a requisição REAL: a cobrança exige usuário real (anyUuid em charge.process-access.ts); sem ele,
// a leitura falha e a massa recusaria tudo (ou gravaria 0,00 em silêncio).
export type AuctionEventBalanceSnapshotPort = (
  tenantId: string,
  processId: string,
  asOfDate: string, // YYYY-MM-DD
  actor: AuctionActorContext,
) => Promise<{ projectionBalance: string; asOf: string; asOfSource: string; blocked?: "no_current_tariff"; blockedBy?: "legacy_billed_period_unconfirmed" | "no_daily_service" } | null>;

async function snapshotBalanceForLot(
  port: AuctionEventBalanceSnapshotPort,
  tenantId: string,
  processId: string,
  auctionOn: string,
  actor: AuctionActorContext,
): Promise<{ balanceSnapshot: string; balanceAsOf: string; balanceAsOfSource: string }> {
  const projection = await port(tenantId, processId, auctionOn, actor).catch((error: unknown) => {
    if (error instanceof ChargeError && error.statusCode === 404 && error.reason === "process_not_found") {
      throw auctionLotProcessNotFound();
    }
    throw error;
  });
  if (projection?.blocked === "no_current_tariff") {
    const reason = projection.blockedBy === "legacy_billed_period_unconfirmed"
      ? projection.blockedBy : AUCTION_ELIGIBILITY_REASONS.noCurrentTariff;
    throw new AuctionLotsNotEligibleError([{ process_id: processId, reasons: [reason] }],
      422, "AUCTION_INVALID", reason, `Balance cannot be photographed for process ${processId}.`);
  }
  if (!projection) {
    throw new AuctionError(422, "AUCTION_INVALID", "balance_projection_unavailable",
      `Balance projection for process ${processId} is unavailable.`);
  }
  return {
    balanceSnapshot: projection.projectionBalance,
    balanceAsOf: projection.asOf,
    balanceAsOfSource: projection.asOfSource,
  };
}

// B-LEG-M06-01c-P2 (P2-1.1) — resolução de escopo compartilhada por AuctionService e AuctionEventService.
// Sem reader (construção direta legada) equivale a organização toda, preservando o comportamento antigo.
// ── B-LEG-M06-05a — chaves e corpo dos atos de retirada ──
const PICKUP_WRITE_PERMISSIONS = ["auction:pickup", "impound:transition"] as const;
const PICKUP_REPLACE_PERMISSIONS = ["auction:pickup", "impound:transition", "auction:pickup_authorization_revoke"] as const;
const PICKUP_TEXT_MAX = 500;

// Segunda camada (o middleware é a primeira): cada chave é conferida no serviço, sem atalho de papel.
function assertPickupPermissions(actor: AuctionActorContext, keys: readonly string[]): void {
  const granted = new Set<string>(actor.permissions ?? []);
  for (const key of keys) {
    if (!granted.has(key)) throw new AuctionError(403, "AUCTION_FORBIDDEN", "permission_required", "Permission is required for this action.");
  }
}

function pickupOptionalText(value: unknown, field: string, max: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw pickupError(422, `${field}_invalid`);
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > max) throw pickupError(422, `${field}_too_long`);
  return trimmed;
}

// Allowlist estrita do corpo (§3.3): pessoas, relação, documento da autorização, transporte e observação. Qualquer
// outro campo (inclusive hora, autor, organização, papel, arquivo) é ignorado.
function parsePickupAuthorizationFields(body: RawRecord): AuctionPickupAuthorizationFields {
  const winnerPartyId = parsePickupPartyId(body.winner_party_id, "winner_party");
  const collectorPartyId = parsePickupPartyId(body.collector_party_id, "collector_party");
  const collectorRelationship = pickupOptionalText(body.collector_relationship, "collector_relationship", 120);
  const authorizationDocumentReference = pickupOptionalText(body.authorization_document_reference, "authorization_document_reference", 120);
  if (collectorPartyId !== winnerPartyId) {
    if (!collectorRelationship) throw pickupError(422, "collector_relationship_required");
    if (!authorizationDocumentReference) throw pickupError(422, "authorization_document_required");
  }
  const rawTransport = body.transport;
  if (rawTransport !== undefined && rawTransport !== null && (typeof rawTransport !== "object" || Array.isArray(rawTransport))) {
    throw pickupError(422, "transport_invalid");
  }
  const transport = (rawTransport ?? {}) as RawRecord;
  const modality = transport.modality === undefined || transport.modality === null ? null : transport.modality;
  if (modality !== null && !(AUCTION_PICKUP_TRANSPORT_MODALITIES as readonly unknown[]).includes(modality)) throw pickupError(422, "transport_modality_invalid");
  return {
    winnerPartyId,
    collectorPartyId,
    collectorRelationship,
    authorizationDocumentReference,
    transport: {
      modality: modality as AuctionPickupTransportModality | null,
      plate: pickupOptionalText(transport.plate, "transport_plate", 10)?.toUpperCase() ?? null,
      carrierName: pickupOptionalText(transport.carrier_name, "transport_carrier_name", 120),
    },
    observation: pickupOptionalText(body.observation, "observation", PICKUP_TEXT_MAX),
  };
}

function parsePickupPartyId(value: unknown, field: string): string {
  if (value === undefined || value === null || value === "") throw pickupError(422, `${field}_required`);
  try {
    return parseRequiredUuid(value, field);
  } catch {
    throw pickupError(422, `${field}_invalid`);
  }
}

export function describeResultVehicle(process: { readonly vehiclePlate?: string | null; readonly vehicleBrand?: string | null; readonly vehicleModel?: string | null } | undefined) {
  return process ? { plate: process.vehiclePlate ?? null, vehicle: [process.vehicleBrand, process.vehicleModel].filter(Boolean).join(" ") || null } : undefined;
}

async function resolveScope(reader: UserAccessScopeReader | undefined, actor: AuctionActorContext): Promise<EffectiveUserAccessScope> {
  if (!reader) {
    return { organizationWide: true, branchIds: new Set(), yardIds: new Set(), teamIds: new Set(), authorityIds: new Set() };
  }
  return resolveActorAccessScope(reader, actor);
}

export type AuctionEventBalancePagePort = (
  actor: AuctionActorContext, processIds: readonly string[], asOf: string, now: Date,
) => Promise<ReadonlyMap<string, Awaited<ReturnType<AuctionEventBalanceSnapshotPort>> | "as_of_in_past">>;

function eventDateInPast(): AuctionError {
  return new AuctionError(409, "AUCTION_CONFLICT", AUCTION_ELIGIBILITY_REASONS.eventDateInPast, "Auction event date is in the past.");
}

function candidateAuctionDateIsPast(auctionOn: string, now: Date, candidate?: AuctionEligibilityCandidateData): boolean {
  return auctionDateIsPast(auctionOn, now, candidate?.timezone ?? "America/Sao_Paulo");
}

export class AuctionEventService {
  constructor(
    private readonly repository: AuctionEventRepository,
    private readonly accessScopes?: UserAccessScopeReader,
    private readonly eligibilityCandidates?: AuctionEligibilityCandidatesPort,
    private readonly balanceSnapshot?: AuctionEventBalanceSnapshotPort,
    private readonly yardBranches?: YardBranchReader,
    private readonly debtsSettled?: AuctionDebtsSettledPort,
    private readonly balancePage?: AuctionEventBalancePagePort,
    private readonly candidatePages?: AuctionEligibilityPagesPort,
  ) {}

  private resolveEventCatalogScope(actor: AuctionActorContext): Promise<EffectiveUserAccessScope> {
    if (!this.accessScopes) throw this.scopeReaderUnavailable();
    return resolveEffectiveActorAccessScope(this.accessScopes, actor);
  }

  private scopeReaderUnavailable(): AuctionError {
    return new AuctionError(503, "AUCTION_SCOPE_UNAVAILABLE", "scope_reader_unavailable", "Access scope is unavailable.");
  }

  private requireScope(actor: AuctionActorContext): Promise<EffectiveUserAccessScope> {
    if (!this.accessScopes) throw this.scopeReaderUnavailable();
    return resolveActorAccessScope(this.accessScopes, actor);
  }

  private async readableBranches(actor: AuctionActorContext, scope: EffectiveUserAccessScope) {
    if (scope.organizationWide || scope.yardIds.size === 0) {
      return { organizationWide: scope.organizationWide, branchIds: scope.branchIds, includesGlobal: scope.organizationWide };
    }
    if (!this.yardBranches) throw this.scopeReaderUnavailable();
    return resolveReadableBranchResourceScope(scope, this.yardBranches, actor.tenantId);
  }

  private requireReadableEvent(event: AuctionEventRecord | undefined, readable: ReadableBranchResourceScope): AuctionEventRecord {
    if (!event || !canReadBranchResource(readable, event.branchId)) {
      throw auctionEventNotFound();
    }
    return event;
  }

  private requireWritableBranch(scope: EffectiveUserAccessScope, branchId: string | null) {
    if (!canWriteBranchResource(scope, branchId?.toLowerCase() ?? null)) {
      throw new AuctionError(403, "FORBIDDEN", "branch_scope_forbidden", "The actor cannot change auction events of this branch.");
    }
  }

  async create(actor: AuctionActorContext, body: RawRecord) {
    const actionId = parseRequiredUuid(body.client_action_id, "client_action_id");
    const fields = readEventFields(body);
    if (!fields.branchId) throw new AuctionError(422, "AUCTION_INVALID", "branch_id_required", "branch_id is required.");
    if (!fields.edictOn) throw new AuctionError(422, "AUCTION_INVALID", "edict_on_invalid", "Date must be YYYY-MM-DD.");
    this.requireWritableBranch(await this.resolveEventCatalogScope(actor), fields.branchId);
    return this.repository.create(actor.tenantId, actor.userId, actionId, fields, true);
  }
  private async readScope(actor: AuctionActorContext, processes: EffectiveUserAccessScope): Promise<AuctionEventReadScope> {
    return { events: await this.readableBranches(actor, processes), processes };
  }

  async list(actor: AuctionActorContext, query: RawRecord) {
    const filters = listQuery(query);
    const scope = await this.resolveEventCatalogScope(actor);
    return this.repository.list(actor.tenantId, filters, await this.readScope(actor, scope));
  }
  async get(actor: AuctionActorContext, eventId: string) {
    const id = parseRequiredUuid(eventId, "eventId");
    const scope = await this.resolveEventCatalogScope(actor);
    const readable = await this.readableBranches(actor, scope);
    const event = this.requireReadableEvent(await this.repository.get(actor.tenantId, id), readable);
    return { event, changes: await this.repository.changes(actor.tenantId, id) };
  }
  async summary(actor: AuctionActorContext, query: RawRecord): Promise<AuctionEventSummary> {
    const today = deriveBusinessDate(new Date());
    const month = parseSummaryMonth(query.month);
    const scope = await this.resolveEventCatalogScope(actor);
    return this.repository.summary(actor.tenantId, { today, month }, await this.readScope(actor, scope));
  }
  async writableBranches(actor: AuctionActorContext) {
    const scope = await this.resolveEventCatalogScope(actor);
    const { createDefaultBranchService } = await import("../branches/branch.service.js");
    const branches = await createDefaultBranchService();
    const items: { id: string; name: string }[] = [];
    for (let offset = 0; ; offset += 100) {
      const page = await branches.list(actor, { kind: "FILIAL", status: "active", limit: 100, offset });
      items.push(...page.items.filter((branch) => canWriteBranchResource(scope, branch.id)).map(({ id, name }) => ({ id, name })));
      if (offset + page.items.length >= page.total || page.items.length === 0) break;
    }
    return items;
  }
  async update(actor: AuctionActorContext, eventId: string, body: RawRecord) {
    const id = parseRequiredUuid(eventId, "eventId");
    const scope = await this.requireScope(actor);
    const current = this.requireReadableEvent(await this.repository.get(actor.tenantId, id), await this.readableBranches(actor, scope));
    this.requireWritableBranch(scope, current.branchId);
    const merged = {
      branch_id: Object.hasOwn(body, "branch_id") ? body.branch_id : current.branchId,
      name: Object.hasOwn(body, "name") ? body.name : current.name,
      auction_on: Object.hasOwn(body, "auction_on") ? body.auction_on : current.auctionOn.toISOString().slice(0, 10),
      edict_on: Object.hasOwn(body, "edict_on") ? body.edict_on : current.edictOn?.toISOString().slice(0, 10) ?? null,
      classification: Object.hasOwn(body, "classification") ? body.classification : current.classification,
      legacy_classification_label: Object.hasOwn(body, "legacy_classification_label") ? body.legacy_classification_label : current.legacyClassificationLabel,
    };
    const fields = readEventFields(merged);
    this.requireWritableBranch(scope, fields.branchId);
    const version = expectedVersion(body);
    if (version !== current.version) throw new AuctionError(409, "AUCTION_CONFLICT", "version_conflict", "Auction event version changed.");
    return this.repository.update(actor.tenantId, id, actor.userId, version, fields,
      typeof body.reason === "string" ? body.reason.trim().slice(0, 500) || null : null, true);
  }
  async cancel(actor: AuctionActorContext, eventId: string, body: RawRecord) {
    const id = parseRequiredUuid(eventId, "eventId");
    const version = expectedVersion(body);
    const reason = requiredReason(body);
    const scope = await this.requireScope(actor);
    if (!scope.organizationWide) {
      const current = this.requireReadableEvent(await this.repository.get(actor.tenantId, id), await this.readableBranches(actor, scope));
      this.requireWritableBranch(scope, current.branchId);
      if (version !== current.version) throw new AuctionError(409, "AUCTION_CONFLICT", "version_conflict", "Auction event version changed.");
    }
    return this.repository.cancel(actor.tenantId, id, actor.userId, version, reason, true);
  }
  async addLot(actor: AuctionActorContext, eventId: string, body: RawRecord) {
    const result = await this.includeLots(actor, eventId, { process_ids: [parseRequiredUuid(body.process_id, "process_id")] },
      this.lotCreationFields(body));
    return result.items[0]!;
  }

  async listLots(actor: AuctionActorContext, eventId: string, query: RawRecord) {
    const id = parseRequiredUuid(eventId, "eventId");
    const { offset, limit } = page(query);
    const scope = await this.requireScope(actor);
    return this.repository.listLots(actor.tenantId, id, offset, limit, await this.readScope(actor, scope));
  }

  private async readEligibilityEvent(actor: AuctionActorContext, eventId: string, mode: "list" | "preview") {
    const scope = await this.requireScope(actor);
    const readable = await this.readableBranches(actor, scope);
    if (!this.eligibilityCandidates || !this.balanceSnapshot) {
      throw new AuctionError(500, "PORT_NOT_CONFIGURED", "port_not_configured", "Eligibility ports not configured.");
    }
    const id = parseRequiredUuid(eventId, "eventId");
    const event = this.requireReadableEvent(await this.repository.getEventForEligible(actor.tenantId, id), readable);
    if (event.status === "CANCELLED") {
      throw new AuctionError(422, "AUCTION_EVENT_CANCELLED", "event_cancelled", "Cannot list eligible processes for a cancelled event.");
    }
    if (mode === "preview" && event.status !== "DRAFT") {
      throw new AuctionError(422, "AUCTION_EVENT_NOT_DRAFT", "event_not_draft", "Lots can only be previewed for a draft event.");
    }
    const now = new Date();
    const auctionOn = event.auctionOn.toISOString().slice(0, 10);
    return { mode, scope, event, now, auctionOn, candidatesPort: this.eligibilityCandidates, balancePort: this.balanceSnapshot };
  }

  private async readEligibleCandidate(
    actor: AuctionActorContext & { permissions: readonly string[] },
    c: AuctionEligibilityCandidateData,
    context: Awaited<ReturnType<AuctionEventService["readEligibilityEvent"]>>,
    projections?: Awaited<ReturnType<AuctionEventBalancePagePort>>,
  ) {
    const { mode, event, now, auctionOn, balancePort } = context;
    if (candidateAuctionDateIsPast(auctionOn, now, c)) {
      const canProject = actor.permissions.includes("charging:project");
      return {
        reasons: [AUCTION_ELIGIBILITY_REASONS.eventDateInPast], eligible_from: undefined,
        ...(canProject ? {} : { balance_restricted: true as const }),
      };
    }
    const activeEventId = c.eventLots
      ? c.eventLots.activeEventId
      : (await this.repository.findActiveLotForProcess(actor.tenantId, c.processId))?.eventId;
    const lotReason = activeLotEligibilityReason(activeEventId, event.id)
      ?? (!activeEventId && (c.eventLots?.withdrawn
        ?? await this.repository.hasWithdrawnLotInEvent?.(actor.tenantId, event.id, c.processId))
        ? "lot_already_closed_in_event" : undefined);
    const debtsSettled = c.debtsSettled ?? await this.debtsSettled?.(actor.tenantId, c.processId);

    // P-EM749: só a permissão de projeção autoriza devolver o saldo.
    const hasCharging = actor.permissions.includes("charging:project")
      && (mode !== "preview" || actor.permissions.includes("charging:read"));
    let balanceFields: { balance?: string; balance_as_of?: string; balance_snapshot?: string; balance_restricted?: true } = {};
    let projectionReason: string | undefined;
    try {
      const projection = projections
        ? projections.get(c.processId)
        : await balancePort(actor.tenantId, c.processId, auctionOn, actor);
      if (projection === "as_of_in_past") {
        projectionReason = AUCTION_ELIGIBILITY_REASONS.eventDateInPast;
      } else if (projection?.blocked === "no_current_tariff") {
        // Na prévia a projeção bloqueada deixa o total indisponível. A lista continua exibindo o motivo.
        if (mode === "list") {
          projectionReason = projection.blockedBy === "legacy_billed_period_unconfirmed"
            ? projection.blockedBy : AUCTION_ELIGIBILITY_REASONS.noCurrentTariff;
        }
      } else if (hasCharging && projection) {
        balanceFields = { balance: projection.projectionBalance, balance_as_of: projection.asOf, balance_snapshot: projection.projectionBalance };
      }
    } catch (error) {
      if (error instanceof AuctionError && error.reason === "as_of_in_past") {
        projectionReason = AUCTION_ELIGIBILITY_REASONS.eventDateInPast;
      } else {
        throw error;
      }
    }
    if (!hasCharging) balanceFields = { balance_restricted: true };

    const readiness = auctionReadiness({ ...c, debtsSettled }, {
      now, fromEntryEnabled: env.AUCTION_TERM_FROM_ENTRY_ENABLED, auctionOn,
      timezone: c.timezone, eventBranchId: event.branchId, lotReason, projectionReason,
    });
    return { ...readiness, ...balanceFields };
  }

  // B-LEG-M06-02 — GET /auction-events/:eventId/eligible
  async listEligible(
    actor: AuctionActorContext & { permissions: readonly string[] },
    eventId: string,
    query: EligibleListQuery,
  ): Promise<{ items: readonly EligibleProcessItem[]; total: number; offset: number; limit: number }> {
    const context = await this.readEligibilityEvent(actor, eventId, "list");
    const { scope, now, candidatesPort } = context;
    const { offset, limit } = query;
    if (query.process_id !== undefined && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(query.process_id)) {
      return { items: [], total: 0, offset, limit };
    }
    const selection = {
      eventId: context.event.id, plate: query.plate, processIds: query.process_id ? [query.process_id] : undefined,
    };
    const pages = this.candidatePages?.(actor.tenantId, scope, selection)
      ?? [await candidatesPort(actor.tenantId, scope, selection)];
    const items: EligibleProcessItem[] = [];
    let total = 0;
    let hasCandidate = false;
    let hasCurrentYardDate = false;

    // A situação inclui a regra tarifária. Conte apenas as linhas que passam por ela, página a página.
    for await (const page of pages) {
      const visible = page.filter((candidate) => canAccessAuctionLotProcess(scope, candidate) // segrecorte:F05b:listEligible predicate
        && (query.plate === undefined || candidate.plate?.toUpperCase() === query.plate.toUpperCase())
        && (query.process_id === undefined || candidate.processId === query.process_id));
      const current = visible.filter((candidate) => !candidateAuctionDateIsPast(context.auctionOn, now, candidate));
      hasCandidate ||= visible.length > 0;
      hasCurrentYardDate ||= current.length > 0;
      const projections = current.length === 0 ? undefined
        : await this.balancePage?.(actor, current.map((candidate) => candidate.processId), context.auctionOn, now);
      for (const c of visible) {
        const { reasons, eligible_from, ...balanceFields } = await this.readEligibleCandidate(actor, c, context, projections);
        const eligible = reasons.length === 0;
        if (query.situation === "pending" ? eligible : !eligible && query.process_id === undefined) continue;

        const index = total++;
        if (index < offset || items.length === limit) continue;
        items.push({
          process_id: c.processId,
          vehicle_label: c.vehicleLabel,
          plate: c.plate,
          brand_model: c.vehicleLabel,
          entered_at: c.enteredAt?.toISOString() ?? null,
          days_in_yard: c.enteredAt != null ? Math.floor((now.getTime() - c.enteredAt.getTime()) / 86_400_000) : 0,
          restriction_alerts: c.restrictionAlerts,
          eligible,
          eligible_from,
          reasons,
          ...balanceFields,
        });
      }
    }
    if (hasCandidate ? !hasCurrentYardDate : candidateAuctionDateIsPast(context.auctionOn, now)) {
      throw eventDateInPast();
    }
    return { items, total, offset, limit };
  }

  async previewLots(
    actor: AuctionActorContext & { permissions: readonly string[] },
    eventId: string,
    body: AddLotsBody,
  ): Promise<PreviewLotsResult> {
    const context = await this.readEligibilityEvent(actor, eventId, "preview");
    const processIds = readLotSelection(body, "preview");
    const { scope, candidatesPort } = context;
    const candidates = await candidatesPort(actor.tenantId, scope, { processIds });
    const byId = new Map(candidates.map((candidate) => [candidate.processId, candidate]));

    const selected = processIds.map((id) => {
      const candidate = byId.get(id);
      if (!candidate || !canAccessAuctionLotProcess(scope, candidate)) throw auctionLotProcessNotFound();
      return candidate;
    });

    if (selected.every((candidate) => candidateAuctionDateIsPast(context.auctionOn, context.now, candidate))) {
      throw eventDateInPast();
    }
    const rejected: AuctionLotRejection[] = [];
    let totalCents = 0n;
    let complete = true;
    for (const candidate of selected) {
      const { reasons, balance } = await this.readEligibleCandidate(actor, candidate, context);
      if (reasons.length > 0) {
        rejected.push({ process_id: candidate.processId, reasons });
      } else if (balance == null) {
        complete = false;
      } else {
        totalCents += parseCents(balance);
      }
    }
    if (rejected.length > 0) throw auctionReadinessLotError(rejected);

    return { count: selected.length, balance: complete ? formatCents(totalCents) : null };
  }

  // B-LEG-M06-02 — POST /auction-events/:eventId/lots (batch)
  // Inclui múltiplos processos em um único evento, com snapshot de saldo, tudo-ou-nada (addLots no repo).
  async addLots(actor: AuctionActorContext, eventId: string, body: AddLotsBody): Promise<AddLotsResult> {
    return this.includeLots(actor, eventId, body, { ...this.lotCreationFields(body), mode: "batch" });
  }

  private lotCreationFields(body: { classification?: unknown; legacy_classification_label?: unknown }): AuctionLotCreationFields {
    const legacyLabel = parseLegacyClassificationLabel(body.legacy_classification_label);
    return { classification: parseClassification(body.classification) ?? mapLegacyAuctionClassification(legacyLabel), legacyLabel };
  }

  private async includeLots(actor: AuctionActorContext, eventId: string, body: AddLotsBody,
    fields: AuctionLotCreationFields): Promise<AddLotsResult> {
    const single = fields.mode !== "batch";
    if (!this.accessScopes) throw this.scopeReaderUnavailable();
    const scope = await this.resolveEventCatalogScope(actor);
    const readable = await this.readableBranches(actor, scope);
    if (!this.balanceSnapshot) {
      throw new AuctionError(500, "PORT_NOT_CONFIGURED", "port_not_configured", "Balance snapshot port not configured.");
    }
    const id = parseRequiredUuid(eventId, "eventId");
    const event = this.requireReadableEvent(await this.repository.getEventForEligible(actor.tenantId, id), readable);
    if (event.status === "CANCELLED") {
      throw new AuctionError(409, "AUCTION_CONFLICT", "event_cancelled", "Cancelled event cannot receive lots.");
    }
    // A massa (process_ids) só aceita evento DRAFT. O avulso (single) preserva o contrato
    // legado do repositório: aceita DRAFT e PUBLISHED (só CANCELLED é barrado acima).
    if (!single && event.status !== "DRAFT") {
      throw new AuctionError(422, "AUCTION_EVENT_NOT_DRAFT", "event_not_draft", "Lots can only be added to a draft event.");
    }
    const auctionOnStr = event.auctionOn.toISOString().slice(0, 10);
    const now = new Date();
    const processIds = readLotSelection(body);

    if (!this.eligibilityCandidates) {
      throw new AuctionError(500, "PORT_NOT_CONFIGURED", "port_not_configured", "Eligibility candidates port not configured.");
    }
    const candidates = await this.eligibilityCandidates(actor.tenantId, scope, { processIds });
    const candidatesById = new Map(candidates.map((candidate) => [candidate.processId, candidate]));
    const expectedYards = new Map<string, string | null | undefined>();
    for (const pid of processIds) {
      const candidate = candidatesById.get(pid);
      if (scope.organizationWide) {
        if (!candidate && !await this.repository.processExists(actor.tenantId, pid)) throw auctionLotProcessNotFound();
      } else {
        const process = candidate ?? await this.repository.findProcessScope(actor.tenantId, pid);
        if (!process || !canAccessRequiredYard(scope, process.yardId)) throw auctionLotProcessNotFound(); // segrecorte:F05b:includeLots predicate
        expectedYards.set(pid, process.yardId);
      }
    }

    if (processIds.every((pid) => candidateAuctionDateIsPast(auctionOnStr, now, candidatesById.get(pid)))) {
      throw eventDateInPast();
    }
    const newProcessIds: string[] = [];
    const rejected: AuctionLotRejection[] = [];
    for (const pid of processIds) {
      if (candidateAuctionDateIsPast(auctionOnStr, now, candidatesById.get(pid))) {
        rejected.push({ process_id: pid, reasons: [AUCTION_ELIGIBILITY_REASONS.eventDateInPast] });
        continue;
      }
      const activeLot = await this.repository.findActiveLotForProcess(actor.tenantId, pid);
      if (activeLot?.eventId === event.id) continue;
      const candidate = candidatesById.get(pid);
      const lotReason = activeLotEligibilityReason(activeLot?.eventId, event.id)
        ?? (await this.repository.hasWithdrawnLotInEvent?.(actor.tenantId, event.id, pid)
          ? "lot_already_closed_in_event" : undefined);
      if (!lotReason && single) await this.repository.assertNoOpenYardTransfer(actor.tenantId, pid);
      const { reasons } = auctionReadiness({
        ...(candidate ?? { status: "OUTSIDE_CUSTODY", restrictionAlerts: [], auctionEligibleDay: 0 }),
        debtsSettled: lotReason ? undefined : await this.debtsSettled?.(actor.tenantId, pid),
      }, {
        now, fromEntryEnabled: env.AUCTION_TERM_FROM_ENTRY_ENABLED, auctionOn: auctionOnStr,
        timezone: candidate?.timezone ?? "America/Sao_Paulo", eventBranchId: event.branchId, lotReason,
      });
      if (reasons.length > 0) {
        const item = { process_id: pid, reasons };
        if (lotReason) throw auctionReadinessLotError([item], single);
        rejected.push(item);
        continue;
      }
      newProcessIds.push(pid);
    }
    if (rejected.length > 0) throw auctionReadinessLotError(rejected, single);
    requireNewAuctionLotClassification(newProcessIds, fields);

    // Coleta snapshots de saldo para todos os processos (paralelo limitado ao batch)
    const snapMap = new Map<string, { balanceSnapshot: string; balanceAsOf: string; balanceAsOfSource: string }>();
    for (const pid of newProcessIds) {
      snapMap.set(pid, await snapshotBalanceForLot(this.balanceSnapshot!, actor.tenantId, pid, auctionOnStr, actor));
    }

    const writeScope = this.accessScopes && {
      reader: this.accessScopes, yards: this.yardBranches, expectedYards, eventBranch: event.branchId,
      readiness: { candidates: candidatesById, fromEntryEnabled: env.AUCTION_TERM_FROM_ENTRY_ENABLED },
    };
    return this.repository.addLots(actor.tenantId, id, processIds, actor.userId, snapMap, fields, writeScope);
  }

  async publish(actor: AuctionActorContext, eventId: string, body: RawRecord): Promise<AuctionEventRecord> {
    const scope = await this.requireScope(actor);
    const id = parseRequiredUuid(eventId, "eventId");
    const event = await this.repository.get(actor.tenantId, id);
    if (!event) throw new AuctionError(404, "AUCTION_EVENT_NOT_FOUND", "event_not_found", "Auction event was not found.");
    if (!scope.organizationWide && !canAccessScopedResource(scope, { branchId: event.branchId })) {
      throw new AuctionError(404, "AUCTION_EVENT_NOT_FOUND", "event_not_found", "Auction event was not found.");
    }
    return this.repository.publishByEvent(actor.tenantId, id, actor.userId, expectedVersion(body), parseRequiredEdictOn(body));
  }
}

const memoryDebtsSettled: AuctionDebtsSettledPort = async (tenantId, processId) => {
  const charges = await getMemoryChargeRepositoryForTests().listCharges({ tenantId, processId });
  const { exigibleCount, openCount } = summarizeOpenCharges(charges);
  return exigibleCount > 0 && openCount === 0;
};

const memoryEventRepository = new InMemoryAuctionEventRepository(
  async (tenantId, processId) => Boolean(await getMemoryImpoundRepositoryForTests().findProcessById(tenantId, processId)),
  async (tenantId, processId) => findActiveSoldRound((await memoryAuctionRepository.getState(tenantId, processId))?.attempts ?? []) !== undefined,
  async (tenantId, branchId) => Boolean(await getMemoryBranchRepositoryForTests().findById(tenantId, branchId)),
  async (tenantId, processIds) => {
    const impound = getMemoryImpoundRepositoryForTests();
    const vehicleTypes = getMemoryVehicleTypeRepositoryForTests();
    const restrictions = await impound.listActiveLegalRestrictions(tenantId, processIds);
    const map = new Map<string, AuctionLotProcessSnapshot>();
    for (const id of processIds) {
      const process = await impound.findProcessById(tenantId, id);
      if (!process) continue;
      const type = process.vehicleTypeId ? await vehicleTypes.findById(tenantId, process.vehicleTypeId) : undefined;
      map.set(id, {
        yardId: process.yardId ?? null,
        profileId: process.profileId,
        plate: process.vehiclePlate ?? null,
        conduct: (await memoryAuctionRepository.getState(tenantId, id))?.edicts.at(-1)?.conduct ?? null,
        vehicleLabel: auctionLotVehicleLabel(process.vehicleBrand, process.vehicleModel),
        vehicleTypeName: type?.name ?? null,
        enteredAt: process.enteredAt ?? null,
        // B-LEG-M06-04 — estado FSM e congelamento das diárias (paridade com o builder Prisma).
        status: process.status ?? null,
        frozenAt: process.frozenAt ?? null,
        custodySeq: process.custodySeqHead,
        restrictionAlerts: restrictions.filter((restriction) => restriction.processId === id).map((restriction) => ({ type: restriction.type, label: LEGAL_RESTRICTION_TYPE_LABELS[restriction.type] })),
      });
    }
    return map;
  },
  async (tenantId, branchIds) => {
    const branches = getMemoryBranchRepositoryForTests();
    const map = new Map<string, string>();
    for (const id of branchIds) {
      const branch = await branches.findById(tenantId, id);
      if (branch) map.set(id, branch.name);
    }
    return map;
  },
  undefined,
  async (tenantId, processId) => {
    const process = await getMemoryImpoundRepositoryForTests().findProcessById(tenantId, processId);
    return process && { yardId: process.yardId, authorityId: process.profileId };
  },
  memoryDebtsSettled,
);
memoryAuctionRepository.setEventRepository(memoryEventRepository);
getMemoryImpoundRepositoryForTests().setAuctionEventLookup((tenantId, processId) => memoryEventRepository.activeAuctionEventFor(tenantId, processId));
getMemoryImpoundRepositoryForTests().setVehicleTypeNameLookup(async (tenantId, vehicleTypeId) => (await getMemoryVehicleTypeRepositoryForTests().findById(tenantId, vehicleTypeId))?.name ?? null);
let prismaEventService: Promise<AuctionEventService> | undefined;

export function getMemoryAuctionEventRepositoryForTests(): InMemoryAuctionEventRepository { return memoryEventRepository; }
export function resetAuctionEventRuntimeForTests(): void { memoryEventRepository.reset(); prismaEventService = undefined; }

// B-LEG-M06-02 — Memory ports para elegibilidade e snapshot de saldo (usados no service de testes)
const memoryEligibilityCandidatesPort: AuctionEligibilityCandidatesPort = async (tenantId, scope) => {
  const impound = getMemoryImpoundRepositoryForTests();
  const result = await impound.listProcesses({
    tenantId, statuses: AUCTION_LISTABLE_STATUSES, limit: 10000, offset: 0,
    allowedYardIds: scope && !scope.organizationWide ? [...scope.yardIds] : undefined,
    allowedProfileIds: scope && !scope.organizationWide ? [...scope.authorityIds] : undefined,
  });
  const processIds = result.items.map((item) => item.id);
  const restrictions = await impound.listActiveLegalRestrictions(tenantId, processIds);
  const restrictionMap = new Map<string, Array<{ type: string; label: string }>>();
  for (const r of restrictions) {
    const arr = restrictionMap.get(r.processId) ?? [];
    arr.push({ type: r.type, label: LEGAL_RESTRICTION_TYPE_LABELS[r.type] });
    restrictionMap.set(r.processId, arr);
  }
  const notifs = getMemoryNotificationRepositoryForTests();
  const dispatch = createMemoryNotificationService().dispatchService!;
  const releases = getMemoryReleaseRepositoryForTests();
  const yards = getMemoryYardRepositoryForTests();
  const inspectionComplete = createAuctionInspectionComplete(impound, getMemoryLegacyInspectionRepository());
  const candidates: AuctionEligibilityCandidateData[] = [];
  for (const item of result.items) {
    const profile = await memoryAuctionRepository.getAuctionProfile(tenantId, item.id);
    const notifications = await notifs.listNotifications({ tenantId, processId: item.id });
    const ownerAr = await dispatch.getOwnerArSummary(tenantId, item.id);
    const chain = await memoryVerifyChain(tenantId, item.id);
    const hasActiveRelease = await releases.hasActiveRelease(tenantId, item.id);
    const yard = item.yardId ? await yards.findYardById(tenantId, item.yardId) : undefined;
    const notificationTrailComplete = profile !== undefined && isNotificationTrailComplete(
      { ownerNotifDays: profile.ownerNotifDays, noticeEdictDay: profile.noticeEdictDay },
      notifications,
    );
    const charges = await getMemoryChargeRepositoryForTests().listCharges({ tenantId, processId: item.id });
    candidates.push({
      processId: item.id,
      status: item.status,
      scopeNotPublic: profile?.scope !== "PUBLIC_AGREEMENT",
      ownerInitialSatisfied: isOwnerInitialSatisfied(notifications),
      custodyGap: resolveCustodyDocumentationGap({
        inspectionComplete: await inspectionComplete(tenantId, item.id),
        yardAssigned: item.yardId !== undefined,
        removalPosted: charges.some((line) => line.kind === "REMOVAL"),
      }),
      yardId: item.yardId ?? null,
      authorityId: item.profileId,
      enteredAt: item.enteredAt ?? null,
      ownerArAt: ownerAr.deliveryOrAttemptAt,
      registeredNotice: hasRegisteredOwnerNotice(notifications),
      branchId: item.branchId ?? null,
      auctionEligibleDay: profile?.auctionEligibleDay ?? 0,
      plate: item.vehiclePlate ?? null,
      vehicleLabel: auctionLotVehicleLabel(item.vehicleBrand, item.vehicleModel),
      timezone: yard?.timezone ?? "America/Sao_Paulo",
      restrictionAlerts: restrictionMap.get(item.id) ?? [],
      notificationTrailComplete,
      chainOk: chain?.valid === true,
      hasActiveRelease,
    });
  }
  return candidates;
};

const memoryBalanceSnapshotPort: AuctionEventBalanceSnapshotPort = async (tenantId, processId, asOfDate, actor) => {
  try {
    const stmt = await memoryChargeService.getStatement(actor, processId, new Date(), asOfDate);
    if (!stmt.projection) return null;
    const { balance, blocked, blockedBy } = stmt.projection;
    return { projectionBalance: balance, asOf: stmt.asOf, asOfSource: stmt.asOfSource, blocked, blockedBy };
  } catch {
    return null;
  }
};

const memoryEventScopes: UserAccessScopeReader = {
  async readEffectiveReachForTenant(userId, tenantId) {
    const grants = await this.listByUserForTenant(userId, tenantId);
    // A guarda de área em memória deixa o catálogo seguir quando o teste não grava alcance.
    return scopeFromPersistedRows(grants.length === 0 ? [{ scope_type: "ORGANIZATION" }] : grants);
  },
  listByUserForTenant: memoryAuctionScopes.listByUserForTenant,
};

export const memoryEventYardBranches: YardBranchReader = {
  async listYardBranches(yardIds, tenantId) {
    const repository = getMemoryYardRepositoryForTests();
    const yards = await Promise.all(yardIds.map((id) => repository.findYardById(tenantId, id)));
    return yards.flatMap((yard) => yard ? [{ yardId: yard.id, branchId: yard.branchId ?? null }] : []);
  },
};

export async function createDefaultAuctionEventService(): Promise<AuctionEventService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return new AuctionEventService(memoryEventRepository, memoryEventScopes,
      memoryEligibilityCandidatesPort, memoryBalanceSnapshotPort, memoryEventYardBranches, memoryDebtsSettled);
  }
  prismaEventService ??= (async () => {
    const [{ createPrismaAuctionEventRepository }, { prisma }, { RlsUserAccessScopeRepository }, { createPrismaAuctionEligibilityPorts }] = await Promise.all([
      import("./auction-prisma.repository.js"),
      import("../../database/prisma.js"),
      import("../core-saas/repositories/user-access-scope.repository.js"),
      import("./auction-eligibility-prisma.ports.js"),
    ]);
    const eligibilityPorts = await createPrismaAuctionEligibilityPorts();
    return new AuctionEventService(
      await createPrismaAuctionEventRepository(),
      new RlsUserAccessScopeRepository(prisma),
      eligibilityPorts.candidates,
      eligibilityPorts.balance,
      new RlsYardBranchReader(prisma),
      eligibilityPorts.debtsSettled,
      eligibilityPorts.balancePage,
      eligibilityPorts.candidatePages,
    );
  })();
  return prismaEventService;
}
