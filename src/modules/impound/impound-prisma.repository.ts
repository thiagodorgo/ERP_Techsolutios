import { summarizeCappedCharges } from "../charging/charge.due.js";
import { Prisma, type PrismaClient, type ProcessLegalRestriction as DbLegalRestriction, type ProcessOperationalProfile as DbOperationalProfile } from "@prisma/client";

import { randomUUID } from "node:crypto";
import { resolveYardVehicleInspectionType } from "../checklists/yard-checklist.types.js";
import {
  assertReceptionDocumentScope,
  nextReceptionDocumentConfirmation,
  receptionDocumentsView,
  type ConfirmReceptionDocuments,
  type ReceptionDocumentConfirmation,
  type ReceptionDocumentScope,
  type ReceptionDocumentsView,
} from "./reception-documents.rules.js";
import { CUSTODY_DOCUMENT_ENTITY_TYPE } from "../attachments/attachment.types.js";
import { RECEPTION_DOCUMENT_TYPES } from "./reception-documents.rules.js";

import { endOfBusinessDay } from "../../config/business-time.js";
import type { ActiveAuctionLot } from "./impound.types.js";
import { releaseQueueTotals } from "./impound.release-queue-totals.js";
import { compareReleaseQueueOwners, matchesReleaseQueueSearch, releaseQueueOwnerName } from "./impound.release-queue-selection.js";
import { setTenantRlsContext, withTenantRls } from "../../database/rls.js";
import { readEffectiveReachInTx } from "../core-saas/access-scope/effective-reach.js";
import { canAccessRequiredYard, resolveEffectiveActorAccessScope, type EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { resolveCanonicalUserAccessScopes } from "../core-saas/repositories/user-access-scope.repository.js";
import { enqueueAuctionLotRestrictionNotice } from "../auction/auction-lot-restriction-outbox.js";
import { nextM01CalendarDay } from "../legacy-import/contracts/m01-load-contract.js";
import { resolveLegacyWallClock } from "../legacy-import/legacy-wall-clock.js";
import { buildChargeEventPayload, chargeEventType, type ChargeRepository } from "../charging/charge.repository.js";
import type { ProcessCharge } from "../charging/charge.types.js";
import { centsToMoney } from "../charging/charge.validators.js";
import { normalizeChassisKey, normalizePlateKey, normalizeRenavamKey } from "../portal-shared/portal-crypto.js";
import { PrismaVehicleIdentityRepository } from "../vehicle-identities/vehicle-identity-prisma.repository.js";
import { PrismaImpoundChecklistLinkRepository } from "./impound.checklist-link-prisma.repository.js";
import type { EntryCorrectionScope } from "./impound-entry-correction.js";
import {
  acceptedExitDocumentTypes,
  assertConfirmedDebt,
  exitChargesMissing,
  exitDebtSnapshot,
  exitDebtsUnsettled,
  exitNoChargesPosted,
  exitNotFound,
  exitRetryError,
  judicialDebtSnapshot,
  judicialOrderDocumentRequired,
  leavesOwing,
  policeReportIsSeizure,
  releaseDocumentRequired,
  sameNumber,
  secondPersonRequired,
  summarizeExitDebt,
  yardTransferUnavailable,
  type ExitDebt,
} from "./impound-exit-authorization.js";
import { assertPhysicalExitAllowedTx, isPhysicalExit, rethrowPhysicalExit } from "./impound-renajud.js";
import {
  assertYardTransferArrival,
  assertYardTransferDestination,
  assertYardTransferOrigin,
  transferDebtSnapshot,
  OPEN_REMOVAL_CALL_STATUSES,
  yardTransferClosed,
  yardTransferInTransit,
  yardTransferLotActive,
  type YardTransferReader,
  type CancelYardTransferInput,
  type ReceivedYardTransfer,
  type ReceiveYardTransferInput,
  type StartYardTransferInput,
  type YardTransfer,
  type YardTransferDestination,
  type YardTransferInTransitQuery,
  type YardTransferOption,
  type YardTransferOptionsQuery,
  type YardTransferView,
} from "./impound-yard-transfer.js";
import type { CrossAnchor } from "./impound.hashchain.js";
import {
  appendLegacyImportEventOnce,
  errorTarget,
  insertCustodyEventTx,
  invalidProfileReference,
  isPrismaError,
  isUniqueViolation,
  lockCustodyProcessTx,
  mapEvent,
  translateImpoundError,
  type LockedProcessRow,
} from "./impound.custody-chain-tx.js";
import { entryDraftContentMatches, entryDraftRevision, hasMinimumIntakeData, resolveRequiredPhotoSets } from "./impound.intake.js";
import type { InspectionReviewFacts } from "./impound.inspection-review.js";
import { assertLegacyConferenceBeforeExitTx } from "./legacy-exit-guard.js";
import {
  acceptedCustodyDocuments,
  custodyDocumentProofSelect,
  legacyCheckByWhere,
  storedCustodyDocumentWhere,
} from "../release/custody-document-proof.js";
import { appendOutboxEventTx, buildOutboxPayloadFromCustodyEvent } from "./impound.outbox.repository.js";
import {
  applyInspectionCorrection,
  assertCorrectedInspectionHasMinimumData,
  assertExpectedInspectionVersion,
  buildInspectionVersionSnapshot,
  assertRepeatedStage,
  duplicateChargeReversals,
  duplicateNotSameFactError,
  duplicateVoidEffectError,
  identityIsNotFromOpening,
  isSameOpening,
  survivorNotArrivedError,
  toDuplicateReversalCharge,
  voidEventDraft,
  voidRetryError,
  type DuplicateReversal,
  pickPlatePassage,
  inspectionAlreadyCompletedError,
  inspectionNotCompletedError,
  inspectionVersionStaleError,
  PLATE_LOOKUP_FINAL_STATUSES,
  type AddInspectionPhotoResult,
  type ChainSnapshot,
  type CompleteInspectionResult,
  serviceOrderLinkNotFound,
  serviceOrderLinkConflict,
  serviceOrderLinkOptionLabel,
  pageServiceOrderLinkOptions,
  validateServiceOrderLink,
  type ServiceOrderLinkInput,
  type ServiceOrderLinkOptionsInput,
  type ServiceOrderLinkOptionsPage,
  type ServiceOrderLinkResult,
  receptionPendingReason,
  RECEPTION_PENDING_ACTION,
  type RecordReceptionPendingInput,
  type ImpoundRepository,
  type InspectionPhotoReplayFacts,
  type SpotAccessScope,
  type InvalidateInspectionPhotoResult,
} from "./impound.repository.js";
import { INSPECTION_VERSION_STATES } from "./impound.intake.types.js";
import type {
  AddInspectionPhotoInput,
  CompleteInspectionInput,
  CorrectInspectionVersionInput,
  CorrectInspectionVersionResult,
  InspectionPhoto,
  InspectionPhotoAttachment,
  InspectionVersionSnapshot,
  InspectionVersionState,
  IntakeInspection,
  IntakeInspectionVersion,
  IntakeState,
  InvalidateInspectionPhotoInput,
  PhotoPosition,
  PhotoStage,
  SignatureStatus,
  UpsertIntakeInspectionInput,
} from "./impound.intake.types.js";
import type {
  AppendEventInput,
  ApprovalUndoDetail,
  AppendEventResult,
  ApplyTransitionInput,
  CreateLegalRestrictionInput,
  AssignSpotAtomicInput,
  CreateImpoundProcessInput,
  CreateLateEntryGrantInput,
  CustodyEvent,
  CustodyEventDraft,
  EntryCatalogRef,
  EntryChargeDraft,
  EntryPricingContext,
  ImpoundProcess,
  ReceptionPending,
  ImpoundHold,
  HoldProcessInput,
  ReleaseHoldInput,
  ImpoundHoldResult,
  ImpoundVoidAction,
  ImpoundVoidResult,
  VoidProcessInput,
  ImpoundReentry,
  ImpoundReentryResult,
  ReenterProcessInput,
  ImpoundProcessExitResult,
  ImpoundExitAggregateQuery,
  ImpoundExitAggregates,
  ImpoundProcessDelivery,
  ImpoundProcessListRow,
  ImpoundProcessPlace,
  ImpoundProcessExitSummary,
  ImpoundProcessSummary,
  PersonGap,
  ImpoundStatus,
  JudicialExitInput,
  ListImpoundProcessInput,
  ListImpoundProcessResult,
  ProcessLegalRestriction,
  ProcessOperationalProfile,
  LateEntryGrant,
  MoveSpotAtomicInput,
  OpenFromRemovalInput,
  OtherDestinationExitInput,
  ExitAuthorization,
  RefusedExitDebtInput,
  ProcessExit,
  UpdateImpoundProcessInput,
  UpdateLegalRestrictionInput,
  UpsertOperationalProfileInput,
  VacateSpotAtomicInput,
} from "./impound.types.js";
import { IMPOUND_EXIT_DESTINATION_LABELS, ImpoundError, OPEN_PROCESS_STATUSES, OTHER_DESTINATION_EXIT_ORIGINS, REENTRY_ORIGIN_STATUSES, assertJudicialExitOrigin, assertOtherDestinationExitOrigin } from "./impound.types.js";
import { assertDistinctReceptionActor, assertHoldableOrigin } from "./impound.transitions.js";
import { assertSafeDocumentPayload } from "./impound.document.types.js";

type PrismaExecutor = PrismaClient | Prisma.TransactionClient;

// AT-01 — prazo da transação da correção da entrada (reconciliação de muitas diárias numa só tx).
const ENTRY_CORRECTION_TX_TIMEOUT_MS = 60_000;

let voidFailpointForTests: ((phase: "after_first_write") => void | Promise<void>) | undefined;
export function setImpoundVoidFailpointForTests(failpoint?: (phase: "after_first_write") => void | Promise<void>): void {
  voidFailpointForTests = failpoint;
}

let reentryFailpointForTests: ((phase: "after_first_write") => void | Promise<void>) | undefined;
export function setImpoundReentryFailpointForTests(failpoint?: (phase: "after_first_write") => void | Promise<void>): void {
  reentryFailpointForTests = failpoint;
}

type VoidSpots = { readonly voided?: string; readonly original?: string };
type VoidLock = { readonly locked: LockedProcessRow; readonly spots: VoidSpots; readonly spotsMoved: boolean };
/** O livro de cobranças, na mesma transação. Só a anulação de repetido o recebe. */
type DuplicateVoidLedger = Pick<ChargeRepository, "listCharges" | "createManualCharge">;

// Ω5P PR-20 — marcos de ciclo de vida que alimentam a fila de interop Sivec-ready (I9 backlog / art.9º III-IV).
// Só ESTES 4 status disparam a captura (art.44: pronto-para, sem integração prematura) — os demais saltos da FSM
// não viram evento de interop.
const OUTBOX_MILESTONE_STATUSES: ReadonlySet<ImpoundStatus> = new Set(["ACTIVE_CUSTODY", "RELEASED", "AUCTIONED", "CLOSED"]);

// Repositório de baixo nível sobre um executor de transação. Os appends usam FOR UPDATE + inserção do evento +
// atualização da âncora + cross-anchor em audit_logs — SEMPRE dentro de uma tx (garantido pelo wrapper RLS).
export class PrismaImpoundRepository implements ImpoundRepository {
  constructor(private readonly client: PrismaExecutor, private readonly duplicateVoidLedger?: DuplicateVoidLedger) {}

  async findProcessByOpenAction(tenantId: string, openActionId: string): Promise<ImpoundProcess & { readonly openRequestHash: string } | undefined> {
    const process = await this.client.impoundProcess.findFirst({
      where: { tenant_id: tenantId, open_action_id: openActionId },
      include: { financial_institution: { select: { id: true, name: true } } },
    });
    return process?.open_request_hash ? { ...mapProcess(process), openRequestHash: process.open_request_hash } : undefined;
  }

  async findOpenProcessesByPlate(tenantId: string, yardId: string, plate: string): Promise<readonly ImpoundProcess[]> {
    const processes = await this.client.impoundProcess.findMany({
      where: { tenant_id: tenantId, yard_id: yardId, vehicle_plate: plate, voided_at: null, status: { in: [...OPEN_PROCESS_STATUSES] } },
      orderBy: [{ created_at: "desc" }, { id: "desc" }],
    });
    return processes.map(mapProcess);
  }

  async createProcess(input: CreateImpoundProcessInput): Promise<ImpoundProcess> {
    if (input.simplePreentry) {
      if (!input.yardId) throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
      const [yard, profile] = await Promise.all([
        this.client.yard.findFirst({ where: { tenant_id: input.tenantId, id: input.yardId }, select: { id: true } }),
        this.client.jurisdictionProfile.findFirst({ where: { tenant_id: input.tenantId, id: input.profileId }, select: { id: true } }),
      ]);
      if (!yard || !profile) throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    const regime = await this.requireProfileRegime(input.tenantId, input.profileId);
    await input.checkRemovalParties?.(this.client as Prisma.TransactionClient);
    let created;
    try {
      created = await this.client.impoundProcess.create({
        data: {
          ...(input.id ? { id: input.id } : {}),
          tenant_id: input.tenantId,
          vehicle_plate: input.vehiclePlate ?? null,
          vehicle_chassis: input.vehicleChassis ?? null,
          vehicle_renavam: input.vehicleRenavam ?? null,
          vehicle_brand: input.vehicleBrand ?? null,
          vehicle_model: input.vehicleModel ?? null,
          vehicle_color: input.vehicleColor ?? null,
          vehicle_year: input.vehicleYear ?? null,
          vehicle_category: input.vehicleCategory ?? null,
          vehicle_type_id: input.vehicleTypeId ?? null,
          removal_document_number: input.removalDocumentNumber ?? null,
          seal_number: input.sealNumber ?? null,
          engine_number: input.engineNumber ?? null,
          removal_called_time: input.removalCalledTime ?? null,
          removal_arrival_time: input.removalArrivalTime ?? null,
          removal_distance_km: input.removalDistanceKm ?? null,
          removal_origin_city: input.removalOriginCity ?? null,
          removal_destination_city: input.removalDestinationCity ?? null,
          driver_name: input.driverName ?? null,
          owner_name: input.ownerName ?? null,
          owner_postal_code: input.ownerPostalCode ?? null,
          owner_street: input.ownerStreet ?? null,
          owner_number: input.ownerNumber ?? null,
          owner_complement: input.ownerComplement ?? null,
          owner_neighborhood: input.ownerNeighborhood ?? null,
          owner_city: input.ownerCity ?? null,
          owner_state: input.ownerState ?? null,
          owner_ibge: input.ownerIbge ?? null,
          vehicle_unidentified: input.vehicleUnidentified,
          unidentified_reason: input.unidentifiedReason ?? null,
          yard_id: input.yardId ?? null,
          profile_id: input.profileId,
          branch_id: input.branchId ?? null,
          uop_id: input.uopId ?? null,
          authority_unit_id: input.authorityUnitId ?? null,
          supplier_id: input.supplierId ?? null,
          tow_driver_id: input.towDriverId ?? null,
          authority_credential_id: input.authorityCredentialId ?? null,
          regime_scope: regime.scope,
          regime_owner_notif_days: regime.owner_notif_days,
          regime_notice_edict_day: regime.notice_edict_day,
          regime_auction_eligible_day: regime.auction_eligible_day,
          regime_auction_edict_business_days: regime.auction_edict_business_days,
          regime_daily_model: regime.daily_model,
          regime_daily_cap: regime.daily_cap,
          regime_release_requirements: releaseRequirementsInput(regime.release_requirements),
          regime_daily_service_catalog_id: regime.daily_service_catalog_id,
          status: "IN_REMOVAL",
          // B-LEG-M12-12C — a data informada fica DECLARADA; entered_at (t0 dos varredores) só nasce na recepção.
          declared_entered_at: input.declaredEnteredAt ?? null,
          origin_authority: input.originAuthority,
          origin_agent_name: input.originAgentName ?? null,
          authority_case_number: input.authorityCaseNumber ?? null,
          incident_report_number: input.incidentReportNumber ?? null,
          legal_basis: input.legalBasis ?? null,
          service_order_id: input.serviceOrderId ?? null,
          financial_institution_id: input.financialInstitutionId ?? null,
          identity_id: input.identityId ?? null,
          origin_process_id: input.originProcessId ?? null,
          open_action_id: input.openAction?.openActionId ?? null,
          open_request_hash: input.openAction?.openRequestHash ?? null,
          created_by: input.createdBy ?? null,
          updated_by: input.updatedBy ?? null,
        },
      });
    } catch (error) {
      throw translateImpoundError(error);
    }
    // Evento de abertura (seq=1) na MESMA tx. O processo recém-criado tem head 0/null → prev = GENESIS.
    const opening = await this.insertEventTx(input.tenantId, created.id, 0, null, input.openingEvent);
    let process = opening.process;
    // B-LEG-M12-12C — itens de cobrança da entrada na MESMA tx, na ordem recebida: encargo + CHARGE_ACCRUAL
    // encadeado (seq 2, 3, …). Qualquer falha reverte processo, abertura, encargos e eventos juntos.
    for (const draft of input.charges ?? []) {
      process = await this.insertEntryChargeTx(input.tenantId, process, draft, input.openingEvent);
    }
    return process;
  }

  // B-LEG-M12-12C — um encargo da entrada. A tarifa é relida SOB a tx (FOR SHARE: ninguém a altera até o commit) e
  // tem de ser exatamente a que o serviço resolveu; mudou entre a resolução e a gravação ⇒ 422 e rollback total.
  private async insertEntryChargeTx(
    tenantId: string,
    process: ImpoundProcess,
    draft: EntryChargeDraft,
    opening: CustodyEventDraft,
  ): Promise<ImpoundProcess> {
    const tariffs = await this.client.$queryRaw<Array<{ service_catalog_id: string | null; applies_to_all_services: boolean; legacy_all_services: boolean; unit_price: string; currency: string }>>`
      SELECT service_catalog_id, applies_to_all_services, legacy_all_services, unit_price::text AS unit_price, currency
      FROM tariffs
      WHERE tenant_id = ${tenantId}::uuid AND id = ${draft.tariffId}::uuid
      FOR SHARE
    `;
    const tariff = tariffs[0];
    if (
      !tariff ||
      (tariff.service_catalog_id !== draft.serviceCatalogId && !(tariff.service_catalog_id === null && tariff.applies_to_all_services && !tariff.legacy_all_services)) ||
      tariff.unit_price !== draft.unitAmount ||
      tariff.currency !== draft.currency
    ) {
      throw new ImpoundError(422, "CHARGE_INVALID", "entry_charge_preview_stale", "A tarifa mudou entre a prévia e o salvamento; confira os itens de novo.");
    }
    let row;
    try {
      row = await this.client.processCharge.create({
        data: {
          tenant_id: tenantId,
          process_id: process.id,
          kind: draft.kind,
          description: draft.description ?? null,
          quantity: draft.quantity,
          unit_amount: draft.unitAmount,
          total_amount: draft.totalAmount,
          currency: draft.currency,
          tariff_id: draft.tariffId,
          created_by: opening.actorId ?? null,
          updated_by: opening.actorId ?? null,
        },
      });
    } catch (error) {
      // 1 REMOVAL por processo (process_charges_removal_once_key) é o backstop do banco da pré-checagem do serviço.
      if (isPrismaError(error, "P2002") && errorTarget(error).includes("removal")) {
        throw new ImpoundError(422, "CHARGE_INVALID", "removal_duplicated", "Só pode haver um item de remoção por processo.");
      }
      throw translateImpoundError(error);
    }
    const charge: ProcessCharge = {
      id: row.id,
      tenantId,
      processId: process.id,
      kind: draft.kind,
      description: draft.description,
      quantity: draft.quantity,
      unitAmount: draft.unitAmount,
      totalAmount: draft.totalAmount,
      currency: draft.currency,
      tariffId: draft.tariffId,
      createdBy: opening.actorId,
      updatedBy: opening.actorId,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
    const appended = await this.insertEventTx(tenantId, process.id, process.custodySeqHead, process.custodyHashHead ?? null, {
      type: chargeEventType(charge.kind),
      payload: buildChargeEventPayload(charge),
      occurredAt: opening.occurredAt,
      actorId: opening.actorId,
    });
    return appended.process;
  }

  // B-LEG-M12-12C — as MESMAS entradas do loadAccrualContext do motor de diárias: escopo e catálogo da diária do
  // perfil (o que vira regime_* no processo) e a filial do PÁTIO (yards.branch_id). Tudo dentro da organização.
  async loadEntryPricingContext(tenantId: string, profileId: string, yardId: string | undefined): Promise<EntryPricingContext | undefined> {
    const profiles = await this.client.$queryRaw<Array<{ scope: string; daily_service_catalog_id: string | null; daily_name: string | null }>>`
      SELECT jp.scope, jp.daily_service_catalog_id, sc.name AS daily_name
      FROM jurisdiction_profiles jp
      LEFT JOIN service_catalog sc ON sc.tenant_id = jp.tenant_id AND sc.id = jp.daily_service_catalog_id
      WHERE jp.tenant_id = ${tenantId}::uuid AND jp.id = ${profileId}::uuid
    `;
    const profile = profiles[0];
    if (!profile) return undefined;
    let yardBranchId: string | undefined;
    if (yardId) {
      const yards = await this.client.$queryRaw<Array<{ branch_id: string | null }>>`
        SELECT branch_id FROM yards WHERE tenant_id = ${tenantId}::uuid AND id = ${yardId}::uuid
      `;
      // Pátio inexistente na organização ⇒ o contexto não existe (a prévia devolve 404, nunca um preço "sem filial").
      if (!yards[0]) return undefined;
      yardBranchId = yards[0].branch_id ?? undefined;
    }
    return {
      profileScope: profile.scope === "PUBLIC_AGREEMENT" || profile.scope === "PRIVATE_CONTRACT" ? profile.scope : undefined,
      dailyServiceCatalogId: profile.daily_service_catalog_id ?? undefined,
      dailyServiceCatalogName: profile.daily_name ?? undefined,
      yardBranchId,
    };
  }

  // B-LEG-M12-12C — "sugerido pelo perfil" (Q7 = A): catálogos ATIVOS com custody_profile_id = perfil, em ordem
  // determinística (created_at ASC, id ASC).
  async listProfileRemovalCatalogs(tenantId: string, profileId: string): Promise<readonly EntryCatalogRef[]> {
    const rows = await this.client.$queryRaw<Array<{ id: string; name: string; created_at: Date }>>`
      SELECT id, name, created_at
      FROM service_catalog
      WHERE tenant_id = ${tenantId}::uuid AND custody_profile_id = ${profileId}::uuid AND is_active = true
      ORDER BY created_at ASC, id ASC
    `;
    return rows.map((row) => ({ id: row.id, name: row.name, createdAt: row.created_at }));
  }

  // PR-06 (F-1) — abertura ATÔMICA do sweep numa ÚNICA tx (garantida pelo wrapper RLS): INSERT do processo
  // (IN_REMOVAL) + evento de abertura (seq=1). A chegada é CONFIRMADA depois (FSM IN_REMOVAL→RECEPTION).
  // Se qualquer passo falhar → rollback total. Idempotência
  // OS→custódia pelo índice PARCIAL único (23505 → 409 duplicate_service_order) — a tx inteira reverte.
  async openFromRemovalAtomic(input: OpenFromRemovalInput): Promise<ImpoundProcess> {
    const regime = await this.requireProfileRegime(input.tenantId, input.profileId);
    // B-CADASTROS-COMPLETOS F2 — o processo só nasce com pátio: recusa ANTES de qualquer gravação
    // (identidade, processo e evento), na porta do repositório Prisma. Vinha DEPOIS da leitura do perfil
    // (que é só leitura) para preservar o 400 invalid_profile_reference de perfil inexistente. A filial vem
    // do pátio (yards.branch_id), nunca do input.
    if (!input.yardId) {
      throw new ImpoundError(422, "IMPOUND_INVALID", "removal_yard_required", "Escolha o pátio.");
    }
    const yard = await this.client.yard.findFirst({ where: { tenant_id: input.tenantId, id: input.yardId }, select: { branch_id: true } });
    const branchId = yard?.branch_id ?? null;
    // Ω-VID PR-05 — resolve/cria a identidade AGREGADORA (SISTEMA) na MESMA tx, ANTES do processo, p/ gravar
    // identity_id no create. Fail-closed por construção: se o INSERT do processo colidir no índice PARCIAL único
    // (duplicate_service_order), a tx inteira reverte — inclusive esta identidade → nenhum órfão. O PROCESSO segue
    // vehicle_unidentified=true (D-Ω5P-REC-10); a identidade agregadora é PROVISIONAL (não confirmada por hint).
    const identityId = await this.resolveSeedIdentity(input);
    let created;
    try {
      created = await this.client.impoundProcess.create({
        data: {
          tenant_id: input.tenantId,
          vehicle_unidentified: true,
          unidentified_reason: input.unidentifiedReason,
          profile_id: input.profileId,
          regime_scope: regime.scope,
          regime_owner_notif_days: regime.owner_notif_days,
          regime_notice_edict_day: regime.notice_edict_day,
          regime_auction_eligible_day: regime.auction_eligible_day,
          regime_auction_edict_business_days: regime.auction_edict_business_days,
          regime_daily_model: regime.daily_model,
          regime_daily_cap: regime.daily_cap,
          regime_release_requirements: releaseRequirementsInput(regime.release_requirements),
          regime_daily_service_catalog_id: regime.daily_service_catalog_id,
          status: "IN_REMOVAL",
          origin_authority: input.originAuthority,
          vehicle_plate: input.vehiclePlate ?? null,
          vehicle_model: input.vehicleModel ?? null,
          vehicle_color: input.vehicleColor ?? null,
          owner_name: input.ownerName ?? null, // TRI:m-12
          vehicle_chassis: input.vehicleChassis ?? null,
          vehicle_renavam: input.vehicleRenavam ?? null,
          removal_document_number: input.removalDocumentNumber ?? null,
          driver_name: input.driverName ?? null,
          service_order_id: input.serviceOrderId,
          identity_id: identityId,
          yard_id: input.yardId,
          branch_id: branchId,
          created_by: input.actorId ?? null,
          updated_by: input.actorId ?? null,
        },
      });
    } catch (error) {
      throw translateImpoundError(error);
    }
    const opening = await this.insertEventTx(input.tenantId, created.id, 0, null, {
      type: "STATUS_CHANGE",
      payload: { from: null, to: "IN_REMOVAL", reason: "process_opened" },
      occurredAt: input.completedAt,
      actorId: input.actorId,
    });
    // Ω-VID PR-05 — AUTO-link dos ChecklistRun da OS ao processo (onde o checklist do guincho encontra o dossiê
    // de custódia). Idempotente (upsert na unique) e na MESMA tx: falha aqui reverte a abertura inteira.
    await this.autoLinkChecklistRuns(input.tenantId, created.id, input.serviceOrderId, input.actorId);
    return opening.process;
  }

  // Ω-VID PR-05 (D-Ω-VID-05-SEED) — resolve/cria a identidade agregadora a partir do hint de placa da OS. Guard
  // de FORMA: só semeia por-placa se `normalizePlateKey` render 7 alfanuméricos (forma plausível de placa BR).
  // Placa plausível → resolve-ou-cria PROVISIONAL/unidentified=false/plate_key (reuso byte-idêntico ao backfill);
  // lixo/vazio → PROVISIONAL/unidentified=true (reason neutro). Efeito-de-domínio SISTEMA: created_by = actorId
  // (NULL no sweep), sem re-checar permissão de vehicle_identity.
  private async resolveSeedIdentity(input: OpenFromRemovalInput): Promise<string> {
    const identityRepo = new PrismaVehicleIdentityRepository(this.client);
    const seed = {
      plateRaw: input.vehiclePlate,
      brand: input.vehicleBrand,
      model: input.vehicleModel,
      color: input.vehicleColor,
      createdBy: input.actorId,
      updatedBy: input.actorId,
    };
    const plateKey = input.vehiclePlate ? normalizePlateKey(input.vehiclePlate) : "";
    if (/^[A-Z0-9]{7}$/.test(plateKey)) {
      const { id } = await identityRepo.resolveOrCreateByPlateKey({ tenantId: input.tenantId, plateKey, seed });
      return id;
    }
    const { id } = await identityRepo.createProvisionalUnidentified({
      tenantId: input.tenantId,
      unidentifiedReason: "Identidade agregadora provisória (OS sem placa plausível; a confirmar na vistoria).",
      seed,
    });
    return id;
  }

  // O trigger é a autoridade final e sobrescreve estes valores. A leitura prévia mantém o erro HTTP 400
  // para perfil ausente e satisfaz o input Prisma sem default inventado.
  private async requireProfileRegime(tenantId: string, profileId: string) {
    const profile = await this.client.jurisdictionProfile.findFirst({ where: { tenant_id: tenantId, id: profileId } });
    if (!profile) throw invalidProfileReference();
    return profile;
  }

  // Ω-VID PR-05 — vincula (AUTO) todos os ChecklistRun da OS (related_entity_type='work_order',
  // related_entity_id=<serviceOrderId> — o índice já existe) ao processo recém-aberto. Idempotente pelo upsert
  // na unique (tenant, process, run); tenant-escopado (RLS + WHERE tenant_id) ⇒ nunca linka run de outro tenant.
  // SEM FILTRO DE TIPO/FASE, DE PROPÓSITO (CHK P1 PR-04b — junta J-CHK-P1-PR04B-autolink, opção A; fecha
  // P-CHK-CUSTODIA-AUTOLINK-SEM-FILTRO): a fase da vistoria vive na REGRA de aplicabilidade (`role`), não em
  // checklist_templates.type — filtrar pelo tipo do modelo seria construir no eixo errado e excluiria do dossiê a
  // única prova do estado do veículo quando a organização usa modelo `custom`/`technical_evidence` na coleta
  // (work_orders.checklist_id aceita QUALQUER tipo hoje; filtrar quebraria OSs existentes). Vistoria FALTANDO em
  // prova jurídica é estritamente pior que vistoria sobrando: o elo é NAVEGACIONAL (fora da cadeia de hash) e o
  // erro de sobra é aditivo/curável (filtro pela fase REAL quando a run ganhar proveniência — PR-04c), enquanto
  // dossiê incompleto em litígio não tem conserto retroativo. Este caminho só ADICIONA vínculo — nunca remove
  // (o re-tick do sweep não flapa). Guard de regressão + prova por mutação:
  // tests/impound-checklist-link-autolink.test.ts.
  // TRADE-OFF INTENCIONAL (BAIXA da junta PR-05): este AUTO-link (elo NAVEGACIONAL) roda na MESMA tx da abertura
  // de custódia (efeito LEGAL) — uma falha aqui reverte a abertura inteira. É deliberado: preferimos ATOMICIDADE/
  // ZERO-ÓRFÃO (nunca um link pendurado sem processo, nem processo sem o link esperado) à disponibilidade do
  // link. É quase-infalível por construção (upsert ON CONFLICT idempotente, sem unique natural que gere P2002) e,
  // no pior caso, o re-tick de 60s do sweep re-executa a abertura idempotente ⇒ auto-cura. Não é fail-open.
  private async autoLinkChecklistRuns(tenantId: string, processId: string, serviceOrderId: string, actorId?: string): Promise<void> {
    const runs = await this.client.checklistRun.findMany({
      where: { tenant_id: tenantId, related_entity_type: "work_order", related_entity_id: serviceOrderId },
      select: { id: true },
    });
    if (runs.length === 0) return;
    const linkRepo = new PrismaImpoundChecklistLinkRepository(this.client);
    for (const run of runs) {
      await linkRepo.createLink({ tenantId, processId, checklistRunId: run.id, linkSource: "AUTO", createdBy: actorId });
    }
  }

  async listProcesses(input: ListImpoundProcessInput): Promise<ListImpoundProcessResult> {
    const baseWhere = buildWhere(input);
    const exitProcessIds = needsExitPredicate(input) ? await this.findMatchingExitProcessIds(input) : undefined;
    const missingIds = input.missingRequiredEntryPhotos === true
      ? await this.findProcessesMissingRequiredEntryPhotos(input.tenantId, baseWhere)
      : undefined;
    const conditions: Prisma.ImpoundProcessWhereInput[] = [baseWhere];
    if (exitProcessIds !== undefined) conditions.push({ id: { in: exitProcessIds } });
    if (missingIds !== undefined) conditions.push({ id: { in: [...missingIds] } });
    if (input.withoutActiveAuctionLot === true) conditions.push({ auction_lots: { none: { tenant_id: input.tenantId, status: "PLANNED", withdrawn_at: null } } });
    const activeRestriction = { tenant_id: input.tenantId, valid_from: { lte: new Date() }, valid_to: null };
    const withRestriction = { legal_restrictions: { some: activeRestriction } };
    if (input.restrictionType === "ANY") {
      conditions.push(withRestriction);
    } else if (input.restrictionType !== undefined) {
      conditions.push({ legal_restrictions: { some: { ...activeRestriction, type: input.restrictionType } } });
    }
    const where: Prisma.ImpoundProcessWhereInput = { AND: conditions };
    const selection = input.releaseQueueSearch || input.releaseOwnerOrder
      ? await this.selectReleaseQueuePage(input, where, activeRestriction)
      : undefined;
    const [items, summary] = await Promise.all([
      this.client.impoundProcess.findMany({
        where: selection ? { AND: [where, { id: { in: selection.ids } }] } : where,
        orderBy: buildOrderBy(input),
        take: input.limit,
        skip: selection ? 0 : input.offset,
        include: { financial_institution: { select: { id: true, name: true } }, service_order: { select: { status: true, completed_at: true, completed_by: true } } },
      }),
      selection ? selection.summary : input.includeQueueTotals
        ? this.aggregateReleaseQueue(where, withRestriction)
        : this.client.impoundProcess.count({ where }).then((total) => ({ total })),
    ]);
    const page = { ...summary, limit: input.limit, offset: input.offset };
    const positions = selection ? new Map(selection.ids.map((id, index) => [id, index])) : null;
    const processes = (positions ? items.sort((a, b) => positions.get(a.id)! - positions.get(b.id)!) : items).map(mapProcess);
    if (!input.includeListColumns || processes.length === 0) {
      return { items: processes, ...page };
    }
    const processIds = processes.map((process) => process.id);
    const [releasedAtById, entryCountByIdentity, activeAuctionById, typeNamesById, yardNamesById, exitSummariesById] = await Promise.all([
      this.latestReleasedAt(input.tenantId, processIds),
      this.entryCountsByIdentity(input.tenantId, processes),
      this.activeAuctionEvents(input.tenantId, processIds),
      this.vehicleTypeNames(input.tenantId, processes),
      this.yardNames(input.tenantId, processes),
      this.exitSummariesByProcess(input.tenantId, processIds),
    ]);
    const deliveryById = new Map(items.map((item) => [item.id, mapDelivery(item.service_order)]));
    const rows: ImpoundProcessListRow[] = processes.map((process) => {
      const delivery = deliveryById.get(process.id);
      const releasedAt = releasedAtById.get(process.id);
      const exit = exitSummariesById.get(process.id);
      const auctionLot = activeAuctionById.get(process.id);
      return {
        ...process,
        entryCount: process.identityId === undefined ? 1 : entryCountByIdentity.get(process.identityId) ?? 1,
        vehicleTypeName: process.vehicleTypeId ? typeNamesById.get(process.vehicleTypeId) ?? null : null,
        yardName: process.yardId ? yardNamesById.get(process.yardId) ?? null : null,
        activeAuctionEvent: auctionLot ? { id: auctionLot.id, name: auctionLot.name } : null,
        ...(delivery !== undefined ? { delivery } : {}),
        ...(releasedAt !== undefined ? { releasedAt } : {}),
        ...(exit !== undefined ? { exit, termIssued: exit.termIssued } : {}),
      };
    });
    return { items: rows, ...page };
  }

  private async selectReleaseQueuePage(
    input: ListImpoundProcessInput,
    where: Prisma.ImpoundProcessWhereInput,
    activeRestriction: Prisma.ProcessLegalRestrictionWhereInput,
  ) {
    // A busca inclui o nome já mascarado para o papel e pode atravessar campos adjacentes.
    // Varre apenas as colunas da seleção autorizada e enriquece os dossiês somente na página pedida.
    const batchSize = 250;
    const search = input.releaseQueueSearch;
    const ownerOrder = input.releaseOwnerOrder;
    const ids: string[] = [];
    const orderedOwners: { id: string; name: string }[] = [];
    const groups = new Map<string, { status: string; yardId: string | null; originAuthority: string; count: number }>();
    const restricted = new Map<string, number>();
    let cursor: string | undefined;
    let total = 0;
    for (;;) {
      const rows: {
        id: string; status: string; yard_id: string | null; origin_authority: string; owner_name: string | null;
        vehicle_plate: string | null; vehicle_brand: string | null; vehicle_model: string | null; vehicle_color: string | null;
        removal_document_number: string | null; legal_restrictions?: { id: string }[];
      }[] = await this.client.impoundProcess.findMany({
        where,
        orderBy: buildOrderBy(input),
        take: batchSize,
        ...(cursor === undefined ? {} : { cursor: { id: cursor }, skip: 1 }),
        select: {
          id: true, status: true, yard_id: true, origin_authority: true, owner_name: true,
          vehicle_plate: true, vehicle_brand: true, vehicle_model: true, vehicle_color: true,
          removal_document_number: true,
          ...(input.includeQueueTotals ? { legal_restrictions: { where: activeRestriction, take: 1, select: { id: true } } } : {}),
        },
      });
      for (const row of rows) {
        if (search && !matchesReleaseQueueSearch({
          vehiclePlate: row.vehicle_plate, vehicleBrand: row.vehicle_brand, vehicleModel: row.vehicle_model,
          vehicleColor: row.vehicle_color, ownerName: row.owner_name, removalDocumentNumber: row.removal_document_number,
          originAuthority: row.origin_authority,
        }, search.term, search.personalDataRead)) continue;
        if (ownerOrder) {
          orderedOwners.push({ id: row.id, name: releaseQueueOwnerName(row.owner_name, ownerOrder.personalDataRead) });
        } else if (total >= input.offset && ids.length < input.limit) {
          ids.push(row.id);
        }
        total += 1;
        if (input.includeQueueTotals) {
          const key = JSON.stringify([row.status, row.yard_id, row.origin_authority]);
          const group = groups.get(key) ?? { status: row.status, yardId: row.yard_id, originAuthority: row.origin_authority, count: 0 };
          group.count += 1;
          groups.set(key, group);
          if (row.legal_restrictions?.length) restricted.set(row.status, (restricted.get(row.status) ?? 0) + 1);
        }
      }
      if (rows.length < batchSize) break;
      cursor = rows.at(-1)!.id;
    }
    if (ownerOrder) {
      orderedOwners.sort((a, b) => compareReleaseQueueOwners(a.name, b.name, ownerOrder.descending) || a.id.localeCompare(b.id));
      ids.push(...orderedOwners.slice(input.offset, input.offset + input.limit).map(({ id }) => id));
    }
    return { ids, summary: { total, ...(input.includeQueueTotals ? { queueTotals: releaseQueueTotals([...groups.values()], restricted) } : {}) } };
  }

  private async aggregateReleaseQueue(
    where: Prisma.ImpoundProcessWhereInput,
    withRestriction: Prisma.ImpoundProcessWhereInput,
  ) {
    const [groups, restricted] = await Promise.all([
      this.client.impoundProcess.groupBy({ by: ["status", "yard_id", "origin_authority"], where, _count: { _all: true } }),
      this.client.impoundProcess.groupBy({ by: ["status"], where: { AND: [where, withRestriction] }, _count: { _all: true } }),
    ]);
    const queueTotals = releaseQueueTotals(
      groups.map((row) => ({ status: row.status, yardId: row.yard_id, originAuthority: row.origin_authority, count: row._count._all })),
      new Map(restricted.map((row) => [row.status, row._count._all])),
    );
    return { total: queueTotals.reduce((sum, row) => sum + row.total, 0), queueTotals };
  }

  private async findMatchingExitProcessIds(input: ListImpoundProcessInput): Promise<string[]> {
    const rows = await this.client.$queryRaw<Array<{ process_id: string }>>(Prisma.sql`
      SELECT e.process_id
      FROM process_exits e
      JOIN impound_processes p ON p.tenant_id = e.tenant_id AND p.id = e.process_id
      WHERE e.tenant_id = ${input.tenantId}::uuid
        ${exitPredicatesSql(input)}
    `);
    return rows.map((row) => row.process_id);
  }

  async aggregateExits(input: ImpoundExitAggregateQuery): Promise<ImpoundExitAggregates> {
    type AggregateRow = {
      total: bigint;
      monthly_series: unknown;
      by_destination: unknown;
      by_yard_days: unknown;
      by_court: unknown;
      by_yard: unknown;
      trend_current: bigint;
      trend_previous: bigint;
    };
    const scope = buildImpoundAccessScopeSql(input);
    const judicialOnly = input.exitKinds.length === 1 && input.exitKinds[0] === "JUDICIAL";
    const yardDayBuckets = judicialOnly
      ? Prisma.sql`(VALUES
          ('0_30','0 a 30 dias',1,0,30), ('31_60','31 a 60 dias',2,31,60),
          ('61_90','61 a 90 dias',3,61,90), ('over_90','Mais de 90 dias',4,91,2147483647)
        )`
      : Prisma.sql`(VALUES
          ('0_7','0 a 7 dias',1,0,7), ('8_30','8 a 30 dias',2,8,30), ('31_60','31 a 60 dias',3,31,60),
          ('61_90','61 a 90 dias',4,61,90), ('over_90','Mais de 90 dias',5,91,2147483647)
        )`;
    const rows = await this.client.$queryRaw<AggregateRow[]>(Prisma.sql`
      WITH base AS (
        SELECT e.kind, e.destination_type, e.destination_label, e.court_name, e.exit_at,
               ip.yard_id, COALESCE(y.name, ip.yard_id::text) AS yard_label,
               FLOOR(EXTRACT(EPOCH FROM (e.exit_at - ip.entered_at)) / 86400)::int AS yard_days
        FROM process_exits e
        JOIN impound_processes ip ON ip.tenant_id = e.tenant_id AND ip.id = e.process_id
        LEFT JOIN yards y ON y.tenant_id = ip.tenant_id AND y.id = ip.yard_id
        WHERE e.tenant_id = ${input.tenantId}::uuid
          AND e.kind IN (${Prisma.join(input.exitKinds)})
          AND e.exit_at >= ${input.periodStart}
          AND e.exit_at <= ${endOfBusinessDay(input.periodEnd)}
          ${input.destinationType === undefined ? Prisma.empty : Prisma.sql`AND e.destination_type = ${input.destinationType}`}
          ${input.yardDaysMin === undefined ? Prisma.empty : Prisma.sql`AND FLOOR(EXTRACT(EPOCH FROM (e.exit_at - ip.entered_at)) / 86400)::int >= ${input.yardDaysMin}`}
          ${input.yardDaysMax === undefined ? Prisma.empty : Prisma.sql`AND FLOOR(EXTRACT(EPOCH FROM (e.exit_at - ip.entered_at)) / 86400)::int <= ${input.yardDaysMax}`}
          ${scope}
      ), months AS (
        SELECT generate_series(date_trunc('month', ${input.asOf}::timestamptz) - interval '5 months', date_trunc('month', ${input.asOf}::timestamptz), interval '1 month') AS month
      )
      SELECT
        (SELECT COUNT(*) FROM base) AS total,
        (SELECT COALESCE(jsonb_agg(jsonb_build_object(
          'month', to_char(m.month, 'YYYY-MM'),
          'otherDestinations', (SELECT COUNT(*) FROM base b WHERE b.kind = 'OTHER_DESTINATION' AND b.exit_at >= m.month AND b.exit_at < m.month + interval '1 month'),
          'judicial', (SELECT COUNT(*) FROM base b WHERE b.kind = 'JUDICIAL' AND b.exit_at >= m.month AND b.exit_at < m.month + interval '1 month')
        ) ORDER BY m.month), '[]'::jsonb) FROM months m) AS monthly_series,
        (SELECT COALESCE(jsonb_agg(jsonb_build_object('key', destination_key, 'label', destination_label, 'count', count) ORDER BY destination_key), '[]'::jsonb)
           FROM (SELECT CASE WHEN kind='JUDICIAL' THEN 'JUDICIAL' ELSE destination_type END AS destination_key,
                        MIN(CASE WHEN kind='JUDICIAL' THEN 'Ordem judicial' ELSE destination_label END) AS destination_label,
                        COUNT(*)::int AS count
                 FROM base GROUP BY CASE WHEN kind='JUDICIAL' THEN 'JUDICIAL' ELSE destination_type END) d) AS by_destination,
        (SELECT COALESCE(jsonb_agg(jsonb_build_object('key', bucket, 'label', label, 'count', count) ORDER BY ordinal), '[]'::jsonb)
           FROM (SELECT v.bucket, v.label, v.ordinal, COUNT(b.*)::int AS count FROM ${yardDayBuckets}
             v(bucket,label,ordinal,min_days,max_days) LEFT JOIN base b ON b.yard_days BETWEEN v.min_days AND v.max_days GROUP BY v.bucket,v.label,v.ordinal) yd) AS by_yard_days,
        (SELECT COALESCE(jsonb_agg(jsonb_build_object('key', court_name, 'label', court_name, 'count', count) ORDER BY court_name), '[]'::jsonb)
           FROM (SELECT court_name, COUNT(*)::int AS count FROM base WHERE ${judicialOnly} AND kind='JUDICIAL' AND court_name IS NOT NULL GROUP BY court_name) c) AS by_court,
        (SELECT COALESCE(jsonb_agg(jsonb_build_object('key', yard_id::text, 'label', yard_label, 'count', count) ORDER BY yard_id::text), '[]'::jsonb)
           FROM (SELECT yard_id, MIN(yard_label) AS yard_label, COUNT(*)::int AS count FROM base WHERE yard_id IS NOT NULL GROUP BY yard_id) yb) AS by_yard,
        (SELECT COUNT(*) FROM base WHERE exit_at >= date_trunc('month', ${input.asOf}::timestamptz) AND exit_at <= ${input.asOf}) AS trend_current,
        (SELECT COUNT(*) FROM base WHERE exit_at >= date_trunc('month', ${input.asOf}::timestamptz) - interval '1 month'
          AND exit_at < date_trunc('month', ${input.asOf}::timestamptz)
          AND EXTRACT(day FROM exit_at) <= EXTRACT(day FROM ${input.asOf}::timestamptz)) AS trend_previous
    `);
    const row = rows[0];
    if (!row) throw new Error("Exit aggregate query returned no row.");
    const current = Number(row.trend_current);
    const previous = Number(row.trend_previous);
    const delta = current - previous;
    return {
      total: Number(row.total),
      monthlySeries: row.monthly_series as ImpoundExitAggregates["monthlySeries"],
      byDestination: row.by_destination as ImpoundExitAggregates["byDestination"],
      byYardDays: row.by_yard_days as ImpoundExitAggregates["byYardDays"],
      byCourt: row.by_court as ImpoundExitAggregates["byCourt"],
      byYard: row.by_yard as ImpoundExitAggregates["byYard"],
      trend: { current, previous, delta, direction: delta > 0 ? "up" : delta < 0 ? "down" : "stable" },
      periodStart: input.periodStart,
      periodEnd: input.periodEnd,
    };
  }

  async countAuctionEligibleWithoutLotByVehicleType(input: ListImpoundProcessInput): Promise<Array<{ vehicleTypeId: string | null; name: string | null; count: number }>> {
    const where: Prisma.ImpoundProcessWhereInput = input.withoutActiveAuctionLot === true
      ? { AND: [buildWhere(input), { auction_lots: { none: { tenant_id: input.tenantId, status: "PLANNED", withdrawn_at: null } } }] }
      : buildWhere(input);
    const groups = await this.client.impoundProcess.groupBy({ by: ["vehicle_type_id"], where, _count: { _all: true } });
    const ids = groups.map((group) => group.vehicle_type_id).filter((id): id is string => id !== null);
    const types = ids.length === 0 ? [] : await this.client.vehicleType.findMany({ where: { tenant_id: input.tenantId, id: { in: ids } }, select: { id: true, name: true } });
    const nameById = new Map(types.map((type) => [type.id, type.name] as const));
    return groups.map((group) => ({ vehicleTypeId: group.vehicle_type_id, name: group.vehicle_type_id ? nameById.get(group.vehicle_type_id) ?? null : null, count: group._count._all }));
  }

  async findProcessPlace(process: ImpoundProcess): Promise<ImpoundProcessPlace> {
    const { tenantId, yardId } = process;
    const yardNames = await this.yardNames(tenantId, [process]);
    const typeNames = await this.vehicleTypeNames(tenantId, [process]);
    const spot = yardId
      ? await this.client.yardSpot.findFirst({
          where: { tenant_id: tenantId, current_process_id: process.id, area: { yard_id: yardId } },
          select: { id: true, code: true },
        })
      : null;
    return {
      yardName: yardId ? yardNames.get(yardId) ?? null : null,
      vehicleTypeName: process.vehicleTypeId ? typeNames.get(process.vehicleTypeId) ?? null : null,
      currentSpot: spot,
    };
  }

  async findActiveAuctionLot(tenantId: string, processId: string): Promise<ActiveAuctionLot | null> {
    return (await this.activeAuctionEvents(tenantId, [processId])).get(processId) ?? null;
  }

  private async activeAuctionEvents(tenantId: string, processIds: readonly string[]): Promise<Map<string, ActiveAuctionLot>> {
    const map = new Map<string, ActiveAuctionLot>();
    if (processIds.length === 0) return map;
    const lots = await this.client.auctionLot.findMany({
      where: {
        tenant_id: tenantId,
        process_id: { in: [...processIds] },
        status: "PLANNED",
        withdrawn_at: null,
        event: { tenant_id: tenantId, status: { not: "CANCELLED" } },
      },
      select: { id: true, process_id: true, event: { select: { id: true, name: true } } },
    });
    for (const lot of lots) map.set(lot.process_id, { id: lot.event.id, name: lot.event.name, lotId: lot.id });
    return map;
  }

  private async yardNames(tenantId: string, processes: readonly ImpoundProcess[]): Promise<Map<string, string>> {
    const ids = [...new Set(processes.flatMap((process) => process.yardId ?? []))];
    if (ids.length === 0) return new Map();
    const yards = await this.client.yard.findMany({ where: { tenant_id: tenantId, id: { in: ids } }, select: { id: true, name: true } });
    return new Map(yards.map((yard) => [yard.id, yard.name]));
  }

  private async vehicleTypeNames(tenantId: string, processes: readonly ImpoundProcess[]): Promise<Map<string, string>> {
    const ids = [...new Set(processes.map((process) => process.vehicleTypeId).filter((id): id is string => id !== undefined && id !== null))];
    const map = new Map<string, string>();
    if (ids.length === 0) return map;
    const types = await this.client.vehicleType.findMany({ where: { tenant_id: tenantId, id: { in: ids } }, select: { id: true, name: true } });
    for (const type of types) map.set(type.id, type.name);
    return map;
  }

  async findExitSummary(tenantId: string, processId: string): Promise<ImpoundProcessExitSummary | undefined> {
    return (await this.exitSummariesByProcess(tenantId, [processId])).get(processId);
  }

  // B-LEG-M01-01b — resumo do ato de saída por processo da página (tenant-first). 1 ato final por processo
  // (unique tenant_id,process_id). O DTO aplica a máscara de furto/judicial (A-10/A-11); aqui só o dado do ato.
  private async exitSummariesByProcess(tenantId: string, processIds: readonly string[]): Promise<Map<string, ImpoundProcessExitSummary>> {
    const result = new Map<string, ImpoundProcessExitSummary>();
    if (processIds.length === 0) return result;
    const rows = await this.client.$queryRaw<Array<{
      process_id: string;
      kind: string;
      destination_type: string;
      destination_label: string;
      exit_at: Date;
      reason: string | null;
      court_case_number: string | null;
      court_name: string | null;
      officer_name: string | null;
      order_reference: string | null;
      order_document_id: string | null;
      authorization_document_id: string | null;
      debt_open_amount: Prisma.Decimal | null;
      term_issued: boolean;
    }>>(Prisma.sql`
      SELECT e.process_id, e.kind, e.destination_type, e.destination_label, e.exit_at, e.reason, e.court_case_number,
             e.court_name, e.officer_name, e.order_reference, e.order_document_id, e.authorization_document_id, e.debt_open_amount,
             EXISTS (
               SELECT 1 FROM impound_process_documents d
               WHERE d.tenant_id = ${tenantId}::uuid
                 AND d.process_id = e.process_id
                 AND d.document_type = 'JUDICIAL_RELEASE_TERM'
                 AND d.issued_at IS NOT NULL
             ) AS term_issued
      FROM process_exits e
      WHERE e.tenant_id = ${tenantId}::uuid
        AND e.process_id IN (${Prisma.join(processIds)})
    `);
    for (const row of rows) {
      result.set(row.process_id, {
        kind: row.kind as ImpoundProcessExitSummary["kind"],
        destinationType: row.destination_type as ImpoundProcessExitSummary["destinationType"],
        destinationLabel: row.destination_label,
        exitAt: row.exit_at,
        reason: row.reason ?? undefined,
        courtCaseNumber: row.court_case_number ?? undefined,
        courtName: row.court_name ?? undefined,
        officerName: row.officer_name ?? undefined,
        orderReference: row.order_reference ?? undefined,
        orderDocumentId: row.order_document_id ?? undefined,
        authorizationDocumentId: row.authorization_document_id ?? undefined,
        debtOpenAmount: row.debt_open_amount?.toFixed(2),
        termIssued: row.term_issued,
      });
    }
    return result;
  }

  private async findProcessesMissingRequiredEntryPhotos(
    tenantId: string,
    where: Prisma.ImpoundProcessWhereInput,
  ): Promise<readonly string[]> {
    const candidates = await this.client.impoundProcess.findMany({
      where,
      select: { id: true, profile_id: true, vehicle_type: { select: { name: true, category: true } } },
    });
    if (candidates.length === 0) return [];

    const processIds = candidates.map((process) => process.id);
    const profileIds = [...new Set(candidates.map((process) => process.profile_id))];
    const [inspections, profiles] = await Promise.all([
      this.client.intakeInspection.findMany({
        where: { tenant_id: tenantId, process_id: { in: processIds } },
        select: { id: true, process_id: true },
      }),
      this.client.jurisdictionProfile.findMany({
        where: { tenant_id: tenantId, id: { in: profileIds } },
        select: { id: true, required_photo_sets: true },
      }),
    ]);
    const inspectionByProcess = new Map(inspections.map((inspection) => [inspection.process_id, inspection]));
    const inspectionIds = inspections.map((inspection) => inspection.id);
    const attachments = inspectionIds.length === 0
      ? []
      : await this.client.attachment.findMany({
          where: {
            tenant_id: tenantId,
            entity_type: "impound_intake_inspection",
            entity_id: { in: inspectionIds },
            status: "stored",
            deleted_at: null,
          },
          select: { entity_id: true, metadata: true },
        });
    const requiredByProfile = new Map(
      profiles.map((profile) => [profile.id, normalizeRequiredSets(profile.required_photo_sets)]),
    );
    const storedByInspection = new Map<string, Set<string>>();
    for (const attachment of attachments) {
      if (photoStageFromMetadata(attachment.metadata) !== "ENTRY") continue;
      const stored = storedByInspection.get(attachment.entity_id) ?? new Set<string>();
      stored.add(photoPositionFromMetadata(attachment.metadata));
      storedByInspection.set(attachment.entity_id, stored);
    }
    return candidates
      .filter((process) => {
        const inspection = inspectionByProcess.get(process.id);
        if (!inspection) return true;
        const required = resolveRequiredPhotoSets(requiredByProfile.get(process.profile_id), process.vehicle_type ? resolveYardVehicleInspectionType(process.vehicle_type) : undefined);
        const stored = storedByInspection.get(inspection.id) ?? new Set<string>();
        return required.some((position) => !stored.has(position));
      })
      .map((process) => process.id);
  }

  // B-LEG-M01-02 — coluna "Saída": a última released_at consumada de cada processo da página (tenant-first).
  private async latestReleasedAt(tenantId: string, processIds: readonly string[]): Promise<Map<string, Date>> {
    const groups = await this.client.impoundRelease.groupBy({
      by: ["process_id"],
      where: { tenant_id: tenantId, process_id: { in: [...processIds] }, released_at: { not: null } },
      _max: { released_at: true },
    });
    const result = new Map<string, Date>();
    for (const group of groups) {
      if (group._max.released_at) result.set(group.process_id, group._max.released_at);
    }
    return result;
  }

  // B-LEG-M01-02 — coluna "Ent.": quantos processos da MESMA organização têm a mesma identidade de veículo — a mesma
  // ligação do Histórico de Custódias do dossiê (impound.custody-history-prisma.repository.ts). Só as identidades da
  // página entram; identity_id é usado só aqui, nunca sai no DTO.
  private async entryCountsByIdentity(tenantId: string, processes: readonly ImpoundProcess[]): Promise<Map<string, number>> {
    const identityIds = [...new Set(processes.map((process) => process.identityId).filter((id): id is string => id !== undefined))];
    const result = new Map<string, number>();
    if (identityIds.length === 0) return result;
    const groups = await this.client.impoundProcess.groupBy({
      by: ["identity_id"],
      where: { tenant_id: tenantId, identity_id: { in: identityIds } },
      _count: { _all: true },
    });
    for (const group of groups) {
      if (group.identity_id) result.set(group.identity_id, group._count._all);
    }
    return result;
  }

  async readReceptionDocuments(input: ReceptionDocumentScope): Promise<ReceptionDocumentsView> {
    assertReceptionDocumentScope(await this.findProcessById(input.tenantId, input.processId), input);
    const current = await this.findReceptionDocumentConfirmation(input);
    return receptionDocumentsView(current, await this.listReceptionDocumentTypes(input));
  }

  async confirmReceptionDocuments(input: ConfirmReceptionDocuments): Promise<ReceptionDocumentsView> {
    // Transições e remoções de anexos de custódia usam a mesma trava do processo.
    const process = await this.findProcessByIdForUpdate(input.tenantId, input.processId);
    assertReceptionDocumentScope(process, input);
    // B-LEG-M10-03 03d (fix d14appxfix) — quem entregou a OS não confirma a própria recepção: a mesma regra
    // da pendência e da ativação, lida na MESMA transação (completed_by da OS concluída, sob o GUC do tenant).
    if (process.serviceOrderId) {
      const order = await this.client.workOrder.findFirst({
        where: { tenant_id: input.tenantId, id: process.serviceOrderId, status: "completed" },
        select: { completed_by: true },
      });
      assertDistinctReceptionActor(order?.completed_by ?? undefined, input.userId);
    }
    const current = await this.findReceptionDocumentConfirmation(input);
    const next = nextReceptionDocumentConfirmation(input, process, current, await this.listReceptionDocumentTypes(input));
    if (next !== current) {
      const key = { tenant_id: input.tenantId, process_id: input.processId };
      const data = {
        version: next.version,
        checked_at: next.checkedAt,
        checked_by: next.checkedById,
        crlv_paper: next.paper.includes("crlv"),
        trv_paper: next.paper.includes("trv"),
        crlv_present: next.present.includes("crlv"),
        trv_present: next.present.includes("trv"),
      };
      await this.client.receptionDocumentConfirmation.upsert({
        where: { tenant_id_process_id: key },
        create: { ...key, ...data },
        update: data,
      });
      await this.recordReceptionDocumentAudit(input, next);
    }
    return receptionDocumentsView(next, next.present);
  }

  async recordReceptionPending(input: RecordReceptionPendingInput): Promise<void> {
    const process = await this.findProcessByIdForUpdate(input.tenantId, input.processId);
    const reason = receptionPendingReason(process, input);
    if (process?.serviceOrderId) {
      const order = await this.client.workOrder.findFirst({
        where: { tenant_id: input.tenantId, id: process.serviceOrderId, status: "completed" },
        select: { completed_by: true },
      });
      assertDistinctReceptionActor(order?.completed_by ?? undefined, input.actorId);
    }
    await this.client.auditLog.create({
      data: {
        tenant_id: input.tenantId,
        actor_user_id: input.actorId,
        action: RECEPTION_PENDING_ACTION,
        entity: "impound_process",
        entity_id: input.processId,
        metadata: { reason },
        created_at: new Date(),
      },
    });
  }

  async listLatestReceptionPending(tenantId: string, processIds: readonly string[]): Promise<ReadonlyMap<string, ReceptionPending>> {
    if (processIds.length === 0) return new Map();
    const rows = await this.client.$queryRaw<Array<ReceptionPending & { processId: string }>>`
      SELECT DISTINCT ON (audit.entity_id)
             audit.entity_id AS "processId", audit.metadata->>'reason' AS reason,
             actor.name AS "actorName", audit.created_at AS "recordedAt"
      FROM audit_logs audit
      LEFT JOIN users actor ON actor.tenant_id = audit.tenant_id AND actor.id = audit.actor_user_id
      WHERE audit.tenant_id = ${tenantId}::uuid
        AND audit.entity = 'impound_process' AND audit.action = ${RECEPTION_PENDING_ACTION}
        AND audit.entity_id IN (${Prisma.join(processIds)})
      ORDER BY audit.entity_id, audit.created_at DESC, audit.id DESC
    `;
    return new Map(rows.map(({ processId, ...pending }) => [processId, pending]));
  }

  async recordReceptionDocumentAudit(input: ReceptionDocumentScope, confirmation: ReceptionDocumentConfirmation): Promise<void> {
    await this.client.auditLog.create({
      data: {
        tenant_id: input.tenantId,
        actor_user_id: confirmation.checkedById,
        action: "impound.reception_documents_confirmed",
        entity: "impound_process",
        entity_id: input.processId,
        metadata: {
          version: confirmation.version,
          checkedAt: confirmation.checkedAt.toISOString(),
          crlvPresent: confirmation.present.includes("crlv"),
          trvPresent: confirmation.present.includes("trv"),
          paper: [...confirmation.paper],
        },
      },
    });
  }

  private async findReceptionDocumentConfirmation(input: ReceptionDocumentScope): Promise<ReceptionDocumentConfirmation | undefined> {
    const row = await this.client.receptionDocumentConfirmation.findUnique({
      where: { tenant_id_process_id: { tenant_id: input.tenantId, process_id: input.processId } },
    });
    if (!row) return undefined;
    return {
      version: row.version,
      checkedById: row.checked_by,
      checkedAt: row.checked_at,
      paper: RECEPTION_DOCUMENT_TYPES.filter((type) => type === "crlv" ? row.crlv_paper : row.trv_paper),
      present: RECEPTION_DOCUMENT_TYPES.filter((type) => type === "crlv" ? row.crlv_present : row.trv_present),
    };
  }

  private async listReceptionDocumentTypes(input: ReceptionDocumentScope): Promise<string[]> {
    const rows = await this.client.$queryRaw<Array<{ type: string }>>`
      SELECT DISTINCT metadata->>'documentType' AS type
      FROM attachments
      WHERE tenant_id = ${input.tenantId}::uuid AND entity_id = ${input.processId}::uuid
        AND entity_type = ${CUSTODY_DOCUMENT_ENTITY_TYPE} AND status = 'stored' AND deleted_at IS NULL
        AND purge_requested_at IS NULL
        AND metadata->>'documentType' IN (${Prisma.join(RECEPTION_DOCUMENT_TYPES)})
    `;
    return rows.map(({ type }) => type);
  }

  async findProcessById(tenantId: string, processId: string): Promise<ImpoundProcess | undefined> {
    const process = await this.client.impoundProcess.findFirst({ where: { tenant_id: tenantId, id: processId }, include: { financial_institution: { select: { id: true, name: true } } } });
    return process ? mapProcess(process) : undefined;
  }

  async listScopedProcesses(tenantId: string, scope?: { allowedYardIds: readonly string[]; allowedProfileIds: readonly string[]; allowedBranchIds: readonly string[] }): Promise<readonly ImpoundProcessSummary[]> {
    const where: Prisma.ImpoundProcessWhereInput = {
      tenant_id: tenantId,
      ...(scope
        ? {
            AND: [{
              OR: [
                { yard_id: { in: [...scope.allowedYardIds] } },
                { profile_id: { in: [...scope.allowedProfileIds] } },
                ...(scope.allowedBranchIds.length > 0 ? [{ yard: { branch_id: { in: [...scope.allowedBranchIds] } } }] : []),
              ],
            }],
          }
        : {}),
    };
    const rows = await this.client.impoundProcess.findMany({ where, select: { id: true, yard_id: true, profile_id: true, branch_id: true, created_at: true } });
    return rows.map((r) => ({ id: r.id, yardId: r.yard_id ?? undefined, profileId: r.profile_id, branchId: r.branch_id ?? undefined, createdAt: r.created_at }));
  }

  async listLegalRestrictions(tenantId: string, processId: string): Promise<readonly ProcessLegalRestriction[]> {
    const rows = await this.client.processLegalRestriction.findMany({
      where: { tenant_id: tenantId, process_id: processId }, orderBy: [{ created_at: "asc" }, { id: "asc" }],
    });
    return rows.map(mapLegalRestriction);
  }

  async listActiveLegalRestrictions(tenantId: string, processIds: readonly string[]): Promise<readonly ProcessLegalRestriction[]> {
    if (processIds.length === 0) return [];
    const rows = await this.client.processLegalRestriction.findMany({
      where: { tenant_id: tenantId, process_id: { in: [...processIds] }, valid_from: { lte: new Date() }, valid_to: null },
      orderBy: [{ created_at: "asc" }, { id: "asc" }],
    });
    return rows.map(mapLegalRestriction);
  }

  async createLegalRestriction(input: CreateLegalRestrictionInput): Promise<ProcessLegalRestriction> {
    const row = await this.client.processLegalRestriction.create({ data: {
      tenant_id: input.tenantId, process_id: input.processId, type: input.type, reason: input.reason,
      origin: input.origin, valid_from: input.validFrom, case_number: input.caseNumber ?? null,
      legacy_block_code: input.legacyBlockCode ?? null, created_by: input.createdBy ?? null,
      updated_by: input.createdBy ?? null,
    } });
    await this.client.auditLog.create({ data: {
      tenant_id: input.tenantId, actor_user_id: input.createdBy ?? null,
      action: "impound.legal_restriction.created", entity: "process_legal_restriction", entity_id: row.id,
      metadata: { type: input.type, origin: input.origin },
    } });
    await enqueueAuctionLotRestrictionNotice(this.client, {
      tenantId: input.tenantId, processId: input.processId, restrictionId: row.id, type: input.type,
    });
    return mapLegalRestriction(row);
  }

  // Encerramento/correção SEM delete físico (§1.2). O UPDATE carrega `valid_to: null` no predicado quando há
  // baixa: encerramento concorrente não atravessa (count 0 -> 409). Auditoria só com ID opaco, tipo e origem —
  // nunca motivo livre nem número de processo (A9/T-11).
  async updateLegalRestriction(input: UpdateLegalRestrictionInput): Promise<ProcessLegalRestriction | undefined> {
    const current = await this.client.processLegalRestriction.findFirst({
      where: { id: input.restrictionId, tenant_id: input.tenantId, process_id: input.processId },
    });
    if (!current) return undefined;
    if (input.validTo !== undefined) {
      if (current.valid_to) {
        throw new ImpoundError(409, "IMPOUND_CONFLICT", "restriction_closed", "A restrição já está encerrada.");
      }
      if (input.validTo < current.valid_from) {
        throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_validity", "O encerramento antecede o início da vigência.");
      }
    }
    const updated = await this.client.processLegalRestriction.updateMany({
      where: {
        id: input.restrictionId,
        tenant_id: input.tenantId,
        process_id: input.processId,
        ...(input.validTo === undefined ? {} : { valid_to: null }),
      },
      data: {
        ...(input.reason === undefined ? {} : { reason: input.reason }),
        ...(input.validTo === undefined ? {} : { valid_to: input.validTo }),
        ...(input.closureReason === undefined ? {} : { closure_reason: input.closureReason }),
        updated_by: input.updatedBy,
      },
    });
    if (updated.count === 0) {
      throw new ImpoundError(409, "IMPOUND_CONFLICT", "restriction_closed", "A restrição já está encerrada.");
    }
    const row = await this.client.processLegalRestriction.findFirstOrThrow({
      where: { id: input.restrictionId, tenant_id: input.tenantId, process_id: input.processId },
    });
    await this.client.auditLog.create({ data: {
      tenant_id: input.tenantId, actor_user_id: input.updatedBy,
      action: input.validTo === undefined ? "impound.legal_restriction.updated" : "impound.legal_restriction.closed",
      entity: "process_legal_restriction", entity_id: row.id,
      metadata: { type: row.type, origin: row.origin, closed: input.validTo !== undefined },
    } });
    if (input.validTo !== undefined && row.type === "BLOCK") {
      await enqueueAuctionLotRestrictionNotice(this.client, {
        tenantId: input.tenantId, processId: input.processId, restrictionId: row.id, type: row.type, phase: "ended",
      });
    }
    return mapLegalRestriction(row);
  }

  async getOperationalProfile(tenantId: string, processId: string): Promise<ProcessOperationalProfile | undefined> {
    const row = await this.client.processOperationalProfile.findFirst({ where: { tenant_id: tenantId, process_id: processId } });
    return row ? mapOperationalProfile(row) : undefined;
  }

  async upsertOperationalProfile(input: UpsertOperationalProfileInput): Promise<ProcessOperationalProfile> {
    const row = await this.client.processOperationalProfile.upsert({
      where: { tenant_id_process_id: { tenant_id: input.tenantId, process_id: input.processId } },
      create: { tenant_id: input.tenantId, process_id: input.processId,
        removal_km: input.removalKm ?? null, removal_platform_type: input.removalPlatformType ?? null,
        created_by: input.updatedBy, updated_by: input.updatedBy },
      update: { removal_km: input.removalKm, removal_platform_type: input.removalPlatformType,
        updated_by: input.updatedBy },
    });
    await this.client.auditLog.create({ data: {
      tenant_id: input.tenantId, actor_user_id: input.updatedBy,
      action: "impound.operational_profile.updated", entity: "process_operational_profile", entity_id: row.id,
      metadata: {},
    } });
    return mapOperationalProfile(row);
  }

  // Ω5P PR-16 — read-port do owner-portal: a passagem ABERTA da placa; sem aberta, a de entrada mais recente (índice
  // tenant_id,vehicle_plate; uma placa tem poucas passagens, e a ordem é a mesma função do repositório em memória). RLS
  // (wrapper) garante o tenant vinculado; o 2º fator (Renavam) é confrontado em tempo constante FORA do banco.
  async findLatestByPlate(tenantId: string, plate: string): Promise<ImpoundProcess | undefined> {
    const include = { financial_institution: { select: { id: true, name: true } } } as const;
    const open = await this.client.impoundProcess.findMany({
      where: { tenant_id: tenantId, vehicle_plate: plate, voided_at: null, status: { notIn: [...PLATE_LOOKUP_FINAL_STATUSES] } },
      include,
    });
    const passages = open.length > 0
      ? open
      : await this.client.impoundProcess.findMany({ where: { tenant_id: tenantId, vehicle_plate: plate, voided_at: null }, include });
    return pickPlatePassage(passages.map(mapProcess));
  }

  // VOLTA conf-pr676-seg-7-559 (AT-01) — leitura do processo SOB a trava (FOR UPDATE), para a unidade de trabalho da
  // correção da entrada: a entrada anterior e o "nada mudou" vêm daqui, não de um retrato anterior à trava.
  async findProcessByIdForUpdate(tenantId: string, processId: string): Promise<ImpoundProcess | undefined> {
    const locked = await this.lockProcess(tenantId, processId);
    if (!locked) return undefined;
    return this.findProcessById(tenantId, processId);
  }

  async updateProcess(input: UpdateImpoundProcessInput): Promise<ImpoundProcess | undefined> {
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) return undefined;
    if (input.checkRemovalParties) await input.checkRemovalParties(this.client as Prisma.TransactionClient, await this.findProcessById(input.tenantId, input.processId));
    try {
      await this.client.impoundProcess.updateMany({
        where: { tenant_id: input.tenantId, id: input.processId },
        data: compact({
          vehicle_plate: input.vehiclePlate,
          vehicle_chassis: input.vehicleChassis,
          vehicle_renavam: input.vehicleRenavam,
          vehicle_brand: input.vehicleBrand,
          vehicle_model: input.vehicleModel,
          vehicle_color: input.vehicleColor,
          vehicle_year: input.vehicleYear,
          vehicle_category: input.vehicleCategory,
          vehicle_type_id: input.vehicleTypeId,
          removal_document_number: input.removalDocumentNumber,
          driver_name: input.driverName,
          owner_name: input.ownerName,
          owner_postal_code: input.ownerPostalCode,
          owner_street: input.ownerStreet,
          owner_number: input.ownerNumber,
          owner_complement: input.ownerComplement,
          owner_neighborhood: input.ownerNeighborhood,
          owner_city: input.ownerCity,
          owner_state: input.ownerState,
          owner_ibge: input.ownerIbge,
          entered_at: input.enteredAt,
          // Data presa vazia é NULO gravado, nunca campo omitido (`compact` só tira undefined).
          billing_entry_locked_at: input.billingEntryLock === null ? null : input.billingEntryLock?.lockedAt,
          billing_entered_at: input.billingEntryLock === null ? null : input.billingEntryLock?.enteredAt,
          origin_agent_name: input.originAgentName,
          authority_case_number: input.authorityCaseNumber,
          incident_report_number: input.incidentReportNumber,
          legal_basis: input.legalBasis,
          financial_institution_id: input.financialInstitutionId,
          supplier_id: input.supplierId,
          tow_driver_id: input.towDriverId,
          authority_credential_id: input.authorityCredentialId,
          updated_by: input.updatedBy,
        }),
      });
      return (await this.insertEventTx(
        input.tenantId,
        input.processId,
        locked.custody_seq_head,
        locked.custody_hash_head,
        input.event,
      )).process;
    } catch (error) {
      throw translateImpoundError(error);
    }
  }

  async createLateEntryGrant(input: CreateLateEntryGrantInput): Promise<LateEntryGrant> {
    const validOn = new Date(`${input.validOn}T00:00:00.000Z`);
    try {
      // SEG-1 (VOLTA) — a reemissão no MESMO dia preserva o aprovador e o motivo ORIGINAIS (paridade com o
      // repositório de memória): o update é vazio, o upsert só cria quando não existe.
      const row = await this.client.impoundLateEntryGrant.upsert({
        where: { tenant_id_requester_user_id_scope_valid_on: { tenant_id: input.tenantId, requester_user_id: input.requesterUserId, scope: input.scope, valid_on: validOn } },
        update: {},
        create: { tenant_id: input.tenantId, requester_user_id: input.requesterUserId, approver_user_id: input.approverUserId, scope: input.scope, reason: input.reason, valid_on: validOn },
      });
      return { id: row.id, tenantId: row.tenant_id, requesterUserId: row.requester_user_id, approverUserId: row.approver_user_id, scope: "impound_entry", reason: row.reason, validOn: row.valid_on.toISOString().slice(0, 10), createdAt: row.created_at };
    } catch (error) {
      throw translateImpoundError(error);
    }
  }

  async findLateEntryGrant(tenantId: string, requesterUserId: string, scope: "impound_entry", validOn: string): Promise<LateEntryGrant | undefined> {
    const row = await this.client.impoundLateEntryGrant.findUnique({
      where: { tenant_id_requester_user_id_scope_valid_on: { tenant_id: tenantId, requester_user_id: requesterUserId, scope, valid_on: new Date(`${validOn}T00:00:00.000Z`) } },
    });
    return row ? { id: row.id, tenantId: row.tenant_id, requesterUserId: row.requester_user_id, approverUserId: row.approver_user_id, scope: "impound_entry", reason: row.reason, validOn: row.valid_on.toISOString().slice(0, 10), createdAt: row.created_at } : undefined;
  }

  async listEvents(tenantId: string, processId: string): Promise<readonly CustodyEvent[]> {
    const rows = await this.client.custodyEvent.findMany({
      where: { tenant_id: tenantId, process_id: processId },
      orderBy: [{ seq: "asc" }],
    });
    return rows.map(mapEvent);
  }

  async listApprovalUndos(tenantId: string, processId: string): Promise<readonly ApprovalUndoDetail[]> {
    const rows = await this.client.releaseInternalApprovalUndo.findMany({
      where: { tenant_id: tenantId, release: { process_id: processId } },
      orderBy: [{ undone_at: "asc" }, { id: "asc" }],
      select: {
        id: true, approved_at: true, authority_reference: true, same_person_reason: true, undone_at: true, reason: true,
        approver: { select: { name: true } },
        undoer: { select: { name: true } },
        document: { select: { metadata: true, uploaded_at: true } },
      },
    });
    return rows.map((row) => {
      const documentType = (row.document?.metadata as { documentType?: unknown } | null | undefined)?.documentType;
      return {
        undoId: row.id,
        approvedByName: row.approver?.name,
        approvedAt: row.approved_at,
        authorityReference: row.authority_reference ?? undefined,
        documentType: typeof documentType === "string" ? documentType : undefined,
        documentUploadedAt: row.document?.uploaded_at,
        samePersonReason: row.same_person_reason ?? undefined,
        undoneByName: row.undoer.name,
        undoneAt: row.undone_at,
        reason: row.reason,
      };
    });
  }

  // Trilha do cross-anchor no store INDEPENDENTE audit_logs (§allowlist: só seq/hash do metadata — sem PII). O
  // filtro por action+entity+processId isola os anchors de append deste processo. Reconciliado no verifyChain.
  async listAuditAnchors(tenantId: string, processId: string): Promise<readonly CrossAnchor[]> {
    const rows = await this.client.$queryRaw<Array<{ seq: number; hash: string }>>`
      SELECT (metadata->>'seq')::int AS seq, metadata->>'hash' AS hash
      FROM audit_logs
      WHERE tenant_id = ${tenantId}::uuid
        AND action = 'impound.custody_event.appended'
        AND entity = 'custody_event'
        AND metadata->>'processId' = ${processId}
      ORDER BY (metadata->>'seq')::int ASC
    `;
    return rows.map((row) => ({ seq: Number(row.seq), hash: row.hash }));
  }

  async applyTransition(input: ApplyTransitionInput): Promise<ImpoundProcess> {
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    // O vínculo de OS altera a cadeia sem mudar o status. No recebimento, valide a versão sob a mesma trava.
    const versionChanged = input.expectedCustodySeq !== undefined && locked.custody_seq_head !== input.expectedCustodySeq;
    if (locked.status !== input.expectedFrom || versionChanged) {
      throw new ImpoundError(409, "IMPOUND_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    }
    await assertPhysicalExitAllowedTx(this.client, { tenantId: input.tenantId, processId: input.processId, from: { status: locked.status as ImpoundStatus, yardId: locked.yard_id }, to: { status: input.to } }, this.transfers); // renajud transition prisma
    if (locked.status === "JUDICIAL_HOLD") await this.assertNoActiveExitHold(input.tenantId, input.processId);
    const enteredAt = input.setEnteredAt && !locked.entered_at
      ? (locked.declared_entered_at ?? await this.arrivalEnteredAt(input.tenantId, input.processId, input.event.occurredAt))
      : undefined;
    await this.client.impoundProcess.update({
      where: { id: input.processId },
      data: compact({
        status: input.to,
        entered_at: enteredAt,
        frozen_at: input.setFrozenAt ? input.freezeAt ?? input.event.occurredAt : undefined,
        seal_number: input.sealNumber,
      }),
    });
    const result = await this.insertEventTx(
      input.tenantId,
      input.processId,
      locked.custody_seq_head,
      locked.custody_hash_head,
      input.event,
    );
    let current = result.process;
    if (input.sealNumber) {
      const sealed = await this.insertEventTx(
        input.tenantId, input.processId, current.custodySeqHead, current.custodyHashHead ?? null,
        { type: "SEAL", payload: { sealNumber: input.sealNumber }, occurredAt: input.event.occurredAt, actorId: input.event.actorId },
      );
      current = sealed.process;
    }
    // Ω5P PR-20 — captura de interop na MESMA tx do append (I2): falha de qualquer passo → rollback de AMBOS
    // (o outbox nunca fica sem o CustodyEvent de origem, e vice-versa). SÓ captura — nunca chama Sivec real.
    if (OUTBOX_MILESTONE_STATUSES.has(input.to)) {
      await appendOutboxEventTx(this.client, {
        tenantId: input.tenantId,
        processId: input.processId,
        eventType: `STATUS_CHANGE_${input.to}`,
        payload: buildOutboxPayloadFromCustodyEvent(result.event),
        occurredAt: input.event.occurredAt,
      });
    }
    return current;
  }

  /** Sem data declarada, a entrada é a chegada. No retorno, nunca antes do dia seguinte à saída: aquele dia a origem já cobrou. */
  private async arrivalEnteredAt(tenantId: string, processId: string, arrivalAt: Date): Promise<Date> {
    const reentry = await this.client.impoundReentry.findFirst({
      where: { tenant_id: tenantId, new_process_id: processId },
      select: { declared_entered_at: true },
    });
    const entryFloor = reentry?.declared_entered_at;
    const enteredAt = entryFloor && entryFloor > arrivalAt ? entryFloor : arrivalAt;
    return enteredAt;
  }

  async linkServiceOrder(input: ServiceOrderLinkInput): Promise<ServiceOrderLinkResult> {
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) throw serviceOrderLinkNotFound();
    const orders = await this.client.$queryRaw<Array<{ id: string; yard_id: string | null; status: string; service_catalog_id: string | null }>>`
      SELECT id, yard_id, status, service_catalog_id FROM work_orders
      WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.serviceOrderId}::uuid FOR UPDATE
    `;
    const order = orders[0];
    if (!order) throw serviceOrderLinkNotFound();
    const scope = await readEffectiveReachInTx(this.client as Prisma.TransactionClient, {
      tenantId: input.tenantId,
      userId: input.actorId,
    });
    if (!canAccessRequiredYard(scope, locked.yard_id) || !canAccessRequiredYard(scope, order.yard_id)) throw serviceOrderLinkNotFound();
    if (order.yard_id && order.yard_id !== locked.yard_id) throw serviceOrderLinkConflict("yard_mismatch");
    const process = await this.client.impoundProcess.findFirst({ where: { tenant_id: input.tenantId, id: input.processId } });
    if (!process) throw serviceOrderLinkNotFound();
    const other = await this.client.impoundProcess.findFirst({ where: { tenant_id: input.tenantId, service_order_id: input.serviceOrderId, id: { not: input.processId } }, select: { id: true } });
    if (other) throw serviceOrderLinkConflict("service_order_already_linked");
    if (process.service_order_id && process.service_order_id !== input.serviceOrderId) throw serviceOrderLinkConflict("process_already_linked");
    const catalog = order.service_catalog_id ? await this.client.serviceCatalog.findFirst({ where: { tenant_id: input.tenantId, id: order.service_catalog_id }, select: { custody_profile_id: true } }) : null;
    const decision = validateServiceOrderLink({ scope, process: { yardId: process.yard_id, profileId: process.profile_id, status: process.status, serviceOrderId: process.service_order_id }, order: { yardId: order.yard_id, status: order.status, custodyProfileId: catalog?.custody_profile_id }, usedByOther: false });
    if (decision === "replay") {
      const event = await this.client.custodyEvent.findFirst({ where: { tenant_id: input.tenantId, process_id: input.processId, type: "ADJUSTMENT", AND: [{ payload: { path: ["kind"], equals: "service_order_linked" } }, { payload: { path: ["serviceOrderId"], equals: input.serviceOrderId } }] }, orderBy: { seq: "asc" } });
      return { processId: input.processId, serviceOrderId: input.serviceOrderId, linkedAt: event?.occurred_at ?? process.created_at, linkedBy: event?.actor_id ?? null };
    }
    const now = new Date();
    try {
      await this.client.impoundProcess.updateMany({ where: { tenant_id: input.tenantId, id: input.processId }, data: { service_order_id: input.serviceOrderId } });
    } catch (error) {
      if (isPrismaError(error, "P2002") && errorTarget(error).includes("service_order")) throw serviceOrderLinkConflict("service_order_already_linked");
      throw error;
    }
    await this.insertEventTx(input.tenantId, input.processId, locked.custody_seq_head, locked.custody_hash_head, { type: "ADJUSTMENT", payload: { kind: "service_order_linked", serviceOrderId: input.serviceOrderId }, occurredAt: now, actorId: input.actorId });
    return { processId: input.processId, serviceOrderId: input.serviceOrderId, linkedAt: now, linkedBy: input.actorId };
  }

  // B-LEG-M10-03 (03a-B) — opções de OS elegível para o vínculo. Leitura sem lock: a garantia de corrida continua
  // no PUT (lock + validação transacional + índice único). A elegibilidade de cada candidata é decidida pela MESMA
  // função validateServiceOrderLink do PUT (decisão do dono 27/12 15:29); o SQL só estreita o conjunto de
  // candidatas com condições que a própria função imporia (status concluído, pátio do processo ou nulo).
  async listServiceOrderLinkOptions(input: ServiceOrderLinkOptionsInput): Promise<ServiceOrderLinkOptionsPage> {
    const process = await this.client.impoundProcess.findFirst({
      where: { tenant_id: input.tenantId, id: input.processId },
      select: { id: true, yard_id: true, profile_id: true, status: true, service_order_id: true },
    });
    if (!process) throw serviceOrderLinkNotFound();
    const scope = await readEffectiveReachInTx(this.client as Prisma.TransactionClient, {
      tenantId: input.tenantId,
      userId: input.actorId,
    });
    // O mesmo recorte do PUT: processo fora do alcance do ator é recurso inexistente.
    if (!canAccessRequiredYard(scope, process.yard_id)) throw serviceOrderLinkNotFound();
    // Processo já vinculado: o PUT só aceitaria replay da mesma OS; não há opção de vínculo novo.
    if (process.service_order_id) return { items: [], total: 0 };
    const rows = await this.client.$queryRaw<Array<{ id: string; code: string; completed_at: Date | null; plate: unknown; yard_id: string | null; status: string; custody_profile_id: string | null; used_by_other: boolean }>>`
      SELECT wo.id, wo.code, wo.completed_at, wo.service_details -> 'plate' AS plate, wo.yard_id, wo.status, sc.custody_profile_id,
        EXISTS (
          SELECT 1 FROM impound_processes ip
          WHERE ip.tenant_id = wo.tenant_id AND ip.service_order_id = wo.id AND ip.id <> ${process.id}::uuid
        ) AS used_by_other
      FROM work_orders wo
      LEFT JOIN service_catalog sc ON sc.tenant_id = wo.tenant_id AND sc.id = wo.service_catalog_id
      WHERE wo.tenant_id = ${input.tenantId}::uuid
        AND wo.status = 'completed'
        AND (wo.yard_id IS NULL OR wo.yard_id = ${process.yard_id}::uuid)
    `;
    // Sem teto no SQL: um LIMIT aqui cortaria antes da elegibilidade e da busca, e esconderia OS antigas. A linha é curta.
    return pageServiceOrderLinkOptions(
      { ...input, scope, process: { yardId: process.yard_id, profileId: process.profile_id, status: process.status, serviceOrderId: process.service_order_id } },
      rows.map((row) => ({
        order: { yardId: row.yard_id, status: row.status, custodyProfileId: row.custody_profile_id },
        usedByOther: row.used_by_other,
        option: { id: row.id, code: row.code, vehicleLabel: serviceOrderLinkOptionLabel({ plate: row.plate }), completedAt: row.completed_at ?? null },
      })),
    );
  }

  async appendEvent(input: AppendEventInput): Promise<AppendEventResult> {
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    return this.insertEventTx(input.tenantId, input.processId, locked.custody_seq_head, locked.custody_hash_head, input.event);
  }

  appendLegacyImportEventOnce(input: Parameters<typeof appendLegacyImportEventOnce>[1]) {
    return appendLegacyImportEventOnce(this.client, input);
  }

  private lockProcess(tenantId: string, processId: string): Promise<LockedProcessRow | undefined> {
    return lockCustodyProcessTx(this.client, tenantId, processId);
  }

  private async insertEventTx(
    tenantId: string,
    processId: string,
    headSeq: number,
    headHash: string | null,
    draft: CustodyEventDraft,
  ): Promise<AppendEventResult> {
    const { process, event } = await insertCustodyEventTx(this.client, tenantId, processId, headSeq, headHash, draft);
    return { process: mapProcess(process), event };
  }

  // ── PR-06: vistoria de recepção (I3) ──────────────────────────────────────────────────────────────────────
  async findInspectionByProcess(tenantId: string, processId: string): Promise<IntakeInspection | undefined> {
    const row = await this.client.intakeInspection.findFirst({ where: { tenant_id: tenantId, process_id: processId } });
    return row ? mapInspection(row) : undefined;
  }

  async upsertInspection(input: UpsertIntakeInspectionInput): Promise<IntakeInspection> {
    const entryInsertInspectedAt = input.inspectedAt ?? new Date();
    const signatureStatus = input.signatureStatus ?? "ABSENT";
    let inspectionId = await this.lockIntakeInspectionId(input.tenantId, input.processId);
    let inspection: IntakeInspection;
    try {
      if (!inspectionId) {
        const inserted = await this.client.$queryRaw<Array<{ id: string }>>`
          INSERT INTO impound_intake_inspections (
            tenant_id, process_id, inspected_at, agent_name, bodywork_state, paint_state, tires_state,
            internal_objects, missing_equipment, odometer_km, door_count, manufacture_year, plate_condition,
            fuel_type, fuel_quantity, has_key, observations, signer_name, signature_status,
            signed_at, created_by, updated_by
          ) VALUES (
            ${input.tenantId}::uuid, ${input.processId}::uuid, ${entryInsertInspectedAt}::timestamptz,
            ${input.agentName ?? null}, ${input.bodyworkState ?? null}, ${input.paintState ?? null},
            ${input.tiresState ?? null}, ${input.internalObjects ?? null}, ${input.missingEquipment ?? null},
            ${input.odometerKm ?? null}::numeric, ${input.doorCount ?? null}::int, ${input.manufactureYear ?? null}::int,
            ${input.plateCondition ?? null}, ${input.fuelType ?? null},
            ${input.fuelQuantity ?? null}::numeric, ${input.hasKey ?? null}::boolean,
            ${input.observations ?? null}, ${input.signerName ?? null},
            ${signatureStatus}, ${input.signedAt ?? null}::timestamptz, ${input.actorId ?? null}::uuid,
            ${input.actorId ?? null}::uuid
          )
          ON CONFLICT (tenant_id, process_id) DO NOTHING
          RETURNING id
        `;
        inspectionId = inserted[0]?.id;
        if (!inspectionId) {
          inspectionId = await this.lockIntakeInspectionId(input.tenantId, input.processId);
        }
      }

      const currentRow = await this.client.intakeInspection.findUniqueOrThrow({ where: { id: inspectionId! } });
      // B-LEG-M02-10b — a vistoria CONCLUÍDA não se sobrescreve pelo PUT: a correção é por versão nova.
      if (currentRow.completed_at) throw inspectionAlreadyCompletedError();

      // B-LEG-M10-04b — o curto-circuito de A-11 roda ANTES da comparação de revisão e SÓ para linha aberta.
      const current = mapInspection(currentRow);
      const enforceDraftRevision = input.expectedDraftRevision !== undefined;
      const expectedDraftRevision = input.expectedDraftRevision;
      if (enforceDraftRevision) {
        if (entryDraftContentMatches(current, input)) {
          return current;
        }
      }
      if (expectedDraftRevision !== undefined) {
        if (expectedDraftRevision !== entryDraftRevision(current)) {
          throw new ImpoundError(409, "IMPOUND_CONFLICT", "entry_draft_conflict", "O rascunho mudou desde a captura; recarregue antes de salvar.");
        }
      }
      const guarded = await this.client.intakeInspection.updateMany({
        where: { id: current.id, completed_at: null },
        data: compact({
          inspected_at: input.inspectedAt,
          agent_name: input.agentName,
          bodywork_state: input.bodyworkState,
          paint_state: input.paintState,
          tires_state: input.tiresState,
          internal_objects: input.internalObjects,
          missing_equipment: input.missingEquipment,
          odometer_km: input.odometerKm,
          // B-LEG-M02-13a — Ficha de Avaliação (compact: undefined não entra no UPDATE).
          door_count: input.doorCount,
          manufacture_year: input.manufactureYear,
          plate_condition: input.plateCondition,
          fuel_type: input.fuelType,
          fuel_quantity: input.fuelQuantity,
          has_key: input.hasKey,
          observations: input.observations,
          signer_name: input.signerName,
          signature_status: input.signatureStatus,
          signed_at: input.signedAt,
          updated_by: input.actorId,
        }),
      });
      if (guarded.count !== 1) throw inspectionAlreadyCompletedError();
      const updated = await this.client.intakeInspection.findUniqueOrThrow({ where: { id: current.id } });
      inspection = mapInspection(updated);
    } catch (error) {
      throw translateImpoundError(error);
    }
    // Ω-VID PR-05 FIX-JUNTA (D-Ω-VID-05-SEED) — se a vistoria trouxe uma placa CONFIRMADA, reconcilia
    // ImpoundProcess.identity_id NA MESMA tx RLS (this.client já é a tx do RlsPrismaImpoundRepository).
    if (input.confirmedPlateKey) {
      await this.reconcileIdentityFromConfirmedPlate(input.tenantId, input.processId, input.confirmedPlateKey, input.actorId);
    }
    return inspection;
  }

  private async lockIntakeInspectionId(tenantId: string, processId: string): Promise<string | undefined> {
    const rows = await this.client.$queryRaw<Array<{ id: string }>>`
      SELECT id
      FROM impound_intake_inspections
      WHERE tenant_id = ${tenantId}::uuid AND process_id = ${processId}::uuid
      FOR UPDATE
    `;
    return rows[0]?.id;
  }

  // Ω-VID PR-05 FIX-JUNTA (D-Ω-VID-05-SEED) — RE-RESOLVE e RE-APONTA ImpoundProcess.identity_id para a identidade
  // CORRETA da placa CONFIRMADA na vistoria. Fecha o caminho de correção que faltava para a colisão-POR-REUSO:
  // uma placa da OS digitada errada que casa o plate_key de OUTRO veículo (X) fazia o processo de Y ser agregado
  // sob a identidade de X (UMA identidade com processos de DOIS veículos), sem SPLIT possível (nem merge/unmerge
  // nem o banner duplicateCandidates splitam — só a vistoria). Ao confirmar Y na vistoria, o processo de Y sai da
  // identidade de X e vai para a de Y (resolve-ou-cria pela placa confirmada). REUSA o MESMO helper
  // resolveOrCreateByPlateKey do PR-05 (query byte-idêntica ao backfill) sobre this.client → MESMA tx, sem RLS
  // aninhada. Idempotente: re-vistoriar com a mesma placa resolve à mesma identidade ⇒ no-op. NÃO toca a
  // FSM/hash-chain (identity_id é metadado do agregado, fora da cadeia) nem mergeIdentities/unmergeIdentity.
  private async reconcileIdentityFromConfirmedPlate(
    tenantId: string,
    processId: string,
    confirmedPlateKey: string,
    actorId?: string,
  ): Promise<void> {
    const process = await this.client.impoundProcess.findFirst({
      where: { tenant_id: tenantId, id: processId },
      select: { identity_id: true },
    });
    if (!process) return; // o upsert acima já resolveu o processo; guarda defensiva.

    // Resolve-ou-cria a identidade da placa CONFIRMADA (reusa a ATIVA mais antiga da mesma placa, senão funda
    // PROVISIONAL/unidentified=false/plate_key). Standalone helper sobre a MESMA tx (this.client).
    const identityRepo = new PrismaVehicleIdentityRepository(this.client);
    const { id: resolvedIdentityId } = await identityRepo.resolveOrCreateByPlateKey({
      tenantId,
      plateKey: confirmedPlateKey,
      seed: { plateRaw: confirmedPlateKey, createdBy: actorId, updatedBy: actorId },
    });

    // RE-APONTA se a identidade confirmada difere da atual do processo — SPLITA a agregação errada (o processo de
    // Y sai da identidade de X). Se já aponta para a correta (ex.: re-vistoria com a mesma placa) → no-op.
    if (process.identity_id !== resolvedIdentityId) {
      await this.client.impoundProcess.update({
        where: { id: processId },
        data: { identity_id: resolvedIdentityId, updated_by: actorId ?? null },
      });
    }

    // A vistoria é a CONFIRMAÇÃO da identidade: sobe PROVISIONAL → CONFIRMED (satisfaz identity_chk —
    // unidentified=false + plate_key — e canonical_biconditional_chk — canonical NULL). NUNCA toca MERGED nem uma
    // já CONFIRMED (updateMany filtra confidence='PROVISIONAL' ⇒ idempotente). A identidade antiga (semeada errada
    // por reuso) fica como estava (PROVISIONAL); órfã de processos = linha válida, reconciliável.
    await this.client.thirdPartyVehicleIdentity.updateMany({
      where: { tenant_id: tenantId, id: resolvedIdentityId, confidence: "PROVISIONAL" },
      data: { confidence: "CONFIRMED", updated_by: actorId ?? null },
    });
  }

  async addInspectionPhoto(input: AddInspectionPhotoInput): Promise<AddInspectionPhotoResult> {
    const inspection = await this.client.intakeInspection.findFirst({
      where: { tenant_id: input.tenantId, id: input.inspectionId, process_id: input.processId },
    });
    if (!inspection) {
      throw new ImpoundError(404, "IMPOUND_INSPECTION_NOT_FOUND", "inspection_not_found", "Intake inspection was not found for this process.");
    }
    const attachment = await this.client.attachment.create({
      data: {
        tenant_id: input.tenantId,
        entity_type: "impound_intake_inspection",
        entity_id: input.inspectionId,
        file_name: input.fileName ?? null,
        content_type: input.contentType ?? null,
        checksum_sha256: input.checksumSha256 ?? null,
        storage_provider: input.storageProvider ?? null,
        storage_key: input.storageKey ?? null,
        client_action_id: input.clientActionId ?? null,
        file_url: input.fileUrl,
        size_bytes: input.sizeBytes ?? null,
        status: "stored",
        metadata: {
          stage: input.stage,
          position: input.position,
          ...(input.presentationId ? { presentationId: input.presentationId } : {}),
          ...(input.releaseId ? { releaseId: input.releaseId } : {}),
        },
        uploaded_by: input.actorId ?? null,
        created_by: input.actorId ?? null,
      },
    });
    // PHOTO_SET encadeado na MESMA tx (prova hash) — etapa/posição + attachmentId.
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    const { process } = await this.insertEventTx(input.tenantId, input.processId, locked.custody_seq_head, locked.custody_hash_head, {
      type: "PHOTO_SET",
      payload: {
        stage: input.stage,
        position: input.position,
        attachmentId: attachment.id,
        ...(input.presentationId ? { presentationId: input.presentationId } : {}),
      },
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    return {
      photo: {
        id: attachment.id,
        stage: input.stage,
        position: input.position,
        status: attachment.status,
        createdAt: attachment.created_at,
        presentationId: input.presentationId,
        releaseId: input.releaseId,
      },
      process,
    };
  }

  async listInspectionPhotos(tenantId: string, inspectionId: string): Promise<readonly InspectionPhoto[]> {
    const rows = await this.client.attachment.findMany({
      where: { tenant_id: tenantId, entity_type: "impound_intake_inspection", entity_id: inspectionId, status: "stored", deleted_at: null },
      orderBy: [{ created_at: "asc" }],
    });
    return this.enrichInspectionPhotos(tenantId, rows);
  }

  async findInspectionPhotoByClientActionKey(
    tenantId: string,
    inspectionId: string,
    clientActionKey: string,
  ): Promise<InspectionPhotoReplayFacts | undefined> {
    const row = await this.client.attachment.findFirst({
      where: {
        tenant_id: tenantId,
        entity_type: "impound_intake_inspection",
        entity_id: inspectionId,
        client_action_id: clientActionKey,
        deleted_at: null,
      },
      orderBy: [{ created_at: "desc" }],
    });
    if (!row) return undefined;
    return {
      id: row.id,
      stage: (row.metadata as { stage?: PhotoStage } | undefined)?.stage ?? "ENTRY",
      position: (row.metadata as { position?: PhotoPosition } | undefined)?.position ?? "ADDITIONAL_01",
      status: row.status,
      checksumSha256: row.checksum_sha256 ?? undefined,
      sizeBytes: row.size_bytes ?? undefined,
      createdAt: row.created_at,
    };
  }

  async listRepairPhotos(tenantId: string, inspectionId: string, presentationId: string, includeInvalidated = false): Promise<readonly InspectionPhoto[]> {
    const rows = await this.client.attachment.findMany({
      where: {
        tenant_id: tenantId,
        entity_type: "impound_intake_inspection",
        entity_id: inspectionId,
        status: includeInvalidated ? { in: ["stored", "invalidated"] } : "stored",
        deleted_at: null,
        metadata: { path: ["presentationId"], equals: presentationId },
      },
      orderBy: [{ created_at: "asc" }],
    });
    return rows.map((row) => mapInspectionPhoto(row)).filter((photo) => photo.stage === "REPAIRS");
  }

  // vfd-013 — histórico lista stored + invalidated: a foto invalidada some da galeria/contagem, NUNCA do registro.
  async listInspectionPhotosHistory(tenantId: string, inspectionId: string): Promise<readonly InspectionPhoto[]> {
    const rows = await this.client.attachment.findMany({
      where: { tenant_id: tenantId, entity_type: "impound_intake_inspection", entity_id: inspectionId, deleted_at: null },
      orderBy: [{ created_at: "asc" }],
    });
    return this.enrichInspectionPhotos(tenantId, rows);
  }

  private async enrichInspectionPhotos(
    tenantId: string,
    rows: readonly InspectionAttachmentRow[],
  ): Promise<readonly InspectionPhoto[]> {
    const actorIds = new Set<string>();
    const positionsByChecksum = new Map<string, Set<string>>();
    for (const row of rows) {
      if (row.uploaded_by) actorIds.add(row.uploaded_by);
      const invalidatedBy = photoInvalidatedByFromMetadata(row.metadata);
      if (invalidatedBy) actorIds.add(invalidatedBy);
      if (row.status === "stored" && row.checksum_sha256) {
        const positions = positionsByChecksum.get(row.checksum_sha256) ?? new Set<string>();
        positions.add(photoPositionFromMetadata(row.metadata));
        positionsByChecksum.set(row.checksum_sha256, positions);
      }
    }
    const users = actorIds.size === 0
      ? []
      : await this.client.user.findMany({
          where: { tenant_id: tenantId, id: { in: [...actorIds] } },
          select: { id: true, name: true },
        });
    const names = new Map(users.map((user) => [user.id, user.name]));
    return rows.map((row) => {
      const invalidatedBy = photoInvalidatedByFromMetadata(row.metadata);
      return mapInspectionPhoto(row, {
        uploadedByName: row.uploaded_by ? names.get(row.uploaded_by) : undefined,
        invalidatedByName: invalidatedBy ? names.get(invalidatedBy) : undefined,
        duplicate: row.status === "stored" && row.checksum_sha256 !== null
          && (positionsByChecksum.get(row.checksum_sha256)?.size ?? 0) > 1,
      });
    });
  }

  // Ω5P PR-17b — leitura ESTREITA de TODAS as fotos do PROCESSO (via a inspeção única do processo). [] se não há
  // vistoria ainda (nunca lança — o chamador decide o desfecho anti-oráculo).
  async listInspectionPhotosByProcess(tenantId: string, processId: string): Promise<readonly InspectionPhoto[]> {
    const inspection = await this.findInspectionByProcess(tenantId, processId);
    if (!inspection) return [];
    return this.listInspectionPhotos(tenantId, inspection.id);
  }

  // Ω5P PR-17b — Attachment BRUTO de UMA foto — SÓ chamado pelo owner-portal DEPOIS do opaqueRef já validado.
  async getInspectionPhotoAttachment(tenantId: string, processId: string, attachmentId: string, includeInvalidated?: boolean): Promise<InspectionPhotoAttachment | undefined> {
    const inspection = await this.findInspectionByProcess(tenantId, processId);
    if (!inspection) return undefined;
    const row = await this.client.attachment.findFirst({
      where: {
        tenant_id: tenantId,
        id: attachmentId,
        entity_type: "impound_intake_inspection",
        entity_id: inspection.id,
        status: includeInvalidated === true ? { in: ["stored", "invalidated"] } : "stored",
        deleted_at: null,
      },
    });
    if (!row) return undefined;
    return {
      attachmentId: row.id,
      tenantId: row.tenant_id,
      fileName: row.file_name ?? undefined,
      contentType: row.content_type ?? undefined,
      sizeBytes: row.size_bytes ?? undefined,
      storageProvider: row.storage_provider ?? undefined,
      storageKey: row.storage_key ?? undefined,
      status: row.status,
    };
  }

  // vfd-013 — invalidação: status=invalidated + motivo/autor/data no metadata; NUNCA delete físico. O
  // PHOTO_INVALIDATED entra na MESMA tx (append-only). Re-invalidar uma foto já invalidada → 404 (idempotente-para-frente).
  async invalidateInspectionPhoto(input: InvalidateInspectionPhotoInput): Promise<InvalidateInspectionPhotoResult> {
    const inspection = await this.client.intakeInspection.findFirst({
      where: { tenant_id: input.tenantId, id: input.inspectionId, process_id: input.processId },
    });
    if (!inspection) {
      throw new ImpoundError(404, "IMPOUND_INSPECTION_NOT_FOUND", "inspection_not_found", "Intake inspection was not found for this process.");
    }
    const row = await this.client.attachment.findFirst({
      where: {
        tenant_id: input.tenantId,
        id: input.attachmentId,
        entity_type: "impound_intake_inspection",
        entity_id: input.inspectionId,
        status: "stored",
        deleted_at: null,
      },
    });
    if (!row) {
      throw new ImpoundError(404, "IMPOUND_PHOTO_NOT_FOUND", "photo_not_found", "Inspection photo was not found.");
    }
    const metadata = (row.metadata ?? {}) as Record<string, unknown>;
    const updated = await this.client.attachment.update({
      where: { id: row.id },
      data: {
        status: "invalidated",
        metadata: {
          ...metadata,
          invalidatedReason: input.reason,
          invalidatedBy: input.actorId ?? null,
          invalidatedAt: input.occurredAt.toISOString(),
        } as Prisma.InputJsonValue,
      },
    });
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    const { process } = await this.insertEventTx(input.tenantId, input.processId, locked.custody_seq_head, locked.custody_hash_head, {
      type: "PHOTO_INVALIDATED",
      payload: { attachmentId: row.id, reason: input.reason },
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    return {
      photo: mapInspectionPhoto(updated),
      process,
    };
  }

  // B-FECHA-RECEPCAO-TELA (F1a) — concluir é UMA vez só. A linha da vistoria é travada primeiro (a mesma ordem
  // vistoria → processo do salvamento, sem impasse): quem chega depois lê a conclusão já gravada e devolve o
  // mesmo registro, sem trocar data, autor nem encadear outro evento. Os dados mínimos são relidos SOB a trava,
  // porque um salvamento concorrente pode ter apagado um campo entre a conferência do serviço e este ponto.
  async completeInspection(input: CompleteInspectionInput): Promise<CompleteInspectionResult> {
    const inspectionId = await this.lockIntakeInspectionId(input.tenantId, input.processId);
    const process = await this.findProcessById(input.tenantId, input.processId);
    if (!inspectionId) {
      throw new ImpoundError(404, "IMPOUND_INSPECTION_NOT_FOUND", "inspection_not_found", "Intake inspection was not found for this process.");
    }
    if (!process) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    const inspection = mapInspection(await this.client.intakeInspection.findUniqueOrThrow({ where: { id: inspectionId } }));
    if (inspection.completedAt) return { inspection, process };
    if (!hasMinimumIntakeData(inspection)) {
      throw new ImpoundError(409, "IMPOUND_GUARD_FAILED", "reception_inspection_incomplete", "Reception inspection is incomplete: minimum_data_missing.");
    }
    const guarded = await this.client.intakeInspection.updateMany({
      where: { id: inspectionId, completed_at: null },
      data: { completed_at: input.occurredAt, completed_by: input.actorId ?? null, updated_by: input.actorId ?? null },
    });
    if (guarded.count !== 1) throw inspectionAlreadyCompletedError();
    const updated = await this.client.intakeInspection.findUniqueOrThrow({ where: { id: inspectionId } });
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    const { process: withEvent } = await this.insertEventTx(input.tenantId, input.processId, locked.custody_seq_head, locked.custody_hash_head, {
      type: "INSPECTION",
      payload: { inspectionId },
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    return { inspection: mapInspection(updated), process: withEvent };
  }

  // B-LEG-M02-10b — correção da vistoria CONCLUÍDA por versão nova. Tudo sobre o MESMO executor (a tx que o
  // wrapper RLS abre), nesta ordem: trava o processo (FOR UPDATE, serializa correções e appends) → lê a
  // projeção e as versões → confere a versão esperada → materializa a versão 1 se ainda não existir → grava a
  // projeção corrigida → grava a versão nova → encadeia INSPECTION na cadeia hash. Exceção em qualquer passo =
  // rollback de tudo (versão, projeção e evento). Nenhum wrapper Rls* é chamado aqui dentro.
  async correctInspectionVersion(input: CorrectInspectionVersionInput): Promise<CorrectInspectionVersionResult> {
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    const current = await this.client.intakeInspection.findFirst({ where: { tenant_id: input.tenantId, process_id: input.processId } });
    if (!current) {
      throw new ImpoundError(404, "IMPOUND_INSPECTION_NOT_FOUND", "inspection_not_found", "Intake inspection was not found for this process.");
    }
    if (!current.completed_at) {
      throw inspectionNotCompletedError();
    }
    const versions = await this.loadInspectionVersionRows(input.tenantId, input.processId);
    const latest = versions.at(-1);
    assertExpectedInspectionVersion(latest?.version ?? 1, input.expectedVersion);

    const before = mapInspection(current);
    const corrected = applyInspectionCorrection(before, input.patch);
    assertCorrectedInspectionHasMinimumData(corrected);
    const photos = await this.listInspectionPhotos(input.tenantId, current.id);

    let previous = latest ? mapInspectionVersion(latest) : undefined;
    if (!previous) {
      previous = mapInspectionVersion(
        await this.insertInspectionVersionRow({
          tenantId: input.tenantId,
          processId: input.processId,
          inspectionId: current.id,
          version: 1,
          state: "ORIGINAL",
          snapshot: buildInspectionVersionSnapshot(before, photos),
          authorId: current.completed_by ?? undefined,
        }),
      );
    }

    const p = input.patch;
    const projection = await this.client.intakeInspection.update({
      where: { id: current.id },
      data: compact({
        inspected_at: p.inspectedAt,
        agent_name: p.agentName,
        bodywork_state: p.bodyworkState,
        paint_state: p.paintState,
        tires_state: p.tiresState,
        internal_objects: p.internalObjects,
        missing_equipment: p.missingEquipment,
        odometer_km: p.odometerKm,
        // B-LEG-M02-13a — Ficha de Avaliação na projeção da correção (compact: undefined não entra).
        door_count: p.doorCount,
        manufacture_year: p.manufactureYear,
        plate_condition: p.plateCondition,
        fuel_type: p.fuelType,
        fuel_quantity: p.fuelQuantity,
        has_key: p.hasKey,
        observations: p.observations,
        signer_name: p.signerName,
        signature_status: p.signatureStatus,
        signed_at: p.signedAt,
        updated_by: input.actorId,
      }),
    });
    const inspection = mapInspection(projection);

    const version = mapInspectionVersion(
      await this.insertInspectionVersionRow({
        tenantId: input.tenantId,
        processId: input.processId,
        inspectionId: current.id,
        version: previous.version + 1,
        state: "CORRECTION",
        snapshot: buildInspectionVersionSnapshot(inspection, photos),
        reason: input.reason,
        authorId: input.actorId,
        previousVersionId: previous.id,
      }),
    );

    await this.insertEventTx(input.tenantId, input.processId, locked.custody_seq_head, locked.custody_hash_head, {
      type: "INSPECTION",
      payload: { inspectionId: current.id, versionId: version.id, version: version.version },
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    return { inspection, version, previous };
  }

  async listInspectionVersions(tenantId: string, processId: string): Promise<readonly IntakeInspectionVersion[]> {
    const rows = await this.loadInspectionVersionRows(tenantId, processId);
    return rows.map(mapInspectionVersion);
  }

  // Leitura das versões do processo, em ordem. Ponto único (também é a costura da barreira do teste -db).
  async loadInspectionVersionRows(tenantId: string, processId: string): Promise<readonly InspectionVersionRecord[]> {
    return this.client.intakeInspectionVersion.findMany({
      where: { tenant_id: tenantId, process_id: processId },
      orderBy: [{ version: "asc" }],
    });
  }

  private async insertInspectionVersionRow(row: {
    readonly tenantId: string;
    readonly processId: string;
    readonly inspectionId: string;
    readonly version: number;
    readonly state: InspectionVersionState;
    readonly snapshot: InspectionVersionSnapshot;
    readonly reason?: string;
    readonly authorId?: string;
    readonly previousVersionId?: string;
  }): Promise<InspectionVersionRecord> {
    try {
      return await this.client.intakeInspectionVersion.create({
        data: {
          tenant_id: row.tenantId,
          process_id: row.processId,
          inspection_id: row.inspectionId,
          version: row.version,
          state: row.state,
          snapshot: row.snapshot as unknown as Prisma.InputJsonValue,
          reason: row.reason ?? null,
          author_id: row.authorId ?? null,
          previous_version_id: row.previousVersionId ?? null,
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw inspectionVersionStaleError();
      }
      throw translateImpoundError(error);
    }
  }

  // B-LEG-M02-09 — fatos da fila de conferência em LOTE (uma consulta por tabela, nunca uma por processo).
  async listInspectionReviewFacts(tenantId: string, processes: readonly ImpoundProcess[]): Promise<readonly InspectionReviewFacts[]> {
    const own = processes.filter((process) => process.tenantId === tenantId);
    if (own.length === 0) return [];
    const processIds = own.map((process) => process.id);
    const inspections = await this.client.intakeInspection.findMany({ where: { tenant_id: tenantId, process_id: { in: processIds } } });
    const inspectionByProcess = new Map(inspections.map((row) => [row.process_id, mapInspection(row)] as const));
    const inspectionIds = inspections.map((row) => row.id);
    const photoRows = inspectionIds.length === 0
      ? []
      : await this.client.attachment.findMany({
        where: { tenant_id: tenantId, entity_type: "impound_intake_inspection", entity_id: { in: inspectionIds }, status: "stored", deleted_at: null },
        select: { entity_id: true, metadata: true },
      });
    const photosByInspection = new Map<string, { stage: string; position: string }[]>();
    for (const row of photoRows) {
      const list = photosByInspection.get(row.entity_id) ?? [];
      list.push({ stage: photoStageFromMetadata(row.metadata), position: photoPositionFromMetadata(row.metadata) });
      photosByInspection.set(row.entity_id, list);
    }
    const documentRows = await this.client.attachment.findMany({
      where: { tenant_id: tenantId, entity_type: "custody_document", entity_id: { in: processIds }, status: "stored", deleted_at: null, purge_requested_at: null },
      select: { entity_id: true, metadata: true },
    });
    const withRemovalDocument = new Set(
      documentRows
        .filter((row) => row.metadata !== null && typeof row.metadata === "object" && (row.metadata as Record<string, unknown>).documentType === "trv")
        .map((row) => row.entity_id),
    );
    const profileIds = [...new Set(own.map((process) => process.profileId))];
    const profiles = await this.client.jurisdictionProfile.findMany({
      where: { tenant_id: tenantId, id: { in: profileIds } },
      select: { id: true, required_photo_sets: true },
    });
    const requiredByProfile = new Map(profiles.map((row) => [row.id, normalizeRequiredSets(row.required_photo_sets)] as const));
    const yardIds = [...new Set(own.flatMap((process) => (process.yardId ? [process.yardId] : [])))];
    const yards = yardIds.length === 0
      ? []
      : await this.client.yard.findMany({ where: { tenant_id: tenantId, id: { in: yardIds } }, select: { id: true, name: true } });
    const yardName = new Map(yards.map((row) => [row.id, row.name] as const));
    const vehicleTypeIds = [...new Set(own.flatMap((process) => (process.vehicleTypeId ? [process.vehicleTypeId] : [])))];
    const vehicleTypes = vehicleTypeIds.length === 0
      ? []
      : await this.client.vehicleType.findMany({ where: { tenant_id: tenantId, id: { in: vehicleTypeIds } }, select: { id: true, name: true, category: true } });
    const vehicleTypeName = new Map(vehicleTypes.map((row) => [row.id, row] as const));
    return own.map((process) => {
      const inspection = inspectionByProcess.get(process.id);
      const yard = process.yardId ? yardName.get(process.yardId) : undefined;
      const type = process.vehicleTypeId ? vehicleTypeName.get(process.vehicleTypeId) : undefined;
      return {
        processId: process.id,
        ...(inspection ? { inspection } : {}),
        photos: inspection ? photosByInspection.get(inspection.id) ?? [] : [],
        profileRequiredSets: requiredByProfile.get(process.profileId) ?? null,
        hasRemovalDocument: withRemovalDocument.has(process.id),
        ...(yard !== undefined ? { yardName: yard } : {}),
        ...(type !== undefined ? { vehicleTypeName: type.name, vehicleInspectionType: resolveYardVehicleInspectionType(type) } : {}),
      };
    });
  }

  async getIntakeState(tenantId: string, processId: string): Promise<IntakeState | undefined> {
    const process = await this.client.impoundProcess.findFirst({ where: { tenant_id: tenantId, id: processId }, select: { profile_id: true, vehicle_type: { select: { name: true, category: true } } } });
    if (!process) return undefined;
    const inspection = await this.findInspectionByProcess(tenantId, processId);
    const storedSets = inspection
      ? [...new Set((await this.listInspectionPhotos(tenantId, inspection.id))
        .filter((photo) => photo.stage === "ENTRY")
        .map((photo) => photo.position))]
      : [];
    const profile = await this.client.jurisdictionProfile.findFirst({
      where: { tenant_id: tenantId, id: process.profile_id },
      select: { required_photo_sets: true },
    });
    return { inspection, storedSets, profileRequiredSets: normalizeRequiredSets(profile?.required_photo_sets), vehicleInspectionType: process.vehicle_type ? resolveYardVehicleInspectionType(process.vehicle_type) : undefined };
  }

  // ── PR-06: ocupação ATÔMICA (I1 real, cross-módulo) — ordem de lock yard_spot → process (anti-deadlock) ────
  async assignSpotAtomic(input: AssignSpotAtomicInput): Promise<ImpoundProcess> {
    const yard = await this.yardRepository();
    const yardId = (await this.findSpotAccessScope(input.tenantId, input.spotId))?.yardId;
    // Em trajeto o veículo já ocupa a reserva do destino: sem isto a recusa diria "já tem vaga". Quem decide é a conferência sob a trava, abaixo.
    await this.transfers.assertNoOpen(input.tenantId, input.processId);
    // (1) aloca a vaga: lock FOR UPDATE + FREE + FK dura em current_process_id (processo inexistente → rejeita AQUI).
    await yard.allocate({ tenantId: input.tenantId, spotId: input.spotId, processId: input.processId, actorId: input.actorId }).catch(rethrowPhysicalExit); // renajud assign prisma
    // (2) lock do processo + yard_id.
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    // Quem anulava segurava o processo: a vaga não pode nascer ocupada por um anulado.
    if (locked.status === "CANCELLED") throw new ImpoundError(409, "IMPOUND_CONFLICT", "process_voided", "O processo foi anulado e não ocupa vaga.");
    if (locked.status === "TRANSFERRED_OUT") throw new ImpoundError(409, "IMPOUND_CONFLICT", "process_left_yard", "O veículo já saiu do pátio e não ocupa vaga."); // EXITED_TAKES_NO_SPOT
    await this.transfers.assertNoOpen(input.tenantId, input.processId);
    // O gatilho já recusou dentro do módulo de pátio; esta chamada vale se um dia a vaga deixar de ser escrita antes.
    await assertPhysicalExitAllowedTx(this.client, { tenantId: input.tenantId, processId: input.processId, from: { status: locked.status as ImpoundStatus, yardId: locked.yard_id }, to: { yardId } }, this.transfers);
    this.assertYardKept(locked, yardId);
    await this.client.impoundProcess.update({ where: { id: input.processId }, data: compact({ yard_id: yardId, updated_by: input.actorId }) });
    // (3) append SPOT_ASSIGNED — falha aqui rola back a alocação (mesma tx; sem vaga órfã).
    const { process } = await this.insertEventTx(input.tenantId, input.processId, locked.custody_seq_head, locked.custody_hash_head, {
      type: "SPOT_ASSIGNED",
      payload: { spotId: input.spotId },
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    return process;
  }

  async vacateSpotAtomic(input: VacateSpotAtomicInput): Promise<ImpoundProcess> {
    const yard = await this.yardRepository();
    await yard.vacate({ tenantId: input.tenantId, spotId: input.spotId, actorId: input.actorId, expectedProcessId: input.processId });
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    await this.transfers.assertNoOpen(input.tenantId, input.processId);
    const { process } = await this.insertEventTx(input.tenantId, input.processId, locked.custody_seq_head, locked.custody_hash_head, {
      type: "SPOT_MOVED",
      payload: { from: input.spotId, to: null },
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    return process;
  }

  async moveSpotAtomic(input: MoveSpotAtomicInput): Promise<ImpoundProcess> {
    const yard = await this.yardRepository();
    const fromYardId = (await this.findSpotAccessScope(input.tenantId, input.fromSpotId))?.yardId;
    const toYardId = (await this.findSpotAccessScope(input.tenantId, input.toSpotId))?.yardId;
    await yard.move({ tenantId: input.tenantId, fromSpotId: input.fromSpotId, toSpotId: input.toSpotId, actorId: input.actorId, expectedProcessId: input.processId }).catch(rethrowPhysicalExit); // renajud move prisma
    const crossYard = fromYardId !== undefined && toYardId !== undefined && fromYardId !== toYardId;
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    await this.transfers.assertNoOpen(input.tenantId, input.processId);
    // O gatilho já recusou dentro do módulo de pátio; esta chamada vale se um dia a vaga deixar de ser escrita antes.
    await assertPhysicalExitAllowedTx(this.client, { tenantId: input.tenantId, processId: input.processId, from: { status: locked.status as ImpoundStatus, yardId: locked.yard_id }, to: { yardId: toYardId } }, this.transfers);
    this.assertYardKept(locked, toYardId);
    if (crossYard) {
      await this.client.impoundProcess.update({ where: { id: input.processId }, data: compact({ yard_id: toYardId, updated_by: input.actorId }) });
    }
    const { process } = await this.insertEventTx(input.tenantId, input.processId, locked.custody_seq_head, locked.custody_hash_head, {
      type: crossYard ? "YARD_TRANSFER" : "SPOT_MOVED",
      payload: { from: input.fromSpotId, to: input.toSpotId },
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    return process;
  }

  // Depois da chegada ninguém muda o veículo de pátio pela vaga. A recusa desfaz a vaga, na mesma transação.
  private assertYardKept(locked: Pick<LockedProcessRow, "status" | "yard_id">, toYardId: string | undefined): void {
    const status = locked.status as ImpoundStatus;
    if (isPhysicalExit({ from: { status, yardId: locked.yard_id }, to: { yardId: toYardId } })) throw yardTransferUnavailable(); // YARD_CHANGE_CLOSED
  }

  async holdProcessAtomic(input: HoldProcessInput): Promise<ImpoundHoldResult> {
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked || locked.yard_id !== input.yardId) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    if (locked.status !== "AUCTION_CLOSED") assertHoldableOrigin(locked.status as ImpoundStatus);
    const active = await this.client.impoundHold.findFirst({
      where: { tenant_id: input.tenantId, process_id: input.processId, released_at: null },
    });
    if (active) throw new ImpoundError(409, "IMPOUND_CONFLICT", "hold_already_active", "O processo já está bloqueado.");
    const row = await this.client.impoundHold.create({ data: {
      tenant_id: input.tenantId, process_id: input.processId, origin_status: locked.status,
      foundation: input.foundation, activated_at: input.occurredAt, created_by: input.actorId,
    } });
    const nextStatus = locked.status === "AUCTION_CLOSED" ? locked.status : "JUDICIAL_HOLD";
    await assertPhysicalExitAllowedTx(this.client, { tenantId: input.tenantId, processId: input.processId, from: { status: locked.status as ImpoundStatus, yardId: locked.yard_id }, to: { status: nextStatus } }, this.transfers); // renajud hold prisma
    if (nextStatus !== locked.status) {
      await this.client.impoundProcess.update({ where: { id: input.processId }, data: { status: nextStatus } });
    }
    const appended = await this.insertEventTx(input.tenantId, input.processId, locked.custody_seq_head, locked.custody_hash_head, {
      type: nextStatus === locked.status ? "ADJUSTMENT" : "STATUS_CHANGE",
      payload: { from: locked.status, to: nextStatus, action: "HOLD", holdId: row.id },
      occurredAt: input.occurredAt, actorId: input.actorId,
    });
    const hold: ImpoundHold = {
      id: row.id, tenantId: row.tenant_id, processId: row.process_id,
      originStatus: row.origin_status as ImpoundStatus, foundation: row.foundation,
      activatedAt: row.activated_at, createdBy: row.created_by,
    };
    return { process: appended.process, hold };
  }

  async releaseHoldAtomic(input: ReleaseHoldInput): Promise<ImpoundHoldResult> {
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked || locked.yard_id !== input.yardId) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    const active = await this.client.impoundHold.findFirst({
      where: { tenant_id: input.tenantId, process_id: input.processId, released_at: null },
    });
    if (!active || (active.origin_status !== "AUCTION_CLOSED" && locked.status !== "JUDICIAL_HOLD")) {
      throw new ImpoundError(409, "IMPOUND_CONFLICT", "hold_not_active", "Não há bloqueio ativo a levantar.");
    }
    const row = await this.client.impoundHold.update({ where: { id: active.id }, data: {
      released_at: input.occurredAt, released_by: input.actorId,
      release_reason: input.reason, release_document_reference: input.documentReference,
    } });
    await assertPhysicalExitAllowedTx(this.client, { tenantId: input.tenantId, processId: input.processId, from: { status: locked.status as ImpoundStatus, yardId: locked.yard_id }, to: { status: active.origin_status as ImpoundStatus } }, this.transfers); // renajud unhold prisma
    if (locked.status !== active.origin_status) {
      await this.client.impoundProcess.update({ where: { id: input.processId }, data: { status: active.origin_status } });
    }
    const appended = await this.insertEventTx(input.tenantId, input.processId, locked.custody_seq_head, locked.custody_hash_head, {
      type: locked.status === active.origin_status ? "ADJUSTMENT" : "STATUS_CHANGE",
      payload: { from: locked.status, to: active.origin_status, action: "HOLD_RELEASE", holdId: row.id,
        documentReference: input.documentReference },
      occurredAt: input.occurredAt, actorId: input.actorId,
    });
    const hold: ImpoundHold = {
      id: row.id, tenantId: row.tenant_id, processId: row.process_id,
      originStatus: row.origin_status as ImpoundStatus, foundation: row.foundation,
      activatedAt: row.activated_at, createdBy: row.created_by,
      releasedAt: row.released_at ?? undefined, releasedBy: row.released_by ?? undefined,
      releaseReason: row.release_reason ?? undefined,
      releaseDocumentReference: row.release_document_reference ?? undefined,
    };
    return { process: appended.process, hold };
  }

  async assertNoActiveExitHold(tenantId: string, processId: string): Promise<void> {
    const active = await this.client.impoundHold.findFirst({
      where: { tenant_id: tenantId, process_id: processId, released_at: null }, select: { id: true },
    });
    if (active) throw new ImpoundError(409, "IMPOUND_CONFLICT", "impound_exit_held", "A saída está bloqueada por ordem ativa.");
  }

  async getVoidFinancialFacts(tenantId: string, processId: string): Promise<{ hasIssuedCharge: boolean; hasSentNotification: boolean; hasExit: boolean }> {
    const where = { tenant_id: tenantId, process_id: processId };
    const charges = await this.client.processCharge.count({ where });
    const issued = await this.client.processNotification.count({ where: { ...where, status: "ISSUED" } });
    const exits = await this.client.processExit.count({ where });
    return { hasIssuedCharge: charges > 0, hasSentNotification: issued > 0, hasExit: exits > 0 };
  }

  // Trava na ordem de desocupar vaga: primeiro as vagas dos processos, depois os processos, sempre por id. A vaga é relida
  // com o processo travado: se outra pessoa a mudou no meio, `spotsMoved` manda recomeçar sem gravar nada.
  private async lockForVoid(input: VoidProcessInput): Promise<VoidLock> {
    const ids = [input.processId, ...(input.duplicateOfProcessId ? [input.duplicateOfProcessId] : [])].sort();
    const lockedSpots = await this.client.$queryRaw<Array<{ id: string; current_process_id: string }>>`
      SELECT id, current_process_id FROM yard_spots
      WHERE tenant_id = ${input.tenantId}::uuid AND current_process_id = ANY(${ids}::uuid[])
      ORDER BY id FOR UPDATE
    `;
    const rows = new Map<string, LockedProcessRow | undefined>();
    for (const id of ids) rows.set(id, await this.lockProcess(input.tenantId, id));
    const locked = rows.get(input.processId);
    if (!locked || [...rows.values()].some((row) => row?.yard_id !== input.yardId)) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    const spots = await this.client.$queryRaw<Array<{ id: string; current_process_id: string }>>`
      SELECT id, current_process_id FROM yard_spots
      WHERE tenant_id = ${input.tenantId}::uuid AND current_process_id = ANY(${ids}::uuid[])
      ORDER BY id
    `;
    const spotOf = (processId: string | undefined) => spots.find((spot) => spot.current_process_id === processId)?.id;
    return {
      locked,
      spots: { voided: spotOf(input.processId), original: spotOf(input.duplicateOfProcessId) },
      spotsMoved: JSON.stringify(spots) !== JSON.stringify(lockedSpots),
    };
  }

  // B-GRV-PROCESSO-ENTRADA-REENVIO (F2) — tudo sob a trava: permissão de zerar, o processo que fica e o que impede.
  private async assertVoidableDuplicate(input: VoidProcessInput, locked: LockedProcessRow): Promise<void> {
    input.assertCanZeroCharges?.((await this.openChargesOfDuplicate(input)).length > 0);
    const duplicate = await this.findProcessById(input.tenantId, input.processId);
    const original = await this.findProcessById(input.tenantId, input.duplicateOfProcessId!);
    if (!duplicate || !original) throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    if (!OPEN_PROCESS_STATUSES.has(original.status)) throw duplicateNotSameFactError();
    if (!isSameOpening(duplicate, original)) throw duplicateNotSameFactError();
    if (duplicate.enteredAt && !original.enteredAt) throw survivorNotArrivedError();
    if (await this.identityCorrectedAfterOpening(input)) throw duplicateNotSameFactError();
    assertRepeatedStage(locked.status as ImpoundStatus);
    const facts = await this.getDuplicateVoidFacts(input);
    if (facts.hasSettledCharge || facts.hasOnlinePayment) throw duplicateVoidEffectError("payment");
    if (facts.hasLiveFiscalDocument) throw duplicateVoidEffectError("fiscal_document");
    if (facts.hasSentNotification) throw duplicateVoidEffectError("notification");
    if (facts.hasExit) throw duplicateVoidEffectError("exit");
    if (facts.hasRelease) throw duplicateVoidEffectError("release");
    if (facts.hasActiveHold) throw duplicateVoidEffectError("hold");
    if (facts.hasAuctionLot) throw duplicateVoidEffectError("auction");
    if (facts.hasInspectionEvidence) throw duplicateVoidEffectError("evidence");
    // Antes de qualquer gravação: com Renajud ativo, a recusa é a do cadastro, com a frase dela.
    await assertPhysicalExitAllowedTx(this.client, { tenantId: input.tenantId, processId: input.processId, from: { status: locked.status as ImpoundStatus, yardId: locked.yard_id }, to: { status: "CANCELLED" } }, this.transfers);
    if (facts.hasActiveRestriction) throw duplicateVoidEffectError("restriction");
  }

  private async identityCorrectedAfterOpening(input: VoidProcessInput): Promise<boolean> {
    const events = await this.client.custodyEvent.findMany({
      where: { tenant_id: input.tenantId, process_id: { in: [input.processId, input.duplicateOfProcessId!] }, type: { in: ["ADJUSTMENT", "LEGACY_IMPORT"] } },
      select: { type: true, payload: true },
    });
    return identityIsNotFromOpening(events);
  }

  private async getDuplicateVoidFacts(input: VoidProcessInput) {
    const where = { tenant_id: input.tenantId, process_id: input.processId };
    const inspection = await this.client.intakeInspection.findFirst({ where, select: { id: true, completed_at: true, internal_objects: true } });
    const photos = inspection
      ? await this.client.attachment.count({ where: { tenant_id: input.tenantId, entity_type: "impound_intake_inspection", entity_id: inspection.id } })
      : 0;
    const settled = await this.client.processCharge.count({ where: { ...where, settled_at: { not: null } } });
    const receipts = await this.client.impoundManualSettlement.count({ where });
    const legacyPeriods = await this.client.legacyBilledPeriodCheck.count({ where: { tenant_id: input.tenantId, impound_process_id: input.processId } });
    const { hasSentNotification, hasExit } = await this.getVoidFinancialFacts(input.tenantId, input.processId);
    return {
      hasSettledCharge: settled > 0 || receipts > 0 || legacyPeriods > 0,
      // Só a cobrança on-line cancelada e sem nada recebido deixa de contar: qualquer outra ainda pode virar dinheiro.
      hasOnlinePayment: await this.client.impoundPaymentIntent.count({ where: { ...where, NOT: { status: "cancelled", paid_amount: 0 } } }) > 0,
      hasLiveFiscalDocument: await this.hasLiveFiscalDocument(input),
      hasSentNotification,
      hasExit,
      hasRelease: await this.client.impoundRelease.count({ where }) > 0
        || await this.client.portalReleaseRequest.count({ where: { ...where, status: { not: "DISMISSED" } } }) > 0,
      hasActiveHold: await this.client.impoundHold.count({ where: { ...where, released_at: null } }) > 0,
      hasActiveRestriction: await this.client.processLegalRestriction.count({ where: { ...where, OR: [{ valid_to: null }, { valid_to: { gt: input.occurredAt } }] } }) > 0,
      hasAuctionLot: await this.client.auctionLot.count({ where }) > 0,
      hasInspectionEvidence: Boolean(inspection?.completed_at) || Boolean(inspection?.internal_objects?.trim()) || photos > 0
        || await this.client.impoundProcessChecklistLink.count({ where }) > 0
        || await this.client.impoundReceivedDocument.count({ where }) > 0
        || await this.client.historicalAttachment.count({ where }) > 0,
    };
  }

  // A régua é a mesma guarda que o livro de cobranças aplica ao ajuste: aqui ela só vira o motivo certo para a tela.
  private async hasLiveFiscalDocument(input: VoidProcessInput): Promise<boolean> {
    const { assertFiscalRitoInTx } = await import("../fiscal/fiscal-reversal.guard.js");
    try {
      await assertFiscalRitoInTx(this.client, input.tenantId, input.processId);
      return false;
    } catch (error) {
      if ((error as { readonly reason?: unknown }).reason === "fiscal_rito_required") return true;
      throw error;
    }
  }

  private requireDuplicateVoidLedger(): DuplicateVoidLedger {
    if (!this.duplicateVoidLedger) throw new ImpoundError(501, "IMPOUND_NOT_ENABLED", "void_ledger_not_wired", "Charge ledger is not wired in this runtime.");
    return this.duplicateVoidLedger;
  }

  private async openChargesOfDuplicate(input: VoidProcessInput): Promise<readonly DuplicateReversal[]> {
    return duplicateChargeReversals(await this.requireDuplicateVoidLedger().listCharges({ tenantId: input.tenantId, processId: input.processId }));
  }

  // Um ajuste negativo novo por cobrança em aberto. Nenhuma linha é apagada nem alterada, e cada ajuste entra na cadeia.
  private async zeroOpenChargesOfDuplicate(input: VoidProcessInput): Promise<void> {
    const ledger = this.requireDuplicateVoidLedger();
    for (const reversal of await this.openChargesOfDuplicate(input)) {
      await ledger.createManualCharge({ ...toDuplicateReversalCharge(input, reversal) });
    }
  }

  // Anular libera a vaga. No repetido, ela passa para o que fica quando ele não tem uma: o veículo está lá.
  private async settleSpotOfVoided(input: VoidProcessInput, spots: VoidSpots): Promise<void> {
    if (!spots.voided) return;
    const move = { tenantId: input.tenantId, spotId: spots.voided, actorId: input.actorId, occurredAt: input.occurredAt };
    await this.vacateSpotAtomic({ ...move, processId: input.processId });
    if (input.duplicateOfProcessId && !spots.original) await this.assignSpotAtomic({ ...move, processId: input.duplicateOfProcessId });
  }

  async validateVoidProcess(input: VoidProcessInput): Promise<{ spots: VoidSpots; existing?: ImpoundVoidAction }> {
    const { locked, spots, spotsMoved } = await this.lockForVoid(input);
    const existingVoid = await this.client.impoundVoidAction.findFirst({
      where: { tenant_id: input.tenantId, actor_id: input.actorId, client_action_id: input.clientActionId },
    });
    if (existingVoid) {
      if (existingVoid.request_hash === input.requestHash) return { spots, existing: mapVoidAction(existingVoid) };
      throw new ImpoundError(409, "VOID_IDEMPOTENCY_CONFLICT", "void_client_action_payload_mismatch", "The client action was already used with different data.");
    }
    if (spotsMoved) throw voidRetryError();
    if (input.duplicateOfProcessId) {
      await this.assertVoidableDuplicate(input, locked);
      return { spots };
    }
    const facts = await this.getVoidFinancialFacts(input.tenantId, input.processId);
    const activeHold = await this.client.impoundHold.count({ where: {
      tenant_id: input.tenantId, process_id: input.processId, released_at: null,
    } });
    if (facts.hasIssuedCharge || facts.hasSentNotification || facts.hasExit || activeHold > 0
      || ["RELEASED", "AUCTION_CLOSED", "TRANSFERRED_OUT", "RELEASED_BY_COURT", "CLOSED", "CANCELLED"].includes(locked.status)) {
      throw new ImpoundError(409, "IMPOUND_CONFLICT", "void_effect_exists", "O processo já tem efeitos que impedem a anulação.");
    }
    return { spots };
  }

  async finishVoidProcess(input: VoidProcessInput, spots: VoidSpots, voidAction: ImpoundVoidAction): Promise<ImpoundVoidResult> {
    const before = await this.lockProcess(input.tenantId, input.processId);
    if (!before) throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    await assertPhysicalExitAllowedTx(this.client, { tenantId: input.tenantId, processId: input.processId, from: { status: before.status as ImpoundStatus, yardId: before.yard_id }, to: { status: "CANCELLED" } }, this.transfers); // renajud void prisma
    await this.settleSpotOfVoided(input, spots);
    const locked = (await this.lockProcess(input.tenantId, input.processId)) ?? before; // a vaga moveu a cadeia
    await this.client.impoundProcess.update({ where: { id: input.processId }, data: {
      status: "CANCELLED", voided_at: input.occurredAt,
      // B-GRV-ANULADO-GERA-DIARIA — anular congela as diárias no instante do ato; congelamento anterior é preservado.
      // Quem ainda não chegou ao pátio não tem diária a congelar, e o banco só aceita congelar depois da entrada.
      frozen_at: locked.frozen_at ?? (locked.entered_at ? input.occurredAt : null),
    } });
    const appended = await this.insertEventTx(input.tenantId, input.processId, locked.custody_seq_head, locked.custody_hash_head, voidEventDraft(input, locked.status, voidAction.id));
    return { process: appended.process, voidAction };
  }

  async voidProcessAtomic(input: VoidProcessInput): Promise<ImpoundVoidResult> {
    const validation = await this.validateVoidProcess(input);
    if (validation.existing) {
      const process = await this.findProcessById(input.tenantId, input.processId);
      if (!process) throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
      return { process, voidAction: validation.existing };
    }
    const row = await this.client.impoundVoidAction.create({ data: {
      tenant_id: input.tenantId, process_id: input.processId, actor_id: input.actorId,
      client_action_id: input.clientActionId, request_hash: input.requestHash,
      reason: input.reason, occurred_at: input.occurredAt, duplicate_of_process_id: input.duplicateOfProcessId ?? null,
    } });
    if (input.duplicateOfProcessId) await this.zeroOpenChargesOfDuplicate(input);
    return this.finishVoidProcess(input, validation.spots, mapVoidAction(row));
  }

  async createReentryAction(input: ReenterProcessInput): Promise<{
    readonly locked: { readonly id: string; readonly status: string; readonly yard_id: string | null };
    readonly existing?: ImpoundReentry;
    readonly reentry?: ImpoundReentry;
    readonly origin?: ImpoundProcess;
    readonly declaredEnteredAt?: Date;
    readonly newProcessId?: string;
  }> {
    const lockedRows = await this.client.$queryRaw<Array<{ id: string; status: string; yard_id: string | null }>>`
      SELECT id, status, yard_id FROM impound_processes
      WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.originProcessId}::uuid
      FOR UPDATE
    `;
    const locked = lockedRows[0];
    if (!locked || locked.yard_id !== input.yardId) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    const existingReentry = await this.client.impoundReentry.findFirst({
      where: { tenant_id: input.tenantId, actor_id: input.actorId, client_action_id: input.clientActionId },
    });
    if (existingReentry) {
      if (existingReentry.request_hash === input.requestHash) return { locked, existing: mapImpoundReentry(existingReentry) };
      throw new ImpoundError(409, "REENTRY_IDEMPOTENCY_CONFLICT", "reentry_client_action_payload_mismatch", "The client action was already used with different data.");
    }
    if (!(REENTRY_ORIGIN_STATUSES as readonly string[]).includes(locked.status)) {
      throw new ImpoundError(409, "IMPOUND_CONFLICT", "reentry_origin_not_exited", "The origin process has not exited custody.");
    }
    const childPassages = await this.client.impoundProcess.count({
      where: { tenant_id: input.tenantId, origin_process_id: input.originProcessId },
    });
    if (childPassages > 0) {
      throw new ImpoundError(409, "IMPOUND_CONFLICT", "reentry_origin_already_reentered", "The origin process already has a later passage.");
    }
    const origin = await this.findProcessById(input.tenantId, input.originProcessId);
    if (!origin) throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    const [originExit, completedRelease, yard] = await Promise.all([
      this.client.processExit.findFirst({ where: { tenant_id: input.tenantId, process_id: input.originProcessId }, orderBy: [{ exit_at: "desc" }, { id: "asc" }] }),
      this.client.impoundRelease.findFirst({ where: { tenant_id: input.tenantId, process_id: input.originProcessId, status: "COMPLETED" }, orderBy: [{ released_at: "desc" }, { id: "asc" }] }),
      this.client.yard.findFirst({ where: { tenant_id: input.tenantId, id: input.yardId }, select: { timezone: true } }),
    ]);
    const originExitAt = originExit?.exit_at ?? completedRelease?.released_at ?? null;
    if (!originExitAt) {
      throw new ImpoundError(409, "IMPOUND_CONFLICT", "reentry_origin_exit_missing", "The origin exit instant is missing.");
    }
    if (!yard?.timezone) {
      throw new ImpoundError(409, "IMPOUND_CONFLICT", "reentry_yard_timezone_missing", "The origin yard timezone is missing.");
    }
    const dates = {
      declaredEnteredAt: nextYardCivilDayStart(originExitAt, yard.timezone),
    };
    const newProcessId = randomUUID();
    const reentryAction = await this.client.impoundReentry.create({ data: {
      tenant_id: input.tenantId, origin_process_id: input.originProcessId, new_process_id: newProcessId,
      actor_id: input.actorId, client_action_id: input.clientActionId, request_hash: input.requestHash,
      reason: input.reason, origin_exit_at: originExitAt, declared_entered_at: dates.declaredEnteredAt, occurred_at: input.occurredAt,
    } });
    return {
      locked, reentry: mapImpoundReentry(reentryAction), origin,
      declaredEnteredAt: dates.declaredEnteredAt, newProcessId,
    };
  }

  async finishReentryProcess(
    input: ReenterProcessInput,
    prepared: Awaited<ReturnType<PrismaImpoundRepository["createReentryAction"]>>,
  ): Promise<ImpoundReentryResult> {
    if (prepared.existing) {
      const process = await this.findProcessById(input.tenantId, prepared.existing.newProcessId);
      if (!process) throw new ImpoundError(409, "IMPOUND_CONFLICT", "reentry_process_missing", "The reentry process could not be loaded.");
      return { process, reentry: prepared.existing };
    }
    const { origin, reentry, declaredEnteredAt, newProcessId } = prepared;
    if (!origin || !reentry || !declaredEnteredAt || !newProcessId) {
      throw new ImpoundError(409, "IMPOUND_CONFLICT", "reentry_invalid_preparation", "The reentry action is incomplete.");
    }
    const process = await this.createProcess({
      id: newProcessId, tenantId: input.tenantId, vehiclePlate: origin.vehiclePlate,
      vehicleChassis: origin.vehicleChassis, vehicleRenavam: origin.vehicleRenavam,
      vehicleBrand: origin.vehicleBrand, vehicleModel: origin.vehicleModel, vehicleColor: origin.vehicleColor,
      vehicleYear: origin.vehicleYear, vehicleCategory: origin.vehicleCategory, vehicleTypeId: origin.vehicleTypeId,
      vehicleUnidentified: origin.vehicleUnidentified, unidentifiedReason: origin.unidentifiedReason,
      yardId: origin.yardId, profileId: origin.profileId, branchId: origin.branchId, uopId: origin.uopId, authorityUnitId: origin.authorityUnitId,
      originAuthority: origin.originAuthority, identityId: origin.identityId, originProcessId: origin.id,
      declaredEnteredAt: input.entryOnArrival ? undefined : declaredEnteredAt,
      createdBy: input.actorId, updatedBy: input.actorId,
      openingEvent: { type: "STATUS_CHANGE", payload: { from: null, to: "IN_REMOVAL", reason: "reentry" }, occurredAt: input.occurredAt, actorId: input.actorId },
    });
    await this.appendEvent({
      tenantId: input.tenantId, processId: origin.id,
      event: { type: "REENTRY_LINKED", payload: { newProcessId: process.id, reentryId: reentry.id, reason: input.reason }, occurredAt: input.occurredAt, actorId: input.actorId },
    });
    return { process, reentry };
  }

  async reenterProcessAtomic(input: ReenterProcessInput): Promise<ImpoundReentryResult> {
    const prepared = await this.createReentryAction(input);
    return this.finishReentryProcess(input, prepared);
  }

  // B-LEG-M01-01a — saída para outro destino numa ÚNICA tx (garantida pelo wrapper RLS): lock no processo,
  // revalida a origem, grava o ProcessExit (append-only), encadeia STATUS_CHANGE, muda o status, congela as
  // diárias e libera a vaga ocupada (A2/A4). Pátio da mesma organização não passa por aqui: é `startYardTransfer`.
  //
  // B-SAIDA-SEM-AUTORIZACAO — tudo é conferido aqui, sob a trava: alcance, origem, bloqueio, conferência do antigo, Renajud,
  // documento, segunda pessoa e dívida. Ordem das travas: vaga, processo, pátio, pessoa (a da troca de vaga e a da cobrança).
  async performOtherDestinationExit(input: OtherDestinationExitInput): Promise<ImpoundProcessExitResult> {
    // EXIT_BEFORE_LOCK
    const lockedSpots = await this.occupiedSpotIds(input, true);
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) throw exitNotFound();
    if (JSON.stringify(await this.occupiedSpotIds(input, false)) !== JSON.stringify(lockedSpots)) throw exitRetryError(); // EXIT_SPOT_FIRST
    const scopeUnderLock = await this.readExitScopeForShare(input, [locked.yard_id]);
    if (!canAccessRequiredYard(scopeUnderLock, locked.yard_id)) throw exitNotFound(); // EXIT_SCOPE_UNDER_LOCK
    assertOtherDestinationExitOrigin(locked.status as ImpoundStatus);
    await this.assertNoActiveExitHold(input.tenantId, input.processId);
    await assertLegacyConferenceBeforeExitTx(this.client, input.tenantId, input.processId); // LEGACY_EXIT_OTHER_DESTINATION
    await assertPhysicalExitAllowedTx(this.client, { tenantId: input.tenantId, processId: input.processId, from: { status: locked.status as ImpoundStatus, yardId: locked.yard_id }, to: { status: "TRANSFERRED_OUT" } }, this.transfers); // renajud exits prisma
    const authorization = await this.confirmExitAuthorization(input);

    const exitId = randomUUID();
    const { debt, towIncreaseCents } = await this.settleExitDebt(input, exitId);

    const exitRow = await this.client.processExit.create({
      data: {
        id: exitId,
        tenant_id: input.tenantId,
        process_id: input.processId,
        kind: "OTHER_DESTINATION",
        destination_type: input.destinationType,
        destination_ref: input.destinationRef ?? null,
        destination_label: IMPOUND_EXIT_DESTINATION_LABELS[input.destinationType],
        exit_at: input.exitAt,
        recorded_at: input.recordedAt,
        reason: input.reason,
        debt_open_amount: debt.openAmount,
        debt_snapshot: exitDebtSnapshot(debt, towIncreaseCents, input.recordedAt) as Prisma.InputJsonValue,
        authorization_document_id: authorization.documentId,
        authorization_document_kind: authorization.kind,
        authorization_reference: authorization.reference,
        authorization_issuer_name: authorization.issuerName ?? null,
        authorization_issuer_body: authorization.issuerBody ?? null,
        same_person_reason: authorization.samePersonReason ?? null,
        created_by: input.actorId ?? null,
      },
    });

    // A conta foi até a hora do registro: o congelamento é essa hora, e a data digitada fica no ato como informação.
    await this.client.impoundProcess.update({
      where: { id: input.processId },
      data: { status: "TRANSFERRED_OUT", ...(locked.frozen_at ? {} : { frozen_at: input.recordedAt }) },
    });

    // Diária e reajuste gravam na trilha do veículo: a ponta lida no começo já não é a última.
    const head = (await this.lockProcess(input.tenantId, input.processId)) ?? locked;
    const appended = await this.insertEventTx(input.tenantId, input.processId, head.custody_seq_head, head.custody_hash_head, {
      type: "STATUS_CHANGE",
      payload: { from: locked.status, to: "TRANSFERRED_OUT", reason: input.reason },
      occurredAt: input.recordedAt,
      actorId: input.actorId,
    });

    await vacateAuctionPickupSpots(this.client, input);

    const exit: ProcessExit = {
      id: exitRow.id,
      tenantId: exitRow.tenant_id,
      processId: exitRow.process_id,
      kind: exitRow.kind as ProcessExit["kind"],
      destinationType: exitRow.destination_type as ProcessExit["destinationType"],
      destinationRef: exitRow.destination_ref ?? undefined,
      destinationLabel: exitRow.destination_label,
      destinationYardId: exitRow.destination_yard_id ?? undefined,
      exitAt: exitRow.exit_at,
      recordedAt: exitRow.recorded_at,
      reason: exitRow.reason ?? undefined,
      courtCaseNumber: exitRow.court_case_number ?? undefined,
      courtName: exitRow.court_name ?? undefined,
      officerName: exitRow.officer_name ?? undefined,
      orderReference: exitRow.order_reference ?? undefined,
      debtOpenAmount: exitRow.debt_open_amount?.toFixed(2),
      debtSnapshot: (exitRow.debt_snapshot ?? null) as ProcessExit["debtSnapshot"],
      authorization,
      createdBy: exitRow.created_by ?? undefined,
      createdAt: exitRow.created_at,
    };

    return { process: appended.process, exit };
  }

  private async occupiedSpotIds(input: { readonly tenantId: string; readonly processId: string }, lock: boolean): Promise<readonly string[]> {
    const rows = await this.client.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM yard_spots
      WHERE tenant_id = ${input.tenantId}::uuid AND current_process_id = ${input.processId}::uuid
      ORDER BY id ${lock ? Prisma.sql`FOR UPDATE` : Prisma.empty}
    `;
    return rows.map((row) => row.id);
  }

  // Relido sob a trava: a concessão pode ter mudado entre o portão da rota e a gravação (mesma ordem da liberação).
  private async readExitScopeForShare(
    input: Pick<OtherDestinationExitInput, "tenantId" | "actorId">,
    yardIds: ReadonlyArray<string | null>,
  ): Promise<EffectiveUserAccessScope> {
    const ids = yardIds.filter((id): id is string => id !== null);
    if (ids.length > 0) {
      await this.client.$queryRaw`SELECT id FROM yards WHERE tenant_id = ${input.tenantId}::uuid AND id = ANY(${ids}::uuid[]) ORDER BY id FOR SHARE`;
    }
    const users = await this.client.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM users WHERE tenant_id = ${input.tenantId}::uuid AND id = ${input.actorId}::uuid FOR SHARE
    `;
    if (users.length === 0) throw exitNotFound();
    return resolveEffectiveActorAccessScope(
      { listByUserForTenant: (userId, tenantId) => resolveCanonicalUserAccessScopes(this.client as Prisma.TransactionClient, userId, tenantId) },
      { tenantId: input.tenantId, userId: input.actorId },
    );
  }

  // Troca de pátio com recebimento. A passagem continua a mesma: situação, entrada, congelamento e parada de diária não
  // mudam, e o veículo segue sob custódia do pátio de saída até a chegada. Ordem das travas: chamado do órgão, vagas,
  // processo, troca, pátios, pessoa.
  async checkYardTransferDestination(input: YardTransferDestination): Promise<void> {
    await this.transfers.assertNoOpen(input.tenantId, input.processId);
    const process = await this.client.impoundProcess.findFirst({
      where: { tenant_id: input.tenantId, id: input.processId },
      select: { yard_id: true },
    });
    await this.confirmTransferDestination(input, process?.yard_id ?? null);
  }

  // As mesmas regras de `confirmTransferDestination`, na consulta: o que sai daqui o registro da troca aceita.
  async listYardTransferOptions(query: YardTransferOptionsQuery): Promise<readonly YardTransferOption[]> {
    await this.transfers.assertNoOpen(query.tenantId, query.processId);
    const yards = await this.client.yard.findMany({
      where: { tenant_id: query.tenantId, active: true, id: { not: query.fromYardId } },
      select: {
        id: true,
        name: true,
        areas: {
          select: {
            spots: {
              where: { tenant_id: query.tenantId, status: "FREE", current_process_id: null },
              select: { id: true, code: true, vehicle_class: true, covered: true },
            },
          },
        },
      },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    });
    return yards.map((yard) => ({
      id: yard.id,
      name: yard.name,
      spots: yard.areas
        .flatMap((area) => area.spots)
        .sort((left, right) => left.code.localeCompare(right.code) || left.id.localeCompare(right.id))
        .map((spot) => ({ id: spot.id, code: spot.code, vehicleClass: spot.vehicle_class, covered: spot.covered })),
    }));
  }

  async startYardTransfer(input: StartYardTransferInput): Promise<YardTransfer> {
    const where = { tenant_id: input.tenantId, process_id: input.processId };
    const spots = await this.client.$queryRaw<Array<{ id: string; current_process_id: string | null }>>`
      SELECT id, current_process_id FROM yard_spots
      WHERE tenant_id = ${input.tenantId}::uuid
        AND (current_process_id = ${input.processId}::uuid OR id = ${input.destinationSpotId}::uuid)
      ORDER BY id FOR UPDATE`;
    const occupied = spots.filter((spot) => spot.current_process_id === input.processId).map((spot) => spot.id);
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) throw exitNotFound();
    await this.transfers.assertNoOpen(input.tenantId, input.processId); // TRANSFER_ONE_OPEN
    if (JSON.stringify(await this.occupiedSpotIds(input, false)) !== JSON.stringify(occupied)) throw exitRetryError();
    const scope = await this.readExitScopeForShare(input, [locked.yard_id, input.destinationYardId]);
    if (!canAccessRequiredYard(scope, locked.yard_id)) throw exitNotFound(); // TRANSFER_START_SCOPE
    const fromYardId = locked.yard_id;
    const status = locked.status as ImpoundStatus;
    assertYardTransferOrigin(status);
    if (!fromYardId) throw exitNotFound();
    await this.assertNoActiveExitHold(input.tenantId, input.processId);
    await assertLegacyConferenceBeforeExitTx(this.client, input.tenantId, input.processId);
    await assertPhysicalExitAllowedTx(this.client, { tenantId: input.tenantId, processId: input.processId, from: { status, yardId: fromYardId }, to: { yardId: input.destinationYardId } }, this.transfers);
    const authorization = await this.confirmExitAuthorization(input);
    await this.confirmTransferDestination(input, fromYardId);

    const debt = await this.settleTransferDebt(input);
    const yard = await this.yardRepository();
    for (const spotId of occupied) {
      await yard.vacate({ tenantId: input.tenantId, spotId, actorId: input.actorId, expectedProcessId: input.processId });
    }
    await yard.allocate({ tenantId: input.tenantId, spotId: input.destinationSpotId, processId: input.processId, actorId: input.actorId }).catch(rethrowPhysicalExit);

    let row;
    try {
      row = await this.client.yardTransfer.create({
        data: {
          ...where,
          from_yard_id: fromYardId,
          to_yard_id: input.destinationYardId,
          from_spot_id: occupied[0] ?? null,
          to_spot_id: input.destinationSpotId,
          authorization_document_id: authorization.documentId,
          authorization_document_kind: authorization.kind,
          authorization_reference: authorization.reference,
          authorization_issuer_name: authorization.issuerName ?? null,
          authorization_issuer_body: authorization.issuerBody ?? null,
          same_person_reason: authorization.samePersonReason ?? null,
          reason: input.reason,
          debt_open_amount: debt.openAmount,
          debt_snapshot: transferDebtSnapshot(debt, input.recordedAt) as Prisma.InputJsonValue,
          created_by: input.actorId,
          created_at: input.recordedAt,
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw yardTransferInTransit(); // o índice parcial é a última barreira
      throw error;
    }
    await this.appendYardTransferEvent(input, "started", { from: fromYardId, to: input.destinationYardId }, input.recordedAt);
    return mapYardTransfer(row);
  }

  async receiveYardTransfer(input: ReceiveYardTransferInput): Promise<ReceivedYardTransfer> {
    const serviceOrderId = await this.serviceOrderOf(input);
    // O chamado do órgão que ainda está em aberto acompanha o veículo: é travado antes de tudo, como na troca da OS.
    const calls = serviceOrderId
      ? await this.client.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM authority_removal_requests
          WHERE tenant_id = ${input.tenantId}::uuid AND work_order_id = ${serviceOrderId}::uuid
            AND status IN (${Prisma.join([...OPEN_REMOVAL_CALL_STATUSES])})
          ORDER BY id FOR UPDATE`
      : [];
    const before = await this.findYardTransfer(input.tenantId, input.processId, input.transferId);
    if (!before) throw exitNotFound();
    // A vaga vem antes do processo, na mesma ordem do cancelamento e da alocação.
    const [reserved] = await this.client.$queryRaw<Array<{ code: string; status: string; current_process_id: string | null }>>`
      SELECT code, status, current_process_id FROM yard_spots
      WHERE tenant_id = ${input.tenantId}::uuid AND id = ${before.toSpotId}::uuid
      FOR UPDATE`;
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) throw exitNotFound();
    const transfer = await this.lockYardTransfer(input);
    const scope = await this.readExitScopeForShare(input, [transfer.toYardId]);
    if (!canAccessRequiredYard(scope, transfer.toYardId)) throw exitNotFound(); // TRANSFER_RECEIVE_SCOPE
    if (transfer.status !== "IN_TRANSIT") {
      if (transfer.status === "RECEIVED" && transfer.closedBy === input.actorId &&
          await this.client.custodyEvent.findFirst({
            where: {
              tenant_id: input.tenantId, process_id: input.processId, type: "YARD_TRANSFER", actor_id: input.actorId,
              AND: [
                { payload: { path: ["phase"], equals: "received" } },
                { payload: { path: ["transferId"], equals: transfer.id } },
                { payload: { path: ["clientActionId"], equals: input.clientActionId } },
              ],
            },
            select: { id: true },
          })) return { transfer, removalCallIds: [], replayed: true };
      throw yardTransferClosed();
    }

    if ((await this.serviceOrderOf(input)) !== serviceOrderId) throw exitRetryError();
    const sameSpot = transfer.toSpotId === before.toSpotId;
    const spot = sameSpot ? reserved : await this.client.yardSpot.findFirst({
      where: { tenant_id: input.tenantId, id: transfer.toSpotId },
      select: { code: true, status: true, current_process_id: true },
    });
    const vehicle = await this.client.impoundProcess.findUniqueOrThrow({
      where: { id: input.processId }, select: { vehicle_plate: true },
    });
    assertYardTransferArrival(input, {
      vehiclePlate: vehicle.vehicle_plate || null,
      toSpotId: transfer.toSpotId,
      toSpotCode: spot?.code ?? null,
      // Se mudou o vínculo, o novo id aparece na resposta e será travado na próxima conferência.
      available: spot?.status === "OCCUPIED" && spot.current_process_id === input.processId,
    }, sameSpot);

    const closed = await this.client.yardTransfer.update({
      where: { tenant_id_id: { tenant_id: input.tenantId, id: transfer.id } },
      data: {
        status: "RECEIVED",
        closed_at: input.occurredAt,
        closed_by: input.actorId,
        plate_confirmed: true,
        divergence_note: input.divergenceNote ?? null,
      },
    });
    // Restrição que chegou durante o trajeto segura a chegada; o cancelamento continua aberto.
    await assertPhysicalExitAllowedTx(this.client, { tenantId: input.tenantId, processId: input.processId, from: { status: locked.status as ImpoundStatus, yardId: locked.yard_id }, to: { yardId: transfer.toYardId } }, this.transfers);
    await this.client.impoundProcess
      .update({ where: { id: input.processId }, data: { yard_id: transfer.toYardId, updated_by: input.actorId } })
      .catch(rethrowPhysicalExit);
    const removalCallIds = calls.map((call) => call.id);
    if (removalCallIds.length > 0) {
      await this.client.authorityRemovalRequest.updateMany({
        where: { tenant_id: input.tenantId, id: { in: removalCallIds } },
        data: { yard_id: transfer.toYardId },
      });
    }
    await this.appendYardTransferEvent(input, "received", {
      from: transfer.fromYardId, to: transfer.toYardId, transferId: transfer.id, clientActionId: input.clientActionId,
    }, input.occurredAt);
    return { transfer: mapYardTransfer(closed), removalCallIds };
  }

  async cancelYardTransfer(input: CancelYardTransferInput): Promise<YardTransfer> {
    await this.occupiedSpotIds(input, true); // vaga antes do processo
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) throw exitNotFound();
    const transfer = await this.lockYardTransfer(input);
    const scope = await this.readExitScopeForShare(input, [transfer.fromYardId]);
    if (!canAccessRequiredYard(scope, transfer.fromYardId)) throw exitNotFound(); // TRANSFER_CANCEL_SCOPE
    if (transfer.status !== "IN_TRANSIT") throw yardTransferClosed();
    if ((await this.occupiedSpotIds(input, false)).includes(transfer.toSpotId)) {
      const yard = await this.yardRepository();
      await yard.vacate({ tenantId: input.tenantId, spotId: transfer.toSpotId, actorId: input.actorId, expectedProcessId: input.processId });
    }
    const closed = await this.client.yardTransfer.update({
      where: { tenant_id_id: { tenant_id: input.tenantId, id: transfer.id } },
      data: { status: "CANCELLED", closed_at: input.occurredAt, closed_by: input.actorId, cancel_reason: input.reason },
    });
    await this.appendYardTransferEvent(input, "cancelled", { from: transfer.fromYardId, to: transfer.toYardId }, input.occurredAt);
    return mapYardTransfer(closed);
  }

  async findYardTransfer(tenantId: string, processId: string, transferId: string): Promise<YardTransfer | undefined> {
    const row = await this.client.yardTransfer.findFirst({ where: { tenant_id: tenantId, process_id: processId, id: transferId } });
    return row ? mapYardTransfer(row) : undefined;
  }

  async listYardTransfersInTransit(query: YardTransferInTransitQuery): Promise<readonly YardTransferView[]> {
    const yardIds = query.yardIds ? [...query.yardIds] : undefined;
    const rows = await this.client.yardTransfer.findMany({
      where: {
        tenant_id: query.tenantId,
        status: "IN_TRANSIT",
        ...(query.processId ? { process_id: query.processId } : {}),
        ...(yardIds ? { OR: [{ from_yard_id: { in: yardIds } }, { to_yard_id: { in: yardIds } }] } : {}),
      },
      select: {
        id: true, process_id: true, from_yard_id: true, to_yard_id: true, to_spot_id: true, created_by: true, created_at: true,
        process: { select: { vehicle_plate: true, vehicle_brand: true, vehicle_model: true } },
        from_yard: { select: { name: true } },
        to_yard: { select: { name: true } },
        to_spot: { select: { code: true } },
        creator: { select: { name: true } },
      },
      orderBy: [{ created_at: "asc" }, { id: "asc" }],
    });
    return rows.map((row) => ({
      id: row.id,
      processId: row.process_id,
      vehiclePlate: row.process.vehicle_plate ?? undefined,
      vehicleBrand: row.process.vehicle_brand ?? undefined,
      vehicleModel: row.process.vehicle_model ?? undefined,
      fromYardId: row.from_yard_id,
      fromYardName: row.from_yard.name,
      toYardId: row.to_yard_id,
      toYardName: row.to_yard.name,
      toSpotId: row.to_spot_id,
      toSpotCode: row.to_spot.code,
      authorizedBy: row.created_by,
      authorizedByName: row.creator.name,
      startedAt: row.created_at,
    }));
  }

  private get transfers(): Pick<YardTransferReader, "assertNoOpen"> {
    return { assertNoOpen: (tenantId, processId) => this.assertNoOpenYardTransfer(tenantId, processId) };
  }

  /** Mesma recusa de `YardTransferReader.assertNoOpen`; o chamador já travou o processo. */
  private async assertNoOpenYardTransfer(tenantId: string, processId: string): Promise<void> {
    const open = await this.client.yardTransfer.findFirst({
      where: { tenant_id: tenantId, process_id: processId, status: "IN_TRANSIT" },
      select: { id: true },
    });
    if (open) throw yardTransferInTransit(); // TRANSFER_OPEN_BLOCKS
  }

  private async confirmTransferDestination(input: YardTransferDestination, fromYardId: string | null): Promise<void> {
    const yard = await this.client.yard.findFirst({
      where: { tenant_id: input.tenantId, id: input.destinationYardId },
      select: { active: true },
    });
    const spot = await this.client.yardSpot.findFirst({
      where: { tenant_id: input.tenantId, id: input.destinationSpotId },
      select: { status: true, current_process_id: true, area: { select: { yard_id: true } } },
    });
    assertYardTransferDestination({
      fromYardId,
      destinationYardId: input.destinationYardId,
      yard,
      spot: spot && { yardId: spot.area.yard_id, free: spot.status === "FREE" && !spot.current_process_id },
    });
    const activeLots = await this.client.auctionLot.count({
      where: {
        tenant_id: input.tenantId, process_id: input.processId, status: "PLANNED", withdrawn_at: null,
        event: { status: { not: "CANCELLED" } },
      },
    });
    if (activeLots > 0) throw yardTransferLotActive(); // TRANSFER_LOT
  }

  async serviceOrderOf(input: { readonly tenantId: string; readonly processId: string }): Promise<string | null> {
    const process = await this.client.impoundProcess.findFirst({
      where: { tenant_id: input.tenantId, id: input.processId },
      select: { service_order_id: true },
    });
    return process?.service_order_id ?? null;
  }

  // O processo já está travado; a linha da troca também, para a chegada e o cancelamento não fecharem a mesma.
  private async lockYardTransfer(input: { readonly tenantId: string; readonly processId: string; readonly transferId: string }): Promise<YardTransfer> {
    await this.client.$queryRaw`
      SELECT id FROM yard_transfers
      WHERE tenant_id = ${input.tenantId}::uuid AND process_id = ${input.processId}::uuid AND id = ${input.transferId}::uuid
      FOR UPDATE`;
    const transfer = await this.findYardTransfer(input.tenantId, input.processId, input.transferId);
    if (!transfer) throw exitNotFound();
    return transfer;
  }

  private async appendYardTransferEvent(
    input: { readonly tenantId: string; readonly processId: string; readonly actorId: string },
    phase: "started" | "received" | "cancelled",
    yards: { readonly from: string; readonly to: string; readonly transferId?: string; readonly clientActionId?: string },
    occurredAt: Date,
  ): Promise<void> {
    const head = await this.lockProcess(input.tenantId, input.processId); // as diárias também gravam na trilha
    if (!head) throw exitNotFound();
    await this.insertEventTx(input.tenantId, input.processId, head.custody_seq_head, head.custody_hash_head, {
      type: "YARD_TRANSFER",
      payload: { phase, ...yards },
      occurredAt,
      actorId: input.actorId,
    });
  }

  // Documento, boletim e segunda pessoa pela régua da autorização da liberação (custody-document-proof), sob a mesma trava.
  private async confirmExitAuthorization(input: Pick<OtherDestinationExitInput, "tenantId" | "processId" | "actorId" | "authorization">): Promise<ExitAuthorization> {
    const { authorization } = input;
    const proof = {
      tenantId: input.tenantId,
      processId: input.processId,
      documentId: authorization.documentId,
      types: acceptedExitDocumentTypes(authorization.kind),
    };
    const rows = await this.client.attachment.findMany({ where: storedCustodyDocumentWhere(proof), select: custodyDocumentProofSelect });
    if (acceptedCustodyDocuments(rows, proof).length === 0) throw releaseDocumentRequired(); // EXIT_NEEDS_DOCUMENT
    if (authorization.kind === "POLICE_REPORT") {
      const process = await this.findProcessById(input.tenantId, input.processId);
      const seizureNumbers = [process?.incidentReportNumber, process?.authorityCaseNumber];
      if (sameNumber(authorization.reference, seizureNumbers)) throw policeReportIsSeizure(); // SEIZURE_IS_NOT_POLICE_REPORT
    }
    const ownCheck = { tenantId: input.tenantId, processId: input.processId, userId: input.actorId };
    const checkedLegacy = (await this.client.legacyBilledPeriodCheck.count({ where: legacyCheckByWhere(ownCheck) })) > 0;
    if (checkedLegacy && !authorization.samePersonReason) throw secondPersonRequired(); // EXIT_NEEDS_SECOND_PERSON
    return { ...authorization, samePersonReason: checkedLegacy ? authorization.samePersonReason : undefined };
  }

  // B-SAIDA-JUDICIAL-MANDADO — o mandado é conferido SOB A TRAVA do processo, antes de gravar o ato: um anexo
  // guardado, desta passagem, do tipo mandado e ainda não usado por uma liberação não revogada. Sem ele, 422 e o
  // veículo não sai (nem com débito, nem com Renajud). Não vale a regra das duas pessoas: quem manda é o juiz.
  private async confirmJudicialOrderDocument(input: JudicialExitInput): Promise<void> {
    const proof = {
      tenantId: input.tenantId,
      processId: input.processId,
      documentId: input.orderDocumentId,
      types: ["mandado"] as const,
    };
    const rows = await this.client.attachment.findMany({ where: storedCustodyDocumentWhere(proof), select: custodyDocumentProofSelect });
    if (acceptedCustodyDocuments(rows, proof).length === 0) throw judicialOrderDocumentRequired(); // JUDICIAL_NEEDS_MANDADO
  }

  // Diárias e guincho até a hora do registro; depois, tudo pago ou alguém que mandou por escrito (ou furto).
  private async settleExitDebt(input: OtherDestinationExitInput, exitId: string): Promise<{ readonly debt: ExitDebt; readonly towIncreaseCents: number }> {
    const { closeDailiesInReleaseTransaction, reconcileRemovalToExitInReleaseTransaction } = await import("../charging/charge.accrual.service.js");
    const act = { tenantId: input.tenantId, processId: input.processId, actorId: input.actorId };
    const exitDebtAt = input.recordedAt; // EXIT_DEBT_UNTIL_NOW
    const closing = await closeDailiesInReleaseTransaction({ ...act, occurredAt: exitDebtAt }, this.client, undefined, true); // EXIT_POSTS_DUE_DAILIES
    if (closing.errors > 0) throw exitChargesMissing();
    const mayOwe = leavesOwing(input);
    const tow = await reconcileRemovalToExitInReleaseTransaction({ ...act, releaseId: exitId, occurredAt: exitDebtAt }, this.client, { readOnly: !mayOwe }); // TOW_INCREASE_IS_POSTED
    const towDue = !mayOwe && tow.deltaCents > 0; // EXIT_COUNTS_TOW_INCREASE
    const debt = await this.readOpenDebtTx(input); // EXIT_DEBT_AFTER_LOCK
    if (debt.nothingPosted && !mayOwe) throw exitNoChargesPosted();
    const settled = debt.isSettled && !towDue; // EXIT_DEBT_UNDER_LOCK
    if (!settled && !mayOwe) throw exitDebtsUnsettled(); // DEBT_NEEDS_ORDER
    assertConfirmedDebt(input.confirmedDebtAmount, debt.openAmount);
    return { debt, towIncreaseCents: mayOwe ? tow.deltaCents : 0 };
  }

  // Troca não é saída: só fecha as diárias, apura o saldo e confere o valor exibido.
  // O guincho já foi prestado e nunca é reconciliado por esta operação.
  private async settleTransferDebt(input: StartYardTransferInput): Promise<ExitDebt> {
    const { closeDailiesInReleaseTransaction } = await import("../charging/charge.accrual.service.js");
    const closing = await closeDailiesInReleaseTransaction({
      tenantId: input.tenantId, processId: input.processId, actorId: input.actorId, occurredAt: input.recordedAt,
    }, this.client);
    if (closing.errors > 0) throw exitChargesMissing();
    const debt = await this.readOpenDebtTx(input);
    assertConfirmedDebt(input.confirmedDebtAmount, debt.openAmount);
    return debt;
  }

  private async readOpenDebtTx(input: { readonly tenantId: string; readonly processId: string; readonly recordedAt: Date }): Promise<ExitDebt> {
    const { isLegacyPaidInFull, readLegacyBilledPeriodTx } = await import("../release/release-legacy-billed-period.js");
    const { PrismaChargeRepository } = await import("../charging/charge-prisma.repository.js");
    const charges = new PrismaChargeRepository(this.client);
    const lines = await charges.listCharges(input);
    const context = await charges.loadAccrualContext(input.tenantId, input.processId);
    const legacy = await readLegacyBilledPeriodTx(this.client as Prisma.TransactionClient, input.tenantId, input.processId);
    const dailyCount = lines.filter((line) => line.kind === "DAILY").length;
    return summarizeExitDebt(lines, isLegacyPaidInFull(legacy, dailyCount), context, input.recordedAt);
  }

  // Saldo e retrato da saída judicial, lidos DEPOIS da trava do processo (quem lança cobrança trava o mesmo processo).
  private async readJudicialDebtTx(input: JudicialExitInput): Promise<{ readonly amount: string; readonly snapshot: JudicialExitInput["debtSnapshot"] }> {
    const { PrismaChargeRepository } = await import("../charging/charge-prisma.repository.js");
    const { computeReleaseChargeState } = await import("../charging/charge.settlement-core.js");
    const charges = new PrismaChargeRepository(this.client);
    const context = await charges.loadAccrualContext(input.tenantId, input.processId);
    const lines = await charges.listCharges(input);
    const summary = summarizeCappedCharges(context, lines, input.recordedAt);
    const state = context && !context.legacyHold ? computeReleaseChargeState(context, lines, input.recordedAt) : undefined;
    return {
      amount: centsToMoney(summary.dueCents), // JUDICIAL_DEBT_AFTER_LOCK
      snapshot: state ? judicialDebtSnapshot(state, summary.totalCents) : input.debtSnapshot,
    };
  }

  // A dívida da saída recusada vira cobrança a pagar. Só com o processo ainda na situação de onde se sai: se outra saída já
  // concluiu, não lança nada. Repetir não duplica: a conta é sempre o que falta, sob a mesma trava.
  async postRefusedExitDebt(input: RefusedExitDebtInput): Promise<void> {
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked || !(OTHER_DESTINATION_EXIT_ORIGINS as readonly string[]).includes(locked.status)) return; // REFUSED_DEBT_ONLY_IN_YARD
    const { closeDailiesInReleaseTransaction, reconcileRemovalToExitInReleaseTransaction } = await import("../charging/charge.accrual.service.js");
    await closeDailiesInReleaseTransaction(input, this.client);
    if (input.includeRemoval) await reconcileRemovalToExitInReleaseTransaction({ ...input, releaseId: randomUUID() }, this.client);
  }

  // B-LEG-M01-01b — saída judicial numa ÚNICA tx (wrapper RLS): lock no processo (predicado tenant), revalida a
  // origem (só ACTIVE_CUSTODY), grava o ProcessExit kind=JUDICIAL (append-only), encadeia STATUS_CHANGE, muda o
  // status para RELEASED_BY_COURT, congela as diárias SÓ se ainda não congelado (frozen_at anterior sagrado — F2),
  // libera a vaga ocupada e emite o termo versionado (JUDICIAL_RELEASE_TERM, version 1) — tudo na mesma tx. Erro
  // em qualquer etapa → rollback total (A4). O débito (snapshot/saldo) já vem apurado pelo serviço; NÃO quitei.
  async performJudicialExit(input: JudicialExitInput): Promise<ImpoundProcessExitResult> {
    const locked = await this.lockProcess(input.tenantId, input.processId);
    if (!locked) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    assertJudicialExitOrigin(locked.status as ImpoundStatus);
    await assertLegacyConferenceBeforeExitTx(this.client, input.tenantId, input.processId); // LEGACY_EXIT_JUDICIAL
    await this.confirmJudicialOrderDocument(input); // JUDICIAL_NEEDS_MANDADO
    const debt = await this.readJudicialDebtTx(input);
    assertConfirmedDebt(input.confirmedDebtAmount, debt.amount);

    const exitRow = await this.client.processExit.create({
      data: {
        tenant_id: input.tenantId,
        process_id: input.processId,
        kind: "JUDICIAL",
        destination_type: "AUTHORITY",
        destination_ref: input.officerFunctionalId,
        destination_label: IMPOUND_EXIT_DESTINATION_LABELS.AUTHORITY,
        exit_at: input.exitAt,
        recorded_at: input.recordedAt,
        court_case_number: input.courtCaseNumber,
        court_name: input.courtName,
        officer_name: input.officerName,
        order_reference: input.orderReference,
        order_document_id: input.orderDocumentId,
        debt_open_amount: debt.amount,
        debt_snapshot: debt.snapshot as Prisma.InputJsonValue,
        created_by: input.actorId ?? null,
      },
    });

    // O ato acima já está gravado nesta transação: é ele, e não o nome da situação, que abre a exceção do Renajud.
    await assertPhysicalExitAllowedTx(this.client, { tenantId: input.tenantId, processId: input.processId, from: { status: locked.status as ImpoundStatus, yardId: locked.yard_id }, to: { status: "RELEASED_BY_COURT" } }, this.transfers); // renajud judicial prisma
    await this.client.impoundProcess.update({
      where: { id: input.processId },
      data: { status: "RELEASED_BY_COURT", ...(locked.frozen_at ? {} : { frozen_at: input.recordedAt }) }, // T35: congela na hora do registro
    });

    const appended = await this.insertEventTx(input.tenantId, input.processId, locked.custody_seq_head, locked.custody_hash_head, {
      type: "STATUS_CHANGE",
      payload: { from: locked.status, to: "RELEASED_BY_COURT", reason: null },
      occurredAt: input.recordedAt,
      actorId: input.actorId,
    });

    const spots = await this.client.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM yard_spots WHERE tenant_id = ${input.tenantId}::uuid AND current_process_id = ${input.processId}::uuid
    `;
    const yard = await this.yardRepository();
    for (const spot of spots) {
      await yard.vacate({ tenantId: input.tenantId, spotId: spot.id, actorId: input.actorId, expectedProcessId: input.processId });
    }

    const processRow = await this.client.impoundProcess.findUnique({
      where: { id: input.processId },
      select: { vehicle_plate: true, vehicle_brand: true, vehicle_model: true, entered_at: true, yard_id: true },
    });
    const yardRow = processRow?.yard_id
      ? await this.client.yard.findFirst({ where: { tenant_id: input.tenantId, id: processRow.yard_id }, select: { name: true, timezone: true } })
      : null;
    const { buildJudicialReleaseTermPayload } = await import("./impound.document.service.js");
    const termPayload = assertSafeDocumentPayload(buildJudicialReleaseTermPayload({
      yardName: yardRow?.name ?? undefined,
      timeZone: yardRow?.timezone ?? undefined,
      vehiclePlate: processRow?.vehicle_plate ?? undefined,
      vehicleBrand: processRow?.vehicle_brand ?? undefined,
      vehicleModel: processRow?.vehicle_model ?? undefined,
      enteredAt: processRow?.entered_at ?? undefined,
      exitAt: input.exitAt,
      courtCaseNumber: input.courtCaseNumber,
      courtName: input.courtName,
      officerName: input.officerName,
      officerFunctionalId: input.officerFunctionalId,
      orderReference: input.orderReference,
      debtOpenAmount: debt.amount,
    }));
    const termRow = await this.client.impoundProcessDocument.create({
      data: {
        tenant_id: input.tenantId,
        document_id: randomUUID(),
        process_id: input.processId,
        document_type: "JUDICIAL_RELEASE_TERM",
        title: "TERMO DE LIBERAÇÃO DE VEÍCULO REMOVIDO AO PÁTIO",
        version: 1,
        reason: null,
        payload: termPayload as Prisma.InputJsonValue,
        issued_by: input.actorId ?? null,
        issued_at: input.recordedAt,
      },
    });

    const exit: ProcessExit = {
      id: exitRow.id,
      tenantId: exitRow.tenant_id,
      processId: exitRow.process_id,
      kind: exitRow.kind as ProcessExit["kind"],
      destinationType: exitRow.destination_type as ProcessExit["destinationType"],
      destinationRef: exitRow.destination_ref ?? undefined,
      destinationLabel: exitRow.destination_label,
      destinationYardId: exitRow.destination_yard_id ?? undefined,
      exitAt: exitRow.exit_at,
      recordedAt: exitRow.recorded_at,
      reason: exitRow.reason ?? undefined,
      courtCaseNumber: exitRow.court_case_number ?? undefined,
      courtName: exitRow.court_name ?? undefined,
      officerName: exitRow.officer_name ?? undefined,
      orderReference: exitRow.order_reference ?? undefined,
      orderDocumentId: exitRow.order_document_id ?? undefined,
      debtOpenAmount: exitRow.debt_open_amount?.toFixed(2),
      debtSnapshot: (exitRow.debt_snapshot ?? null) as ProcessExit["debtSnapshot"],
      createdBy: exitRow.created_by ?? undefined,
      createdAt: exitRow.created_at,
    };

    return { process: appended.process, exit, termDocumentId: termRow.document_id };
  }

  async readChainSnapshot(tenantId: string, processId: string): Promise<ChainSnapshot | undefined> {
    const process = await this.findProcessById(tenantId, processId);
    if (!process) return undefined;
    const events = await this.listEvents(tenantId, processId);
    const crossAnchors = await this.listAuditAnchors(tenantId, processId);
    return { head: { seq: process.custodySeqHead, hash: process.custodyHashHead ?? null }, events, crossAnchors };
  }

  // Compõe o PrismaYardRepository sobre o MESMO executor de tx (allocate/vacate/move rodam na mesma transação).
  private async yardRepository(): Promise<import("../yard/yard-prisma.repository.js").PrismaYardRepository> {
    const { PrismaYardRepository } = await import("../yard/yard-prisma.repository.js");
    return new PrismaYardRepository(this.client);
  }

  async findSpotAccessScope(tenantId: string, spotId: string): Promise<SpotAccessScope | undefined> {
    const rows = await this.client.$queryRaw<Array<{ branch_id: string | null; yard_id: string }>>`
      SELECT y.branch_id, ya.yard_id
      FROM yard_spots ys
      JOIN yard_areas ya ON ya.tenant_id = ys.tenant_id AND ya.id = ys.area_id
      JOIN yards y ON y.tenant_id = ya.tenant_id AND y.id = ya.yard_id
      WHERE ys.tenant_id = ${tenantId}::uuid AND ys.id = ${spotId}::uuid
    `;
    const row = rows[0];
    return row ? { branchId: row.branch_id ?? undefined, yardId: row.yard_id } : undefined;
  }
}

// Wrapper RLS: cada método abre uma transação com app.current_tenant_id (setTenantRlsContext). Os appends
// rodam TODO o fluxo (FOR UPDATE + insert + head + cross-anchor) numa só tx.
export class RlsPrismaImpoundRepository implements ImpoundRepository {
  constructor(private readonly prismaClient: PrismaClient) {}

  readReceptionDocuments(input: ReceptionDocumentScope): Promise<ReceptionDocumentsView> {
    return withTenantRls(this.prismaClient, input.tenantId,
      (tx) => new PrismaImpoundRepository(tx).readReceptionDocuments(input), { isolationLevel: "RepeatableRead" });
  }

  confirmReceptionDocuments(input: ConfirmReceptionDocuments): Promise<ReceptionDocumentsView> {
    return withTenantRls(this.prismaClient, input.tenantId,
      (tx) => new PrismaImpoundRepository(tx).confirmReceptionDocuments(input));
  }
  recordReceptionPending(input: RecordReceptionPendingInput): Promise<void> {
    return withTenantRls(this.prismaClient, input.tenantId,
      (tx) => new PrismaImpoundRepository(tx).recordReceptionPending(input));
  }

  listLatestReceptionPending(tenantId: string, processIds: readonly string[]): Promise<ReadonlyMap<string, ReceptionPending>> {
    return withTenantRls(this.prismaClient, tenantId,
      (tx) => new PrismaImpoundRepository(tx).listLatestReceptionPending(tenantId, processIds));
  }

  private get client(): PrismaClient { return this.prismaClient; }

  findProcessByOpenAction(tenantId: string, openActionId: string): Promise<ImpoundProcess & { readonly openRequestHash: string } | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundRepository(tx).findProcessByOpenAction(tenantId, openActionId));
  }

  findOpenProcessesByPlate(tenantId: string, yardId: string, plate: string): Promise<readonly ImpoundProcess[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundRepository(tx).findOpenProcessesByPlate(tenantId, yardId, plate));
  }

  createProcess(input: CreateImpoundProcessInput): Promise<ImpoundProcess> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaImpoundRepository(tx).createProcess(input));
  }

  findProcessPlace(process: ImpoundProcess): Promise<ImpoundProcessPlace> {
    return withTenantRls(this.prismaClient, process.tenantId, (tx) => new PrismaImpoundRepository(tx).findProcessPlace(process));
  }

  findActiveAuctionLot(tenantId: string, processId: string): Promise<ActiveAuctionLot | null> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundRepository(tx).findActiveAuctionLot(tenantId, processId));
  }

  listProcesses(input: ListImpoundProcessInput): Promise<ListImpoundProcessResult> {
    return withTenantRls(
      this.prismaClient,
      input.tenantId,
      (tx) => new PrismaImpoundRepository(tx).listProcesses(input),
      input.includeQueueTotals ? { isolationLevel: "RepeatableRead" } : undefined,
    );
  }

  aggregateExits(input: ImpoundExitAggregateQuery): Promise<ImpoundExitAggregates> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaImpoundRepository(tx).aggregateExits(input));
  }

  countAuctionEligibleWithoutLotByVehicleType(input: ListImpoundProcessInput): Promise<Array<{ vehicleTypeId: string | null; name: string | null; count: number }>> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaImpoundRepository(tx).countAuctionEligibleWithoutLotByVehicleType(input));
  }

  findExitSummary(tenantId: string, processId: string): Promise<ImpoundProcessExitSummary | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundRepository(tx).findExitSummary(tenantId, processId));
  }

  findProcessById(tenantId: string, processId: string): Promise<ImpoundProcess | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundRepository(tx).findProcessById(tenantId, processId));
  }

  serviceOrderOf(input: { readonly tenantId: string; readonly processId: string }): Promise<string | null> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaImpoundRepository(tx).serviceOrderOf(input));
  }

  listScopedProcesses(tenantId: string, scope?: { allowedYardIds: readonly string[]; allowedProfileIds: readonly string[]; allowedBranchIds: readonly string[] }): Promise<readonly ImpoundProcessSummary[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundRepository(tx).listScopedProcesses(tenantId, scope));
  }

  listLegalRestrictions(tenantId: string, processId: string): Promise<readonly ProcessLegalRestriction[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundRepository(tx).listLegalRestrictions(tenantId, processId));
  }

  listActiveLegalRestrictions(tenantId: string, processIds: readonly string[]): Promise<readonly ProcessLegalRestriction[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundRepository(tx).listActiveLegalRestrictions(tenantId, processIds));
  }

  createLegalRestriction(input: CreateLegalRestrictionInput): Promise<ProcessLegalRestriction> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaImpoundRepository(tx).createLegalRestriction(input));
  }

  updateLegalRestriction(input: UpdateLegalRestrictionInput): Promise<ProcessLegalRestriction | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaImpoundRepository(tx).updateLegalRestriction(input));
  }

  getOperationalProfile(tenantId: string, processId: string): Promise<ProcessOperationalProfile | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundRepository(tx).getOperationalProfile(tenantId, processId));
  }

  upsertOperationalProfile(input: UpsertOperationalProfileInput): Promise<ProcessOperationalProfile> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaImpoundRepository(tx).upsertOperationalProfile(input));
  }

  findLatestByPlate(tenantId: string, plate: string): Promise<ImpoundProcess | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundRepository(tx).findLatestByPlate(tenantId, plate));
  }

  updateProcess(input: UpdateImpoundProcessInput): Promise<ImpoundProcess | undefined> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaImpoundRepository(tx).updateProcess(input));
  }

  createLateEntryGrant(input: CreateLateEntryGrantInput): Promise<LateEntryGrant> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaImpoundRepository(tx).createLateEntryGrant(input));
  }

  findLateEntryGrant(tenantId: string, requesterUserId: string, scope: "impound_entry", validOn: string): Promise<LateEntryGrant | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundRepository(tx).findLateEntryGrant(tenantId, requesterUserId, scope, validOn));
  }

  listEvents(tenantId: string, processId: string): Promise<readonly CustodyEvent[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundRepository(tx).listEvents(tenantId, processId));
  }
  listApprovalUndos(tenantId: string, processId: string): Promise<readonly ApprovalUndoDetail[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundRepository(tx).listApprovalUndos(tenantId, processId));
  }

  listAuditAnchors(tenantId: string, processId: string): Promise<readonly CrossAnchor[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundRepository(tx).listAuditAnchors(tenantId, processId));
  }

  applyTransition(input: ApplyTransitionInput): Promise<ImpoundProcess> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaImpoundRepository(tx).applyTransition(input));
  }

  linkServiceOrder(input: ServiceOrderLinkInput): Promise<ServiceOrderLinkResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaImpoundRepository(tx).linkServiceOrder(input));
  }

  listServiceOrderLinkOptions(input: ServiceOrderLinkOptionsInput): Promise<ServiceOrderLinkOptionsPage> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaImpoundRepository(tx).listServiceOrderLinkOptions(input));
  }

  appendEvent(input: AppendEventInput): Promise<AppendEventResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaImpoundRepository(tx).appendEvent(input));
  }

  openFromRemovalAtomic(input: OpenFromRemovalInput): Promise<ImpoundProcess> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaImpoundRepository(tx).openFromRemovalAtomic(input));
  }

  // ── PR-06 ─────────────────────────────────────────────────────────────────────────────────────────────────
  findInspectionByProcess(tenantId: string, processId: string): Promise<IntakeInspection | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundRepository(tx).findInspectionByProcess(tenantId, processId));
  }

  upsertInspection(input: UpsertIntakeInspectionInput): Promise<IntakeInspection> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaImpoundRepository(tx).upsertInspection(input));
  }

  addInspectionPhoto(input: AddInspectionPhotoInput): Promise<AddInspectionPhotoResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaImpoundRepository(tx).addInspectionPhoto(input));
  }

  findInspectionPhotoByClientActionKey(tenantId: string, inspectionId: string, clientActionKey: string): Promise<InspectionPhotoReplayFacts | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundRepository(tx).findInspectionPhotoByClientActionKey(tenantId, inspectionId, clientActionKey));
  }

  listInspectionPhotos(tenantId: string, inspectionId: string): Promise<readonly InspectionPhoto[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundRepository(tx).listInspectionPhotos(tenantId, inspectionId));
  }

  listInspectionPhotosByProcess(tenantId: string, processId: string): Promise<readonly InspectionPhoto[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundRepository(tx).listInspectionPhotosByProcess(tenantId, processId));
  }

  listRepairPhotos(tenantId: string, inspectionId: string, presentationId: string, includeInvalidated = false): Promise<readonly InspectionPhoto[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) =>
      new PrismaImpoundRepository(tx).listRepairPhotos(tenantId, inspectionId, presentationId, includeInvalidated));
  }

  getInspectionPhotoAttachment(tenantId: string, processId: string, attachmentId: string, includeInvalidated?: boolean): Promise<InspectionPhotoAttachment | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundRepository(tx).getInspectionPhotoAttachment(tenantId, processId, attachmentId, includeInvalidated));
  }

  invalidateInspectionPhoto(input: InvalidateInspectionPhotoInput): Promise<InvalidateInspectionPhotoResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaImpoundRepository(tx).invalidateInspectionPhoto(input));
  }

  listInspectionPhotosHistory(tenantId: string, inspectionId: string): Promise<readonly InspectionPhoto[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundRepository(tx).listInspectionPhotosHistory(tenantId, inspectionId));
  }

  completeInspection(input: CompleteInspectionInput): Promise<CompleteInspectionResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaImpoundRepository(tx).completeInspection(input));
  }

  // B-LEG-M02-10b — versão, projeção e evento numa ÚNICA tx (a que este wrapper abre).
  correctInspectionVersion(input: CorrectInspectionVersionInput): Promise<CorrectInspectionVersionResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaImpoundRepository(tx).correctInspectionVersion(input));
  }

  listInspectionVersions(tenantId: string, processId: string): Promise<readonly IntakeInspectionVersion[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundRepository(tx).listInspectionVersions(tenantId, processId));
  }

  getIntakeState(tenantId: string, processId: string): Promise<IntakeState | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundRepository(tx).getIntakeState(tenantId, processId));
  }

  async listInspectionReviewFacts(tenantId: string, processes: readonly ImpoundProcess[]): Promise<readonly InspectionReviewFacts[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundRepository(tx).listInspectionReviewFacts(tenantId, processes));
  }

  findSpotAccessScope(tenantId: string, spotId: string): Promise<SpotAccessScope | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) =>
      new PrismaImpoundRepository(tx).findSpotAccessScope(tenantId, spotId),
    );
  }

  assignSpotAtomic(input: AssignSpotAtomicInput): Promise<ImpoundProcess> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaImpoundRepository(tx).assignSpotAtomic(input));
  }

  vacateSpotAtomic(input: VacateSpotAtomicInput): Promise<ImpoundProcess> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaImpoundRepository(tx).vacateSpotAtomic(input));
  }

  postRefusedExitDebt(input: RefusedExitDebtInput): Promise<void> {
    // Pode lançar muitas diárias de uma vez: mesmo prazo da correção da entrada.
    return this.prismaClient.$transaction(
      async (tx) => {
        await setTenantRlsContext(tx, input.tenantId);
        await new PrismaImpoundRepository(tx).postRefusedExitDebt(input);
      },
      { timeout: ENTRY_CORRECTION_TX_TIMEOUT_MS },
    );
  }

  checkYardTransferDestination(input: YardTransferDestination): Promise<void> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaImpoundRepository(tx).checkYardTransferDestination(input));
  }

  startYardTransfer(input: StartYardTransferInput): Promise<YardTransfer> {
    // Pode lançar muitas diárias de uma vez: mesmo prazo da correção da entrada.
    return this.prismaClient.$transaction(
      async (tx) => {
        await setTenantRlsContext(tx, input.tenantId);
        return new PrismaImpoundRepository(tx).startYardTransfer(input);
      },
      { timeout: ENTRY_CORRECTION_TX_TIMEOUT_MS },
    );
  }

  listYardTransferOptions(query: YardTransferOptionsQuery): Promise<readonly YardTransferOption[]> {
    return withTenantRls(this.prismaClient, query.tenantId, (tx) => new PrismaImpoundRepository(tx).listYardTransferOptions(query));
  }

  receiveYardTransfer(input: ReceiveYardTransferInput): Promise<ReceivedYardTransfer> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaImpoundRepository(tx).receiveYardTransfer(input));
  }

  cancelYardTransfer(input: CancelYardTransferInput): Promise<YardTransfer> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaImpoundRepository(tx).cancelYardTransfer(input));
  }

  findYardTransfer(tenantId: string, processId: string, transferId: string): Promise<YardTransfer | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundRepository(tx).findYardTransfer(tenantId, processId, transferId));
  }

  listYardTransfersInTransit(query: YardTransferInTransitQuery): Promise<readonly YardTransferView[]> {
    return withTenantRls(this.prismaClient, query.tenantId, (tx) => new PrismaImpoundRepository(tx).listYardTransfersInTransit(query));
  }

  performOtherDestinationExit(input: OtherDestinationExitInput): Promise<ImpoundProcessExitResult> {
    return withTenantRls(
      this.prismaClient, input.tenantId,
      (tx) => new PrismaImpoundRepository(tx).performOtherDestinationExit(input),
      { maxWait: 5_000, timeout: 60_000 },
    );
  }

  holdProcessAtomic(input: HoldProcessInput): Promise<ImpoundHoldResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaImpoundRepository(tx).holdProcessAtomic(input));
  }

  releaseHoldAtomic(input: ReleaseHoldInput): Promise<ImpoundHoldResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaImpoundRepository(tx).releaseHoldAtomic(input));
  }

  assertNoActiveExitHold(tenantId: string, processId: string): Promise<void> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundRepository(tx).assertNoActiveExitHold(tenantId, processId));
  }

  getVoidFinancialFacts(tenantId: string, processId: string): Promise<{ hasIssuedCharge: boolean; hasSentNotification: boolean; hasExit: boolean }> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundRepository(tx).getVoidFinancialFacts(tenantId, processId));
  }

  private async createVoidAction(client: PrismaExecutor, input: VoidProcessInput): Promise<{
    readonly spots: VoidSpots; readonly voidAction: ImpoundVoidAction; readonly existing: boolean;
  }> {
    const work = async (executor: PrismaExecutor) => {
      await setTenantRlsContext(executor, input.tenantId);
      const repository = new PrismaImpoundRepository(executor);
      const validation = await repository.validateVoidProcess(input);
      if (validation.existing) return { spots: validation.spots, voidAction: validation.existing, existing: true };
      const row = await executor.impoundVoidAction.create({ data: {
        tenant_id: input.tenantId, process_id: input.processId, actor_id: input.actorId,
        client_action_id: input.clientActionId, request_hash: input.requestHash,
        reason: input.reason, occurred_at: input.occurredAt,
      } });
      return { spots: validation.spots, voidAction: mapVoidAction(row), existing: false };
    };
    if (client === this.prismaClient) return withTenantRls(this.prismaClient, input.tenantId, work);
    return work(client);
  }

  private async runVoidFailpointForTests(phase: "after_first_write"): Promise<void> {
    await voidFailpointForTests?.(phase);
  }

  async voidProcessAtomic(input: VoidProcessInput): Promise<ImpoundVoidResult> {
    if (input.duplicateOfProcessId) {
      // Importação tardia, como a da vaga: o livro de cobranças não fecha ciclo entre módulos. Mesma transação do ato.
      const { PrismaChargeRepository } = await import("../charging/charge-prisma.repository.js");
      return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaImpoundRepository(tx, new PrismaChargeRepository(tx)).voidProcessAtomic(input));
    }
    return this.client.$transaction(async (tx) => {
      const voidAction = await this.createVoidAction(tx, input);
      await this.runVoidFailpointForTests("after_first_write");
      const repository = new PrismaImpoundRepository(tx);
      if (voidAction.existing) {
        const process = await repository.findProcessById(input.tenantId, input.processId);
        if (!process) throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
        return { process, voidAction: voidAction.voidAction };
      }
      return repository.finishVoidProcess(input, voidAction.spots, voidAction.voidAction);
    });
  }

  private async createReentryAction(client: PrismaExecutor, input: ReenterProcessInput) {
    await setTenantRlsContext(client, input.tenantId);
    return new PrismaImpoundRepository(client).createReentryAction(input);
  }

  private async runReentryFailpointForTests(phase: "after_first_write"): Promise<void> {
    await reentryFailpointForTests?.(phase);
  }

  reenterProcessAtomic(input: ReenterProcessInput): Promise<ImpoundReentryResult> {
    return this.client.$transaction(async (tx) => {
      const reentryAction = await this.createReentryAction(tx, input);
      await this.runReentryFailpointForTests("after_first_write");
      return new PrismaImpoundRepository(tx).finishReentryProcess(input, reentryAction);
    });
  }

  performJudicialExit(input: JudicialExitInput): Promise<ImpoundProcessExitResult> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaImpoundRepository(tx).performJudicialExit(input));
  }

  moveSpotAtomic(input: MoveSpotAtomicInput): Promise<ImpoundProcess> {
    return withTenantRls(this.prismaClient, input.tenantId, (tx) => new PrismaImpoundRepository(tx).moveSpotAtomic(input));
  }

  // VOLTA conf-pr676-seg-7-559 (AT-01) — a correção da data de entrada é UMA transação: custódia (processo, evento,
  // head/hash, âncora), ledger (estornos e diárias retroativas com os seus eventos) e a resolução de tarifa rodam
  // TODOS sobre a mesma tx. Nenhum wrapper Rls* é chamado aqui dentro (abriria outra transação). Exceção em qualquer
  // passo = rollback de tudo. O prazo é o da reconciliação de uma correção longa, não o padrão de 5 s.
  async runEntryCorrection<T>(tenantId: string, _processId: string, work: (scope: EntryCorrectionScope) => Promise<T>): Promise<T> {
    const [{ PrismaChargeRepository }, { ChargeService }, { PrismaTariffRepository }, { PrismaPriceTableRepository }, { resolveTariff }, { resolvePublishedPriceTableIdsScoped }] =
      await Promise.all([
        import("../charging/charge-prisma.repository.js"),
        import("../charging/charge.service.js"),
        import("../tariffs/tariff-prisma.repository.js"),
        import("../price-tables/price-table-prisma.repository.js"),
        import("../tariffs/tariff-resolution.js"),
        import("../price-tables/price-table-resolution.js"),
      ]);
    return this.prismaClient.$transaction(
      async (tx) => {
        await setTenantRlsContext(tx, tenantId);
        const tariffs = new PrismaTariffRepository(tx);
        const priceTables = new PrismaPriceTableRepository(tx);
        const charges = new ChargeService(new PrismaChargeRepository(tx), (input) =>
          resolveTariff(tariffs, (scoped) => resolvePublishedPriceTableIdsScoped(priceTables, scoped), input),
        );
        return work({
          impound: new PrismaImpoundRepository(tx),
          reconcileDailyAccrual: (input) =>
            charges.reconcileDailyAccrual(input.tenantId, input.processId, input.actorId, new Date(), input.previousEnteredAt),
        });
      },
      { timeout: ENTRY_CORRECTION_TX_TIMEOUT_MS },
    );
  }

  // verify-snapshot (D-Ω5P-REC-07): head/events/anchors num ÚNICO snapshot REPEATABLE READ ⇒ o verifyChain
  // nunca vê estados de instantes diferentes sob append concorrente (elimina o count_/cross_anchor_mismatch
  // TRANSITÓRIO; jamais falso-negativo — nunca esconde adulteração).
  loadEntryPricingContext(tenantId: string, profileId: string, yardId: string | undefined): Promise<EntryPricingContext | undefined> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundRepository(tx).loadEntryPricingContext(tenantId, profileId, yardId));
  }

  listProfileRemovalCatalogs(tenantId: string, profileId: string): Promise<readonly EntryCatalogRef[]> {
    return withTenantRls(this.prismaClient, tenantId, (tx) => new PrismaImpoundRepository(tx).listProfileRemovalCatalogs(tenantId, profileId));
  }

  readChainSnapshot(tenantId: string, processId: string): Promise<ChainSnapshot | undefined> {
    return this.prismaClient.$transaction(
      async (tx) => {
        await setTenantRlsContext(tx, tenantId);
        return new PrismaImpoundRepository(tx).readChainSnapshot(tenantId, processId);
      },
      { isolationLevel: "RepeatableRead" },
    );
  }
}

// B-LEG-M06-05a — libera, no MESMO executor da transação do chamador, toda vaga ocupada pelo processo (ordem da saída
// para outro destino). Sem transação interna: quem chama é dono do commit. Reusado pela retirada do arrematante.
export async function vacateAuctionPickupSpots(
  executor: PrismaClient | Prisma.TransactionClient,
  input: { readonly tenantId: string; readonly processId: string; readonly actorId?: string },
): Promise<void> {
  const spots = await executor.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM yard_spots WHERE tenant_id = ${input.tenantId}::uuid AND current_process_id = ${input.processId}::uuid
  `;
  const { PrismaYardRepository } = await import("../yard/yard-prisma.repository.js");
  const yard = new PrismaYardRepository(executor);
  for (const spot of spots) {
    await yard.vacate({ tenantId: input.tenantId, spotId: spot.id, actorId: input.actorId, expectedProcessId: input.processId });
  }
}

export async function createPrismaImpoundRepository(): Promise<RlsPrismaImpoundRepository> {
  const { prisma } = await import("../../database/prisma.js");
  return new RlsPrismaImpoundRepository(prisma);
}

export type ImpoundAccessScopeFilter = Pick<
  ListImpoundProcessInput,
  "allowedYardIds" | "allowedBranchIds" | "allowedProfileIds"
>;

function hasImpoundAccessDimension(scope: ImpoundAccessScopeFilter): boolean {
  const dimensionValues = [scope.allowedYardIds, scope.allowedBranchIds, scope.allowedProfileIds];
  const hasAccessDimension = dimensionValues.some((value) => value !== undefined);
  return hasAccessDimension;
}

export function buildImpoundAccessScopeWhere(
  scope: ImpoundAccessScopeFilter,
): Prisma.ImpoundProcessWhereInput | undefined {
  if (!hasImpoundAccessDimension(scope)) return undefined;
  const yardIds = [...(scope.allowedYardIds ?? [])];
  const branchIds = [...(scope.allowedBranchIds ?? [])];
  const profileIds = [...(scope.allowedProfileIds ?? [])];
  const dimensionFilters: Prisma.ImpoundProcessWhereInput[] = [];
  if (yardIds.length > 0) dimensionFilters.push({ yard_id: { in: yardIds } });
  if (branchIds.length > 0) dimensionFilters.push({ yard: { branch_id: { in: branchIds } } });
  if (profileIds.length > 0) dimensionFilters.push({ profile_id: { in: profileIds } });
  // B-LEG-M01-11 R3-02 (VOLTA-848): três dimensões presentes e vazias = NEGAÇÃO explícita. Nunca `{ OR: [] }`,
  // que dentro de um AND vira verdadeiro no Prisma 7.8 e liberaria a organização inteira a quem não tem grant.
  if (dimensionFilters.length === 0) return { id: { in: [] } };
  return { OR: dimensionFilters };
}

export function buildImpoundAccessScopeSql(scope: ImpoundAccessScopeFilter): Prisma.Sql {
  if (!hasImpoundAccessDimension(scope)) return Prisma.empty;
  const yardIds = [...(scope.allowedYardIds ?? [])];
  const branchIds = [...(scope.allowedBranchIds ?? [])];
  const profileIds = [...(scope.allowedProfileIds ?? [])];
  const dimensionSql: Prisma.Sql[] = [];
  if (yardIds.length > 0) {
    dimensionSql.push(Prisma.sql`ip.yard_id IN (${Prisma.join(yardIds.map((id) => Prisma.sql`${id}::uuid`))})`);
  }
  if (branchIds.length > 0) {
    dimensionSql.push(
      Prisma.sql`EXISTS (SELECT 1 FROM yards y WHERE y.id = ip.yard_id AND y.tenant_id = ip.tenant_id AND y.branch_id IN (${Prisma.join(branchIds.map((id) => Prisma.sql`${id}::uuid`))}))`,
    );
  }
  if (profileIds.length > 0) {
    dimensionSql.push(Prisma.sql`ip.profile_id IN (${Prisma.join(profileIds.map((id) => Prisma.sql`${id}::uuid`))})`);
  }
  if (dimensionSql.length === 0) return Prisma.sql`AND FALSE`;
  return Prisma.sql`AND (${Prisma.join(dimensionSql, " OR ")})`;
}

// B-LEG-M08-03b — lacuna de pessoa: Sem proprietário / Proprietário sem endereço (predicado no MESMO where).
function personGapWhere(gap: PersonGap): Prisma.ProcessPartyRoleListRelationFilter {
  if (gap === "missing_owner") {
    return { none: { role: "OWNER", ended_at: null } };
  }
  return {
    some: {
      role: "OWNER",
      ended_at: null,
      party: {
        contacts: {
          none: {
            is_current: true,
            OR: [{ street: { not: null } }, { postal_code: { not: null } }],
          },
        },
      },
    },
  };
}

function buildWhere(input: ListImpoundProcessInput): Prisma.ImpoundProcessWhereInput {
  const search = input.search?.trim();
  const normalizedPlate = search ? normalizePlateKey(search) : undefined;
  const periodWhere = buildPeriodWhere(input);

  let searchOr: Prisma.ImpoundProcessWhereInput[] | undefined;
  if (search) {
    searchOr = [
      { vehicle_plate: { contains: search, mode: "insensitive" } },
      { vehicle_chassis: { contains: search, mode: "insensitive" } },
      { vehicle_renavam: { contains: search, mode: "insensitive" } },
      { vehicle_brand: { contains: search, mode: "insensitive" } },
      { vehicle_model: { contains: search, mode: "insensitive" } },
      { vehicle_color: { contains: search, mode: "insensitive" } },
      { removal_document_number: { contains: search, mode: "insensitive" } },
      { origin_authority: { contains: search, mode: "insensitive" } },
    ];
    if (normalizedPlate && normalizedPlate !== search) {
      searchOr.push({ vehicle_plate: { contains: normalizedPlate, mode: "insensitive" } });
    }
    // B-LEG-M01-02 (conserto do achado 4): a busca SEM hífen também acha a placa gravada COM hífen (Mercosul
    // "ABC-1D23"). O repositório de memória normaliza os dois lados; aqui o contains não aplica função na coluna,
    // então acrescentamos a variante hifenizada da chave normalizada quando ela difere da busca.
    const hyphenatedPlate = normalizedPlate ? withPlateHyphen(normalizedPlate) : undefined;
    if (hyphenatedPlate && hyphenatedPlate !== search && hyphenatedPlate !== normalizedPlate) {
      searchOr.push({ vehicle_plate: { contains: hyphenatedPlate, mode: "insensitive" } });
    }
    // B-LEG-M01-03 (aceite 013) — chassi e RENAVAM formatados (espaços/pontuação) também casam a chave canônica.
    const normalizedChassis = search ? normalizeChassisKey(search) : undefined;
    if (normalizedChassis && normalizedChassis !== search) {
      searchOr.push({ vehicle_chassis: { contains: normalizedChassis, mode: "insensitive" } });
    }
    const normalizedRenavam = search && !/\p{L}/u.test(search) ? normalizeRenavamKey(search) : undefined; // placa e chassi não são RENAVAM
    if (normalizedRenavam && normalizedRenavam !== search) {
      searchOr.push({ vehicle_renavam: { contains: normalizedRenavam, mode: "insensitive" } });
    }
  }

  const scopeWhere = buildImpoundAccessScopeWhere({
    allowedYardIds: input.allowedYardIds,
    allowedBranchIds: input.allowedBranchIds,
    allowedProfileIds: input.allowedProfileIds,
  });

  // B-LEG-M01-11 R3-01 (VOLTA-848): o recorte do ator e a busca textual são elementos PRÓPRIOS de AND — cada um
  // carrega o seu próprio `OR` e nenhum sobrescreve o outro por spread no nível de cima do `where`.
  return {
    AND: [
      // Espelho de `personGapMatches` (memória): com o nome informado no cadastro, não está sem proprietário.
      ...(input.personGap === "missing_owner" ? [{ OR: [{ owner_name: null }, { owner_name: "" }] }] : []),
      {
        tenant_id: input.tenantId,
        ...(input.processIds !== undefined ? { id: { in: [...input.processIds] } } : {}),
        ...(input.personGap !== undefined ? { party_roles: personGapWhere(input.personGap) } : {}),
        ...(input.delivered === true ? { service_order: { is: { status: "completed" } } } : {}),
        ...(input.statuses !== undefined ? { status: { in: [...input.statuses] } } : {}),
        ...(input.unassignedYard ? { yard_id: null } : input.yardId !== undefined ? { yard_id: input.yardId } : {}),
        ...(input.profileId !== undefined ? { profile_id: input.profileId } : {}),
        ...(input.branchId !== undefined ? { branch_id: input.branchId } : {}),
        ...(input.uopId !== undefined ? { OR: [{ authority_unit_id: input.uopId }, { uop_id: input.uopId }] } : {}),
        ...(input.supplierId !== undefined ? { supplier_id: input.supplierId } : {}),
        ...(input.towDriverId !== undefined ? { tow_driver_id: input.towDriverId } : {}),
        ...(input.vehicleTypeId !== undefined ? { vehicle_type_id: input.vehicleTypeId } : {}),
        ...(input.financialInstitutionId !== undefined ? { financial_institution_id: input.financialInstitutionId } : {}),
        ...(input.financed === true ? { financial_institution_id: { not: null } } : {}),
        ...(input.financed === false ? { financial_institution_id: null } : {}),
        ...(input.plate !== undefined ? { vehicle_plate: input.plate } : {}),
        ...(input.exactAuthority !== undefined ? { origin_authority: input.exactAuthority }
          : input.authority !== undefined ? { origin_authority: { contains: input.authority, mode: "insensitive" } } : {}),
        ...(periodWhere ?? {}),
      },
      ...(scopeWhere ? [scopeWhere] : []),
      ...(searchOr ? [{ OR: searchOr }] : []),
    ],
  };
}

// FP-5a — a entrega é a conclusão da OS vinculada; OS aberta ou cancelada não é entrega.
function mapDelivery(
  order: { readonly status: string; readonly completed_at: Date | null; readonly completed_by: string | null } | null,
): ImpoundProcessDelivery | undefined {
  if (order?.status !== "completed") return undefined;
  return { deliveredAt: order.completed_at ?? undefined, deliveredBy: order.completed_by ?? undefined };
}

function needsExitPredicate(input: ListImpoundProcessInput): boolean {
  return input.exitKinds !== undefined || input.destinationType !== undefined || input.yardDaysMin !== undefined || input.yardDaysMax !== undefined || input.termPending === true;
}

function exitPredicatesSql(input: ListImpoundProcessInput): Prisma.Sql {
  return Prisma.sql`
    ${input.exitKinds === undefined ? Prisma.empty : Prisma.sql`AND e.kind IN (${Prisma.join(input.exitKinds)})`}
    ${input.destinationType === undefined ? Prisma.empty : Prisma.sql`AND e.destination_type = ${input.destinationType}`}
    ${input.periodField !== "exit" || input.periodStart === undefined ? Prisma.empty : Prisma.sql`AND e.exit_at >= ${input.periodStart}`}
    ${input.periodField !== "exit" || input.periodEnd === undefined ? Prisma.empty : Prisma.sql`AND e.exit_at <= ${endOfBusinessDay(input.periodEnd)}`}
    ${input.yardDaysMin === undefined ? Prisma.empty : Prisma.sql`AND FLOOR(EXTRACT(EPOCH FROM (e.exit_at - p.entered_at)) / 86400)::int >= ${input.yardDaysMin}`}
    ${input.yardDaysMax === undefined ? Prisma.empty : Prisma.sql`AND FLOOR(EXTRACT(EPOCH FROM (e.exit_at - p.entered_at)) / 86400)::int <= ${input.yardDaysMax}`}
    ${input.termPending !== true ? Prisma.empty : Prisma.sql`AND NOT EXISTS (SELECT 1 FROM process_document_prints pr WHERE pr.tenant_id = e.tenant_id AND pr.process_id = e.process_id AND pr.document_type = 'JUDICIAL_RELEASE_TERM')`}
  `;
}

// B-LEG-M01-02 — ordenação de servidor. Sem sort_by, mantém created_at desc (default atual). Com sort_by, ordena
// pela coluna permitida (allowlist validada no serviço), vazios sempre no fim e desempate por id (página estável).
function buildOrderBy(input: ListImpoundProcessInput): Prisma.ImpoundProcessOrderByWithRelationInput[] {
  const tieBreak: Prisma.ImpoundProcessOrderByWithRelationInput = { id: "asc" };
  if (input.sortBy === undefined) return [{ created_at: "desc" }, tieBreak];
  const sort = input.sortDir === "asc" ? "asc" : "desc";
  switch (input.sortBy) {
    case "entered_at":
      return [{ entered_at: { sort, nulls: "last" } }, tieBreak];
    case "vehicle_plate":
      return [{ vehicle_plate: { sort, nulls: "last" } }, tieBreak];
    case "vehicle_brand":
      return [{ vehicle_brand: { sort, nulls: "last" } }, tieBreak];
    case "vehicle_model":
      return [{ vehicle_model: { sort, nulls: "last" } }, tieBreak];
    case "vehicle_color":
      return [{ vehicle_color: { sort, nulls: "last" } }, tieBreak];
    case "status":
      return [{ status: sort }, tieBreak];
    case "origin_authority":
      return [{ origin_authority: sort }, tieBreak];
    case "created_at":
      return [{ created_at: sort }, tieBreak];
  }
}

// B-LEG-M01-02 (conserto do achado 1) — filtro de período. "entry" filtra entered_at; "exit" filtra a data de
// saída (impound_releases.released_at de uma liberação consumada). periodEnd = fim do dia de negócio (inclusive, aceite
// 009). Sem intervalo pedido, não filtra (a janela padrão de 3 meses da fila de liberados é aplicada no serviço).
function buildPeriodWhere(input: ListImpoundProcessInput): Prisma.ImpoundProcessWhereInput | undefined {
  if (input.periodStart === undefined && input.periodEnd === undefined) return undefined;
  if (input.periodField === "exit" && input.exitKinds !== undefined) return undefined;
  const range = {
    ...(input.periodStart !== undefined ? { gte: input.periodStart } : {}),
    ...(input.periodEnd !== undefined ? { lte: endOfBusinessDay(input.periodEnd) } : {}),
  };
  if ((input.periodField ?? "entry") === "exit") {
    return { releases: { some: { released_at: range } } };
  }
  return { entered_at: range };
}


// B-LEG-M01-02 (conserto do achado 4) — variante hifenizada da placa normalizada ("ABC1D23" → "ABC-1D23"),
// usada só quando o alfanumérico tem exatamente 7 caracteres (padrão Brasil antigo e Mercosul).
function withPlateHyphen(plate: string): string | undefined {
  if (!/^[A-Z0-9]{7}$/.test(plate)) return undefined;
  return `${plate.slice(0, 3)}-${plate.slice(3)}`;
}

type ProcessRecord = {
  readonly id: string;
  readonly tenant_id: string;
  readonly vehicle_plate: string | null;
  readonly vehicle_chassis: string | null;
  readonly vehicle_renavam: string | null;
  readonly vehicle_brand: string | null;
  readonly vehicle_model: string | null;
  readonly vehicle_color: string | null;
  readonly vehicle_year: number | null;
  readonly vehicle_category: string | null;
  readonly vehicle_type_id: string | null;
  readonly removal_document_number: string | null;
  readonly seal_number?: string | null;
  readonly engine_number?: string | null;
  readonly removal_called_time?: string | null;
  readonly removal_arrival_time?: string | null;
  readonly removal_distance_km?: Prisma.Decimal | null;
  readonly removal_origin_city?: string | null;
  readonly removal_destination_city?: string | null;
  readonly driver_name: string | null;
  readonly owner_name: string | null;
  readonly owner_postal_code: string | null;
  readonly owner_street: string | null;
  readonly owner_number: string | null;
  readonly owner_complement: string | null;
  readonly owner_neighborhood: string | null;
  readonly owner_city: string | null;
  readonly owner_state: string | null;
  readonly owner_ibge: string | null;
  readonly vehicle_unidentified: boolean;
  readonly unidentified_reason: string | null;
  readonly yard_id: string | null;
  readonly profile_id: string;
  readonly branch_id?: string | null;
  readonly uop_id?: string | null;
  readonly authority_unit_id?: string | null;
  readonly supplier_id?: string | null;
  readonly tow_driver_id?: string | null;
  readonly authority_credential_id?: string | null;
  readonly regime_scope: string;
  readonly regime_owner_notif_days: number;
  readonly regime_notice_edict_day: number;
  readonly regime_auction_eligible_day: number;
  readonly regime_auction_edict_business_days: number;
  readonly regime_daily_model: string;
  readonly regime_daily_cap: string;
  readonly regime_release_requirements: Prisma.JsonValue;
  readonly regime_daily_service_catalog_id: string | null;
  readonly regime_daily_date_midnight_rule: boolean;
  readonly regime_daily_date_overnight_rule: boolean;
  readonly regime_daily_free_allowance: Prisma.Decimal | null;
  readonly regime_daily_quantity_cap: Prisma.Decimal | null;
  readonly regime_entry_composition_required: boolean;
  readonly status: string;
  readonly entered_at: Date | null;
  readonly declared_entered_at?: Date | null;
  readonly billing_entry_locked_at?: Date | null;
  readonly billing_entered_at?: Date | null;
  readonly frozen_at: Date | null;
  readonly voided_at?: Date | null;
  readonly origin_authority: string;
  readonly origin_agent_name: string | null;
  readonly authority_case_number: string | null;
  readonly incident_report_number: string | null;
  readonly legal_basis: string | null;
  readonly service_order_id: string | null;
  readonly origin_process_id?: string | null;
  readonly identity_id?: string | null;
  readonly financial_institution_id: string | null;
  readonly financial_institution?: { readonly id: string; readonly name: string } | null;
  readonly custody_seq_head: number;
  readonly custody_hash_head: string | null;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
};

function mapVoidAction(row: {
  id: string; tenant_id: string; process_id: string; actor_id: string;
  client_action_id: string; request_hash: string; reason: string; occurred_at: Date; duplicate_of_process_id: string | null;
}): ImpoundVoidAction {
  return {
    id: row.id, tenantId: row.tenant_id, processId: row.process_id, actorId: row.actor_id,
    clientActionId: row.client_action_id, requestHash: row.request_hash,
    reason: row.reason, occurredAt: row.occurred_at, duplicateOfProcessId: row.duplicate_of_process_id ?? undefined,
  };
}

function mapImpoundReentry(row: {
  readonly id: string;
  readonly tenant_id: string;
  readonly origin_process_id: string;
  readonly new_process_id: string;
  readonly actor_id: string;
  readonly client_action_id: string;
  readonly request_hash: string;
  readonly reason: string;
  readonly origin_exit_at: Date;
  readonly declared_entered_at: Date;
  readonly occurred_at: Date;
}): ImpoundReentry {
  return {
    id: row.id, tenantId: row.tenant_id, originProcessId: row.origin_process_id,
    newProcessId: row.new_process_id, actorId: row.actor_id, clientActionId: row.client_action_id,
    requestHash: row.request_hash, reason: row.reason as ImpoundReentry["reason"],
    originExitAt: row.origin_exit_at, declaredEnteredAt: row.declared_entered_at, occurredAt: row.occurred_at,
  };
}

export function nextYardCivilDayStart(originExitAt: Date, yardTimezone: string): Date {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: yardTimezone, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(originExitAt);
  const fields = new Map(parts.map((part) => [part.type, part.value]));
  const civilDate = `${fields.get("year")}-${fields.get("month")}-${fields.get("day")}`;
  const [year, month, day] = nextM01CalendarDay(civilDate).split("-").map(Number) as [number, number, number];
  return new Date(resolveLegacyWallClock(year, month, day, 0, 0, 0, yardTimezone).instantMs);
}

function mapLegalRestriction(row: DbLegalRestriction): ProcessLegalRestriction {
  return {
    id: row.id, tenantId: row.tenant_id, processId: row.process_id,
    type: row.type as ProcessLegalRestriction["type"], reason: row.reason,
    origin: row.origin as ProcessLegalRestriction["origin"], validFrom: row.valid_from,
    validTo: row.valid_to ?? undefined, caseNumber: row.case_number ?? undefined,
    legacyBlockCode: row.legacy_block_code ?? undefined, closureReason: row.closure_reason ?? undefined,
    createdBy: row.created_by ?? undefined, updatedBy: row.updated_by ?? undefined,
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

function mapOperationalProfile(row: DbOperationalProfile): ProcessOperationalProfile {
  return {
    id: row.id, tenantId: row.tenant_id, processId: row.process_id,
    removalKm: row.removal_km?.toString(), removalPlatformType: row.removal_platform_type ?? undefined,
    declaredVehicleValue: row.declared_vehicle_value?.toString(),
    createdBy: row.created_by ?? undefined, updatedBy: row.updated_by ?? undefined,
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

function mapProcess(record: ProcessRecord): ImpoundProcess {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    vehiclePlate: record.vehicle_plate ?? undefined,
    vehicleChassis: record.vehicle_chassis ?? undefined,
    vehicleRenavam: record.vehicle_renavam ?? undefined,
    vehicleBrand: record.vehicle_brand ?? undefined,
    vehicleModel: record.vehicle_model ?? undefined,
    vehicleColor: record.vehicle_color ?? undefined,
    vehicleYear: record.vehicle_year ?? undefined,
    vehicleCategory: record.vehicle_category ?? undefined,
    vehicleTypeId: record.vehicle_type_id ?? undefined,
    removalDocumentNumber: record.removal_document_number ?? undefined,
    sealNumber: record.seal_number ?? undefined,
    engineNumber: record.engine_number ?? undefined,
    removalCalledTime: record.removal_called_time ?? undefined,
    removalArrivalTime: record.removal_arrival_time ?? undefined,
    removalDistanceKm: record.removal_distance_km?.toString(),
    removalOriginCity: record.removal_origin_city ?? undefined,
    removalDestinationCity: record.removal_destination_city ?? undefined,
    driverName: record.driver_name ?? undefined,
    ownerName: record.owner_name ?? undefined,
    ownerPostalCode: record.owner_postal_code ?? undefined,
    ownerStreet: record.owner_street ?? undefined,
    ownerNumber: record.owner_number ?? undefined,
    ownerComplement: record.owner_complement ?? undefined,
    ownerNeighborhood: record.owner_neighborhood ?? undefined,
    ownerCity: record.owner_city ?? undefined,
    ownerState: record.owner_state ?? undefined,
    ownerIbge: record.owner_ibge ?? undefined,
    vehicleUnidentified: record.vehicle_unidentified,
    unidentifiedReason: record.unidentified_reason ?? undefined,
    yardId: record.yard_id ?? undefined,
    profileId: record.profile_id,
    branchId: record.branch_id ?? undefined,
    uopId: record.uop_id ?? undefined,
    authorityUnitId: record.authority_unit_id ?? undefined,
    supplierId: record.supplier_id ?? undefined,
    towDriverId: record.tow_driver_id ?? undefined,
    authorityCredentialId: record.authority_credential_id ?? undefined,
    regime: {
      scope: record.regime_scope as NonNullable<ImpoundProcess["regime"]>["scope"],
      ownerNotifDays: record.regime_owner_notif_days,
      noticeEdictDay: record.regime_notice_edict_day,
      auctionEligibleDay: record.regime_auction_eligible_day,
      auctionEdictBusinessDays: record.regime_auction_edict_business_days,
      dailyModel: record.regime_daily_model as NonNullable<ImpoundProcess["regime"]>["dailyModel"],
      dailyCap: record.regime_daily_cap as NonNullable<ImpoundProcess["regime"]>["dailyCap"],
      releaseRequirements: releaseRequirementsFromJson(record.regime_release_requirements),
      dailyServiceCatalogId: record.regime_daily_service_catalog_id ?? undefined,
      dailyDateMidnightRule: record.regime_daily_date_midnight_rule === true,
      dailyDateOvernightRule: record.regime_daily_date_overnight_rule === true,
      dailyFreeAllowance: record.regime_daily_free_allowance?.toString(),
      dailyQuantityCap: record.regime_daily_quantity_cap?.toString(),
      entryCompositionRequired: record.regime_entry_composition_required === true,
    },
    status: record.status as ImpoundStatus,
    enteredAt: record.entered_at ?? undefined,
    declaredEnteredAt: record.declared_entered_at ?? undefined,
    billingEntryLockedAt: record.billing_entry_locked_at ?? undefined,
    billingEnteredAt: record.billing_entered_at ?? undefined,
    frozenAt: record.frozen_at ?? undefined,
    voidedAt: record.voided_at ?? undefined,
    originAuthority: record.origin_authority,
    originAgentName: record.origin_agent_name ?? undefined,
    authorityCaseNumber: record.authority_case_number ?? undefined,
    incidentReportNumber: record.incident_report_number ?? undefined,
    legalBasis: record.legal_basis ?? undefined,
    serviceOrderId: record.service_order_id ?? undefined,
    ...(record.origin_process_id ? { originProcessId: record.origin_process_id } : {}),
    ...(record.identity_id ? { identityId: record.identity_id } : {}),
    financialInstitutionId: record.financial_institution_id ?? undefined,
    financialInstitutionName: record.financial_institution?.name,
    custodySeqHead: record.custody_seq_head,
    custodyHashHead: record.custody_hash_head ?? undefined,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

type InspectionRecord = {
  readonly id: string;
  readonly tenant_id: string;
  readonly process_id: string;
  readonly inspected_at: Date;
  readonly agent_name: string | null;
  readonly bodywork_state: string | null;
  readonly paint_state: string | null;
  readonly tires_state: string | null;
  readonly internal_objects: string | null;
  readonly missing_equipment: string | null;
  readonly odometer_km: Prisma.Decimal | null;
  // B-LEG-M02-13a — Ficha de Avaliação.
  readonly door_count: number | null;
  readonly manufacture_year: number | null;
  readonly plate_condition: string | null;
  readonly fuel_type: string | null;
  readonly fuel_quantity: Prisma.Decimal | null;
  readonly has_key: boolean | null;
  readonly observations: string | null;
  readonly signer_name: string | null;
  readonly signature_status: string;
  readonly signed_at: Date | null;
  readonly completed_at: Date | null;
  readonly completed_by: string | null;
  readonly created_by: string | null;
  readonly updated_by: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
};

function mapInspection(record: InspectionRecord): IntakeInspection {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    processId: record.process_id,
    inspectedAt: record.inspected_at,
    agentName: record.agent_name ?? undefined,
    bodyworkState: record.bodywork_state ?? undefined,
    paintState: record.paint_state ?? undefined,
    tiresState: record.tires_state ?? undefined,
    internalObjects: record.internal_objects ?? undefined,
    missingEquipment: record.missing_equipment ?? undefined,
    // Decimal(10,1) → STRING (invariante; nunca number no domínio/payload).
    odometerKm: record.odometer_km !== null ? record.odometer_km.toFixed(1) : undefined,
    // B-LEG-M02-13a — Ficha de Avaliação; fuel_quantity Decimal(10,1) → STRING (mesmo invariante).
    doorCount: record.door_count ?? undefined,
    manufactureYear: record.manufacture_year ?? undefined,
    plateCondition: record.plate_condition ?? undefined,
    fuelType: record.fuel_type ?? undefined,
    fuelQuantity: record.fuel_quantity !== null ? record.fuel_quantity.toFixed(1) : undefined,
    hasKey: record.has_key ?? undefined,
    observations: record.observations ?? undefined,
    signerName: record.signer_name ?? undefined,
    signatureStatus: record.signature_status as SignatureStatus,
    signedAt: record.signed_at ?? undefined,
    completedAt: record.completed_at ?? undefined,
    completedBy: record.completed_by ?? undefined,
    createdBy: record.created_by ?? undefined,
    updatedBy: record.updated_by ?? undefined,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

// B-LEG-M02-10b — linha de versão da vistoria → domínio. `state` validado na APP.
type InspectionVersionRecord = {
  readonly id: string;
  readonly tenant_id: string;
  readonly process_id: string;
  readonly inspection_id: string;
  readonly version: number;
  readonly state: string;
  readonly snapshot: unknown;
  readonly reason: string | null;
  readonly author_id: string | null;
  readonly previous_version_id: string | null;
  readonly created_at: Date;
};

function parseInspectionVersionState(value: string): InspectionVersionState {
  if ((INSPECTION_VERSION_STATES as readonly string[]).includes(value)) return value as InspectionVersionState;
  throw new Error(`unknown intake inspection version state: ${value}`);
}

function mapInspectionVersion(record: InspectionVersionRecord): IntakeInspectionVersion {
  return {
    id: record.id,
    tenantId: record.tenant_id,
    processId: record.process_id,
    inspectionId: record.inspection_id,
    version: record.version,
    state: parseInspectionVersionState(record.state),
    snapshot: record.snapshot as InspectionVersionSnapshot,
    reason: record.reason ?? undefined,
    authorId: record.author_id ?? undefined,
    previousVersionId: record.previous_version_id ?? undefined,
    createdAt: record.created_at,
  };
}

// Linha de foto da vistoria → InspectionPhoto público (campos de invalidação presentes quando houver).
type InspectionAttachmentRow = {
  readonly id: string;
  readonly metadata: unknown;
  readonly status: string;
  readonly created_at: Date;
  readonly checksum_sha256: string | null;
  readonly uploaded_by: string | null;
};

function mapInspectionPhoto(
  row: Pick<InspectionAttachmentRow, "id" | "metadata" | "status" | "created_at">,
  extra: Pick<InspectionPhoto, "uploadedByName" | "invalidatedByName" | "duplicate"> = {},
): InspectionPhoto {
  return {
    id: row.id,
    stage: photoStageFromMetadata(row.metadata),
    position: photoPositionFromMetadata(row.metadata),
    status: row.status,
    createdAt: row.created_at,
    ...extra,
    invalidatedReason: photoInvalidatedReasonFromMetadata(row.metadata),
    invalidatedBy: photoInvalidatedByFromMetadata(row.metadata),
    invalidatedAt: photoInvalidatedAtFromMetadata(row.metadata),
    presentationId: photoMetadataString(row.metadata, "presentationId"),
    releaseId: photoMetadataString(row.metadata, "releaseId"),
  };
}

function photoMetadataString(metadata: unknown, key: "presentationId" | "releaseId"): string | undefined {
  if (!metadata || typeof metadata !== "object" || !(key in metadata)) return undefined;
  const value = (metadata as Record<string, unknown>)[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function photoInvalidatedReasonFromMetadata(metadata: unknown): string | undefined {
  if (metadata && typeof metadata === "object" && "invalidatedReason" in metadata) {
    const value = (metadata as { readonly invalidatedReason?: unknown }).invalidatedReason;
    return typeof value === "string" && value.length > 0 ? value : undefined;
  }
  return undefined;
}

function photoInvalidatedByFromMetadata(metadata: unknown): string | undefined {
  if (metadata && typeof metadata === "object" && "invalidatedBy" in metadata) {
    const value = (metadata as { readonly invalidatedBy?: unknown }).invalidatedBy;
    return typeof value === "string" && value.length > 0 ? value : undefined;
  }
  return undefined;
}

function photoInvalidatedAtFromMetadata(metadata: unknown): Date | undefined {
  if (metadata && typeof metadata === "object" && "invalidatedAt" in metadata) {
    const value = (metadata as { readonly invalidatedAt?: unknown }).invalidatedAt;
    if (typeof value === "string" || typeof value === "number") {
      const date = new Date(value);
      return Number.isNaN(date.getTime()) ? undefined : date;
    }
  }
  return undefined;
}

// Metadados stage/position do Attachment são validados no upload. Linhas antigas com metadata.set são lidas
// como ENTRY para compatibilidade; a completude só conta posições que casem com o perfil.
function photoStageFromMetadata(metadata: unknown): PhotoStage {
  if (metadata && typeof metadata === "object" && "stage" in metadata) {
    return String((metadata as { readonly stage?: unknown }).stage ?? "") as PhotoStage;
  }
  return "ENTRY";
}

function photoPositionFromMetadata(metadata: unknown): PhotoPosition {
  if (metadata && typeof metadata === "object") {
    if ("position" in metadata) {
      return String((metadata as { readonly position?: unknown }).position ?? "") as PhotoPosition;
    }
    if ("set" in metadata) {
      return String((metadata as { readonly set?: unknown }).set ?? "") as PhotoPosition;
    }
  }
  return "" as PhotoPosition;
}

// JurisdictionProfile.required_photo_sets (Json) → string[] | null (default federal quando null/inválido).
function normalizeRequiredSets(value: unknown): readonly string[] | null {
  if (Array.isArray(value)) {
    return value.map((entry) => String(entry));
  }
  return null;
}

function releaseRequirementsInput(value: Prisma.JsonValue): Prisma.InputJsonValue {
  if (!Array.isArray(value)) throw new ImpoundError(500, "IMPOUND_INVARIANT", "invalid_profile_regime", "The jurisdiction profile has invalid release requirements.");
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

// B-O6R-12 (C3-01) — a MESMA regra do leitor da liberação (release-prisma.repository.ts, normalizeRequirements): só
// entram objetos com code e label não vazios, e required vale true salvo o false explícito (fail-closed: na dúvida, o
// documento é exigido). Assim o portal mostra ao cidadão exatamente o que a liberação do pátio vai exigir.
function releaseRequirementsFromJson(value: Prisma.JsonValue): NonNullable<ImpoundProcess["regime"]>["releaseRequirements"] {
  if (!Array.isArray(value)) return [];
  const out: Array<{ code: string; label: string; required: boolean }> = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const item = entry as Record<string, Prisma.JsonValue>;
    if (!("code" in item) || !("label" in item)) continue;
    const code = String(item.code ?? "").trim();
    const label = String(item.label ?? "").trim();
    if (code && label) out.push({ code, label, required: item.required !== false });
  }
  return out;
}

function mapYardTransfer(row: Prisma.YardTransferGetPayload<object>): YardTransfer {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    processId: row.process_id,
    fromYardId: row.from_yard_id,
    toYardId: row.to_yard_id,
    fromSpotId: row.from_spot_id ?? undefined,
    toSpotId: row.to_spot_id,
    status: row.status as YardTransfer["status"],
    authorization: {
      documentId: row.authorization_document_id,
      kind: row.authorization_document_kind as ExitAuthorization["kind"],
      reference: row.authorization_reference,
      issuerName: row.authorization_issuer_name ?? undefined,
      issuerBody: row.authorization_issuer_body ?? undefined,
      samePersonReason: row.same_person_reason ?? undefined,
    },
    reason: row.reason ?? undefined,
    debtOpenAmount: row.debt_open_amount?.toFixed(2),
    debtSnapshot: (row.debt_snapshot ?? null) as YardTransfer["debtSnapshot"],
    createdBy: row.created_by,
    createdAt: row.created_at,
    closedAt: row.closed_at ?? undefined,
    closedBy: row.closed_by ?? undefined,
    divergenceNote: row.divergence_note ?? undefined,
    cancelReason: row.cancel_reason ?? undefined,
  };
}

function compact<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}
