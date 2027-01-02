import { assertRecyclingTerm, readRecyclingFactsTx } from "./auction.recycling-term.js";
import { checkAuctionDateTx, refuseAuctionDate } from "./auction-date-eligibility.js";
import { currentWinnerTx, writeWinnerVersionTx } from "./auction-winner-version-prisma.js";
import { assertWinnerMatchesAuthorization, assertWinnerRecorderIsDifferent, type AuctionWinnerVersion, type RecordAuctionWinnerInput, type RecordAuctionWinnerResult } from "./auction-winner-version.js";
import { custodyDocumentationGap } from "./auction.custody-documentation.js";
import { randomUUID } from "node:crypto";
import { REPAIR_DAILY_SUSPENSION } from "../impound/impound.types.js";
import { PrismaAuctionWinnerRepository } from "./auction-winner.repository.js";
import { Prisma, type PrismaClient } from "@prisma/client";
import { AUCTION_LIVE_PAYMENT_INTENT_STATUSES } from "./auction-lot-dispatch.types.js";
import { canWriteBranchResource, canWriteBranchResourcesInTx, type ReadableBranchResourceScope, YardBranchReader } from "../core-saas/access-scope/branch-resource-scope.js";
import type { EffectiveUserAccessScope, UserAccessScopeReader } from "../core-saas/access-scope/user-access-scope.js";
import type { AuctionEventReadScope, AuctionEventRepository, AuctionLotWriteScope } from "./auction.repository.js";
import { assertLotEventReach, auctionEventNotFound, formatAuctionLotNumber, createAuctionInspectionComplete, auctionLotDebtsSettledError, auctionLotProcessNotFound, canAccessAuctionLotProcess, AUCTION_EVENT_SEARCH_DATE, AUCTION_EVENT_SEARCH_UUID, auctionLotVehicleLabel, businessDateAddDays, businessDateEndOfMonth, publicEventFields } from "./auction.repository.js";
import type { AuctionLotCreationFields, AuctionLotRejection, AuctionEventChangeRecord, AuctionEventFields, AuctionEventListQuery, AuctionEventRecord, AuctionEventSummary, AuctionLotListResult, AuctionLotProcessSnapshot, AuctionLotRecord } from "./auction.types.js";

import { setIdentityRlsContext, setTenantRlsContext, withTenantRls } from "../../database/rls.js";
import { deriveBusinessDate } from "../../config/business-time.js";
import { PrismaChargeRepository } from "../charging/charge-prisma.repository.js";
import { readLegacyBilledPeriodTx, readLegacyRemovalStateTx } from "../release/release-legacy-billed-period.js";
import { closeDailiesInReleaseTransaction } from "../charging/charge.accrual.service.js";
import { PrismaReleaseRepository } from "../release/release-prisma.repository.js";
import { auctionReadinessLotError, markAuctionReadinessError, requireNewAuctionLotClassification } from "./auction-readiness-error.js";
import { AUCTION_LISTABLE_STATUSES, auctionReadiness, auctionRestrictionReasons, matchesEventBranch, type AuctionReadinessCandidate } from "./auction.eligibility.js";
import { assertSameRecordedAuctionDay, requireAuctionOn, type AuctionSaleCalendar } from "./auction-daily-stop.js";
import { createLockedChargeReader } from "../charging/charge-locked-reader.js";
import { verifyChain, type VerifyChainResult } from "../impound/impound.hashchain.js";
import { YardTransferReader } from "../impound/impound-yard-transfer.js";
import { PrismaLegacyInspectionRepository } from "../impound/impound.legacy-inspection-prisma.repository.js";
import { appendOutboxEventTx, buildOutboxPayloadFromCustodyEvent } from "../impound/impound.outbox.repository.js";
import type { ImpoundStatus, LegalRestrictionType } from "../impound/impound.types.js";
import type { ProfileScope } from "../jurisdiction/jurisdiction.types.js";
import {
  assertAuctionRestrictions,
  assertSecondPerson,
  allowsAuctioneerSale,
  assertNoStandingSale,
  requireLottedSaleAmount,
  assertSaleChargeContext,
  assertSaleDailiesAccrued,
  saleDailiesUnpostable,
  auctionDailiesAfterStop,
  auctionSuspensionEnd,
  checkedSaleStop,
  reverseAuctionDailies,
  saleDebtSnapshot,
  resolveSecondPerson,
  buildAuctionClosedEventPayload,
  buildAuctionLotEventPayload,
  buildAuctionLottedEventPayload,
  buildAuctionPrepEventPayload,
  buildAuctionSaleClosedEventPayload,
  buildAuctionSoldEventPayload,
  evaluateScrapEdictGate,
  findActiveSoldRound,
  findActiveSale,
  isEdictComplete,
  isResalePending,
  isRoundNotNew,
  lotNotInEventError,
  APPRAISAL_EDITABLE_STATES,
  EDICT_REGISTRABLE_STATES,
  type AuctionSaleAccrual,
  type AuctionSaleAccrualCheck,
  type AuctionSaleWriteInput,
  type AuctionEventLotRef,
  type AuctionRepository,
} from "./auction.repository.js";
import {
  AuctionError,
  type AuctionAttempt,
  type AuctionClassification,
  type AuctionEdict,
  type AuctionEdictStatus,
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
  type AuctionPickupTransport,
  type AuthorizeAuctionPickupInput,
  type AuthorizeAuctionPickupResult,
  type PickupReplacementResult,
  type RecordAuctionPickupInput,
  type RecordAuctionPickupResult,
  type ReplacePickupAuthorizationInput,
} from "./auction.types.js";
import {
  assertAuctionPickupScope,
  assertPickupCollectorDocument,
  assertPickupParty,
  assertPickupRoleBinding,
  auctionLotNotFound,
  buildPickupRestrictionAlerts,
  pickupError,
  pickupReplacementError,
  samePickupAuthorizationFields,
  type WithdrawAuctionLotInput,
} from "./auction.repository.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import { canAccessRequiredYard, canAccessScopedResource, resolveActorAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { resolveTransition } from "../impound/impound.transitions.js";
import { AUCTION_PICKUP_EXIT_DESTINATION_LABEL, AUCTION_PICKUP_EXIT_DESTINATION_TYPE, type ImpoundProcess } from "../impound/impound.types.js";

import { assertSameSale } from "./auction-result-compare.js";
import { enqueueAuctionLotManualWithdrawalNotice } from "./auction-lot-manual-withdrawal-outbox.js";
import {
  PrismaAuctionSettledWithdrawal,
  dateOnly,
  isUniqueViolation,
  mapAttempt,
  type AttemptRecord,
  type LockedProcessRow,
} from "./auction-settled-withdrawal-prisma.js";
import { isPositiveMoney, maskEdictReference } from "./auction.validators.js";
import { PrismaImpoundRepository, vacateAuctionPickupSpots } from "../impound/impound-prisma.repository.js";
import { assertPhysicalExitAllowedTx } from "../impound/impound-renajud.js";
import { LEGAL_RESTRICTION_TYPE_LABELS } from "../impound/impound.dto.js";
import type {
  AuctionActiveReleasePort,
  AuctionNotificationsPort,
  AuctionProfilePort,
  AuctionVerifyChainPort,
} from "./auction.service.js";

async function lockProcessesForMassInclusion(
  tx: Prisma.TransactionClient,
  tenantId: string,
  processIds: readonly string[],
): Promise<Array<{ id: string; status: string; yard_id: string | null; profile_id: string }>> {
  return tx.$queryRaw<Array<{ id: string; status: string; yard_id: string | null; profile_id: string }>>`
    SELECT id, status, yard_id, profile_id
    FROM impound_processes
    WHERE tenant_id = ${tenantId}::uuid AND id = ANY(${processIds}::uuid[])
    ORDER BY id FOR UPDATE`;
}

export function auctionLotNumberMaxSql(tenantId: string, eventId: string): Prisma.Sql {
  return Prisma.sql`
    SELECT coalesce(max(lot_number::numeric), 0) AS last_number
    FROM auction_lots
    WHERE tenant_id = ${tenantId}::uuid AND event_id = ${eventId}::uuid AND lot_number ~ '^[0-9]+$'
  `;
}

async function lastAuctionLotNumber(tx: Prisma.TransactionClient, tenantId: string, eventId: string): Promise<bigint> {
  const [row] = await tx.$queryRaw<Array<{ last_number: string }>>`
    SELECT last_number::text FROM (${auctionLotNumberMaxSql(tenantId, eventId)}) AS numbered
  `;
  return BigInt(row.last_number);
}

// Estas leituras usam o executor que já detém a trava da linha de custódia.
async function readLockedAuctionReadiness(
  tx: Prisma.TransactionClient,
  tenantId: string,
  processId: string,
  candidate: AuctionReadinessCandidate,
): Promise<AuctionReadinessCandidate> {
  const impound = new PrismaImpoundRepository(tx);
  const [process, restrictionAlerts, hasActiveRelease, debtsSettled, legacy] = await Promise.all([
    impound.findProcessById(tenantId, processId),
    impound.listActiveLegalRestrictions(tenantId, [processId]),
    new PrismaReleaseRepository(tx).hasActiveRelease(tenantId, processId),
    new PrismaAuctionSettledWithdrawal(tx).areDebtsSettled(tenantId, processId),
    readLegacyBilledPeriodTx(tx, tenantId, processId),
  ]);
  return {
    ...candidate,
    status: process?.status ?? "OUTSIDE_CUSTODY",
    enteredAt: process?.enteredAt,
    branchId: process?.branchId ?? null,
    restrictionAlerts,
    hasActiveRelease,
    debtsSettled,
    custodyGap: legacy.applies && legacy.status !== "confirmed"
      ? "legacy_billed_period_unconfirmed" : candidate.custodyGap,
  };
}

// Repositório de baixo nível sobre um executor de tx. markEligibleAtomic/recordAttemptAtomic rodam FOR UPDATE do
// processo + INSERT auction_attempts + append do CustodyEvent (RÉPLICA FIEL de release-prisma:appendEventTx reusando
// só as PURAS computeEventHash/genesisHash — NÃO edita o código probatório do impound) — tudo na MESMA tx.
type SamePersonExceptionRecord = {
  readonly id: string;
  readonly tenantId: string;
  readonly processId: string;
  readonly soldRound: number;
  readonly act: "PAYMENT_CONFIRMATION" | "PICKUP_AUTHORIZATION" | "PICKUP" | "PICKUP_AUTHORIZATION_REPLACEMENT";
  readonly actorId: string;
  readonly reason: string;
  readonly occurredAt: Date;
  readonly authorizationId?: string;
};

export class PrismaAuctionRepository extends PrismaAuctionSettledWithdrawal implements AuctionRepository {
  async isActiveGroupManager(tenantId: string, userId: string, at: Date): Promise<boolean> {
    const pair = { tenantId, userId };
    const identityId = await setIdentityRlsContext(this.client as Prisma.TransactionClient, pair);
    if (!identityId) return false;
    const day = new Date(`${deriveBusinessDate(at)}T00:00:00.000Z`);
    const memberships = await this.client.economicGroupMember.findMany({
      where: { tenant_id: tenantId, valid_from: { lte: day }, OR: [{ valid_to: null }, { valid_to: { gt: day } }], group: { deleted_at: null } },
      select: { group_id: true }, take: 2,
    });
    if (memberships.length !== 1) return false;
    const groupId = memberships[0].group_id;
    const mark = await this.client.economicGroupManager.findFirst({
      where: { identity_id: identityId, group_id: groupId, revoked_at: null },
      select: { id: true },
    });
    return mark !== null;
  }

  private async noticeSamePersonTx(record: SamePersonExceptionRecord, administrators: readonly { id: string }[]): Promise<void> {
    const [{ NotificationService }, { PrismaNotificationRepository }] = await Promise.all([
      import("../notifications/notification.service.js"),
      import("../notifications/notification-prisma.repository.js"),
    ]);
    const message = {
      PAYMENT_CONFIRMATION: "O gestor do grupo confirmou o pagamento de um arremate que ele mesmo registrou.",
      PICKUP_AUTHORIZATION: "O gestor do grupo autorizou a retirada de um veículo cujo arremate ele mesmo registrou.",
      PICKUP: "O gestor do grupo registrou a saída de um veículo cujo arremate ele mesmo registrou.",
      PICKUP_AUTHORIZATION_REPLACEMENT: "O gestor do grupo corrigiu a autorização de retirada de um veículo cujo arremate ele mesmo registrou.",
    }[record.act];
    await new NotificationService(new PrismaNotificationRepository(this.client)).createManyNotifications(administrators.map(({ id }) => ({
      tenantId: record.tenantId, recipientUserId: id, type: "auction.same_person_exception",
      title: "Leilão: a mesma pessoa registrou e confirmou", message, severity: "warning" as const,
      sourceType: "impound_process", sourceId: record.processId, actionUrl: `/patios/processos/${record.processId}`,
      idempotencyKey: `auction_same_person:${record.id}`, metadata: { processId: record.processId, act: record.act },
    })));
  }

  private async recordSamePersonExceptionTx(record: SamePersonExceptionRecord): Promise<void> {
    await this.client.auctionSamePersonException.create({ data: {
      id: record.id, tenant_id: record.tenantId, process_id: record.processId, sold_round: record.soldRound,
      act: record.act, reason: record.reason, actor_id: record.actorId, occurred_at: record.occurredAt,
      authorization_id: record.authorizationId ?? null,
    } });
    const administrators = await this.client.user.findMany({
      where: { tenant_id: record.tenantId, status: "active", id: { not: record.actorId }, role_assignments: { some: { role: { key: "tenant_admin" } } } },
      select: { id: true },
    });
    await this.noticeSamePersonTx(record, administrators);
    await this.client.auditLog.create({ data: {
      tenant_id: record.tenantId, actor_user_id: record.actorId, action: "auction.same_person_exception",
      entity: "auction_same_person_exception", entity_id: record.id,
      metadata: { processId: record.processId, act: record.act, soldRound: record.soldRound, notifiedCount: administrators.length },
    } });
  }


  async getState(tenantId: string, processId: string): Promise<AuctionStateSnapshot | undefined> {
    const rows = await this.client.$queryRaw<Array<{ status: string; custody_seq_head: number }>>`
      SELECT status, custody_seq_head FROM impound_processes WHERE tenant_id = ${tenantId}::uuid AND id = ${processId}::uuid
    `;
    if (rows.length === 0) return undefined;
    return {
      status: rows[0].status as ImpoundStatus,
      attempts: await this.listAttempts(tenantId, processId),
      edicts: await this.listEdicts(tenantId, processId),
      custodySeqHead: rows[0].custody_seq_head,
    };
  }

  // B-LEG-M06-01c-P2 (P2-1.3) — leitura do evento pelo par tenant+id com eventFromDb.
  async getEvent(tenantId: string, eventId: string): Promise<AuctionEventRecord | undefined> {
    const row = await this.client.auctionEvent.findFirst({
      where: { tenant_id: tenantId, id: eventId },
      include: { branch: { select: { name: true } } },
    });
    return row ? eventFromDb(row) : undefined;
  }

  async listEdicts(tenantId: string, processId: string): Promise<readonly AuctionEdict[]> {
    const rows = await this.client.auctionEdict.findMany({
      where: { tenant_id: tenantId, process_id: processId },
      orderBy: [{ round_number: "asc" }],
    });
    return rows.map(mapEdict);
  }

  async markEligibleAtomic(input: MarkEligibleInput): Promise<AuctionStateSnapshot> {
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    await new YardTransferReader(this.client).assertNoOpen(input.tenantId, input.processId);
    // Anti-corrida: sob FOR UPDATE, o processo tem de estar AINDA em ACTIVE_CUSTODY (expectedFrom deixa exatamente 1
    // vencer entre eligibility×release/start).
    if (locked.status !== input.expectedFrom) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    }
    if (input.readiness) {
      const { candidate } = input.readiness;
      const facts = await readLockedAuctionReadiness(this.client, input.tenantId, input.processId, candidate);
      const { reasons } = auctionReadiness(facts, { now: new Date() });
      if (reasons.length > 0) throw markAuctionReadinessError(input.processId, reasons);
    } else if (await new PrismaReleaseRepository(this.client).hasActiveRelease(input.tenantId, input.processId)) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_release_in_progress", "A release is in progress; the vehicle cannot become auction-eligible.");
    }
    // status=AUCTION_ELIGIBLE SEM tocar frozen_at (elegibilidade NÃO é T_stop — as diárias correm até a reciclagem/venda).
    await this.client.impoundProcess.update({ where: { id: input.processId }, data: { status: "AUCTION_ELIGIBLE" } });
    await this.appendEventTx(input.tenantId, input.processId, locked, {
      type: "STATUS_CHANGE",
      payload: { from: input.expectedFrom, to: "AUCTION_ELIGIBLE", reason: "auction_eligible" },
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    return { status: "AUCTION_ELIGIBLE", attempts: await this.listAttempts(input.tenantId, input.processId), edicts: await this.listEdicts(input.tenantId, input.processId) };
  }

  // Ω5P PR-13a — REGISTRO do edital da rodada ATÔMICO: FOR UPDATE do processo + pré-check idempotente (partial-unique)
  // + INSERT auction_edicts + AUCTION_LOTTED na cadeia (appendEventTx). appendEvent é PURO: o status NÃO muda.
  async registerEdictAtomic(input: RegisterEdictInput): Promise<RegisterEdictResult> {
    const linkedEvent = input.eventId ? await this.client.$queryRaw<Array<{ id: string; status: string }>>`
      SELECT id, status FROM auction_events WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.eventId}::uuid FOR UPDATE` : [];
    if (input.eventId && !linkedEvent.length)
      throw new AuctionError(404, "AUCTION_EVENT_NOT_FOUND", "event_not_found", "Auction event was not found.");
    if (linkedEvent[0]?.status === "CANCELLED")
      throw new AuctionError(409, "AUCTION_CONFLICT", "event_cancelled", "Cancelled event cannot be published.");
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    // Pré-condição de estado (BAIXO-C) RE-VERIFICADA sob FOR UPDATE: registrar edital só em ACTIVE_CUSTODY/AUCTION_ELIGIBLE.
    // B-LEILAO-REVENDA (§3.3): em revenda pendente (relida sob a trava), o edital de uma rodada NOVA também é aceito em LOTTED.
    const edictAttempts = await this.listAttempts(input.tenantId, input.processId);
    const edictResalePending = isResalePending(locked.status as ImpoundStatus, edictAttempts, await this.listEdicts(input.tenantId, input.processId));
    const edictRoundHasResult = isRoundNotNew(edictAttempts, input.roundNumber);
    if (!EDICT_REGISTRABLE_STATES.includes(locked.status as ImpoundStatus) && !edictResalePending) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "auction_edict_wrong_state", "An auction edict can only be registered while the process is in active custody or auction-eligible.");
    }
    if (edictRoundHasResult) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "resale_round_not_new", "A resale must use a round newer than every recorded outcome.");
    }
    // IDEMPOTÊNCIA sob o lock (pré-check antes do INSERT; o partial-unique auction_edicts_round_idem_key é o BACKSTOP —
    // um 23505 no create abortaria a tx, por isso pré-checamos sob o FOR UPDATE que serializa os registros da rodada).
    const existingRows = await this.client.$queryRaw<EdictRecord[]>`
      SELECT id, tenant_id, process_id, round_number, classification, appraisal_amount, min_bid_amount, edict_reference,
             edict_platform, published_at, auctioneer_ref, pncp_url, business_days, status, notes, created_by, updated_by,
             created_at, updated_at
      FROM auction_edicts
      WHERE tenant_id = ${input.tenantId}::uuid AND process_id = ${input.processId}::uuid AND round_number = ${input.roundNumber}
      LIMIT 1
    `;
    if (existingRows.length > 0) {
      return { edict: mapEdict(existingRows[0]), created: false };
    }
    let edictRow;
    try {
      edictRow = await this.client.auctionEdict.create({
        data: {
          tenant_id: input.tenantId,
          event_id: input.eventId ?? null,
          process_id: input.processId,
          round_number: input.roundNumber,
          classification: input.classification ?? null,
          edict_reference: input.edictReference ?? null,
          edict_platform: input.edictPlatform ?? null,
          published_at: input.publishedAt ?? null,
          auctioneer_ref: input.auctioneerRef ?? null,
          pncp_url: input.pncpUrl ?? null,
          business_days: input.businessDays ?? null,
          status: "DESIGNATED",
          notes: input.notes ?? null,
          created_by: input.actorId ?? null,
          updated_by: input.actorId ?? null,
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "A concurrent auction edict raced this one; retry.");
      }
      throw error;
    }
    const edict = mapEdict(edictRow);
    // AUCTION_LOTTED encadeado (prova I2) — §2.8 { event, round, edictRef(masc), businessDays? }, sem PII. PURO: o
    // status do processo NÃO muda (o edital pode ser registrado com o processo em AUCTION_ELIGIBLE).
    await this.appendEventTx(input.tenantId, input.processId, locked, {
      type: "AUCTION_LOTTED",
      payload: buildAuctionLottedEventPayload(edict),
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    if (input.eventId && input.publishedAt && linkedEvent[0]?.status === "DRAFT") {
      const before = await this.client.auctionEvent.findFirstOrThrow({ where: { tenant_id: input.tenantId, id: input.eventId } });
      const after = await this.client.auctionEvent.update({ where: { id: input.eventId }, data: {
        status: "PUBLISHED", published_at: input.publishedAt, version: { increment: 1 }, updated_by: input.actorId ?? before.updated_by,
      } });
      await this.client.auctionEventChange.create({ data: { tenant_id: input.tenantId, event_id: input.eventId,
        version: after.version, actor_id: input.actorId ?? before.updated_by,
        before: publicEventFields(eventFromDb(before)) as Prisma.InputJsonValue,
        after: publicEventFields(eventFromDb(after)) as Prisma.InputJsonValue } });
    }
    return { edict, created: true };
  }

  async recordAttemptAtomic(input: RecordAttemptInput): Promise<RecordAttemptResult> {
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    if (locked.status !== input.expectedFrom) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "auction_not_eligible", "The process is not auction-eligible.");
    }
    // Ω5P PR-13a — EDICT-GATE sob o lock: um strike só conta com um certame REAL designado (edital registrado) p/ a
    // rodada (fecha R-omega5p-pr12-ciclo1). Ausente ⇒ 409 auction_edict_missing ANTES do INSERT do strike.
    const edictRows = await this.client.$queryRaw<Array<{ edict_reference: string | null; event_id: string | null }>>`
      SELECT edict_reference, event_id FROM auction_edicts
      WHERE tenant_id = ${input.tenantId}::uuid AND process_id = ${input.processId}::uuid AND round_number = ${input.roundNumber}
      LIMIT 1
    `;
    if (edictRows.length === 0) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_edict_missing", "An auction edict must be registered for this round before recording a deserted attempt.");
    }
    const maskedEdictRef = maskEdictReference(edictRows[0].edict_reference ?? undefined);
    // IDEMPOTÊNCIA sob o lock: re-checa a existência da rodada ANTES do INSERT (o FOR UPDATE serializa os fechos, então
    // uma 2ª chamada da MESMA rodada JÁ enxerga a linha commitada). Devolve o estado atual sem append/transição — não
    // dupla-conta nem dupla-transiciona. O partial-unique auction_attempts_round_idem_key é o BACKSTOP de DB (nunca
    // ALCANÇADO sob o lock — um 23505 aqui ABORTARIA a tx, impedindo qualquer query de leitura; por isso pré-checamos).
    const existingRows = await this.readAttemptForRound(input.tenantId, input.processId, input.roundNumber);
    if (existingRows.length > 0) {
      return {
        attempt: mapAttempt(existingRows[0]),
        strikeCount: await this.countDeserted(input.tenantId, input.processId),
        reclassified: false,
        created: false,
        status: locked.status as ImpoundStatus,
      };
    }
    const attemptRoundNotNew = isRoundNotNew(await this.listAttempts(input.tenantId, input.processId), input.roundNumber);
    if (attemptRoundNotNew) throw new AuctionError(409, "AUCTION_CONFLICT", "attempt_round_not_new", "A recorded outcome already exists for an equal or newer round.");
    // INSERT da rodada (DESERTED). Um 23505 aqui (corrida que fure o lock — não deveria) é re-lançado como conflito.
    let attemptRow;
    try {
      attemptRow = await this.client.auctionAttempt.create({
        data: {
          tenant_id: input.tenantId,
          process_id: input.processId,
          round_number: input.roundNumber,
          outcome: "DESERTED",
          notes: input.notes ?? null,
          recorded_by: input.actorId ?? null,
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "A concurrent auction attempt raced this one; retry.");
      }
      throw error;
    }
    const attempt = mapAttempt(attemptRow);
    // AUCTION_CLOSED encadeado (prova I2) — §2.8 { event, round, outcome, attemptId, edictRef(masc) }, sem PII/notes.
    // O edictRef mascarado AMARRA o strike ao seu edital na cadeia.
    await this.appendEventTx(input.tenantId, input.processId, locked, {
      type: "AUCTION_CLOSED",
      payload: buildAuctionClosedEventPayload(attempt, maskedEdictRef),
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    if (edictRows[0].event_id) await this.closeDesertedLot(input, edictRows[0].event_id);
    // PR-12 SÓ mantém o ledger de strikes — NÃO auto-reclassifica a sucata (D-Ω5P-AUC / R-omega5p-pr12-ciclo1: a
    // reciclagem AUCTION_ELIGIBLE→DIRECT_RECYCLING destrói patrimônio de 3º ⇒ tolerância-zero; fica p/ o PR-13, gated
    // no AUCTION_EDICT >= 15 d.u. por rodada). O processo SEGUE AUCTION_ELIGIBLE mesmo com strikeCount >= maxAttempts.
    const strikeCount = await this.countDeserted(input.tenantId, input.processId);
    return { attempt, strikeCount, reclassified: false, created: true, status: locked.status as ImpoundStatus };
  }

  // Ω5P PR-13a — RECICLAGEM por 2 strikes edict-backed ATÔMICA (AUCTION_ELIGIBLE→DIRECT_RECYCLING, I8, IRREVERSÍVEL).
  // FOR UPDATE + re-verifica: expectedFrom + COUNT(DESERTED)>=maxAttempts + CADA rodada deserta com edital (NOT EXISTS
  // = 0). status=DIRECT_RECYCLING + frozen_at no instante do ato + STATUS_CHANGE two_strikes_scrap — na MESMA tx.
  async reclassifyScrapAtomic(input: ReclassifyScrapInput): Promise<AuctionStateSnapshot> {
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    if (locked.status !== input.expectedFrom) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    }
    await assertPhysicalExitAllowedTx(this.client, { tenantId: input.tenantId, processId: input.processId, from: { status: "AUCTION_ELIGIBLE" }, to: { status: "DIRECT_RECYCLING" } }, new YardTransferReader(this.client)); // renajud scrap prisma
    // Re-verificação sob FOR UPDATE: rodadas 1..maxAttempts com strike DESERTED + edital COMPLETO (sequencial). Lê os
    // dados sob o lock e avalia com a MESMA função PURA do serviço/InMemory (evaluateScrapEdictGate) — reasons DISTINTOS.
    const desertedRows = await this.client.$queryRaw<Array<{ round_number: number }>>`
      SELECT round_number FROM auction_attempts
      WHERE tenant_id = ${input.tenantId}::uuid AND process_id = ${input.processId}::uuid AND outcome = 'DESERTED'
    `;
    const desertedRounds = desertedRows.map((row) => Number(row.round_number));
    const edicts = await this.listEdicts(input.tenantId, input.processId);
    const gate = evaluateScrapEdictGate(desertedRounds, edicts, input.maxAttempts);
    if (gate.strikesInsufficient) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "scrap_strikes_insufficient", "Scrap reclassification requires deserted rounds 1..maxAttempts (sequential).");
    }
    if (gate.edictMissingForRound) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "scrap_edict_missing_for_round", "Every deserted round (1..maxAttempts) must have a registered auction edict before scrap reclassification.");
    }
    if (gate.edictIncompleteForRound) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "scrap_edict_incomplete_for_round", "Every edict backing the scrap must be complete (reference + published_at + business_days >= 15).");
    }
    const scrapFrozenAt = input.occurredAt;
    await this.assertDailiesClosedTx(input.tenantId, input.processId, locked, scrapFrozenAt, input.chargeBasis);
    await this.client.impoundProcess.update({
      where: { id: input.processId },
      data: { status: "DIRECT_RECYCLING", frozen_at: scrapFrozenAt },
    });
    await this.appendEventTx(input.tenantId, input.processId, locked, {
      type: "STATUS_CHANGE",
      payload: { from: input.expectedFrom, to: "DIRECT_RECYCLING", reason: "two_strikes_scrap" },
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    return { status: "DIRECT_RECYCLING", attempts: await this.listAttempts(input.tenantId, input.processId), edicts: await this.listEdicts(input.tenantId, input.processId) };
  }

  // Ω5P PR-13a — RECICLAGEM por INSERVIBILIDADE ATÔMICA (ACTIVE_CUSTODY→DIRECT_RECYCLING, §§16-18). FOR UPDATE +
  // re-verifica: expectedFrom + sem liberação em curso (anti-TOCTOU, como markEligible). status=DIRECT_RECYCLING +
  // frozen_at no instante do ato + STATUS_CHANGE unrecoverable_direct. Classificação/reason já validados no serviço (guarda PURA).
  async reclassifyUnrecoverableAtomic(input: ReclassifyUnrecoverableInput): Promise<AuctionStateSnapshot> {
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    if (locked.status !== input.expectedFrom) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    }
    await assertPhysicalExitAllowedTx(this.client, { tenantId: input.tenantId, processId: input.processId, from: { status: "ACTIVE_CUSTODY" }, to: { status: "DIRECT_RECYCLING" } }, new YardTransferReader(this.client)); // renajud unrecoverable prisma
    const activeRelease = await this.client.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM impound_releases
      WHERE tenant_id = ${input.tenantId}::uuid AND process_id = ${input.processId}::uuid AND status IN ('IN_PROGRESS', 'AUTHORIZED')
    `;
    if ((activeRelease[0]?.n ?? 0) > 0) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "recycling_release_in_progress", "A release is in progress; the vehicle cannot be sent to direct recycling.");
    }
    const unrecoverableFrozenAt = input.occurredAt;
    const legalBasis = assertRecyclingTerm({ ...await readRecyclingFactsTx(this.client, input.tenantId, input.processId) }, input.legalAct, input.occurredAt);
    // Preparacao e ato final usam o mesmo cliente e a mesma transacao RLS.
    await this.thawLegacyFreezeAtomic(input.tenantId, input.processId);
    const closing = await closeDailiesInReleaseTransaction({ tenantId: input.tenantId, processId: input.processId, occurredAt: input.occurredAt, actorId: input.actorId }, this.client, undefined, true);
    if (closing.errors > 0) throw saleDailiesUnpostable();
    await this.assertDailiesClosedTx(input.tenantId, input.processId, locked, unrecoverableFrozenAt);
    await this.client.auditLog.create({ data: {
      tenant_id: input.tenantId, actor_user_id: input.actorId, action: "auction.recycling.legal_act",
      entity: "impound_process", entity_id: input.processId,
      metadata: { legalBasis, authorityReference: typeof input.legalAct.authorityReference === "string" ? input.legalAct.authorityReference.trim() : null, reason: input.legalAct.reason ?? null, occurredAt: input.occurredAt.toISOString() },
    } });
    await this.client.impoundProcess.update({
      where: { tenant_id_id: { tenant_id: input.tenantId, id: input.processId } },
      data: { status: "DIRECT_RECYCLING", frozen_at: unrecoverableFrozenAt },
    });
    const recyclingHead = (await this.lockProcess(input.tenantId, input.processId))!; // as diárias lançadas acima avançaram a cadeia
    await this.appendEventTx(input.tenantId, input.processId, recyclingHead, {
      type: "STATUS_CHANGE",
      payload: { from: input.expectedFrom, to: "DIRECT_RECYCLING", reason: "unrecoverable_direct", legalBasis, authorityReference: maskEdictReference(typeof input.legalAct.authorityReference === "string" ? input.legalAct.authorityReference : undefined) },
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    return { status: "DIRECT_RECYCLING", attempts: await this.listAttempts(input.tenantId, input.processId), edicts: await this.listEdicts(input.tenantId, input.processId) };
  }

  // ── Ω5P PR-13b — máquina de VENDA ATÔMICA (FOR UPDATE + re-verifica a guarda PURA sob o lock + transição + append) ─
  // setAppraisal (auction:appraise, art. 28): UPDATE do edital da rodada (appraisal_amount + min_bid_amount SIGILOSOS).
  // NÃO encadeia CustodyEvent (a avaliação NUNCA entra na cadeia). Exige o edital registrado.
  async setAppraisalAtomic(input: SetAppraisalInput): Promise<AuctionEdict> {
    // MÉDIO-2: a reserva CONGELA no lote — appraisal/min_bid imutáveis a partir de LOTTED (FOR UPDATE do processo).
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    // B-LEILAO-REVENDA (§3.3 e E2.4): em revenda pendente (relida sob a trava), a avaliação só vale no edital da rodada
    // NOVA (a régua do registro de edital: maior que toda rodada com resultado) ainda não posto em lote; o edital em
    // lote continua travado.
    const appraisalEdict = await this.readEdictForRound(input.tenantId, input.processId, input.roundNumber);
    const appraisalAttempts = await this.listAttempts(input.tenantId, input.processId);
    const appraisalResalePending = isResalePending(locked.status as ImpoundStatus, appraisalAttempts, await this.listEdicts(input.tenantId, input.processId));
    const appraisalRoundNotNew = isRoundNotNew(appraisalAttempts, input.roundNumber);
    if (appraisalEdict?.status !== "LOTTED" && appraisalRoundNotNew) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "appraisal_round_has_result", "This round already has a recorded outcome; its appraisal can no longer change.");
    }
    if (appraisalResalePending && appraisalEdict === undefined) {
      throw new AuctionError(404, "AUCTION_EDICT_NOT_FOUND", "auction_edict_not_found", "No auction edict is registered for this round; register the edict before the appraisal.");
    }
    const appraisalResaleRound = appraisalResalePending && appraisalEdict?.status === "DESIGNATED";
    if (!APPRAISAL_EDITABLE_STATES.includes(locked.status as ImpoundStatus) && !appraisalResaleRound) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "appraisal_locked_after_lot", "The appraisal/minimum bid is frozen once the round is lotted; it can only be set before LOTTED.");
    }
    const existing = await this.readEdictForRound(input.tenantId, input.processId, input.roundNumber);
    if (!existing) {
      throw new AuctionError(404, "AUCTION_EDICT_NOT_FOUND", "auction_edict_not_found", "No auction edict is registered for this round; register the edict before the appraisal.");
    }
    const updated = await this.client.auctionEdict.update({
      where: { id: existing.id },
      data: {
        appraisal_amount: input.appraisalAmount ?? existing.appraisalAmount ?? null,
        min_bid_amount: input.minBidAmount ?? existing.minBidAmount ?? null,
        updated_by: input.actorId ?? existing.updatedBy ?? null,
      },
    });
    return mapEdict(updated);
  }

  // PREPARO (AUCTION_ELIGIBLE→AUCTION_PREP): re-verifica sob FOR UPDATE (classification=CONSERVED + appraisal>0) + AUCTION_PREP.
  async prepareAuctionAtomic(input: PrepareAuctionInput): Promise<AuctionStateSnapshot> {
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    if (locked.status !== input.expectedFrom) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    }
    const prepRoundNotNew = isRoundNotNew(await this.listAttempts(input.tenantId, input.processId), input.roundNumber);
    if (prepRoundNotNew) throw new AuctionError(409, "AUCTION_CONFLICT", "prep_round_has_result", "This auction round is not newer than every recorded outcome.");
    const edict = await this.readEdictForRound(input.tenantId, input.processId, input.roundNumber);
    if (edict?.classification !== "CONSERVED") {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "prep_classification_not_conserved", "Auction preparation requires a CONSERVED classification in the round edict.");
    }
    if (!isPositiveMoney(edict.appraisalAmount)) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "prep_appraisal_missing", "Auction preparation requires the confidential appraisal amount (> 0, art. 28).");
    }
    await this.client.impoundProcess.update({ where: { id: input.processId }, data: { status: "AUCTION_PREP" } });
    // DAILY_COUNT_CONTINUES: o preparo nao abre pausa
    await this.appendEventTx(input.tenantId, input.processId, locked, {
      type: "AUCTION_PREP",
      payload: buildAuctionPrepEventPayload(input.roundNumber),
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    return { status: "AUCTION_PREP", attempts: await this.listAttempts(input.tenantId, input.processId), edicts: await this.listEdicts(input.tenantId, input.processId) };
  }

  async relotAtomic(input: RelotForResaleInput): Promise<AuctionStateSnapshot> {
    const relotLocked = await this.lockProcess(input.tenantId, input.processId);
    if (!relotLocked) throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    if (relotLocked.status !== input.expectedFrom) throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    const relotSeqMatches = relotLocked.custody_seq_head === input.expectedCustodySeq;
    if (!relotSeqMatches) throw new AuctionError(409, "AUCTION_CONFLICT", "auction_reading_stale", "The auction reading is stale; reload and retry.");
    // B-LEILAO-REVENDA (E2.1.6): sob a trava, relê as tentativas e os editais e refaz a revenda pendente e a rodada nova.
    const attempts = await this.listAttempts(input.tenantId, input.processId);
    const relotResalePending = isResalePending(relotLocked.status as ImpoundStatus, attempts, await this.listEdicts(input.tenantId, input.processId));
    if (!relotResalePending) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "resale_not_pending", "This vehicle is not pending resale.");
    }
    const relotRoundHasResult = isRoundNotNew(attempts, input.roundNumber);
    if (relotRoundHasResult) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "resale_round_not_new", "A resale must use a round newer than every recorded outcome.");
    }
    const edict = await this.readEdictForRound(input.tenantId, input.processId, input.roundNumber);
    if (!edict || !isEdictComplete(edict)) throw new AuctionError(409, "AUCTION_GUARD_FAILED", "lot_edict_incomplete", "Lotting requires a complete round edict.");
    if (edict.classification !== "CONSERVED") throw new AuctionError(409, "AUCTION_GUARD_FAILED", "prep_classification_not_conserved", "Lotting requires a conserved vehicle.");
    if (!isPositiveMoney(edict.appraisalAmount)) throw new AuctionError(409, "AUCTION_GUARD_FAILED", "prep_appraisal_missing", "Lotting requires an appraisal.");
    if (!isPositiveMoney(edict.minBidAmount)) throw new AuctionError(409, "AUCTION_GUARD_FAILED", "lot_min_bid_missing", "Lotting requires a minimum bid.");
    const relotPaymentPending = await this.hasLivePaymentIntent(input.tenantId, input.processId);
    if (relotPaymentPending) throw new AuctionError(409, "AUCTION_GUARD_FAILED", "lot_payment_pending", "Cannot relot a process with a live payment intent.");
    const relotDebtsSettled = await this.areDebtsSettled(input.tenantId, input.processId);
    if (relotDebtsSettled) throw new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_debts_settled", "Cannot relot a process with all debts settled.");
    await this.client.$executeRaw`
      UPDATE auction_edicts SET status = 'CLOSED', updated_at = now()
      WHERE tenant_id = ${input.tenantId}::uuid AND process_id = ${input.processId}::uuid AND status = 'LOTTED' AND round_number <> ${input.roundNumber}
    `;
    await this.client.auctionEdict.update({ where: { id: edict.id }, data: { status: "LOTTED" } });
    await this.appendEventTx(input.tenantId, input.processId, relotLocked, {
      type: "AUCTION_LOTTED",
      payload: buildAuctionLotEventPayload(edict),
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    return { status: "LOTTED", attempts, edicts: await this.listEdicts(input.tenantId, input.processId), custodySeqHead: relotLocked.custody_seq_head + 1 };
  }

  private async assertProcessAuctionRestrictions({ tenantId, processId }: { tenantId: string; processId: string }): Promise<void> {
    const impound = new PrismaImpoundRepository(this.client);
    assertAuctionRestrictions(await impound.listActiveLegalRestrictions(tenantId, [processId]));
  }

  // LOTE (AUCTION_PREP→LOTTED): re-verifica sob FOR UPDATE (edital COMPLETO + min_bid>0) + AUCTION_LOTTED.
  async lotAuctionAtomic(input: LotAuctionInput, checkDebts?: () => Promise<void>): Promise<AuctionStateSnapshot> {
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    if (locked.status !== input.expectedFrom) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    }
    const lotRoundNotNew = isRoundNotNew(await this.listAttempts(input.tenantId, input.processId), input.roundNumber);
    if (lotRoundNotNew) throw new AuctionError(409, "AUCTION_CONFLICT", "lot_round_has_result", "This auction round is not newer than every recorded outcome.");
    const edict = await this.readEdictForRound(input.tenantId, input.processId, input.roundNumber);
    if (!edict || !isEdictComplete(edict)) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "lot_edict_incomplete", "Lotting requires a complete round edict (reference + published_at + business_days >= 15).");
    }
    if (edict.classification !== "CONSERVED") {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "prep_classification_not_conserved", "Lotting requires a CONSERVED classification in the round edict.");
    }
    if (!isPositiveMoney(edict.minBidAmount)) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "lot_min_bid_missing", "Lotting requires the minimum bid amount (> 0, art. 28).");
    }
    if (await this.hasLivePaymentIntent(input.tenantId, input.processId)) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "lot_payment_pending", "Cannot lot a process with a live online payment intent.");
    }
    await this.assertProcessAuctionRestrictions(input);
    const accrueDailies = checkDebts !== undefined;
    if (accrueDailies) {
      const closing = await closeDailiesInReleaseTransaction(input, this.client);
      if (closing.errors > 0) {
        throw new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_daily_charges_unpostable", "Daily charges could not be posted for this process.");
      }
      const state = await this.assertDailiesClosedTx(input.tenantId, input.processId, locked, input.occurredAt);
      if (state.debtsSettled) {
        throw new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_debts_settled", "Auction flow is blocked while debts are fully settled.");
      }
    }
    if (await this.areDebtsSettled(input.tenantId, input.processId)) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_debts_settled", "Cannot lot a process with all debts already settled.");
    }
    // O lançamento de diárias pode ter avançado a cabeça da cadeia.
    const lotHead = accrueDailies ? (await this.lockProcess(input.tenantId, input.processId))! : locked;
    // CRÍTICO-1: demota qualquer OUTRA rodada LOTTED do processo → CLOSED e marca ESTA como LOTTED (no máx. 1/processo).
    await this.client.$executeRaw`
      UPDATE auction_edicts SET status = 'CLOSED', updated_at = now()
      WHERE tenant_id = ${input.tenantId}::uuid AND process_id = ${input.processId}::uuid AND status = 'LOTTED' AND round_number <> ${input.roundNumber}
    `;
    await this.client.auctionEdict.update({ where: { id: edict.id }, data: { status: "LOTTED" } });
    await this.client.impoundProcess.update({ where: { id: input.processId }, data: { status: "LOTTED" } });
    await this.appendEventTx(input.tenantId, input.processId, lotHead, {
      type: "AUCTION_LOTTED",
      payload: buildAuctionLotEventPayload(edict),
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    return { status: "LOTTED", attempts: await this.listAttempts(input.tenantId, input.processId), edicts: await this.listEdicts(input.tenantId, input.processId) };
  }

  /** Executado na transação de um membro do pacote, com o despacho aceito já travado. */
  async handOverToAuctioneerAtomic(input: {
    tenantId: string; processId: string; lotId: string; eventId: string;
    eventBranchId: string | null; dispatchBranchId: string | null; actorId: string; occurredAt: Date;
    /** Ausente: o lote foi marcado como enviado por fora do sistema. */
    dispatchId?: string;
  }): Promise<string> {
    const { tenantId, processId, lotId, eventId, eventBranchId, dispatchId, occurredAt } = input;
    const locked = await this.lockProcess(tenantId, processId);
    if (!locked) throw new Error("lot_handover_process_unavailable");
    const [lot] = await this.client.$queryRaw<Array<{ status: string; withdrawn_at: Date | null; withdraw_reason: string | null }>>`
      SELECT status, withdrawn_at, withdraw_reason FROM auction_lots
       WHERE tenant_id=${tenantId}::uuid AND id=${lotId}::uuid AND event_id=${eventId}::uuid
         AND process_id=${processId}::uuid
       FOR SHARE
    `;
    if (!lot) return "lot_package_changed";
    if (lot.withdrawn_at) {
      if (lot.withdraw_reason === "owner_settled_before_auction") return "lot_withdrawn_settled";
      await enqueueAuctionLotManualWithdrawalNotice(this.client, { tenantId, processId, lotId });
      return "lot_withdrawn";
    }
    if (lot.status !== "PLANNED") return "lot_package_changed";
    const prior = dispatchId && await this.client.custodyEvent.findFirst({
      where: { tenant_id: tenantId, process_id: processId, type: "AUCTION_LOTTED",
        payload: { path: ["dispatchId"], equals: dispatchId } },
      select: { id: true },
    });
    if (prior) return "lotted";

    const process = await this.client.impoundProcess.findFirstOrThrow({
      where: { tenant_id: tenantId, id: processId },
      select: { branch_id: true },
    });
    if (!locked.yard_id || !matchesEventBranch(eventBranchId, process.branch_id)) return "lot_custody_scope_changed";
    const reach = await readEffectiveReachInTx(this.client as Prisma.TransactionClient, { tenantId, userId: input.actorId });
    if (!canAccessRequiredYard(reach, locked.yard_id) ||
        !canAccessScopedResource(reach, { branchId: eventBranchId }) ||
        !canAccessScopedResource(reach, { branchId: input.dispatchBranchId })) return "lot_custody_scope_changed";
    if (!["ACTIVE_CUSTODY", "AUCTION_ELIGIBLE", "AUCTION_PREP"].includes(locked.status)) return "lot_custody_changed";

    const closing = await closeDailiesInReleaseTransaction(input, this.client);
    if (closing.errors > 0) throw new Error("auction_daily_charges_unpostable");
    const charges = await this.assertDailiesClosedTx(tenantId, processId, locked, occurredAt);
    const restrictions = await new PrismaImpoundRepository(this.client).listActiveLegalRestrictions(tenantId, [processId]);
    const [restriction] = auctionRestrictionReasons(restrictions);
    if (restriction) return restriction;
    if (charges.debtsSettled || await this.areDebtsSettled(tenantId, processId)) return "auction_debts_settled";
    if (await this.hasLivePaymentIntent(tenantId, processId)) return "lot_payment_pending";
    if (await new PrismaReleaseRepository(this.client).hasActiveRelease(tenantId, processId)) return "lot_active_release";

    const [{ round }] = await this.client.$queryRaw<Array<{ round: number }>>`
      SELECT 1 + greatest(
        coalesce((SELECT max(round_number) FROM auction_edicts
                   WHERE tenant_id=${tenantId}::uuid AND process_id=${processId}::uuid), 0),
        coalesce((SELECT max(round_number) FROM auction_attempts
                   WHERE tenant_id=${tenantId}::uuid AND process_id=${processId}::uuid), 0)
      ) AS round
    `;
    await this.closeLottedEdicts(tenantId, processId);
    await this.client.auctionEdict.create({ data: {
      tenant_id: tenantId, process_id: processId, event_id: eventId,
      round_number: round, conduct: "AUCTIONEER", status: "LOTTED",
      created_by: input.actorId, updated_by: input.actorId,
    } });
    await this.client.impoundProcess.update({ where: { id: processId }, data: { status: "LOTTED" } });
    // O lançamento de diárias também pode avançar a cabeça da cadeia.
    const head = (await this.lockProcess(tenantId, processId))!;
    await this.appendEventTx(tenantId, processId, head, {
      type: "AUCTION_LOTTED",
      payload: { event: "auction_lotted", round, edictRef: null, conduct: "AUCTIONEER", ...(dispatchId ? { dispatchId } : { sentOutside: true }) },
      occurredAt,
      actorId: input.actorId,
    });
    return "lotted";
  }

  async recordSaleWinnerAtomic(input: RecordSaleWinnerInput): Promise<RecordSaleResult> {
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    if (input.eventId) await this.assertActiveEventLotTx(input.tenantId, input.eventId, input.processId);
    const attempts = await this.listAttempts(input.tenantId, input.processId);
    const sale = attempts.find((attempt) => attempt.roundNumber === input.roundNumber && attempt.outcome === "SOLD");
    if (!sale) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "auction_sale_not_standing", "A rodada não tem uma venda confirmada.");
    }
    assertSameSale(sale, attempts, input);
    await new PrismaAuctionWinnerRepository().save(this.client, {
      ...input.winner, tenantId: input.tenantId, saleId: sale.id, recordedBy: input.actorId,
    });
    return { attempt: sale, created: false, status: locked.status as ImpoundStatus, frozenAt: locked.frozen_at };
  }

  async getSaleCalendar(tenantId: string, processId: string, eventId?: string, lockEvent = false): Promise<AuctionSaleCalendar> {
    const charges = new PrismaChargeRepository(this.client);
    const context = await charges.loadAccrualContext(tenantId, processId);
    const lot = await this.client.auctionLot.findFirst({
      where: { tenant_id: tenantId, process_id: processId, event_id: eventId, status: "PLANNED", withdrawn_at: null },
      select: { id: true, event_id: true },
    });
    const linkedEventId = eventId ?? lot?.event_id;
    const previousSales = await this.client.$queryRaw<Array<{ auctioned_on: Date | null }>>`
      SELECT max(s.auctioned_on) AS auctioned_on FROM auction_attempts s
      WHERE s.tenant_id = ${tenantId}::uuid AND s.process_id = ${processId}::uuid AND s.outcome = 'SOLD'
        AND EXISTS (SELECT 1 FROM auction_attempts d
          WHERE d.tenant_id = s.tenant_id AND d.process_id = s.process_id
            AND d.outcome = 'NO_PAYMENT' AND d.defaulted_sale_round = s.round_number)
    `;
    let eventDate: string | undefined;
    if (linkedEventId) {
      const rows = await this.client.$queryRaw<Array<{ auction_on: Date }>>`
        SELECT auction_on FROM auction_events
        WHERE tenant_id = ${tenantId}::uuid AND id = ${linkedEventId}::uuid
        ${lockEvent ? Prisma.sql`FOR SHARE` : Prisma.empty}
      `;
      eventDate = rows[0]?.auction_on.toISOString().slice(0, 10);
    }
    const sent = lot ? await this.client.auctionLotDispatchAttempt.findFirst({
      where: {
        tenant_id: tenantId, status: "SENT", completed_at: { not: null },
        dispatch: { tenant_id: tenantId, event_id: lot.event_id, items: { some: { tenant_id: tenantId, lot_id: lot.id } } },
      },
      orderBy: { completed_at: "asc" },
      select: { completed_at: true },
    }) : undefined;
    return {
      timezone: context?.timezone ?? "America/Sao_Paulo",
      enteredAt: context?.enteredAt,
      eventDate,
      sentAt: sent?.completed_at ?? undefined,
      previousSaleOn: previousSales[0]?.auctioned_on?.toISOString().slice(0, 10),
    };
  }

  // B-LEILAO V2 (M-E09) — pagamento não passa com diferença pendente (409 result_difference_pending).
  private async assertNoPendingDifferenceTx(tenantId: string, processId: string): Promise<void> {
    const [row] = await this.client.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*)::bigint AS n FROM auction_result_differences
      WHERE tenant_id = ${tenantId}::uuid AND process_id = ${processId}::uuid AND status = 'PENDING'`;
    if (Number(row?.n ?? 0) > 0) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "result_difference_pending", "Payment cannot be confirmed while a result difference is pending.");
    }
  }

  private async reverseDailiesAfterStopTx(input: RecordSaleInput, saleStopAt: Date): Promise<void> {
    const charges = new PrismaChargeRepository(this.client);
    const context = await charges.loadAccrualContext(input.tenantId, input.processId);
    const pending = await auctionDailiesAfterStop(charges, input, saleStopAt, context);
    await reverseAuctionDailies(charges, input, pending);
  }

  // Revalida a condução sob a trava do processo e grava um único arremate por rodada.
  async recordSaleAtomic(
    input: AuctionSaleWriteInput, _accrue?: AuctionSaleAccrual, checkAccrual = assertSaleDailiesAccrued,
  ): Promise<RecordSaleResult> {
    if (input.winner && !input.actorId) throw new Error("auction_winner_author_required");
    // Mesma ordem da inclusão e da correção da data: evento antes dos processos.
    const seenEdict = await this.readEdictForRound(input.tenantId, input.processId, input.roundNumber);
    const calendarEventId = input.eventId ?? seenEdict?.eventId;
    if (calendarEventId) await this.client.$queryRaw`SELECT id FROM auction_events WHERE tenant_id = ${input.tenantId}::uuid AND id = ${calendarEventId}::uuid FOR UPDATE`;
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    if (input.eventId) await this.assertActiveEventLotTx(input.tenantId, input.eventId, input.processId);
    const edict = await this.readEdictForRound(input.tenantId, input.processId, input.roundNumber);
    if ((input.eventId ?? edict?.eventId) !== calendarEventId) throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "O edital mudou. Recarregue o leilão e tente novamente.");
    const auctioneerSale = allowsAuctioneerSale(edict, input.allowExternalSale, input.eventId);
    const existingRows = await this.readAttemptForRound(input.tenantId, input.processId, input.roundNumber);
    if (existingRows.length > 0) {
      const existing = mapAttempt(existingRows[0]);
      if (existing.outcome === "SOLD") {
        assertNoStandingSale(input);
        assertSameSale(existing, await this.listAttempts(input.tenantId, input.processId), input);
        if (input.auctionOn !== undefined && input.auctionOn !== existing.auctionedOn) {
          const calendar = await this.getSaleCalendar(input.tenantId, input.processId, input.eventId ?? edict?.eventId, true);
          assertSameRecordedAuctionDay(existing.auctionedOn, requireAuctionOn(calendar, input.auctionOn, input.acceptAuctionDate, input.occurredAt));
        }
        if (input.winner && input.actorId) {
          await new PrismaAuctionWinnerRepository().save(this.client, {
            ...input.winner, tenantId: input.tenantId, saleId: existing.id, recordedBy: input.actorId,
          });
        }
        return { attempt: existing, created: false, status: locked.status as ImpoundStatus, frozenAt: locked.frozen_at };
      }
      throw new AuctionError(409, "AUCTION_CONFLICT", "auction_round_conflict", "This round already has a recorded outcome; the sale cannot overwrite it.");
    }
    if (locked.status !== input.expectedFrom) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    }
    const soldAmount = requireLottedSaleAmount(edict, input, auctioneerSale);
    if (input.checkLegalRestrictions) await this.assertProcessAuctionRestrictions(input);
    await this.lockYardTimezoneTx(input.tenantId, input.processId);
    const calendar = await this.getSaleCalendar(input.tenantId, input.processId, input.eventId ?? edict?.eventId, true);
    const auctionedOn = requireAuctionOn(calendar, input.auctionOn, input.acceptAuctionDate, input.occurredAt);
    const dateCheck = await checkAuctionDateTx(this.client, input.tenantId, input.processId, auctionedOn);
    refuseAuctionDate(dateCheck.reasons.length ? [dateCheck] : []);
    const saleStopAt = checkedSaleStop(input, auctionedOn, calendar.timezone);
    await this.thawLegacyFreezeAtomic(input.tenantId, input.processId, "LOTTED");

    const charges = new PrismaChargeRepository(this.client);
    const context = await charges.loadAccrualContext(input.tenantId, input.processId);
    assertSaleChargeContext(context);
    const pending = await auctionDailiesAfterStop(charges, input, saleStopAt, context);
    const excluded = new Set(pending.map((line) => line.id));
    checkAccrual(await closeDailiesInReleaseTransaction({ ...input, occurredAt: saleStopAt }, this.client, excluded));
    await this.reverseDailiesAfterStopTx(input, saleStopAt);
    await this.assertDailiesClosedTx(input.tenantId, input.processId, locked, saleStopAt);
    const book = await charges.listCharges(input);
    const debtSnapshotAmount = saleDebtSnapshot(context, book, saleStopAt);
    // Cada diária e cada estorno avançaram a cadeia. O evento de venda parte da cabeça já atualizada.
    const saleHead = (await this.lockProcess(input.tenantId, input.processId))!;
    let attemptRow;
    try {
      attemptRow = await this.client.auctionAttempt.create({
        data: {
          tenant_id: input.tenantId,
          process_id: input.processId,
          round_number: input.roundNumber,
          outcome: "SOLD",
          winner_ref: input.winnerRef,
          sold_amount: soldAmount,
          sale_note_reference: input.saleNoteReference,
          // B-LEG-M06-04 — resultado e fotografia da dívida no arremate
          lot_number: input.lotNumber ?? null,
          origin: input.origin ?? "MANUAL",
          external_ref: input.externalRef ?? null,
          auctioned_on: dateOnly(auctionedOn),
          debt_snapshot_amount: debtSnapshotAmount,
          debt_snapshot_at: input.occurredAt,
          recorded_by: input.recordedBy ?? input.actorId ?? null,
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "A concurrent auction sale raced this one; retry.");
      }
      throw error;
    }
    const attempt = mapAttempt(attemptRow);
    if (input.winner && input.actorId) {
      await new PrismaAuctionWinnerRepository().save(this.client, {
        ...input.winner, tenantId: input.tenantId, saleId: attempt.id, recordedBy: input.recordedBy ?? input.actorId,
      });
    }
    await input.onSold?.(this.client as Prisma.TransactionClient, attempt.id);
    // B-LEG-M06-04 §2.2: fecha suspensão AUCTION e seta frozen_at no arremate (não no fechamento)
    await this.closeDailySuspensionTx(input.tenantId, input.processId, auctionSuspensionEnd(saleStopAt, context.suspensions));
    await this.client.impoundProcess.update({
      where: { id: input.processId, tenant_id: input.tenantId },
      data: { status: "AUCTIONED", frozen_at: saleStopAt },
    });
    const appended = await this.appendEventTx(input.tenantId, input.processId, saleHead, {
      type: "AUCTION_SOLD",
      payload: buildAuctionSoldEventPayload(attempt, soldAmount, maskEdictReference(input.saleNoteReference)),
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    // Ω5P PR-20 — captura de interop na MESMA tx do marco AUCTIONED (I8/I2 marco de origem). Nunca chama Sivec real.
    await appendOutboxEventTx(this.client, {
      tenantId: input.tenantId,
      processId: input.processId,
      eventType: "STATUS_CHANGE_AUCTIONED",
      payload: buildOutboxPayloadFromCustodyEvent(appended),
      occurredAt: input.occurredAt,
    });
    return { attempt, created: true, status: "AUCTIONED", frozenAt: saleStopAt };
  }

  // CONSUMAÇÃO (AUCTIONED→AUCTION_CLOSED): a confirmação de pagamento/nota é validada no serviço (sem fonte persistida
  // em 13b — pagamento manual/externo). Re-verifica expectedFrom sob FOR UPDATE + AUCTION_CLOSED (outcome SOLD).
  async closeAuctionAtomic(input: CloseAuctionInput): Promise<AuctionStateSnapshot> {
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    if (input.enforceActorYard) {
      if (!input.actorId) throw auctionLotProcessNotFound();
      const scope = await auctionTransactionScope(this.client as Prisma.TransactionClient, input.tenantId, input.actorId);
      if (!canAccessRequiredYard(scope, locked.yard_id)) throw auctionLotProcessNotFound();
    }
    if (locked.status !== input.expectedFrom) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    }
    const attempts = await this.listAttempts(input.tenantId, input.processId);
    const manager = () => this.isActiveGroupManager(input.tenantId, input.actorId ?? "", input.occurredAt);
    const exceptionReason = await resolveSecondPerson(attempts, input.actorId, "self_confirmation_forbidden", input.samePerson, manager);
    // B-LEILAO V2 (CA-E07): com diferença pendente, o pagamento NÃO se confirma — a segunda pessoa decide antes.
    await this.assertNoPendingDifferenceTx(input.tenantId, input.processId);
    // B-LEG-M06-04 §2.2: frozen_at já foi setado no arremate; o close NÃO recomputa — usa o do arremate.
    if (locked.frozen_at === null) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "auction_not_frozen_at_sale", "Process was not frozen at sale time; ensure recordSale was called first.");
    }
    const closeFrozenAt = locked.frozen_at;
    await this.assertDailiesClosedTx(input.tenantId, input.processId, locked, closeFrozenAt, input.chargeBasis);
    await this.closeLottedEdicts(input.tenantId, input.processId);
    await this.client.impoundProcess.update({ where: { id: input.processId }, data: { status: "AUCTION_CLOSED" } });
    await this.appendEventTx(input.tenantId, input.processId, locked, {
      type: "AUCTION_CLOSED",
      payload: buildAuctionSaleClosedEventPayload(input.roundNumber),
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    if (exceptionReason !== null) {
      const soldRound = findActiveSoldRound(attempts);
      if (!input.actorId || soldRound === undefined) throw new AuctionError(409, "AUCTION_CONFLICT", "sale_author_unknown", "The author of the recorded sale could not be verified.");
      await this.recordSamePersonExceptionTx({ id: randomUUID(), tenantId: input.tenantId, processId: input.processId,
        soldRound, act: "PAYMENT_CONFIRMATION", actorId: input.actorId, reason: exceptionReason, occurredAt: input.occurredAt });
    }
    return { status: "AUCTION_CLOSED", attempts: await this.listAttempts(input.tenantId, input.processId), edicts: await this.listEdicts(input.tenantId, input.processId) };
  }

  // INADIMPLÊNCIA (AUCTIONED→ACTIVE_CUSTODY, art. 42): idempotente por round_number (NO_PAYMENT da rodada de reintegração).
  // Re-verifica a existência de um SOLD sob FOR UPDATE + INSERT NO_PAYMENT (a linha SOLD original permanece imutável) +
  // STATUS_CHANGE default_reintegrated. O fluxo fecha a pausa e limpa o congelamento legado antes da volta à custódia.
  private async hasReceivedAuctionMoneyTx(tenantId: string, processId: string, saleId: string): Promise<boolean> {
    const receipts = await this.client.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM auction_accounting_receipts
      WHERE tenant_id = ${tenantId}::uuid AND process_id = ${processId}::uuid
        AND sale_id = ${saleId}::uuid AND received_cents > 0
      LIMIT 1`;
    return receipts.length > 0;
  }

  async findReturnReplay(tenantId: string, processId: string, requestKey: string, outcome: "NO_PAYMENT" | "DESERTED"): Promise<AuctionAttempt | undefined> {
    const receipt = await this.client.custodyEvent.findFirst({ where: {
      tenant_id: tenantId, process_id: processId, type: "STATUS_CHANGE",
      payload: { path: ["returnRequestKey"], equals: requestKey },
    } });
    if (!receipt) return undefined;
    const payload = receipt.payload as Record<string, unknown>;
    return (await this.listAttempts(tenantId, processId)).find((attempt) => attempt.roundNumber === payload.returnRound && attempt.outcome === outcome);
  }

  async defaultAuctionAtomic(input: DefaultAuctionInput): Promise<DefaultAuctionResult> {
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    const replay = input.requestKey ? await this.findReturnReplay(input.tenantId, input.processId, input.requestKey, "NO_PAYMENT") : undefined;
    if (replay) return { attempt: replay, created: false, status: locked.status as ImpoundStatus };
    if (locked.custody_seq_head !== input.expectedCustodySeq) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "auction_reading_stale", "A leitura do leilão mudou. Atualize a tela e tente novamente.");
    }
    const existingRows = await this.readAttemptForRound(input.tenantId, input.processId, input.roundNumber);
    if (existingRows.length > 0) {
      const existing = mapAttempt(existingRows[0]);
      if (existing.outcome === "NO_PAYMENT") {
        return { attempt: existing, created: false, status: locked.status as ImpoundStatus };
      }
      throw new AuctionError(409, "AUCTION_CONFLICT", input.readingFromRound ? "auction_reading_stale" : "auction_round_conflict", "A rodada do leilão mudou. Atualize a tela e tente novamente.");
    }
    if (locked.status !== input.expectedFrom) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    }
    const defaultRoundNotNew = input.roundNumber !== Math.max(0, ...(await this.listAttempts(input.tenantId, input.processId)).map((attempt) => attempt.roundNumber)) + 1;
    if (defaultRoundNotNew) throw new AuctionError(409, "AUCTION_CONFLICT", input.readingFromRound ? "auction_reading_stale" : "default_round_not_new", "A rodada do leilão mudou. Atualize a tela e tente novamente.");
    // MÉDIO-3: a SOLD EFETIVA superada (não já inadimplida). NO_PAYMENT amarra-se a ela via defaulted_sale_round.
    const defaultedSaleRound = findActiveSoldRound(await this.listAttempts(input.tenantId, input.processId));
    if (defaultedSaleRound === undefined) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "default_sale_missing", "Reintegration by default requires a recorded sale (SOLD) to default on (art. 42).");
    }
    const sale = (await this.listAttempts(input.tenantId, input.processId)).find((attempt) => attempt.roundNumber === defaultedSaleRound && attempt.outcome === "SOLD")!;
    if (await this.hasReceivedAuctionMoneyTx(input.tenantId, input.processId, sale.id)) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "auction_money_received", "Já houve recebimento desta venda. Confira a prestação de contas antes de registrar a volta ao pátio.");
    }
    let attemptRow;
    try {
      attemptRow = await this.client.auctionAttempt.create({
        data: {
          tenant_id: input.tenantId,
          process_id: input.processId,
          round_number: input.roundNumber,
          outcome: "NO_PAYMENT",
          defaulted_sale_round: defaultedSaleRound,
          recorded_by: input.actorId ?? null,
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "A concurrent default raced this one; retry.");
      }
      throw error;
    }
    const attempt = mapAttempt(attemptRow);
    await this.convertLegacyFreezeTx(input.tenantId, input.processId, locked.status, locked.frozen_at);
    await this.closeLottedEdicts(input.tenantId, input.processId);
    await this.closeDailySuspensionTx(input.tenantId, input.processId, input.occurredAt, { cancelFutureLegacyFreeze: true });
    await this.client.impoundProcess.update({ where: { id: input.processId }, data: { status: "ACTIVE_CUSTODY", frozen_at: null } });
    await this.appendEventTx(input.tenantId, input.processId, locked, {
      type: "STATUS_CHANGE",
      payload: { from: input.expectedFrom, to: "ACTIVE_CUSTODY", reason: "default_reintegrated", returnRequestKey: input.requestKey ?? null, returnRound: input.roundNumber },
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    const saleEdict = (await this.listEdicts(input.tenantId, input.processId)).find((edict) => edict.roundNumber === defaultedSaleRound);
    await this.closeDesertedLot(input, saleEdict?.eventId, true);
    return { attempt, created: true, status: "ACTIVE_CUSTODY" };
  }

  // RECLAMADO antes da venda (LOTTED→ACTIVE_CUSTODY, art. 26 §1º): reason validado no serviço. Re-verifica expectedFrom
  // sob FOR UPDATE + STATUS_CHANGE reclaimed_before_sale. NÃO congela (nunca congelou).
  async reclaimAtomic(input: ReclaimAuctionInput): Promise<AuctionStateSnapshot> {
    return this.reclaimLocked(input);
  }

  private async reclaimLocked(input: ReclaimAuctionInput, withdrawalScope?: EffectiveUserAccessScope): Promise<AuctionStateSnapshot> {
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    if (withdrawalScope) assertAuctionPickupScope(withdrawalScope, { yardId: locked.yard_id });
    else if (input.actorId) await this.assertReclaimYardScope(input.tenantId, input.actorId, locked);
    if (locked.status !== input.expectedFrom) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    }
    const reclaimSeqMatches = locked.custody_seq_head === input.expectedCustodySeq;
    if (!reclaimSeqMatches) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "auction_reading_stale", "The auction reading is stale; reload and retry.");
    }
    await this.closeLottedEdicts(input.tenantId, input.processId);
    await this.convertLegacyFreezeTx(input.tenantId, input.processId, locked.status, locked.frozen_at);
    await this.closeDailySuspensionTx(input.tenantId, input.processId, input.occurredAt, { cancelFutureLegacyFreeze: true });
    await this.client.impoundProcess.update({
      where: { id: input.processId, tenant_id: input.tenantId },
      data: { status: "ACTIVE_CUSTODY", frozen_at: null },
    });
    await this.appendEventTx(input.tenantId, input.processId, locked, {
      type: "STATUS_CHANGE",
      payload: { from: input.expectedFrom, to: "ACTIVE_CUSTODY", reason: "reclaimed_before_sale" },
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    return { status: "ACTIVE_CUSTODY", attempts: await this.listAttempts(input.tenantId, input.processId), edicts: await this.listEdicts(input.tenantId, input.processId) };
  }

  private async assertReclaimYardScope(tenantId: string, actorId: string, locked: LockedProcessRow): Promise<void> {
    const { resolveCanonicalUserAccessScopes } = await import("../core-saas/repositories/user-access-scope.repository.js");
    const tx = this.client as Prisma.TransactionClient;
    const scope = await resolveActorAccessScope(
      { listByUserForTenant: (userId, tenant) => resolveCanonicalUserAccessScopes(tx, userId, tenant) },
      { userId: actorId, tenantId },
    );
    // Este ato de custódia exige o pátio, como o portão externo de reclaim.
    assertAuctionPickupScope(scope, { yardId: locked.yard_id });
  }

  async desertAfterLotAtomic(input: DesertAfterLotInput): Promise<AuctionStateSnapshot> {
    const desertLocked = await this.lockProcess(input.tenantId, input.processId);
    if (!desertLocked) throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    if (input.requestKey && await this.findReturnReplay(input.tenantId, input.processId, input.requestKey, "DESERTED")) return { status: desertLocked.status as ImpoundStatus, attempts: await this.listAttempts(input.tenantId, input.processId), edicts: await this.listEdicts(input.tenantId, input.processId) };
    if (desertLocked.status !== input.expectedFrom) throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    const desertSeqMatches = desertLocked.custody_seq_head === input.expectedCustodySeq;
    if (!desertSeqMatches) throw new AuctionError(409, "AUCTION_CONFLICT", "auction_reading_stale", "The auction reading is stale; reload and retry.");
    const desertEdicts = await this.listEdicts(input.tenantId, input.processId);
    const desertLottedRound = desertEdicts.find((edict) => edict.status === "LOTTED")?.roundNumber;
    const desertRoundIsLotted = desertLottedRound === input.roundNumber;
    if (!desertRoundIsLotted) throw new AuctionError(409, "AUCTION_CONFLICT", input.readingFromRound ? "auction_reading_stale" : "deserted_round_not_lotted", "A rodada do leilão mudou. Atualize a tela e tente novamente.");
    const desertRoundHasResult = (await this.readAttemptForRound(input.tenantId, input.processId, input.roundNumber)).length > 0;
    if (desertRoundHasResult) throw new AuctionError(409, "AUCTION_CONFLICT", "deserted_round_has_result", "The lotted round already has a recorded outcome.");
    let attemptRow;
    try {
      attemptRow = await this.client.auctionAttempt.create({ data: { tenant_id: input.tenantId, process_id: input.processId, round_number: input.roundNumber, outcome: "DESERTED", notes: input.notes ?? null, recorded_by: input.actorId ?? null } });
    } catch (error) {
      if (isUniqueViolation(error)) throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "A concurrent deserted result raced this one; retry.");
      throw error;
    }
    const attempt = mapAttempt(attemptRow);
    await this.closeLottedEdicts(input.tenantId, input.processId);
    const desertEdict = desertEdicts.find((edict) => edict.roundNumber === input.roundNumber);
    const desertClosed = await this.appendEventTx(input.tenantId, input.processId, desertLocked, {
      type: "AUCTION_CLOSED", payload: buildAuctionClosedEventPayload(attempt, maskEdictReference(desertEdict?.edictReference)), occurredAt: input.occurredAt, actorId: input.actorId,
    });
    await this.convertLegacyFreezeTx(input.tenantId, input.processId, desertLocked.status, desertLocked.frozen_at);
    const desertSuspensionClosed = await this.closeDailySuspensionTx(input.tenantId, input.processId, input.occurredAt);
    void desertSuspensionClosed;
    await this.client.impoundProcess.update({ where: { id: input.processId }, data: { status: "ACTIVE_CUSTODY", frozen_at: null } });
    await this.appendEventTx(input.tenantId, input.processId, { custody_seq_head: desertClosed.seq, custody_hash_head: desertClosed.hash }, {
      type: "STATUS_CHANGE", payload: { from: input.expectedFrom, to: "ACTIVE_CUSTODY", reason: "deserted_after_lot", returnRequestKey: input.requestKey ?? null, returnRound: input.roundNumber }, occurredAt: input.occurredAt, actorId: input.actorId,
    });
    await this.closeDesertedLot(input, desertEdict?.eventId);
    return { status: "ACTIVE_CUSTODY", attempts: await this.listAttempts(input.tenantId, input.processId), edicts: await this.listEdicts(input.tenantId, input.processId) };
  }

  private async closeDesertedLot(input: RecordAttemptInput | DesertAfterLotInput | DefaultAuctionInput, eventId: string | undefined, allEvents = false): Promise<void> {
    if (!eventId && !allEvents) return;
    await this.client.auctionLot.updateMany({
      where: {
        tenant_id: input.tenantId, process_id: input.processId, event_id: eventId,
        status: "PLANNED", withdrawn_at: null, created_at: { lte: input.occurredAt },
      },
      data: { status: "CANCELLED", close_reason: "DESERTED", closed_at: input.occurredAt, updated_by: input.actorId },
    });
  }


  async withdrawSettledAtomic(input: WithdrawSettledInput): Promise<WithdrawSettledSnapshot> {
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    }
    if (locked.status !== input.expectedFrom) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    }
    if (!(locked.status === "AUCTION_ELIGIBLE" || locked.status === "AUCTION_PREP")) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "invalid_transition", "The requested transition is not allowed for the current state.");
    }
    // B-LEI-RETIRADA-QUITADO — a retirada à mão mantém as recusas de hoje e, no mesmo ato, marca o lote.
    const { lotIds: withdrawnLotIds } = await this.withdrawSettledLotsTx({
      tenantId: input.tenantId,
      processId: input.processId,
      actorId: input.actorId,
      occurredAt: input.occurredAt,
      strict: true,
    });
    return { status: "ACTIVE_CUSTODY", attempts: await this.listAttempts(input.tenantId, input.processId), edicts: await this.listEdicts(input.tenantId, input.processId), withdrawnLotIds };
  }

  async thawLegacyFreezeAtomic(tenantId: string, processId: string, onlyFrom?: ImpoundStatus): Promise<boolean> {
    const locked = await this.lockProcess(tenantId, processId);
    if (!locked || (onlyFrom && locked.status !== onlyFrom)) return false;
    const thawable = locked.status === "ACTIVE_CUSTODY"
      || locked.status === "AUCTION_ELIGIBLE"
      || locked.status === "AUCTION_PREP"
      || locked.status === "LOTTED"
      || locked.status === "AUCTIONED";
    if (!thawable || locked.frozen_at === null) {
      return false;
    }
    await this.convertLegacyFreezeTx(tenantId, processId, locked.status, locked.frozen_at);
    await this.client.impoundProcess.update({
      where: { id: processId },
      data: { frozen_at: null },
    });
    return true;
  }

  // B-GRV-LEILAO-SEGREGACAO — lote ativo do evento, com organização e evento explícitos no filtro.
  async findActiveLotInEvent(tenantId: string, eventId: string, ref: AuctionEventLotRef): Promise<AuctionLotRecord | undefined> {
    if (!ref.lotId && !ref.processId) return undefined;
    const lotRef = { ...(ref.lotId ? { id: ref.lotId } : {}), ...(ref.processId ? { process_id: ref.processId } : {}) };
    const row = await this.client.auctionLot.findFirst({
      where: { tenant_id: tenantId, event_id: eventId, withdrawn_at: null, status: ref.includeClosed ? { in: ["PLANNED", "CANCELLED"] } : "PLANNED", ...(ref.includeClosed ? { OR: [{ status: "PLANNED" as const }, { close_reason: "DESERTED" as const }] } : {}), ...lotRef },
    });
    return row ? lotFromDb(row) : undefined;
  }

  // Relê o lote DEPOIS da trava do processo e o segura até o fim: uma retirada em andamento é esperada e, confirmada,
  // recusa a venda; uma retirada posterior espera a venda.
  private async assertActiveEventLotTx(tenantId: string, eventId: string, processId: string): Promise<void> {
    const rows = await this.client.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM auction_lots
      WHERE tenant_id = ${tenantId}::uuid AND event_id = ${eventId}::uuid AND process_id = ${processId}::uuid
        AND status = 'PLANNED' AND withdrawn_at IS NULL
      FOR SHARE
    `;
    if (rows.length === 0) throw lotNotInEventError();
  }

  async assertRecyclingAllowed(tenantId: string, processId: string, from: ImpoundStatus): Promise<void> {
    await assertPhysicalExitAllowedTx(this.client, { tenantId, processId, from: { status: from }, to: { status: "DIRECT_RECYCLING" } }, new YardTransferReader(this.client)); // renajud recycling prisma
  }

  // B-LEG-M06-04 — getLotById: leitura de um lote pelo id, com isolamento tenant.
  async getLotById(tenantId: string, eventId: string, lotId: string): Promise<import("./auction.types.js").AuctionLotRecord | undefined> {
    const row = await this.client.auctionLot.findFirst({
      where: { tenant_id: tenantId, event_id: eventId, id: lotId },
    });
    if (!row) return undefined;
    return lotFromDb(row);
  }

  // B-LEG-M06-04 §2.5 — withdrawLotAtomic: marca o lote WITHDRAWN (withdrawn_at+reason+by). Append-only.
  async withdrawLotAtomic(input: WithdrawAuctionLotInput): Promise<import("./auction.types.js").AuctionLotRecord> {
    if (!input.actorId) throw auctionLotNotFound();
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) throw auctionLotNotFound();
    const scope = await auctionTransactionScope(this.client as Prisma.TransactionClient, input.tenantId, input.actorId);
    if (!canAccessRequiredYard(scope, locked.yard_id)) throw auctionLotNotFound();
    const lot = await this.getLotById(input.tenantId, input.eventId, input.lotId);
    if (!lot || lot.processId !== input.processId) throw auctionLotNotFound();
    if (lot.withdrawnAt || lot.closedAt) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "lot_already_withdrawn", "This lot was already withdrawn.");
    }
    if (locked.status !== input.expectedProcessStatus) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    }
    if (input.reclaimExpectedCustodySeq !== undefined) {
      // A instância aqui é a da transação RLS da retirada, inclusive para todas as escritas de reclaim.
      await this.reclaimLocked({
        tenantId: input.tenantId,
        processId: input.processId,
        expectedFrom: "LOTTED",
        expectedCustodySeq: input.reclaimExpectedCustodySeq,
        actorId: input.actorId,
        occurredAt: input.occurredAt,
      }, scope).catch((error: unknown) => {
        if (error instanceof AuctionError && error.reason === "process_not_found") throw auctionLotNotFound();
        throw error;
      });
    }
    const updated = await this.client.auctionLot.update({
      where: { id: input.lotId, tenant_id: input.tenantId, event_id: input.eventId, process_id: input.processId, withdrawn_at: null },
      data: {
        withdrawn_at: input.occurredAt,
        withdraw_reason: input.reason,
        withdrawn_by: input.actorId,
        updated_by: input.actorId,
      },
    });
    await enqueueAuctionLotManualWithdrawalNotice(this.client, input);
    return lotFromDb(updated);
  }

  async listResultImports(tenantId: string, eventId: string, limit: number, offset: number): Promise<readonly import("./auction.types.js").AuctionResultImportHistoryItem[]> {
    const rows = await this.client.auctionResultImport.findMany({
      where: { tenant_id: tenantId, event_id: eventId },
      orderBy: [{ created_at: "desc" }, { id: "desc" }], take: limit, skip: offset,
      select: { id: true, row_count: true, applied_count: true, replayed_count: true, rejected_count: true, status: true, created_at: true },
    });
    return rows.map((row) => ({ id: row.id, rowCount: row.row_count, appliedCount: row.applied_count,
      replayedCount: row.replayed_count, rejectedCount: row.rejected_count,
      status: row.status as import("./auction.types.js").AuctionResultImportStatus, createdAt: row.created_at }));
  }

  // B-LEG-M06-04 §2.3 — getResultImportBySha256: idempotência de arquivo.
  async getResultImportBySha256(tenantId: string, eventId: string, fileSha256: string): Promise<import("./auction.types.js").AuctionResultImportRecord | undefined> {
    const row = await this.client.auctionResultImport.findFirst({
      where: { tenant_id: tenantId, event_id: eventId, file_sha256: fileSha256 },
    });
    if (!row) return undefined;
    return {
      id: row.id, tenantId: row.tenant_id, eventId: row.event_id, fileSha256: row.file_sha256, fileName: row.file_name,
      rowCount: row.row_count, appliedCount: row.applied_count, replayedCount: row.replayed_count, rejectedCount: row.rejected_count,
      status: row.status as import("./auction.types.js").AuctionResultImportStatus,
      createdBy: row.created_by ?? undefined, createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }

  // B-LEG-M06-04 §2.3 (R2-1886 G2) — criação do batch de import.
  async createResultImport(record: import("./auction.types.js").AuctionResultImportRecord): Promise<void> {
    await this.client.auctionResultImport.create({
      data: {
        id: record.id,
        tenant_id: record.tenantId,
        event_id: record.eventId,
        file_sha256: record.fileSha256,
        file_name: record.fileName,
        row_count: record.rowCount,
        applied_count: record.appliedCount,
        replayed_count: record.replayedCount,
        rejected_count: record.rejectedCount,
        status: record.status,
        created_by: record.createdBy ?? null,
      },
    });
  }

  // B-LEG-M06-04 §2.3 — recibos por linha do batch.
  async listResultImportRows(tenantId: string, importId: string): Promise<readonly import("./auction.types.js").AuctionResultImportRowRecord[]> {
    const rows = await this.client.auctionResultImportRow.findMany({
      where: { tenant_id: tenantId, import_id: importId },
      orderBy: { row_number: "asc" },
    });
    return rows.map((row) => ({
      id: row.id, tenantId: row.tenant_id, importId: row.import_id, rowNumber: row.row_number,
      outcome: row.outcome ?? undefined, externalRef: row.external_ref ?? undefined,
      processId: row.process_id ?? undefined, attemptId: row.attempt_id ?? undefined,
      status: row.status as import("./auction.types.js").AuctionResultImportRowStatus,
      errorCode: row.error_code ?? undefined, errorReason: row.error_reason ?? undefined,
      createdAt: row.created_at, completedAt: row.completed_at ?? undefined,
    }));
  }

  // B-LEG-M06-04 §2.3 — grava/atualiza o recibo de uma linha (upsert por (tenant,import,row_number)).
  async saveResultImportRow(record: import("./auction.types.js").AuctionResultImportRowRecord): Promise<void> {
    await this.client.auctionResultImportRow.upsert({
      where: { tenant_id_import_id_row_number: { tenant_id: record.tenantId, import_id: record.importId, row_number: record.rowNumber } },
      create: {
        id: record.id,
        tenant_id: record.tenantId,
        import_id: record.importId,
        row_number: record.rowNumber,
        outcome: record.outcome ?? null,
        external_ref: record.externalRef ?? null,
        process_id: record.processId ?? null,
        attempt_id: record.attemptId ?? null,
        status: record.status,
        error_code: record.errorCode ?? null,
        error_reason: record.errorReason ?? null,
        completed_at: record.completedAt ?? null,
      },
      update: {
        status: record.status,
        attempt_id: record.attemptId ?? null,
        process_id: record.processId ?? null,
        error_code: record.errorCode ?? null,
        error_reason: record.errorReason ?? null,
        completed_at: record.completedAt ?? null,
      },
    });
  }

  // B-LEG-M06-04 §2.3 — fecha o batch com contagens derivadas dos recibos.
  async finalizeResultImport(input: { tenantId: string; importId: string; status: import("./auction.types.js").AuctionResultImportStatus; appliedCount: number; replayedCount: number; rejectedCount: number }): Promise<void> {
    await this.client.auctionResultImport.update({
      where: { id: input.importId },
      data: {
        status: input.status,
        applied_count: input.appliedCount,
        replayed_count: input.replayedCount,
        rejected_count: input.rejectedCount,
      },
    });
  }

  // B-LEG-M06-04 §2.3 — compat retroativa com saveResultImport (mesmo efeito de createResultImport).
  async saveResultImport(record: import("./auction.types.js").AuctionResultImportRecord): Promise<void> {
    await this.createResultImport(record);
  }

  // Abre um período sem diária sob o FOR UPDATE do processo (não abre um segundo se já há um aberto).
  private async openDailySuspensionTx(tenantId: string, processId: string, startedAt: Date, reason: string): Promise<boolean> {
    const rows = await this.client.$queryRaw<Array<{ one: number }>>`
      SELECT 1 AS one FROM impound_daily_suspensions
      WHERE tenant_id = ${tenantId}::uuid AND process_id = ${processId}::uuid AND ended_at IS NULL
        AND reason <> ${REPAIR_DAILY_SUSPENSION}
      LIMIT 1
    `;
    if (rows.length > 0) return false;
    await this.client.impoundDailySuspension.create({
      data: { tenant_id: tenantId, process_id: processId, started_at: startedAt, reason },
    });
    return true;
  }

  // Converte um congelamento legado (frozen_at antigo) em período LEGACY_FREEZE antes de descongelar, nos estados
  // de leilão. É a única forma de não cobrar o tempo de leilão sem mexer no que já foi lançado.
  private async convertLegacyFreezeTx(tenantId: string, processId: string, status: string, legacyFrozenAt: Date | null): Promise<void> {
    if (legacyFrozenAt === null) return;
    if (!["AUCTION_PREP", "LOTTED", "AUCTIONED"].includes(status)) return;
    const legacySuspensionOpened = await this.openDailySuspensionTx(tenantId, processId, legacyFrozenAt, "LEGACY_FREEZE");
    void legacySuspensionOpened;
  }


  private async hasLivePaymentIntent(tenantId: string, processId: string): Promise<boolean> {
    const rows = await this.client.$queryRaw<Array<{ one: number }>>`
      SELECT 1 AS one
      FROM impound_payment_intents
      WHERE tenant_id = ${tenantId}::uuid
        AND process_id = ${processId}::uuid
        AND status IN (${Prisma.join(AUCTION_LIVE_PAYMENT_INTENT_STATUSES)})
      LIMIT 1
    `;
    return rows.length > 0;
  }

  private async lockYardTimezoneTx(tenantId: string, processId: string): Promise<void> {
    await this.client.$queryRaw`
      SELECT y.id
      FROM yards y
      JOIN impound_processes ip ON ip.tenant_id = y.tenant_id AND ip.yard_id = y.id
      WHERE ip.tenant_id = ${tenantId}::uuid AND ip.id = ${processId}::uuid
      FOR SHARE OF y
    `;
  }

  private async assertDailiesClosedTx(
    tenantId: string,
    processId: string,
    locked: LockedProcessRow,
    effectiveFrozenAt: Date,
    basis?: CloseAuctionInput["chargeBasis"],
  ) {
    await this.lockYardTimezoneTx(tenantId, processId);
    const lockedState = await createLockedChargeReader(this.client).getReleaseChargeState(tenantId, processId, effectiveFrozenAt);
    if (!lockedState) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "auction_gate_unresolved", "Charge state could not be resolved for this process; retry.");
    }
    // B-LEG-M06-04 §2.2: frozen_at é setado no arremate; o close re-verifica que o frozen_at armazenado casa com o basis.
    // A verificação anterior ("frozen_at !== null → erro") foi alterada: agora é obrigatório estar frozen (setado no arremate).
    if (basis && !auctionChargeBasisMatches(locked, effectiveFrozenAt, basis)) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "The charge basis changed concurrently; retry.");
    }
    if (basis && lockedState.nAccrueAtFreeze !== basis.expectedDailyCount) {
      throw new AuctionError(409, "AUCTION_CONFLICT", "concurrent_custody_append", "The expected daily count changed concurrently; retry.");
    }
    if (lockedState.dailyShortfall > 0) {
      throw new AuctionError(409, "AUCTION_GUARD_FAILED", "auction_daily_charges_missing", "Daily charges are still missing for this process; retry.");
    }
    return lockedState;
  }

  // Encerra a(s) rodada(s) LOTADA(s) do processo (consumação / reclamado) — status honesto, no máx. 1 LOTTED/processo.
  private async closeLottedEdicts(tenantId: string, processId: string): Promise<void> {
    await this.client.$executeRaw`
      UPDATE auction_edicts SET status = 'CLOSED', updated_at = now()
      WHERE tenant_id = ${tenantId}::uuid AND process_id = ${processId}::uuid AND status = 'LOTTED'
    `;
  }

  // ── helpers ─────────────────────────────────────────────────────────────────────────────────────────────────
  // Um edital da rodada (metadados + SIGILOSOS appraisal/min_bid) — leitura pontual do gate da venda.
  private async readEdictForRound(tenantId: string, processId: string, roundNumber: number): Promise<AuctionEdict | undefined> {
    const rows = await this.client.auctionEdict.findMany({
      where: { tenant_id: tenantId, process_id: processId, round_number: roundNumber },
      take: 1,
    });
    return rows[0] ? mapEdict(rows[0]) : undefined;
  }

  // A linha da rodada (com os 3 campos do RESULTADO) — leitura pontual da idempotência (venda/inadimplência).
  private async readAttemptForRound(tenantId: string, processId: string, roundNumber: number): Promise<AttemptRecord[]> {
    return this.client.$queryRaw<AttemptRecord[]>`
      SELECT id, tenant_id, process_id, round_number, outcome, notes, winner_ref, sold_amount, sale_note_reference,
             defaulted_sale_round, lot_number, origin, external_ref, debt_snapshot_amount, debt_snapshot_at, auctioned_on,
             recorded_by, created_at, updated_at
      FROM auction_attempts
      WHERE tenant_id = ${tenantId}::uuid AND process_id = ${processId}::uuid AND round_number = ${roundNumber}
      LIMIT 1
    `;
  }

  private async countDeserted(tenantId: string, processId: string): Promise<number> {
    const rows = await this.client.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM auction_attempts
      WHERE tenant_id = ${tenantId}::uuid AND process_id = ${processId}::uuid AND outcome = 'DESERTED'
    `;
    return rows[0]?.n ?? 0;
  }

  // ── B-LEG-M06-05a — retirada física pelo arrematante. Cada ato roda numa só tx (o wrapper RLS abre a tx): lock do
  // processo → alcance pelo leitor transacional → replay/conflito → condições rederivadas → escritas → trilha.
  private async lockPickupProcess(tenantId: string, processId: string): Promise<PickupLockedProcessRow | undefined> {
    const rows = await this.client.$queryRaw<PickupLockedProcessRow[]>`
      SELECT id, status, entered_at, frozen_at, yard_id, profile_id, custody_seq_head, custody_hash_head
      FROM impound_processes
      WHERE tenant_id = ${tenantId}::uuid AND id = ${processId}::uuid
      FOR UPDATE /* auction-pickup */
    `;
    return rows[0];
  }

  // Lock + alcance do ator resolvido NA MESMA tx (o 404 de alcance precede qualquer leitura de negócio).
  private async lockPickupProcessInScope(tenantId: string, processId: string, actorId: string): Promise<PickupLockedProcessRow> {
    const locked = await this.lockPickupProcess(tenantId, processId);
    if (!locked) throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    const { resolveCanonicalUserAccessScopes } = await import("../core-saas/repositories/user-access-scope.repository.js");
    const tx = this.client as Prisma.TransactionClient;
    const scope = await resolveActorAccessScope(
      { listByUserForTenant: (userId, tenant) => resolveCanonicalUserAccessScopes(tx, userId, tenant) },
      { userId: actorId, tenantId },
    );
    assertAuctionPickupScope(scope, { yardId: locked.yard_id, profileId: locked.profile_id });
    return locked;
  }

  private async assertPickupSaleConsummatedTx(tenantId: string, processId: string, actorId: string, locked: PickupLockedProcessRow, samePerson: import("./auction.repository.js").SamePersonRequest | undefined, manager: () => Promise<boolean>): Promise<{ soldRound: number; exceptionReason: string | null }> {
    if (locked.status !== "AUCTION_CLOSED") throw pickupError(409, "pickup_requires_auction_closed");
    const attempts = await this.listAttempts(tenantId, processId);
    const soldRound = findActiveSoldRound(attempts);
    if (soldRound === undefined) throw pickupError(409, "pickup_sale_missing");
    if (locked.frozen_at === null) throw pickupError(409, "pickup_payment_unconfirmed");
    assertWinnerRecorderIsDifferent(await this.getSaleWinner(tenantId, processId), actorId);
    const exceptionReason = await resolveSecondPerson(attempts, actorId, "self_pickup_forbidden", samePerson, manager);
    return { soldRound, exceptionReason };
  }

  private async currentPickupAuthorizationTx(tenantId: string, processId: string) {
    const rows = await this.client.auctionPickupAuthorization.findMany({ where: { tenant_id: tenantId, process_id: processId } });
    const tip = rows.find((row) => !rows.some((other) => other.supersedes_id === row.id));
    return { rows, tip };
  }

  // Resolve pessoas e papéis sob o lock (E08): arrematante = AUCTION_WINNER do processo; terceiro = RECIPIENT; o
  // arrematante que retira usa o próprio papel. Papel do cliente nunca é aceito. OWNER não é tocado.
  private async insertPickupAuthorizationTx(
    input: { tenantId: string; processId: string; actorId: string; fields: AuctionPickupAuthorizationFields; occurredAt: Date },
    soldRound: number,
    supersedesId: string | null,
  ) {
    const { PrismaPartyRepository } = await import("../parties/party-prisma.repository.js");
    const { PrismaProcessPartyRoleRepository } = await import("../parties/process-party-prisma.repository.js");
    const { buildPartySnapshot } = await import("../parties/process-party.service.js");
    const parties = new PrismaPartyRepository(this.client);
    const roles = new PrismaProcessPartyRoleRepository(this.client);
    const winner = assertPickupParty(await parties.findById(input.tenantId, input.fields.winnerPartyId));
    const collector = assertPickupParty(await parties.findById(input.tenantId, input.fields.collectorPartyId));
    assertPickupCollectorDocument(collector);
    assertWinnerMatchesAuthorization(await this.getSaleWinner(input.tenantId, input.processId), input.fields.winnerPartyId);
    const activeWinners = await roles.findActiveByRole(input.tenantId, input.processId, "AUCTION_WINNER");
    if (activeWinners.some((role) => role.partyId !== winner.id)) throw pickupError(409, "pickup_winner_mismatch");
    const winnerRole = activeWinners[0] ?? await roles.create({
      tenantId: input.tenantId,
      processId: input.processId,
      partyId: winner.id,
      role: "AUCTION_WINNER",
      snapshot: buildPartySnapshot(winner, { recordedAt: input.occurredAt }),
      source: "AUCTION_PICKUP",
      actorId: input.actorId,
    });
    let collectorRole = winnerRole;
    if (collector.id !== winner.id) {
      const recipients = (await roles.findActiveByRole(input.tenantId, input.processId, "RECIPIENT")).filter((role) => role.partyId === collector.id);
      collectorRole = recipients[0] ?? await roles.create({
        tenantId: input.tenantId,
        processId: input.processId,
        partyId: collector.id,
        role: "RECIPIENT",
        snapshot: buildPartySnapshot(collector, { authorization: input.fields.authorizationDocumentReference ?? undefined, recordedAt: input.occurredAt }),
        source: "AUCTION_PICKUP",
        actorId: input.actorId,
      });
    }
    const restrictions = await this.client.processLegalRestriction.findMany({
      where: { tenant_id: input.tenantId, process_id: input.processId },
      select: { id: true, type: true, valid_to: true },
    });
    const alerts = buildPickupRestrictionAlerts(restrictions.map((row) => ({ id: row.id, type: row.type, validTo: row.valid_to })), input.occurredAt);
    return this.client.auctionPickupAuthorization.create({
      data: {
        tenant_id: input.tenantId,
        process_id: input.processId,
        sold_round: soldRound,
        winner_party_id: winner.id,
        winner_role_id: winnerRole.id,
        collector_party_id: collector.id,
        collector_role_id: collectorRole.id,
        collector_relationship: input.fields.collectorRelationship,
        authorization_document_reference: input.fields.authorizationDocumentReference,
        transport_snapshot: input.fields.transport as unknown as Prisma.InputJsonValue,
        party_snapshot: {
          version: 1,
          winner: buildPartySnapshot(winner, { recordedAt: input.occurredAt }),
          collector: buildPartySnapshot(collector, { authorization: input.fields.authorizationDocumentReference ?? undefined, recordedAt: input.occurredAt }),
          relationship: input.fields.collectorRelationship,
        } as unknown as Prisma.InputJsonValue,
        restriction_alerts_snapshot: alerts as unknown as Prisma.InputJsonValue,
        observation: input.fields.observation,
        supersedes_id: supersedesId,
        authorized_at: input.occurredAt,
        authorized_by: input.actorId,
        term_template_version: AUCTION_PICKUP_TERM_TEMPLATE_VERSION,
      },
    });
  }

  async getSaleWinner(tenantId: string, processId: string): Promise<AuctionWinnerVersion | undefined> {
    const sale = findActiveSale(await this.listAttempts(tenantId, processId));
    return sale ? currentWinnerTx(this.client, tenantId, processId, sale.id) : undefined;
  }

  async recordWinnerPartyAtomic(input: RecordAuctionWinnerInput): Promise<RecordAuctionWinnerResult> {
    const locked = await this.lockPickupProcessInScope(input.tenantId, input.processId, input.actorId);
    if (!["AUCTIONED", "AUCTION_CLOSED"].includes(locked.status)) throw pickupError(409, "pickup_already_departed");
    const sale = findActiveSale(await this.listAttempts(input.tenantId, input.processId));
    if (!sale) throw pickupError(409, "pickup_sale_missing");
    const departed = await this.client.auctionPickup.findFirst({ where: { tenant_id: input.tenantId, process_id: input.processId }, select: { id: true } });
    if (departed) throw pickupError(409, "pickup_already_departed");
    return writeWinnerVersionTx(this.client, input, sale.id);
  }

  async authorizeAuctionPickupAtomic(input: AuthorizeAuctionPickupInput): Promise<AuthorizeAuctionPickupResult> {
    const locked = await this.lockPickupProcessInScope(input.tenantId, input.processId, input.actorId);
    const { rows } = await this.currentPickupAuthorizationTx(input.tenantId, input.processId);
    if (rows.length > 0) {
      const root = rows.find((row) => row.supersedes_id === null);
      if (root && samePickupAuthorizationFields(mapPickupAuthorization(root), input.fields)) {
        return { authorization: mapPickupAuthorization(root), created: false };
      }
      throw pickupError(409, "pickup_authorization_conflict");
    }
    const manager = () => this.isActiveGroupManager(input.tenantId, input.actorId ?? "", input.occurredAt);
    const { soldRound, exceptionReason } = await this.assertPickupSaleConsummatedTx(input.tenantId, input.processId, input.actorId, locked, input.samePerson, manager);
    const row = await this.insertPickupAuthorizationTx(input, soldRound, null);
    if (exceptionReason !== null) await this.recordSamePersonExceptionTx({ id: randomUUID(), tenantId: input.tenantId, processId: input.processId, soldRound, act: "PICKUP_AUTHORIZATION", reason: exceptionReason, actorId: input.actorId, occurredAt: input.occurredAt });
    return { authorization: mapPickupAuthorization(row), created: true };
  }

  async recordAuctionPickupAtomic(input: RecordAuctionPickupInput): Promise<RecordAuctionPickupResult> {
    const locked = await this.lockPickupProcessInScope(input.tenantId, input.processId, input.actorId);
    const existing = await this.client.auctionPickup.findFirst({ where: { tenant_id: input.tenantId, process_id: input.processId } });
    if (existing) return { pickup: mapPickup(existing), created: false };
    const { tip: authorization } = await this.currentPickupAuthorizationTx(input.tenantId, input.processId);
    if (!authorization) throw pickupError(409, "pickup_authorization_missing");
    const manager = () => this.isActiveGroupManager(input.tenantId, input.actorId ?? "", input.occurredAt);
    const { soldRound, exceptionReason } = await this.assertPickupSaleConsummatedTx(input.tenantId, input.processId, input.actorId, locked, input.samePerson, manager);
    const roleRows = await this.client.processPartyRole.findMany({
      where: { tenant_id: input.tenantId, id: { in: [authorization.winner_role_id, authorization.collector_role_id] } },
      select: { id: true, process_id: true, party_id: true, role: true },
    });
    const roleOf = (id: string) => {
      const row = roleRows.find((candidate) => candidate.id === id);
      return row ? { processId: row.process_id, partyId: row.party_id, role: row.role } : undefined;
    };
    assertWinnerMatchesAuthorization(await this.getSaleWinner(input.tenantId, input.processId), authorization.winner_party_id);
    assertPickupRoleBinding(roleOf(authorization.winner_role_id), { processId: input.processId, partyId: authorization.winner_party_id, roles: ["AUCTION_WINNER"] });
    assertPickupRoleBinding(roleOf(authorization.collector_role_id), { processId: input.processId, partyId: authorization.collector_party_id, roles: ["AUCTION_WINNER", "RECIPIENT"] });
    const { PrismaPartyRepository } = await import("../parties/party-prisma.repository.js");
    assertPickupCollectorDocument(assertPickupParty(await new PrismaPartyRepository(this.client).findById(input.tenantId, authorization.collector_party_id)));
    // Ordem judicial pós-consumação (rito M01, `impound_holds`): ativa ⇒ a saída recusa sem escrever.
    const activeHolds = await this.client.impoundHold.count({ where: { tenant_id: input.tenantId, process_id: input.processId, released_at: null } });
    if (activeHolds > 0) throw pickupError(409, "pickup_judicial_order_active");
    const decision = resolveTransition({ status: locked.status } as ImpoundProcess, "TRANSFERRED_OUT", { auctionPickup: { authorizationId: authorization.id } });
    // B-FECHA-PATIO-RENAJUD — a retirada do arrematante também é saída: pergunta à mesma trava. O leiloado passa quando o
    // arremate está registrado; quem confere o registro é o banco.
    await assertPhysicalExitAllowedTx(this.client, { tenantId: input.tenantId, processId: input.processId, from: { status: decision.from }, to: { status: decision.to } }, new YardTransferReader(this.client)); // renajud auction pickup prisma
    let pickupRow;
    try {
      // ProcessExit ANTES do pickup (FK obrigatória process_exit_id) — R1 C3 item 4.
      const exitRow = await this.client.processExit.create({
        data: {
          tenant_id: input.tenantId,
          process_id: input.processId,
          kind: "AUCTION_PICKUP",
          destination_type: AUCTION_PICKUP_EXIT_DESTINATION_TYPE,
          destination_ref: null,
          destination_label: AUCTION_PICKUP_EXIT_DESTINATION_LABEL,
          exit_at: input.occurredAt,
          recorded_at: input.occurredAt,
          created_by: input.actorId,
        },
      });
      pickupRow = await this.client.auctionPickup.create({
        data: {
          tenant_id: input.tenantId,
          process_id: input.processId,
          authorization_id: authorization.id,
          process_exit_id: exitRow.id,
          picked_up_by_party_id: authorization.collector_party_id,
          picked_up_at: input.occurredAt,
          recorded_by: input.actorId,
          term_template_version: AUCTION_PICKUP_TERM_TEMPLATE_VERSION,
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw pickupError(409, "pickup_already_recorded");
      throw error;
    }
    await this.client.impoundProcess.update({ where: { id: input.processId }, data: { status: decision.to } });
    await this.appendEventTx(input.tenantId, input.processId, locked, {
      type: "STATUS_CHANGE",
      payload: { from: decision.from, to: decision.to, reason: "auction_pickup", exitId: pickupRow.process_exit_id, pickupId: pickupRow.id },
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    await vacateAuctionPickupSpots(this.client, input);
    // O lock do processo cobre a consulta idempotente e a criação do documento, inclusive em retirada simultânea.
    const { PrismaImpoundDocumentRepository } = await import("../impound/impound.document-prisma.repository.js");
    await new PrismaImpoundDocumentRepository(this.client).createAuctionReleaseTermAtPickup(
      input.tenantId, input.processId, input.actorId, {
        pickupId: pickupRow.id,
        authorizationId: authorization.id,
        collectorPartyId: pickupRow.picked_up_by_party_id,
        roundNumber: authorization.sold_round,
        pickedUpAt: pickupRow.picked_up_at,
      },
    );
    if (exceptionReason !== null) await this.recordSamePersonExceptionTx({ id: randomUUID(), tenantId: input.tenantId, processId: input.processId, soldRound, act: "PICKUP", reason: exceptionReason, actorId: input.actorId, occurredAt: input.occurredAt });
    return { pickup: mapPickup(pickupRow), created: true };
  }

  async replacePickupAuthorizationAtomic(input: ReplacePickupAuthorizationInput): Promise<PickupReplacementResult> {
    const locked = await this.lockPickupProcessInScope(input.tenantId, input.processId, input.actorId);
    const { rows } = await this.currentPickupAuthorizationTx(input.tenantId, input.processId);
    const current = rows.find((row) => row.id === input.authorizationId);
    if (!current) throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
    const departed = await this.client.auctionPickup.count({ where: { tenant_id: input.tenantId, process_id: input.processId } });
    if (departed > 0) throw pickupReplacementError(409, "pickup_already_departed");
    const previous = await this.client.auctionPickupAuthorizationRevocation.findFirst({ where: { tenant_id: input.tenantId, revoked_authorization_id: current.id } });
    if (previous) {
      const successor = rows.find((row) => row.id === previous.replacement_authorization_id);
      if (successor && previous.revoked_by === input.actorId && previous.reason === input.reason && samePickupAuthorizationFields(mapPickupAuthorization(successor), input.fields)) {
        return { authorization: mapPickupAuthorization(successor), revocation: mapPickupRevocation(previous), created: false };
      }
      throw pickupReplacementError(409, "pickup_authorization_superseded");
    }
    if (!(await this.hasIndividualPickupRevokeGrant(input.tenantId, input.actorId, input.occurredAt))) {
      throw pickupReplacementError(403, "pickup_revoke_grant_required");
    }
    const approvingUserId = current.authorized_by;
    if (approvingUserId === input.actorId) throw pickupReplacementError(403, "self_revocation_forbidden");
    const manager = () => this.isActiveGroupManager(input.tenantId, input.actorId ?? "", input.occurredAt);
    const { soldRound, exceptionReason } = await this.assertPickupSaleConsummatedTx(input.tenantId, input.processId, input.actorId, locked, input.samePerson, manager);
    const replacement = await this.insertPickupAuthorizationTx(input, soldRound, current.id);
    const revocationRow = await this.client.auctionPickupAuthorizationRevocation.create({
      data: {
        tenant_id: input.tenantId,
        process_id: input.processId,
        revoked_authorization_id: current.id,
        replacement_authorization_id: replacement.id,
        reason: input.reason,
        revoked_by: input.actorId,
        revoked_at: input.occurredAt,
      },
    });
    const correction = { tenantId: input.tenantId, processId: input.processId, actorId: input.actorId, revocationId: revocationRow.id, revokedAuthorizationId: current.id, replacementAuthorizationId: replacement.id };
    const tx = this.client as Prisma.TransactionClient;
    await appendReplacementAudit(tx, correction);
    if (exceptionReason !== null) await this.recordSamePersonExceptionTx({ id: randomUUID(), tenantId: input.tenantId, processId: input.processId, soldRound, act: "PICKUP_AUTHORIZATION_REPLACEMENT", authorizationId: replacement.id, reason: exceptionReason, actorId: input.actorId, occurredAt: input.occurredAt });
    return { authorization: mapPickupAuthorization(replacement), revocation: mapPickupRevocation(revocationRow), created: true };
  }

  // Concessão INDIVIDUAL vigente e explícita de `auction:pickup_authorization_revoke` (DONO): papel nenhum supre; deny
  // vigente prevalece. Mesmo predicado de vigência do resolvedor persistido (revogada, futura ou expirada não vale).
  private async hasIndividualPickupRevokeGrant(tenantId: string, userId: string, now: Date): Promise<boolean> {
    const grants = await this.client.userPermissionGrant.findMany({
      where: { tenant_id: tenantId, user_id: userId, permission: { key: "auction:pickup_authorization_revoke" } },
      select: { effect: true, starts_at: true, expires_at: true, revoked_at: true },
    });
    const vigentes = grants.filter((grant) => grant.revoked_at === null && grant.starts_at <= now && (grant.expires_at === null || grant.expires_at > now));
    const explicitAllow = vigentes.some((grant) => grant.effect === "allow");
    const explicitDeny = vigentes.some((grant) => grant.effect === "deny");
    return explicitAllow && !explicitDeny; /* pickup replacement */
  }

  async getPickupState(tenantId: string, processId: string): Promise<AuctionPickupState> {
    const { rows, tip } = await this.currentPickupAuthorizationTx(tenantId, processId);
    const pickup = await this.client.auctionPickup.findFirst({ where: { tenant_id: tenantId, process_id: processId } });
    return { authorization: tip ? mapPickupAuthorization(tip) : undefined, versionCount: rows.length, pickup: pickup ? mapPickup(pickup) : undefined };
  }

}

// ── B-LEG-M06-05a — mapeamento e trilha dos atos de retirada ──
type PickupLockedProcessRow = LockedProcessRow & { readonly id: string; readonly profile_id: string | null };
type PickupAuthorizationRow = NonNullable<Awaited<ReturnType<Prisma.TransactionClient["auctionPickupAuthorization"]["findFirst"]>>>;
type PickupRow = NonNullable<Awaited<ReturnType<Prisma.TransactionClient["auctionPickup"]["findFirst"]>>>;
type PickupRevocationRow = NonNullable<Awaited<ReturnType<Prisma.TransactionClient["auctionPickupAuthorizationRevocation"]["findFirst"]>>>;

function mapPickupAuthorization(row: PickupAuthorizationRow): AuctionPickupAuthorizationRecord {
  const transport = (row.transport_snapshot ?? {}) as { modality?: unknown; plate?: unknown; carrierName?: unknown };
  return {
    id: row.id,
    tenantId: row.tenant_id,
    processId: row.process_id,
    soldRound: row.sold_round,
    winnerPartyId: row.winner_party_id,
    winnerRoleId: row.winner_role_id,
    collectorPartyId: row.collector_party_id,
    collectorRoleId: row.collector_role_id,
    collectorRelationship: row.collector_relationship,
    authorizationDocumentReference: row.authorization_document_reference,
    transport: {
      modality: typeof transport.modality === "string" ? (transport.modality as AuctionPickupTransport["modality"]) : null,
      plate: typeof transport.plate === "string" ? transport.plate : null,
      carrierName: typeof transport.carrierName === "string" ? transport.carrierName : null,
    },
    observation: row.observation,
    partySnapshot: row.party_snapshot,
    restrictionAlerts: (Array.isArray(row.restriction_alerts_snapshot) ? row.restriction_alerts_snapshot : []) as unknown as AuctionPickupRestrictionAlert[],
    supersedesId: row.supersedes_id,
    authorizedAt: row.authorized_at,
    authorizedBy: row.authorized_by,
    termTemplateVersion: row.term_template_version,
  };
}

function mapPickup(row: PickupRow): AuctionPickupRecord {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    processId: row.process_id,
    authorizationId: row.authorization_id,
    processExitId: row.process_exit_id,
    pickedUpByPartyId: row.picked_up_by_party_id,
    pickedUpAt: row.picked_up_at,
    recordedBy: row.recorded_by,
    termTemplateVersion: row.term_template_version,
  };
}

function mapPickupRevocation(row: PickupRevocationRow): AuctionPickupRevocationRecord {
  return {
    id: row.id,
    revokedAuthorizationId: row.revoked_authorization_id,
    replacementAuthorizationId: row.replacement_authorization_id,
    reason: row.reason,
    revokedBy: row.revoked_by,
    revokedAt: row.revoked_at,
  };
}

// Trilha da correção na MESMA tx (DONO C3): erro aqui propaga e desfaz versão nova e revogação. §2.8: só IDs opacos,
// nunca o motivo livre, documento ou pessoa.
async function appendReplacementAudit(
  tx: Prisma.TransactionClient,
  correction: { readonly tenantId: string; readonly processId: string; readonly actorId: string; readonly revocationId: string; readonly revokedAuthorizationId: string; readonly replacementAuthorizationId: string },
): Promise<void> {
  await tx.auditLog.create({
    data: {
      tenant_id: correction.tenantId,
      actor_user_id: correction.actorId,
      action: "auction.pickup_authorization.replaced",
      entity: "auction_pickup_authorization",
      entity_id: correction.replacementAuthorizationId,
      metadata: { processId: correction.processId, revocationId: correction.revocationId, revokedAuthorizationId: correction.revokedAuthorizationId },
    },
  });
}

// B-LEG-M06-05a — módulos importados sob o lock pelos atos de retirada, carregados uma vez fora da transação.
let pickupModulesReady: Promise<unknown> | undefined;
function preloadPickupModules(): Promise<unknown> {
  pickupModulesReady ??= Promise.all([
    import("../parties/party-prisma.repository.js"),
    import("../parties/process-party-prisma.repository.js"),
    import("../parties/process-party.service.js"),
    import("../core-saas/repositories/user-access-scope.repository.js"),
    import("../yard/yard-prisma.repository.js"),
    import("../notifications/notification.service.js"),
    import("../notifications/notification-prisma.repository.js"),
  ]);
  return pickupModulesReady;
}

// Wrapper RLS: cada método abre uma tx com app.current_tenant_id. markEligible/recordAttempt rodam TODO o fluxo (FOR
// UPDATE + insert + append + cross-anchor) numa só tx.
export class RlsPrismaAuctionRepository implements AuctionRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  isActiveGroupManager(tenantId: string, userId: string, at: Date): Promise<boolean> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaAuctionRepository(tx).isActiveGroupManager(tenantId, userId, at));
  }

  // B-LEG-M06-05a — cada ato de retirada numa só tx (lock, alcance, escritas, cadeia e trilha juntos). Os módulos que o
  // ato importa sob o lock são carregados ANTES de abrir a tx (import frio não consome o orçamento da transação).
  async authorizeAuctionPickupAtomic(input: AuthorizeAuctionPickupInput): Promise<AuthorizeAuctionPickupResult> {
    await preloadPickupModules();
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaAuctionRepository(tx).authorizeAuctionPickupAtomic(input));
  }
  async recordAuctionPickupAtomic(input: RecordAuctionPickupInput): Promise<RecordAuctionPickupResult> {
    await preloadPickupModules();
    await import("../impound/impound.document-prisma.repository.js");
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaAuctionRepository(tx).recordAuctionPickupAtomic(input));
  }
  async replacePickupAuthorizationAtomic(input: ReplacePickupAuthorizationInput): Promise<PickupReplacementResult> {
    await preloadPickupModules();
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaAuctionRepository(tx).replacePickupAuthorizationAtomic(input));
  }
  getPickupState(tenantId: string, processId: string): Promise<AuctionPickupState> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaAuctionRepository(tx).getPickupState(tenantId, processId));
  }

  getState(tenantId: string, processId: string): Promise<AuctionStateSnapshot | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaAuctionRepository(tx).getState(tenantId, processId));
  }

  getSaleWinner(tenantId: string, processId: string): Promise<AuctionWinnerVersion | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaAuctionRepository(tx).getSaleWinner(tenantId, processId));
  }
  recordWinnerPartyAtomic(input: RecordAuctionWinnerInput): Promise<RecordAuctionWinnerResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaAuctionRepository(tx).recordWinnerPartyAtomic(input));
  }

  getEvent(tenantId: string, eventId: string): Promise<AuctionEventRecord | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaAuctionRepository(tx).getEvent(tenantId, eventId));
  }

  listEdicts(tenantId: string, processId: string): Promise<readonly AuctionEdict[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaAuctionRepository(tx).listEdicts(tenantId, processId));
  }

  markEligibleAtomic(input: MarkEligibleInput): Promise<AuctionStateSnapshot> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaAuctionRepository(tx).markEligibleAtomic(input));
  }

  registerEdictAtomic(input: RegisterEdictInput): Promise<RegisterEdictResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaAuctionRepository(tx).registerEdictAtomic(input));
  }

  recordAttemptAtomic(input: RecordAttemptInput): Promise<RecordAttemptResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaAuctionRepository(tx).recordAttemptAtomic(input));
  }

  reclassifyScrapAtomic(input: ReclassifyScrapInput): Promise<AuctionStateSnapshot> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaAuctionRepository(tx).reclassifyScrapAtomic(input));
  }

  reclassifyUnrecoverableAtomic(input: ReclassifyUnrecoverableInput): Promise<AuctionStateSnapshot> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaAuctionRepository(tx).reclassifyUnrecoverableAtomic(input));
  }

  // ── Ω5P PR-13b — máquina de VENDA (cada fluxo numa só tx RLS-scoped) ──
  setAppraisalAtomic(input: SetAppraisalInput): Promise<AuctionEdict> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaAuctionRepository(tx).setAppraisalAtomic(input));
  }

  prepareAuctionAtomic(input: PrepareAuctionInput): Promise<AuctionStateSnapshot> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaAuctionRepository(tx).prepareAuctionAtomic(input));
  }

  lotAuctionAtomic(input: LotAuctionInput, checkDebts?: () => Promise<void>): Promise<AuctionStateSnapshot> {
    // O lote pode lançar diárias e atualizar a cadeia na mesma transação.
    return this.prismaClient.$transaction(async (tx) => {
      await setTenantRlsContext(tx, input.tenantId);
      return new PrismaAuctionRepository(tx).lotAuctionAtomic(input, checkDebts);
    }, { maxWait: 5_000, timeout: 60_000 });
  }

  recordSaleWinnerAtomic(input: RecordSaleWinnerInput): Promise<RecordSaleResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaAuctionRepository(tx).recordSaleWinnerAtomic(input));
  }

  getSaleCalendar(tenantId: string, processId: string, eventId?: string): Promise<AuctionSaleCalendar> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaAuctionRepository(tx).getSaleCalendar(tenantId, processId, eventId));
  }

  recordSaleAtomic(input: AuctionSaleWriteInput, _accrue?: AuctionSaleAccrual, checkAccrual?: AuctionSaleAccrualCheck): Promise<RecordSaleResult> {
    // A primeira venda pode lançar até 180 diárias, com os eventos correspondentes, na mesma transação.
    return this.prismaClient.$transaction(async (tx) => {
      await setTenantRlsContext(tx, input.tenantId);
      return new PrismaAuctionRepository(tx).recordSaleAtomic(input, undefined, checkAccrual);
    }, { maxWait: 5_000, timeout: 60_000 });
  }

  async closeAuctionAtomic(input: CloseAuctionInput): Promise<AuctionStateSnapshot> {
    await preloadPickupModules();
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaAuctionRepository(tx).closeAuctionAtomic(input));
  }

  findReturnReplay(tenantId: string, processId: string, requestKey: string, outcome: "NO_PAYMENT" | "DESERTED"): Promise<AuctionAttempt | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaAuctionRepository(tx).findReturnReplay(tenantId, processId, requestKey, outcome));
  }

  defaultAuctionAtomic(input: DefaultAuctionInput): Promise<DefaultAuctionResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaAuctionRepository(tx).defaultAuctionAtomic(input));
  }

  reclaimAtomic(input: ReclaimAuctionInput): Promise<AuctionStateSnapshot> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaAuctionRepository(tx).reclaimAtomic(input));
  }

  desertAfterLotAtomic(input: DesertAfterLotInput): Promise<AuctionStateSnapshot> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaAuctionRepository(tx).desertAfterLotAtomic(input));
  }

  relotAtomic(input: RelotForResaleInput): Promise<AuctionStateSnapshot> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaAuctionRepository(tx).relotAtomic(input));
  }

  withdrawSettledAtomic(input: WithdrawSettledInput): Promise<WithdrawSettledSnapshot> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaAuctionRepository(tx).withdrawSettledAtomic(input));
  }

  assertRecyclingAllowed(tenantId: string, processId: string, from: ImpoundStatus): Promise<void> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaAuctionRepository(tx).assertRecyclingAllowed(tenantId, processId, from));
  }

  thawLegacyFreezeAtomic(tenantId: string, processId: string, onlyFrom?: ImpoundStatus): Promise<boolean> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaAuctionRepository(tx).thawLegacyFreezeAtomic(tenantId, processId, onlyFrom));
  }

  // B-LEG-M06-04 — retirada de lote e importação idempotente (recibos): cada método numa tx RLS-scoped.
  // Sem estas delegações, o `importResults`/`withdrawLot` do serviço Prisma não persiste nada (guardas `?.`).
  findActiveLotInEvent(tenantId: string, eventId: string, ref: AuctionEventLotRef): Promise<AuctionLotRecord | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaAuctionRepository(tx).findActiveLotInEvent(tenantId, eventId, ref));
  }

  getLotById(tenantId: string, eventId: string, lotId: string): Promise<import("./auction.types.js").AuctionLotRecord | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaAuctionRepository(tx).getLotById(tenantId, eventId, lotId));
  }

  withdrawLotAtomic(input: WithdrawAuctionLotInput): Promise<import("./auction.types.js").AuctionLotRecord> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaAuctionRepository(tx).withdrawLotAtomic(input));
  }

  listResultImports(tenantId: string, eventId: string, limit: number, offset: number): Promise<readonly import("./auction.types.js").AuctionResultImportHistoryItem[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaAuctionRepository(tx).listResultImports(tenantId, eventId, limit, offset));
  }

  getResultImportBySha256(tenantId: string, eventId: string, fileSha256: string): Promise<import("./auction.types.js").AuctionResultImportRecord | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaAuctionRepository(tx).getResultImportBySha256(tenantId, eventId, fileSha256));
  }

  createResultImport(record: import("./auction.types.js").AuctionResultImportRecord): Promise<void> {
    return withTenantRls(this.prismaClient, record.tenantId, (tx) => new PrismaAuctionRepository(tx).createResultImport(record));
  }

  listResultImportRows(tenantId: string, importId: string): Promise<readonly import("./auction.types.js").AuctionResultImportRowRecord[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaAuctionRepository(tx).listResultImportRows(tenantId, importId));
  }

  saveResultImportRow(record: import("./auction.types.js").AuctionResultImportRowRecord): Promise<void> {
    return withTenantRls(this.prismaClient, record.tenantId, (tx) => new PrismaAuctionRepository(tx).saveResultImportRow(record));
  }

  finalizeResultImport(input: { tenantId: string; importId: string; status: import("./auction.types.js").AuctionResultImportStatus; appliedCount: number; replayedCount: number; rejectedCount: number }): Promise<void> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaAuctionRepository(tx).finalizeResultImport(input));
  }

  saveResultImport(record: import("./auction.types.js").AuctionResultImportRecord): Promise<void> {
    return withTenantRls(this.prismaClient, record.tenantId, (tx) => new PrismaAuctionRepository(tx).saveResultImport(record));
  }
}

export async function createPrismaAuctionRepository(): Promise<RlsPrismaAuctionRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaAuctionRepository(prisma);
}

type EventDbRow = Awaited<ReturnType<Prisma.TransactionClient["auctionEvent"]["findFirst"]>>;
type LotDbRow = Awaited<ReturnType<Prisma.TransactionClient["auctionLot"]["findFirst"]>>;

function eventFromDb(row: NonNullable<EventDbRow>): AuctionEventRecord {
  const branchName = (row as unknown as { branch?: { name: string | null } | null }).branch?.name ?? null;
  return { id: row.id, tenantId: row.tenant_id, branchId: row.branch_id, branchName, name: row.name,
    auctionOn: row.auction_on, edictOn: row.edict_on, classification: row.classification as AuctionEventRecord["classification"],
    legacyClassificationLabel: row.legacy_classification_label, status: row.status as AuctionEventRecord["status"],
    version: row.version, publishedAt: row.published_at, cancelledAt: row.cancelled_at, cancelledBy: row.cancelled_by,
    cancelledReason: row.cancelled_reason, createdBy: row.created_by, updatedBy: row.updated_by,
    clientActionId: row.client_action_id, createdAt: row.created_at, updatedAt: row.updated_at };
}

function lotFromDb(row: NonNullable<LotDbRow>): AuctionLotRecord {
  return { id: row.id, tenantId: row.tenant_id, eventId: row.event_id, processId: row.process_id,
    classification: row.classification as AuctionLotRecord["classification"], legacyClassificationLabel: row.legacy_classification_label,
    status: row.status as AuctionLotRecord["status"],
    lotNumber: row.lot_number ?? undefined,
    withdrawnAt: row.withdrawn_at ?? undefined,
    withdrawReason: row.withdraw_reason ?? undefined,
    withdrawnBy: row.withdrawn_by ?? undefined,
    closeReason: row.close_reason === "DESERTED" ? row.close_reason : undefined,
    closedAt: row.closed_at ?? undefined,
    createdBy: row.created_by, updatedBy: row.updated_by,
    balanceSnapshot: row.balance_snapshot?.toFixed(2) ?? null,
    balanceAsOf: row.balance_as_of != null ? (row.balance_as_of instanceof Date ? row.balance_as_of.toISOString().slice(0, 10) : String(row.balance_as_of)) : null,
    balanceAsOfSource: row.balance_as_of_source ?? null,
    createdAt: row.created_at, updatedAt: row.updated_at };
}

// Filial de outra organização (ou inexistente) responde 404 indistinguível, antes da FK composta virar erro 500.
function assertBranchFound(rows: readonly unknown[]): void {
  if (!rows.length) throw new AuctionError(404, "AUCTION_BRANCH_NOT_FOUND", "branch_not_found", "Branch was not found.");
}

async function auctionTransactionScope(tx: Prisma.TransactionClient, tenantId: string, userId: string) {
  return readEffectiveReachInTx(tx, { tenantId, userId });
}

function transactionYardBranches(tx: Prisma.TransactionClient): YardBranchReader {
  return {
    listYardBranches: async (ids, tenantId) => (await tx.yard.findMany({
      where: { tenant_id: tenantId, id: { in: [...ids] } },
      select: { id: true, branch_id: true },
    })).map((yard) => ({ yardId: yard.id, branchId: yard.branch_id })),
  };
}

async function assertAuctionEventWriteScope(
  tx: Prisma.TransactionClient,
  actor: { tenantId: string; userId: string },
  eventId: string | undefined,
  destination: string | null | undefined,
): Promise<void> {
  let currentBranch: string | null | undefined;
  const allowed = await canWriteBranchResourcesInTx(tx, actor, async () => {
    if (eventId !== undefined) {
      const [event] = await tx.$queryRaw<Array<{ branch_id: string | null }>>`
        SELECT branch_id FROM auction_events
        WHERE tenant_id = ${actor.tenantId}::uuid AND id = ${eventId}::uuid FOR UPDATE`;
      if (!event) throw auctionEventNotFound();
      currentBranch = event.branch_id;
    }
    return { branchIds: [currentBranch, destination].filter((branch): branch is string | null => branch !== undefined) };
  });
  if (allowed) return;
  if (currentBranch !== undefined) {
    const scope = await auctionTransactionScope(tx, actor.tenantId, actor.userId);
    await assertLotEventReach(scope, currentBranch, actor.tenantId, transactionYardBranches(tx));
  }
  throw new AuctionError(403, "FORBIDDEN", "branch_scope_forbidden", "The actor cannot change auction events of this branch.");
}

function auctionEventScopeWhere(scope?: ReadableBranchResourceScope): Prisma.AuctionEventWhereInput {
  if (!scope || scope.organizationWide) return {};
  return { OR: [{ branch_id: { in: [...scope.branchIds] } }, ...(scope.includesGlobal ? [{ branch_id: null }] : [])] };
}

function auctionLotScopeWhere(tenantId: string, scope?: EffectiveUserAccessScope): { process?: Prisma.ImpoundProcessWhereInput } {
  if (!scope || scope.organizationWide) return {};
  return {
    process: {
      tenant_id: tenantId,
      yard_id: { not: null },
      OR: [{ yard_id: { in: [...scope.yardIds] } }, { profile_id: { in: [...scope.authorityIds] } }],
    },
  };
}

function buildAuctionEventWhere(tenantId: string, query: AuctionEventListQuery): Prisma.AuctionEventWhereInput {
  const conditions: Prisma.AuctionEventWhereInput[] = [{ tenant_id: tenantId }];
  if (query.search) {
    const search = query.search;
    const anyOf: Prisma.AuctionEventWhereInput[] = [
      { name: { contains: search, mode: "insensitive" } },
      { status: { contains: search, mode: "insensitive" } },
      { classification: { contains: search, mode: "insensitive" } },
      ...(AUCTION_EVENT_SEARCH_UUID.test(search) ? [{ id: search.toLowerCase() }] : []),
      ...(AUCTION_EVENT_SEARCH_DATE.test(search) && !Number.isNaN(new Date(search + "T00:00:00.000Z").getTime())
        ? [{ auction_on: new Date(search + "T00:00:00.000Z") }, { edict_on: new Date(search + "T00:00:00.000Z") }] : []),
    ];
    conditions.push({ OR: anyOf });
  }
  if (query.situation !== undefined) {
    const today = dateOnly(query.today);
    switch (query.situation) {
      case "draft": conditions.push({ status: "DRAFT" }); break;
      case "published": conditions.push({ status: "PUBLISHED", auction_on: { gte: today } }); break;
      case "passed": conditions.push({ status: "PUBLISHED", auction_on: { lt: today } }); break;
      case "cancelled": conditions.push({ status: "CANCELLED" }); break;
    }
  } else if (!query.includeCancelled) {
    conditions.push({ status: { not: "CANCELLED" } });
  }
  if (query.window === "next_30") {
    conditions.push({ auction_on: { gte: dateOnly(query.today), lte: dateOnly(businessDateAddDays(query.today, 30)) } });
  }
  if (query.classification !== undefined) {
    conditions.push(query.classification === "none" ? { classification: null } : { classification: query.classification });
  }
  if (query.branchId !== undefined) conditions.push({ branch_id: query.branchId });
  if (query.auctionOnFrom !== undefined || query.auctionOnTo !== undefined) {
    conditions.push({ auction_on: {
      ...(query.auctionOnFrom !== undefined ? { gte: dateOnly(query.auctionOnFrom) } : {}),
      ...(query.auctionOnTo !== undefined ? { lte: dateOnly(query.auctionOnTo) } : {}),
    } });
  }
  if (query.onDate !== undefined) {
    conditions.push({ OR: [{ auction_on: dateOnly(query.onDate) }, { edict_on: dateOnly(query.onDate) }] });
  }
  return conditions.length === 1 ? conditions[0] : { AND: conditions };
}

async function buildAuctionLotProcessSnapshots(
  tx: Prisma.TransactionClient,
  tenantId: string,
  processIds: readonly string[],
  processScope?: Prisma.ImpoundProcessWhereInput,
): Promise<Map<string, AuctionLotProcessSnapshot>> {
  const map = new Map<string, AuctionLotProcessSnapshot>();
  if (processIds.length === 0) return map;
  const processes = await tx.impoundProcess.findMany({
    where: { ...processScope, tenant_id: tenantId, id: { in: [...processIds] } },
    select: { id: true, yard_id: true, profile_id: true, vehicle_plate: true, vehicle_brand: true, vehicle_model: true, vehicle_type_id: true, entered_at: true, status: true, frozen_at: true, custody_seq_head: true },
  });
  const typeIds = [...new Set(processes.flatMap((process) => (process.vehicle_type_id ? [process.vehicle_type_id] : [])))];
  const [types, restrictions] = await Promise.all([
    typeIds.length === 0 ? [] : tx.vehicleType.findMany({ where: { tenant_id: tenantId, id: { in: typeIds } }, select: { id: true, name: true } }),
    new PrismaImpoundRepository(tx).listActiveLegalRestrictions(tenantId, processes.map(({ id }) => id)),
  ]);
  const typeName = new Map(types.map((row) => [row.id, row.name] as const));
  const restrictionByProcess = new Map<string, Array<{ type: LegalRestrictionType; label: string }>>();
  for (const restriction of restrictions) {
    const list = restrictionByProcess.get(restriction.processId) ?? [];
    list.push({ type: restriction.type, label: LEGAL_RESTRICTION_TYPE_LABELS[restriction.type] });
    restrictionByProcess.set(restriction.processId, list);
  }
  for (const process of processes) {
    map.set(process.id, {
      yardId: process.yard_id ?? null,
      profileId: process.profile_id,
      plate: process.vehicle_plate ?? null,
      vehicleLabel: auctionLotVehicleLabel(process.vehicle_brand ?? undefined, process.vehicle_model ?? undefined),
      vehicleTypeName: process.vehicle_type_id ? typeName.get(process.vehicle_type_id) ?? null : null,
      enteredAt: process.entered_at ?? null,
      restrictionAlerts: restrictionByProcess.get(process.id) ?? [],
      status: process.status ?? null,
      frozenAt: process.frozen_at ?? null,
      custodySeq: process.custody_seq_head,
    });
  }
  return map;
}

async function restrictionAlertCountFor(tx: Prisma.TransactionClient, tenantId: string, eventId: string, isVisible: (process: { yardId?: string | null; profileId?: string }) => boolean): Promise<number> {
  const lots = await tx.auctionLot.findMany({ where: { tenant_id: tenantId, event_id: eventId, status: "PLANNED", withdrawn_at: null }, select: { process_id: true } });
  if (lots.length === 0) return 0;
  const processIds = lots.map((lot) => lot.process_id);
  const snapshots = await buildAuctionLotProcessSnapshots(tx, tenantId, processIds);
  let count = 0;
  for (const id of processIds) {
    const snapshot = snapshots.get(id);
    if (!snapshot || !isVisible({ yardId: snapshot.yardId, profileId: snapshot.profileId })) continue;
    if (snapshot.restrictionAlerts.length > 0) count += 1;
  }
  return count;
}

export class RlsPrismaAuctionEventRepository implements AuctionEventRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  create(tenantId: string, actorId: string, actionId: string, fields: AuctionEventFields, checkBranchScope = false) {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      if (checkBranchScope) await assertAuctionEventWriteScope(tx, { tenantId, userId: actorId }, undefined, fields.branchId);
      const replay = await tx.auctionEvent.findFirst({ where: { tenant_id: tenantId, created_by: actorId, client_action_id: actionId } });
      if (replay) {
        if (checkBranchScope && replay.branch_id !== fields.branchId) {
          await assertAuctionEventWriteScope(tx, { tenantId, userId: actorId }, replay.id, fields.branchId);
        }
        return { event: eventFromDb(replay), created: false };
      }
      if (fields.branchId) {
        assertBranchFound(await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM branches WHERE tenant_id = ${tenantId}::uuid AND id = ${fields.branchId}::uuid`);
      }
      const inserted = await tx.$queryRaw<Array<{ id: string }>>`
        INSERT INTO auction_events (tenant_id, branch_id, name, auction_on, edict_on, classification,
          legacy_classification_label, created_by, updated_by, client_action_id)
        VALUES (${tenantId}::uuid, ${fields.branchId}::uuid, ${fields.name}, ${fields.auctionOn}::date,
          ${fields.edictOn}::date, ${fields.classification}, ${fields.legacyClassificationLabel},
          ${actorId}::uuid, ${actorId}::uuid, ${actionId}::uuid)
        ON CONFLICT (tenant_id, created_by, client_action_id) DO NOTHING RETURNING id`;
      const id = inserted[0]?.id;
      const row = await tx.auctionEvent.findFirst({ where: id ? { tenant_id: tenantId, id } :
        { tenant_id: tenantId, created_by: actorId, client_action_id: actionId } });
      if (!row) throw new AuctionError(409, "AUCTION_CONFLICT", "idempotency_conflict", "Event creation could not be resolved.");
      if (checkBranchScope && !id && row.branch_id !== fields.branchId) {
        await assertAuctionEventWriteScope(tx, { tenantId, userId: actorId }, row.id, fields.branchId);
      }
      const event = eventFromDb(row);
      if (id) await tx.auctionEventChange.create({ data: { tenant_id: tenantId, event_id: id, version: 1,
        actor_id: actorId, before: Prisma.JsonNull, after: publicEventFields(event) as Prisma.InputJsonValue } });
      return { event, created: Boolean(id) };
    });
  }

  list(tenantId: string, query: AuctionEventListQuery, scope?: AuctionEventReadScope) {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const where = { AND: [buildAuctionEventWhere(tenantId, query), auctionEventScopeWhere(scope?.events)] };
      const lotScope = { OR: [{ status: "PLANNED" }, { close_reason: "DESERTED" }], withdrawn_at: null, ...auctionLotScopeWhere(tenantId, scope?.processes) };
      const orderBy: Prisma.AuctionEventOrderByWithRelationInput[] = query.sort === "id" ? [{ id: query.order }]
        : query.sort === "edict_on" || query.sort === "classification"
          ? [{ [query.sort]: { sort: query.order, nulls: "last" } }, { id: "asc" }]
          : [{ [query.sort]: query.order }, { id: "asc" }];
      const [rows, total] = await Promise.all([
        tx.auctionEvent.findMany({ where, orderBy, skip: query.offset, take: query.limit,
          include: { branch: { select: { name: true } }, _count: { select: { lots: { where: lotScope } } } } }),
        tx.auctionEvent.count({ where }),
      ]);
      const outside = await tx.auctionLot.findMany({ where: { tenant_id: tenantId, event_id: { in: rows.map((row) => row.id) }, sent_outside_on: { not: null }, ...auctionLotScopeWhere(tenantId, scope?.processes) }, select: { event_id: true }, distinct: ["event_id"] });
      return { items: rows.map((row) => ({ event: { ...eventFromDb(row), hasSentOutside: outside.some((lot) => lot.event_id === row.id) }, lotCount: row._count.lots })), total };
    });
  }

  get(tenantId: string, eventId: string) {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const row = await tx.auctionEvent.findFirst({ where: { tenant_id: tenantId, id: eventId }, include: { branch: { select: { name: true } } } });
      return row ? eventFromDb(row) : undefined;
    });
  }

  changes(tenantId: string, eventId: string) {
    return withTenantRls(this.prismaClient, tenantId, async (tx): Promise<AuctionEventChangeRecord[]> => {
      const rows = await tx.auctionEventChange.findMany({ where: { tenant_id: tenantId, event_id: eventId }, orderBy: { version: "asc" } });
      return rows.map((row) => ({ id: row.id, tenantId: row.tenant_id, eventId: row.event_id, version: row.version,
        actorId: row.actor_id, reason: row.reason, before: row.before as Record<string, unknown> | null,
        after: row.after as Record<string, unknown> | null, createdAt: row.created_at }));
    });
  }

  update(tenantId: string, eventId: string, actorId: string, expectedVersion: number, fields: AuctionEventFields, reason: string | null, checkBranchScope = false) {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      await tx.$queryRaw`SELECT id FROM auction_events WHERE tenant_id = ${tenantId}::uuid AND id = ${eventId}::uuid FOR UPDATE`;
      if (checkBranchScope) await assertAuctionEventWriteScope(tx, { tenantId, userId: actorId }, eventId, fields.branchId);
      const current = await tx.auctionEvent.findFirst({ where: { tenant_id: tenantId, id: eventId } });
      if (!current) throw new AuctionError(404, "AUCTION_EVENT_NOT_FOUND", "event_not_found", "Auction event was not found.");
      if (current.status === "CANCELLED" || current.version !== expectedVersion) throw new AuctionError(409, "AUCTION_CONFLICT", "version_conflict", "Auction event version changed.");
      if (current.status === "PUBLISHED" && !reason) throw new AuctionError(422, "AUCTION_INVALID", "reason_required", "A reason is required after publication.");
      if (fields.branchId && fields.branchId !== current.branch_id) {
        assertBranchFound(await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM branches WHERE tenant_id = ${tenantId}::uuid AND id = ${fields.branchId}::uuid`);
      }
      if (fields.auctionOn.getTime() !== current.auction_on.getTime()) {
        const lots = await tx.auctionLot.findMany({ where: { tenant_id: tenantId, event_id: eventId, status: "PLANNED", withdrawn_at: null, closed_at: null }, orderBy: { process_id: "asc" } });
        const rejected = [];
        for (const lot of lots) {
          await tx.$queryRaw`SELECT id FROM impound_processes WHERE tenant_id = ${tenantId}::uuid AND id = ${lot.process_id}::uuid FOR UPDATE`;
          const checked = await checkAuctionDateTx(tx, tenantId, lot.process_id, fields.auctionOn.toISOString().slice(0, 10), false);
          if (checked.reasons.length) rejected.push(checked);
        }
        refuseAuctionDate(rejected);
      }
      const result = await tx.auctionEvent.updateMany({ where: { tenant_id: tenantId, id: eventId, version: expectedVersion, status: { not: "CANCELLED" } },
        data: { branch_id: fields.branchId, name: fields.name, auction_on: fields.auctionOn, edict_on: fields.edictOn,
          classification: fields.classification, legacy_classification_label: fields.legacyClassificationLabel,
          updated_by: actorId, version: { increment: 1 } } });
      if (result.count !== 1) throw new AuctionError(409, "AUCTION_CONFLICT", "version_conflict", "Auction event version changed.");
      const row = await tx.auctionEvent.findFirstOrThrow({ where: { tenant_id: tenantId, id: eventId } });
      const event = eventFromDb(row);
      await tx.auctionEventChange.create({ data: { tenant_id: tenantId, event_id: eventId, version: event.version, actor_id: actorId,
        reason, before: publicEventFields(eventFromDb(current)) as Prisma.InputJsonValue,
        after: publicEventFields(event) as Prisma.InputJsonValue } });
      return event;
    });
  }

  cancel(tenantId: string, eventId: string, actorId: string, expectedVersion: number, reason: string, checkBranchScope = false) {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      if (checkBranchScope) await assertAuctionEventWriteScope(tx, { tenantId, userId: actorId }, eventId, undefined);
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM auction_events WHERE tenant_id = ${tenantId}::uuid AND id = ${eventId}::uuid FOR UPDATE`;
      if (!locked.length) throw new AuctionError(404, "AUCTION_EVENT_NOT_FOUND", "event_not_found", "Auction event was not found.");
      const current = await tx.auctionEvent.findFirstOrThrow({ where: { tenant_id: tenantId, id: eventId } });
      if (current.status === "CANCELLED" || current.version !== expectedVersion) throw new AuctionError(409, "AUCTION_CONFLICT", "version_conflict", "Auction event version changed.");
      await tx.$queryRaw`SELECT ip.id FROM impound_processes ip JOIN auction_lots al ON al.tenant_id = ip.tenant_id AND al.process_id = ip.id
        WHERE al.tenant_id = ${tenantId}::uuid AND al.event_id = ${eventId}::uuid ORDER BY ip.id FOR UPDATE OF ip`;
      const sold = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT a.id FROM auction_attempts a JOIN auction_lots l ON l.tenant_id = a.tenant_id AND l.process_id = a.process_id
        WHERE l.tenant_id = ${tenantId}::uuid AND l.event_id = ${eventId}::uuid AND a.outcome = 'SOLD'
          AND l.withdrawn_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM auction_attempts d WHERE d.tenant_id = a.tenant_id AND d.process_id = a.process_id
            AND d.outcome = 'NO_PAYMENT' AND d.defaulted_sale_round = a.round_number)
        LIMIT 1`;
      if (sold.length) throw new AuctionError(409, "AUCTION_CONFLICT", "effective_sale", "An effective sale prevents cancellation.");
      const row = await tx.auctionEvent.update({ where: { id: eventId }, data: { status: "CANCELLED", version: { increment: 1 },
        cancelled_at: new Date(), cancelled_by: actorId, cancelled_reason: reason, updated_by: actorId } });
      await tx.auctionLot.updateMany({ where: { tenant_id: tenantId, event_id: eventId, status: "PLANNED", withdrawn_at: null }, data: { status: "CANCELLED", updated_by: actorId } });
      const event = eventFromDb(row);
      await tx.auctionEventChange.create({ data: { tenant_id: tenantId, event_id: eventId, version: event.version, actor_id: actorId,
        reason, before: publicEventFields(eventFromDb(current)) as Prisma.InputJsonValue,
        after: publicEventFields(event) as Prisma.InputJsonValue } });
      return event;
    });
  }

  addLot(tenantId: string, eventId: string, processId: string, actorId: string, classification: AuctionLotRecord["classification"], legacyLabel: string | null) {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const locked = await tx.$queryRaw<Array<{ status: string }>>`
        SELECT status FROM auction_events WHERE tenant_id = ${tenantId}::uuid AND id = ${eventId}::uuid FOR UPDATE`;
      if (!locked.length) throw new AuctionError(404, "AUCTION_EVENT_NOT_FOUND", "event_not_found", "Auction event was not found.");
      if (locked[0].status === "CANCELLED") throw new AuctionError(409, "AUCTION_CONFLICT", "event_cancelled", "Cancelled event cannot receive lots.");
      const process = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM impound_processes WHERE tenant_id = ${tenantId}::uuid AND id = ${processId}::uuid FOR UPDATE`;
      if (!process.length) throw new AuctionError(404, "AUCTION_PROCESS_NOT_FOUND", "process_not_found", "Custody process was not found.");
      await new YardTransferReader(tx).assertNoOpen(tenantId, processId);
      // B-LEI-RETIRADA-QUITADO — quem já quitou tudo não entra em lote (relido sob a trava, na MESMA tx).
      if (await new PrismaAuctionRepository(tx).areDebtsSettled(tenantId, processId)) {
        throw new AuctionError(422, "AUCTION_INVALID", "process_not_eligible", "Process debts are already settled.");
      }
      const existing = await tx.auctionLot.findFirst({
        where: { tenant_id: tenantId, event_id: eventId, process_id: processId,
          OR: [{ status: "PLANNED", withdrawn_at: null }, { closed_at: { not: null } }] },
        orderBy: [{ status: "desc" }, { created_at: "desc" }],
      });
      if (existing?.status === "PLANNED") return { lot: lotFromDb(existing), created: false };
      if (existing) {
        throw new AuctionError(409, "AUCTION_CONFLICT", "lot_already_closed_in_event", "Process already has a closed lot in this event.");
      }
      const other = await tx.auctionLot.findFirst({ where: { tenant_id: tenantId, process_id: processId, status: "PLANNED", withdrawn_at: null } });
      if (other) throw new AuctionError(409, "AUCTION_CONFLICT", "process_already_lotted", "Process already has an active lot.");
      requireNewAuctionLotClassification([processId], { classification, legacyLabel });
      const lotNumber = formatAuctionLotNumber(await lastAuctionLotNumber(tx, tenantId, eventId) + 1n);
      const row = await tx.auctionLot.create({ data: { tenant_id: tenantId, event_id: eventId, process_id: processId,
        lot_number: lotNumber, classification, legacy_classification_label: legacyLabel, created_by: actorId, updated_by: actorId } });
      return { lot: lotFromDb(row), created: true };
    });
  }

  listLots(tenantId: string, eventId: string, offset: number, limit: number, scope?: AuctionEventReadScope) {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const event = { tenant_id: tenantId, id: eventId, ...auctionEventScopeWhere(scope?.events) };
      if (scope && !await tx.auctionEvent.findFirst({ where: event, select: { id: true } })) throw auctionEventNotFound();
      const lotScope = auctionLotScopeWhere(tenantId, scope?.processes);
      const where = { tenant_id: tenantId, event_id: eventId, event, ...lotScope };
      const [rows, total] = await Promise.all([
        tx.auctionLot.findMany({ where, orderBy: [{ created_at: "asc" }, { id: "asc" }], skip: offset, take: limit }),
        tx.auctionLot.count({ where }),
      ]);
      const snapshots = await buildAuctionLotProcessSnapshots(tx, tenantId, rows.map((row) => row.process_id), lotScope.process);
      const edicts = await tx.auctionEdict.findMany({ where: { tenant_id: tenantId, event_id: eventId, process_id: { in: rows.map((row) => row.process_id) } }, orderBy: { round_number: "desc" }, select: { process_id: true, conduct: true } });
      const items = rows.flatMap((row) => {
        const snapshot = snapshots.get(row.process_id);
        const process = snapshot ? { ...snapshot, conduct: edicts.find((edict) => edict.process_id === row.process_id)?.conduct ?? null } : null;
        if (lotScope.process && !process) return [];
        return [{ lot: lotFromDb(row), process, process_restricted: false }];
      });
      return { items, total };
    });
  }

  // B-LEG-M06-02: leitura do evento para elegibilidade
  getEventForEligible(tenantId: string, eventId: string) {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const row = await tx.auctionEvent.findFirst({ where: { tenant_id: tenantId, id: eventId } });
      return row ? eventFromDb(row) : undefined;
    });
  }

  hasActiveLot(tenantId: string, processId: string): Promise<boolean> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const count = await tx.auctionLot.count({ where: { tenant_id: tenantId, process_id: processId, status: "PLANNED", withdrawn_at: null } });
      return count > 0;
    });
  }

  findActiveLotForProcess(tenantId: string, processId: string): Promise<{ eventId: string; lotId: string } | undefined> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const row = await tx.auctionLot.findFirst({ where: { tenant_id: tenantId, process_id: processId, status: "PLANNED", withdrawn_at: null }, select: { event_id: true, id: true } });
      return row ? { eventId: row.event_id, lotId: row.id } : undefined;
    });
  }

  hasWithdrawnLotInEvent(tenantId: string, eventId: string, processId: string): Promise<boolean> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const count = await tx.auctionLot.count({
        where: { tenant_id: tenantId, event_id: eventId, process_id: processId,
          OR: [{ withdrawn_at: { not: null } }, { closed_at: { not: null } }] },
      });
      return count > 0;
    });
  }

  assertNoOpenYardTransfer(tenantId: string, processId: string): Promise<void> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new YardTransferReader(tx).assertNoOpen(tenantId, processId));
  }

  processExists(tenantId: string, processId: string): Promise<boolean> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM impound_processes WHERE tenant_id = ${tenantId}::uuid AND id = ${processId}::uuid LIMIT 1`;
      return rows.length > 0;
    });
  }

  findProcessScope(tenantId: string, processId: string) {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const process = await new PrismaImpoundRepository(tx).findProcessById(tenantId, processId);
      return process && { yardId: process.yardId, authorityId: process.profileId };
    });
  }

  // B-LEG-M06-02: inclusão em massa — tudo-ou-nada, FOR UPDATE em ordem de uuid (evita deadlock)
  addLots(tenantId: string, eventId: string, processIds: string[], actorId: string,
    snapshots: Map<string, { balanceSnapshot: string; balanceAsOf: string; balanceAsOfSource: string }>,
    fields?: AuctionLotCreationFields,
    writeScope?: AuctionLotWriteScope) {
    const single = fields !== undefined && fields.mode !== "batch";
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      // 1. Lock do evento
      const lockedEvent = await tx.$queryRaw<Array<{ status: string; branch_id: string | null; auction_on: Date }>>`
        SELECT status, branch_id, auction_on FROM auction_events WHERE tenant_id = ${tenantId}::uuid AND id = ${eventId}::uuid FOR UPDATE`;
      if (!lockedEvent.length) throw new AuctionError(404, "AUCTION_EVENT_NOT_FOUND", "event_not_found", "Auction event was not found.");
      // 2. Lock dos processos em ordem crescente de uuid (evita deadlock).
      const lockedProcesses = await lockProcessesForMassInclusion(tx, tenantId, processIds);
      if (lockedProcesses.length !== processIds.length) throw auctionLotProcessNotFound();
      // O leitor de fora da transação só sinaliza a chamada do serviço. Aqui a concessão é relida no mesmo executor.
      if (writeScope) {
        const scope = await auctionTransactionScope(tx, tenantId, actorId);
        if (lockedProcesses.some((process) => !canAccessRequiredYard(scope, process.yard_id)
          || (!scope.organizationWide && process.yard_id !== writeScope.expectedYards.get(process.id)))) {
          throw auctionLotProcessNotFound();
        }
        if (!scope.organizationWide && lockedEvent[0].branch_id !== writeScope.eventBranch) throw auctionEventNotFound();
        await assertLotEventReach(scope, lockedEvent[0].branch_id, tenantId, transactionYardBranches(tx));
      }
      if (lockedEvent[0].status === "CANCELLED") throw new AuctionError(409, "AUCTION_CONFLICT", "event_cancelled", "Cancelled event cannot receive lots.");
      if (writeScope && !single && lockedEvent[0].status !== "DRAFT") {
        throw new AuctionError(422, "AUCTION_EVENT_NOT_DRAFT", "event_not_draft", "Lots can only be added to a draft event.");
      }
      for (const processId of processIds) await new YardTransferReader(tx).assertNoOpen(tenantId, processId);
      // 3. Determine created vs skipped (situação e dívida relidas sob a trava, na MESMA tx).
      const items: Array<{ lot: AuctionLotRecord; created: boolean }> = [];
      const toCreate: string[] = [];
      const rejected: AuctionLotRejection[] = [];
      const now = new Date();
      const auctionOn = lockedEvent[0].auction_on.toISOString().slice(0, 10);
      for (const pid of processIds) {
        const locked = lockedProcesses.find((row) => row.id === pid)!;
        const candidate = writeScope?.readiness?.candidates.get(pid);
        if (!writeScope?.readiness) {
          if (!AUCTION_LISTABLE_STATUSES.some((status) => status === locked.status)) {
            throw new AuctionError(422, "AUCTION_INVALID", "process_not_eligible", `Process ${pid} is not eligible for lotting.`);
          }
          if (await new PrismaAuctionRepository(tx).areDebtsSettled(tenantId, pid)) {
            throw auctionLotDebtsSettledError(pid, single);
          }
        }
        const existing = await tx.auctionLot.findFirst({
          where: {
            tenant_id: tenantId, event_id: eventId, process_id: pid,
            OR: [{ status: "PLANNED", withdrawn_at: null }, { withdrawn_at: { not: null } }, { closed_at: { not: null } }],
          },
          orderBy: [{ status: "desc" }, { withdrawn_at: { sort: "asc", nulls: "first" } }],
        });
        if (existing && existing.status === "PLANNED" && !existing.withdrawn_at) { items.push({ lot: lotFromDb(existing), created: false }); continue; }
        if (existing) {
          throw auctionReadinessLotError([{ process_id: pid, reasons: ["lot_already_closed_in_event"] }]);
        }
        const other = await tx.auctionLot.findFirst({ where: { tenant_id: tenantId, process_id: pid, status: "PLANNED", withdrawn_at: null } });
        if (other) throw auctionReadinessLotError([{ process_id: pid, reasons: ["already_lotted"] }]);
        if (writeScope?.readiness) {
          if (!candidate) {
            rejected.push({ process_id: pid, reasons: ["active_custody_required"] });
            continue;
          }
          const facts = await readLockedAuctionReadiness(tx, tenantId, pid, candidate);
          const { reasons } = auctionReadiness(facts, {
            now,
            auctionOn, eventBranchId: lockedEvent[0].branch_id, timezone: candidate.timezone,
          });
          if (reasons.length > 0) {
            rejected.push({ process_id: pid, reasons });
            continue;
          }
        }
        toCreate.push(pid);
      }
      if (rejected.length > 0) throw auctionReadinessLotError(rejected, single);
      requireNewAuctionLotClassification(toCreate, fields);
      // A trava do evento também serializa o preparo, que ainda numera lotes históricos.
      let last = toCreate.length > 0 ? await lastAuctionLotNumber(tx, tenantId, eventId) : 0n;
      for (const pid of toCreate) {
        const snap = snapshots.get(pid);
        const balanceAsOf = snap?.balanceAsOf
          ? new Date(/^\d{4}-\d{2}-\d{2}$/.test(snap.balanceAsOf) ? `${snap.balanceAsOf}T00:00:00.000Z` : snap.balanceAsOf)
          : null;
        const row = await tx.auctionLot.create({ data: { tenant_id: tenantId, event_id: eventId, process_id: pid,
          lot_number: formatAuctionLotNumber(++last),
          classification: fields!.classification, legacy_classification_label: fields!.legacyLabel,
          created_by: actorId, updated_by: actorId,
          balance_snapshot: snap?.balanceSnapshot != null ? new Prisma.Decimal(snap.balanceSnapshot) : null,
          balance_as_of: balanceAsOf,
          balance_as_of_source: snap?.balanceAsOfSource ?? null } });
        items.push({ lot: lotFromDb(row), created: true });
      }
      return { items, created_count: toCreate.length, skipped_count: items.length - toCreate.length };
    });
  }

  publish(tenantId: string, eventId: string, actorId: string, publishedAt: Date) {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const current = await tx.auctionEvent.findFirst({ where: { tenant_id: tenantId, id: eventId } });
      if (!current) throw new AuctionError(404, "AUCTION_EVENT_NOT_FOUND", "event_not_found", "Auction event was not found.");
      if (current.status === "CANCELLED") throw new AuctionError(409, "AUCTION_CONFLICT", "event_cancelled", "Cancelled event cannot be published.");
      if (current.status === "PUBLISHED") return;
      const row = await tx.auctionEvent.update({ where: { id: eventId }, data: { status: "PUBLISHED", published_at: publishedAt,
        version: { increment: 1 }, updated_by: actorId } });
      await tx.auctionEventChange.create({ data: { tenant_id: tenantId, event_id: eventId, version: row.version, actor_id: actorId,
        before: publicEventFields(eventFromDb(current)) as Prisma.InputJsonValue,
        after: publicEventFields(eventFromDb(row)) as Prisma.InputJsonValue } });
    });
  }

  publishByEvent(tenantId: string, eventId: string, actorId: string, expectedVersion: number, edictOn: Date): Promise<AuctionEventRecord> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM auction_events WHERE tenant_id = ${tenantId}::uuid AND id = ${eventId}::uuid FOR UPDATE`;
      if (!locked.length) throw new AuctionError(404, "AUCTION_EVENT_NOT_FOUND", "event_not_found", "Auction event was not found.");
      const current = await tx.auctionEvent.findFirstOrThrow({ where: { tenant_id: tenantId, id: eventId } });
      if (current.status === "CANCELLED") throw new AuctionError(409, "AUCTION_CONFLICT", "event_cancelled", "Cancelled event cannot be published.");
      if (current.status === "PUBLISHED") throw new AuctionError(409, "AUCTION_CONFLICT", "already_published", "Auction event is already published.");
      if (current.version !== expectedVersion) throw new AuctionError(409, "AUCTION_CONFLICT", "version_conflict", "Auction event version changed.");
      if (!current.classification) throw new AuctionError(422, "AUCTION_INVALID", "publish_requires_classification", "Classify the auction before publishing.");
      const plannedLots = await tx.auctionLot.count({ where: { tenant_id: tenantId, event_id: eventId, status: "PLANNED", withdrawn_at: null } });
      if (plannedLots === 0) throw new AuctionError(422, "AUCTION_INVALID", "publish_requires_lots", "Add vehicles before publishing.");
      const next = await tx.auctionEvent.updateMany({ where: { tenant_id: tenantId, id: eventId, version: expectedVersion, status: "DRAFT" },
        data: { status: "PUBLISHED", edict_on: edictOn, published_at: new Date(), version: { increment: 1 }, updated_by: actorId } });
      if (next.count !== 1) throw new AuctionError(409, "AUCTION_CONFLICT", "version_conflict", "Auction event version changed.");
      const row = await tx.auctionEvent.findFirstOrThrow({ where: { tenant_id: tenantId, id: eventId }, include: { branch: { select: { name: true } } } });
      const event = eventFromDb(row);
      await tx.auctionEventChange.create({ data: { tenant_id: tenantId, event_id: eventId, version: event.version, actor_id: actorId,
        reason: null, before: publicEventFields(eventFromDb(current)) as Prisma.InputJsonValue,
        after: publicEventFields(event) as Prisma.InputJsonValue } });
      return event;
    });
  }

  summary(tenantId: string, query: { today: string; month: string }, scope: AuctionEventReadScope): Promise<AuctionEventSummary> {
    return withTenantRls(this.prismaClient, tenantId, async (tx) => {
      const base: AuctionEventListQuery = { search: "", sort: "auction_on", order: "asc", offset: 0, limit: Number.MAX_SAFE_INTEGER, includeCancelled: false, today: query.today };
      const eventScope = auctionEventScopeWhere(scope.events);
      const lotScope = { OR: [{ status: "PLANNED" }, { close_reason: "DESERTED" }], withdrawn_at: null, ...auctionLotScopeWhere(tenantId, scope.processes) };
      const whereFor = (extra: Partial<AuctionEventListQuery>) => ({
        AND: [buildAuctionEventWhere(tenantId, { ...base, ...extra }), eventScope],
      });
      const activeWhere = whereFor({});
      const today = dateOnly(query.today);
      const nextEvent = await tx.auctionEvent.findFirst({
        where: whereFor({ auctionOnFrom: query.today }),
        orderBy: [{ auction_on: "asc" }, { id: "asc" }],
        include: { branch: { select: { name: true } }, _count: { select: { lots: { where: lotScope } } } },
      });
      const [active, cancelled, draft, published, passed, next30, next7, noClassification, conserved, scrap, unrecoverable, createdLast30, publishedLast7, upcomingLots, monthLots] = await Promise.all([
        tx.auctionEvent.count({ where: activeWhere }),
        tx.auctionEvent.count({ where: whereFor({ situation: "cancelled" }) }),
        tx.auctionEvent.count({ where: whereFor({ situation: "draft" }) }),
        tx.auctionEvent.count({ where: whereFor({ situation: "published" }) }),
        tx.auctionEvent.count({ where: whereFor({ situation: "passed" }) }),
        tx.auctionEvent.count({ where: whereFor({ window: "next_30" }) }),
        tx.auctionEvent.count({ where: whereFor({ auctionOnFrom: query.today, auctionOnTo: businessDateAddDays(query.today, 7) }) }),
        tx.auctionEvent.count({ where: whereFor({ classification: "none" }) }),
        tx.auctionEvent.count({ where: whereFor({ classification: "CONSERVED" }) }),
        tx.auctionEvent.count({ where: whereFor({ classification: "SCRAP" }) }),
        tx.auctionEvent.count({ where: whereFor({ classification: "UNRECOVERABLE" }) }),
        tx.auctionEvent.count({ where: { AND: [activeWhere, { created_at: { gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) } }] } }),
        tx.auctionEvent.count({ where: { AND: [activeWhere, { status: "PUBLISHED", published_at: { gte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) } }] } }),
        tx.auctionLot.count({ where: { tenant_id: tenantId, ...lotScope, event: { tenant_id: tenantId, status: { not: "CANCELLED" }, auction_on: { gte: today }, ...eventScope } } }),
        tx.auctionLot.count({ where: { tenant_id: tenantId, ...lotScope, event: { tenant_id: tenantId, status: { not: "CANCELLED" }, auction_on: { gte: today, lte: dateOnly(businessDateEndOfMonth(query.month)) }, ...eventScope } } }),
      ]);
      const todayMonth = query.today.slice(0, 7);
      const byMonth = Array.from({ length: 6 }, (_, index) => {
        const shifted = new Date(Date.UTC(Number(todayMonth.slice(0, 4)), Number(todayMonth.slice(5, 7)) - 1 + (index - 2), 1));
        const month = shifted.toISOString().slice(0, 7);
        return { month, start: month + "-01", end: businessDateEndOfMonth(month) };
      });
      const monthRows = await tx.auctionEvent.findMany({
        where: { tenant_id: tenantId, status: { not: "CANCELLED" }, auction_on: { gte: dateOnly(byMonth[0].start), lte: dateOnly(byMonth[byMonth.length - 1].end) }, ...eventScope },
        select: { auction_on: true, id: true, _count: { select: { lots: { where: lotScope } } } },
      });
      const byMonthResult = byMonth.map((bucket) => {
        const rows = monthRows.filter((row) => { const day = row.auction_on.toISOString().slice(0, 10); return day >= bucket.start && day <= bucket.end; });
        return { month: bucket.month, events: rows.length, lots: rows.reduce((sum, row) => sum + row._count.lots, 0) };
      });
      const branchGroups = await tx.auctionEvent.groupBy({ by: ["branch_id"], where: whereFor({}), _count: { _all: true } });
      const branchIds = branchGroups.map((group) => group.branch_id).filter((id): id is string => id !== null);
      const branchesByName = branchIds.length === 0 ? [] : await tx.branch.findMany({ where: { tenant_id: tenantId, id: { in: branchIds } }, select: { id: true, name: true } });
      const branchName = new Map(branchesByName.map((row) => [row.id, row.name] as const));
      const branches = branchGroups
        .filter((group) => group.branch_id !== null)
        .map((group) => ({ id: group.branch_id, name: branchName.get(group.branch_id!) ?? null, events: group._count._all }));
      const calendarStart = query.month + "-01";
      const calendarEnd = businessDateEndOfMonth(query.month);
      const calendarRows = await tx.auctionEvent.findMany({ where: { tenant_id: tenantId, status: { not: "CANCELLED" }, ...eventScope,
        AND: [{ OR: [{ auction_on: { gte: dateOnly(calendarStart), lte: dateOnly(calendarEnd) } }, { edict_on: { gte: dateOnly(calendarStart), lte: dateOnly(calendarEnd) } }] }] }, select: { auction_on: true, edict_on: true } });
      const days: { date: string; auctions: number; edicts: number }[] = [];
      for (let cursor = calendarStart; cursor <= calendarEnd; cursor = businessDateAddDays(cursor, 1)) {
        days.push({ date: cursor, auctions: calendarRows.filter((row) => row.auction_on.toISOString().slice(0, 10) === cursor).length, edicts: calendarRows.filter((row) => row.edict_on?.toISOString().slice(0, 10) === cursor).length });
      }
      const restrictionAlertCount = nextEvent ? await restrictionAlertCountFor(tx, tenantId, nextEvent.id,
        (process) => canAccessAuctionLotProcess(scope.processes, { yardId: process.yardId, authorityId: process.profileId })) : 0;
      return {
        today: query.today,
        active,
        cancelled,
        draft,
        published,
        passed,
        next_30: next30,
        next_7: next7,
        no_classification: noClassification,
        lots_upcoming: upcomingLots,
        last_upcoming_month: monthLots,
        created_last_30: createdLast30,
        published_last_7: publishedLast7,
        by_month: byMonthResult,
        by_classification: [
          { classification: "CONSERVED" as const, events: conserved },
          { classification: "SCRAP" as const, events: scrap },
          { classification: "UNRECOVERABLE" as const, events: unrecoverable },
          { classification: null, events: noClassification },
        ],
        branches,
        calendar: { month: query.month, days },
        next_event: nextEvent ? {
          id: nextEvent.id,
          name: nextEvent.name,
          auction_on: nextEvent.auction_on.toISOString().slice(0, 10),
          edict_on: nextEvent.edict_on?.toISOString().slice(0, 10) ?? null,
          published_at: nextEvent.published_at?.toISOString() ?? null,
          status: nextEvent.status as AuctionEventRecord["status"],
          classification: nextEvent.classification as AuctionClassification | null,
          lot_count: nextEvent._count.lots,
          restriction_alert_count: restrictionAlertCount,
        } : null,
      };
    });
  }
}

export async function createPrismaAuctionEventRepository(): Promise<RlsPrismaAuctionEventRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaAuctionEventRepository(prisma);
}

// Ports do gate (perfil / trilha I6 / cadeia I2 / liberação em curso) compostos das fontes reais, cada um sob RLS. O
// service ORQUESTRA-os; aqui só os cabeamos aos repositórios existentes (auction NÃO reimplementa nenhum).
export async function createPrismaAuctionPorts(): Promise<{
  readonly profile: AuctionProfilePort;
  readonly notifications: AuctionNotificationsPort;
  readonly verifyChain: AuctionVerifyChainPort;
  readonly hasActiveRelease: AuctionActiveReleasePort;
  readonly inspectionComplete: (tenantId: string, processId: string) => Promise<boolean>;
  readonly removalPosted: (tenantId: string, processId: string) => Promise<boolean>;
  readonly custodyGap: (tenantId: string, processId: string, yardId?: string) => Promise<string | undefined>;
  readonly debtsSettled: (tenantId: string, processId: string) => Promise<boolean>;
}> {
  const { prisma } = await import("../../database/prisma.js");
  const { RlsPrismaNotificationRepository } = await import("../impound/impound.notifications-prisma.repository.js");
  const { RlsPrismaReleaseRepository } = await import("../release/release-prisma.repository.js");
  const { createPrismaImpoundRepository } = await import("../impound/impound-prisma.repository.js");
  const notificationRepo = new RlsPrismaNotificationRepository(prisma);
  const releaseRepo = new RlsPrismaReleaseRepository(prisma);
  const impoundRepo = await createPrismaImpoundRepository();
  const inspectionComplete = createAuctionInspectionComplete(impoundRepo, new PrismaLegacyInspectionRepository(prisma));
  const removalPosted = async (tenantId: string, processId: string) => {
    return withTenantRls(prisma, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ one: number }>>`
        SELECT 1 AS one
        FROM process_charges
        WHERE tenant_id = ${tenantId}::uuid
          AND process_id = ${processId}::uuid
          AND kind = 'REMOVAL'
        LIMIT 1
      `;
      if (rows.length > 0) return true;
      return await readLegacyRemovalStateTx(tx, tenantId, processId) === "settled_in_legacy";
    });
  };
  return {
    profile: (tenantId, processId) => loadAuctionProfile(prisma, tenantId, processId),
    notifications: (tenantId, processId) => notificationRepo.listNotifications({ tenantId, processId }),
    verifyChain: async (tenantId, processId): Promise<VerifyChainResult | undefined> => {
      const snapshot = await impoundRepo.readChainSnapshot(tenantId, processId);
      if (!snapshot) return undefined;
      return verifyChain({ tenantId, processId, events: snapshot.events, head: snapshot.head, crossAnchors: snapshot.crossAnchors });
    },
    hasActiveRelease: (tenantId, processId) => releaseRepo.hasActiveRelease(tenantId, processId),
    inspectionComplete,
    removalPosted,
    debtsSettled: (tenantId, processId) =>
      withTenantRls(prisma, tenantId, (tx) => new PrismaAuctionSettledWithdrawal(tx).areDebtsSettled(tenantId, processId)),
    custodyGap: async (tenantId, processId, yardId) => {
      const legacy = await withTenantRls(prisma, tenantId, (tx) => readLegacyBilledPeriodTx(tx, tenantId, processId));
      if (legacy.applies && legacy.status !== "confirmed") return "legacy_billed_period_unconfirmed";
      const [inspected, charged] = await Promise.all([
        inspectionComplete(tenantId, processId),
        removalPosted(tenantId, processId),
      ]);
      return custodyDocumentationGap({ inspectionComplete: inspected, yardAssigned: yardId !== undefined, removalPosted: charged });
    },
  };
}

// Perfil do gate gravado no processo na abertura. O PISO (>= 60d) é aplicado no auction.eligibility.
async function loadAuctionProfile(prisma: PrismaClient, tenantId: string, processId: string): Promise<AuctionProfile | undefined> {
  return withTenantRls(prisma, tenantId, async (tx) => {
    const rows = await tx.$queryRaw<
      Array<{ scope: string; owner_notif_days: number; notice_edict_day: number; auction_eligible_day: number }>
    >`
      SELECT ip.regime_scope AS scope, ip.regime_owner_notif_days AS owner_notif_days,
             ip.regime_notice_edict_day AS notice_edict_day,
             ip.regime_auction_eligible_day AS auction_eligible_day
      FROM impound_processes ip
      WHERE ip.tenant_id = ${tenantId}::uuid AND ip.id = ${processId}::uuid
    `;
    const row = rows[0];
    if (!row) return undefined;
    return {
      scope: row.scope as ProfileScope,
      ownerNotifDays: Number(row.owner_notif_days),
      noticeEdictDay: Number(row.notice_edict_day),
      auctionEligibleDay: Number(row.auction_eligible_day),
    };
  });
}

// ── Ω5P PR-13a — mapper do edital ─────────────────────────────────────────────────────────────────────────────
type EdictRecord = {
  conduct: string;
  readonly id: string;
  readonly tenant_id: string;
  readonly process_id: string;
  readonly event_id?: string | null;
  readonly round_number: number;
  readonly classification: string | null;
  readonly appraisal_amount: Prisma.Decimal | string | null;
  readonly min_bid_amount: Prisma.Decimal | string | null;
  readonly edict_reference: string | null;
  readonly edict_platform: string | null;
  readonly published_at: Date | null;
  readonly auctioneer_ref: string | null;
  readonly pncp_url: string | null;
  readonly business_days: number | null;
  readonly status: string;
  readonly notes: string | null;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
};

function mapEdict(record: EdictRecord): AuctionEdict {
  return {
    conduct: record.conduct,
    id: record.id,
    tenantId: record.tenant_id,
    processId: record.process_id,
    eventId: record.event_id ?? undefined,
    roundNumber: Number(record.round_number),
    classification: (record.classification as AuctionClassification | null) ?? undefined,
    appraisalAmount: record.appraisal_amount === null ? undefined : String(record.appraisal_amount),
    minBidAmount: record.min_bid_amount === null ? undefined : String(record.min_bid_amount),
    edictReference: record.edict_reference ?? undefined,
    edictPlatform: record.edict_platform ?? undefined,
    publishedAt: record.published_at ?? undefined,
    auctioneerRef: record.auctioneer_ref ?? undefined,
    pncpUrl: record.pncp_url ?? undefined,
    businessDays: record.business_days === null ? undefined : Number(record.business_days),
    status: record.status as AuctionEdictStatus,
    notes: record.notes ?? undefined,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

function sameInstant(left: Date | null, right: Date | null): boolean {
  if (left === null && right === null) return true;
  if (left === null || right === null) return false;
  return left.getTime() === right.getTime();
}

function auctionChargeBasisMatches(
  locked: Pick<LockedProcessRow, "entered_at" | "frozen_at">,
  effectiveFrozenAt: Date,
  basis: CloseAuctionInput["chargeBasis"],
): boolean {
  return sameInstant(locked.entered_at, basis.enteredAt) && sameInstant(effectiveFrozenAt, basis.frozenAt);
}
