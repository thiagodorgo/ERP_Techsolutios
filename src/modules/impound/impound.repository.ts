import { summarizeCappedCharges } from "../charging/charge.due.js";
import { randomUUID } from "node:crypto";

import { REPAIR_DAILY_SUSPENSION, type ActiveAuctionLot } from "./impound.types.js";
import { releaseQueueTotals } from "./impound.release-queue-totals.js";
import { compareReleaseQueueOwners, matchesReleaseQueueSearch, releaseQueueOwnerName } from "./impound.release-queue-selection.js";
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

import { assertNonEmptyString } from "./impound.validators.js";
import { endOfBusinessDay } from "../../config/business-time.js";
import { centsToMoney } from "../charging/charge.validators.js";
import { normalizeChassisKey, normalizePlateKey, normalizeRenavamKey } from "../portal-shared/portal-crypto.js";
import type { ProcessCharge } from "../charging/charge.types.js";
import { canAccessRequiredYard, type EffectiveUserAccessScope } from "../core-saas/access-scope/user-access-scope.js";
import { resolveCheckinReference } from "../work-orders/work-order.checkin.js";
import type { WorkOrder } from "../work-orders/work-order.types.js";
import type { YardRepository } from "../yard/yard.repository.js";
import { tariffMatchesService } from "../tariffs/tariff.repository.js";
import type { EntryCorrectionScope } from "./impound-entry-correction.js";
import {
  acceptedExitDocumentTypes,
  assertConfirmedDebt,
  judicialDebtSnapshot,
  exitChargesMissing,
  exitNotFound,
  exitDebtSnapshot,
  exitDebtsUnsettled,
  exitNoChargesPosted,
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
import { isActiveRenajud, isPhysicalExit, physicalExitBlockedError, type MudancaDoProcesso } from "./impound-renajud.js";
import {
  assertYardTransferArrival,
  assertYardTransferDestination,
  assertYardTransferOrigin,
  transferDebtSnapshot,
  yardTransferClosed,
  yardTransferInTransit,
  yardTransferLotActive,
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
import { computeEventHash, genesisHash, type CrossAnchor } from "./impound.hashchain.js";
import { hasMinimumIntakeData, resolveRequiredPhotoSets } from "./impound.intake.js";
import type { InspectionReviewFacts } from "./impound.inspection-review.js";
import type {
  AddInspectionPhotoInput,
  CompleteInspectionInput,
  CorrectInspectionVersionInput,
  CorrectInspectionVersionResult,
  InspectionCorrectionPatch,
  InspectionPhoto,
  InspectionPhotoAttachment,
  InspectionVersionSnapshot,
  IntakeInspection,
  IntakeInspectionVersion,
  IntakeState,
  InvalidateInspectionPhotoInput,
  PhotoPosition,
  PhotoStage,
  UpsertIntakeInspectionInput,
} from "./impound.intake.types.js";
import { entryDraftContentMatches, entryDraftRevision } from "./impound.intake.js";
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
  DuplicateVoidEffect,
  EntryCatalogRef,
  EntryChargeDraft,
  EntryPricingContext,
  ImpoundProcessPlace,
  ImpoundProcessExitSummary,
  ImpoundProcess,
  ImpoundHold,
  ImpoundOpenAction,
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
  ReceptionPending,
  JudicialExitInput,
  ProcessExit,
  ListImpoundProcessInput,
  ListImpoundProcessResult,
  ImpoundProcessSummary,
  ImpoundStatus,
  PersonGap,
  LegalRestrictionType,
  ProcessLegalRestriction,
  ProcessOperationalProfile,
  LateEntryGrant,
  MoveSpotAtomicInput,
  OpenFromRemovalInput,
  OtherDestinationExitInput,
  ExitAuthorization,
  RefusedExitDebtInput,
  UpdateImpoundProcessInput,
  UpdateLegalRestrictionInput,
  UpsertOperationalProfileInput,
  VacateSpotAtomicInput,
} from "./impound.types.js";
import { assertJudicialExitOrigin, assertOtherDestinationExitOrigin, DUPLICATE_OPEN_WINDOW_MS, IMPOUND_EXIT_DESTINATION_LABELS, IMPOUND_STATUSES, ImpoundError, OPEN_PROCESS_STATUSES, OTHER_DESTINATION_EXIT_ORIGINS, REENTRY_ORIGIN_STATUSES } from "./impound.types.js";
import { assertDistinctReceptionActor, assertHoldableOrigin, IMPOUND_TRANSITIONS } from "./impound.transitions.js";

// ── B-LEG-M02-10b — regras puras da correção da vistoria (compartilhadas pelos dois repositórios) ──────────
export function inspectionAlreadyCompletedError(): ImpoundError {
  return new ImpoundError(
    409,
    "IMPOUND_INSPECTION_COMPLETED",
    "inspection_already_completed",
    "A vistoria já foi concluída; a correção é feita por uma versão nova, com motivo.",
  );
}

export function inspectionNotCompletedError(): ImpoundError {
  return new ImpoundError(
    409,
    "IMPOUND_INSPECTION_NOT_COMPLETED",
    "inspection_not_completed",
    "A vistoria ainda não foi concluída; enquanto aberta, ela é editada diretamente.",
  );
}

export function inspectionVersionStaleError(): ImpoundError {
  return new ImpoundError(
    409,
    "IMPOUND_CONFLICT",
    "inspection_version_stale",
    "A vistoria foi corrigida por outra pessoa; recarregue a versão vigente antes de corrigir.",
  );
}

export function assertExpectedInspectionVersion(currentVersion: number, expectedVersion: number): void {
  if (currentVersion !== expectedVersion) throw inspectionVersionStaleError();
}

// A correção não pode esvaziar os dados mínimos (art. 9º I / art. 14 §1º) de uma vistoria que segue concluída.
export function assertCorrectedInspectionHasMinimumData(inspection: IntakeInspection): void {
  if (!hasMinimumIntakeData(inspection)) {
    throw new ImpoundError(
      409,
      "IMPOUND_GUARD_FAILED",
      "reception_inspection_incomplete",
      "A correção deixaria a vistoria concluída sem os dados mínimos.",
    );
  }
}

// Aplica o patch da correção com a MESMA semântica do PUT (undefined = mantém; null = limpa).
export function applyInspectionCorrection(base: IntakeInspection, patch: InspectionCorrectionPatch): IntakeInspection {
  const apply = (field: string | undefined, value: string | null | undefined): string | undefined =>
    value === undefined ? field : value ?? undefined;
  const applyNumber = (field: number | undefined, value: number | null | undefined): number | undefined =>
    value === undefined ? field : value ?? undefined;
  const applyBoolean = (field: boolean | undefined, value: boolean | null | undefined): boolean | undefined =>
    value === undefined ? field : value ?? undefined;
  const applyDate = (field: Date | undefined, value: Date | null | undefined): Date | undefined =>
    value === undefined ? field : value ?? undefined;
  return {
    ...base,
    inspectedAt: patch.inspectedAt ?? base.inspectedAt,
    agentName: apply(base.agentName, patch.agentName),
    bodyworkState: apply(base.bodyworkState, patch.bodyworkState),
    paintState: apply(base.paintState, patch.paintState),
    tiresState: apply(base.tiresState, patch.tiresState),
    internalObjects: apply(base.internalObjects, patch.internalObjects),
    missingEquipment: apply(base.missingEquipment, patch.missingEquipment),
    odometerKm: apply(base.odometerKm, patch.odometerKm),
    // B-LEG-M02-13a — Ficha de Avaliação segue a MESMA semântica (undefined mantém; null limpa).
    doorCount: applyNumber(base.doorCount, patch.doorCount),
    manufactureYear: applyNumber(base.manufactureYear, patch.manufactureYear),
    plateCondition: apply(base.plateCondition, patch.plateCondition),
    fuelType: apply(base.fuelType, patch.fuelType),
    fuelQuantity: apply(base.fuelQuantity, patch.fuelQuantity),
    hasKey: applyBoolean(base.hasKey, patch.hasKey),
    observations: apply(base.observations, patch.observations),
    signerName: apply(base.signerName, patch.signerName),
    signatureStatus: patch.signatureStatus ?? base.signatureStatus,
    signedAt: applyDate(base.signedAt, patch.signedAt),
  };
}

// Laudo congelado na versão: campos do laudo + fotos por ID de anexo/etapa/posição. Nada de storage key.
export function buildInspectionVersionSnapshot(
  inspection: IntakeInspection,
  photos: readonly InspectionPhoto[],
): InspectionVersionSnapshot {
  return {
    inspectedAt: inspection.inspectedAt.toISOString(),
    agentName: inspection.agentName ?? null,
    bodyworkState: inspection.bodyworkState ?? null,
    paintState: inspection.paintState ?? null,
    tiresState: inspection.tiresState ?? null,
    internalObjects: inspection.internalObjects ?? null,
    missingEquipment: inspection.missingEquipment ?? null,
    odometerKm: inspection.odometerKm ?? null,
    // B-LEG-M02-13a — Ficha de Avaliação congelada na versão (allowlist campo a campo).
    doorCount: inspection.doorCount ?? null,
    manufactureYear: inspection.manufactureYear ?? null,
    plateCondition: inspection.plateCondition ?? null,
    fuelType: inspection.fuelType ?? null,
    fuelQuantity: inspection.fuelQuantity ?? null,
    hasKey: inspection.hasKey ?? null,
    observations: inspection.observations ?? null,
    signerName: inspection.signerName ?? null,
    signatureStatus: inspection.signatureStatus,
    signedAt: inspection.signedAt ? inspection.signedAt.toISOString() : null,
    completedAt: inspection.completedAt ? inspection.completedAt.toISOString() : null,
    completedBy: inspection.completedBy ?? null,
    photos: photos.map((photo) => ({ attachmentId: photo.id, stage: photo.stage, position: photo.position })),
  };
}

// Snapshot íntegro da cadeia (I2) lido num ÚNICO ponto consistente (Prisma: REPEATABLE READ) → o verifyChain
// nunca vê head/events/anchors de instantes diferentes sob append concorrente (verify-snapshot, D-Ω5P-REC-07).
// B-GRV-CARGA-EXCLUIDOS (F3) — consulta por placa: a passagem ABERTA vem antes da encerrada e, entre iguais, a de
// entrada mais recente. A data de criação não serve de régua: na carga do sistema antigo tudo é criado junto.
export const PLATE_LOOKUP_FINAL_STATUSES: readonly ImpoundStatus[] = IMPOUND_STATUSES.filter(
  (status) => IMPOUND_TRANSITIONS[status].length === 0,
);

const passageEntry = (process: ImpoundProcess): number =>
  (process.declaredEnteredAt ?? process.enteredAt ?? process.createdAt).getTime();

export function byMostRecentEntry(left: ImpoundProcess, right: ImpoundProcess): number {
  return passageEntry(right) - passageEntry(left) || right.createdAt.getTime() - left.createdAt.getTime();
}

// B-GRV-PROCESSO-ENTRADA-REENVIO — anulado nunca aparece para o proprietário, e entre abertos vale o que já chegou ao
// pátio: o que ainda está a caminho (em remoção, sem chegada) só aparece quando não há outro aberto. PURA: banco e memória.
export function pickPlatePassage(passages: readonly ImpoundProcess[]): ImpoundProcess | undefined {
  const visible = passages.filter((process) => !process.voidedAt).sort(byMostRecentEntry);
  const open = visible.filter((process) => !PLATE_LOOKUP_FINAL_STATUSES.includes(process.status));
  return open.find((process) => process.status !== "IN_REMOVAL" || process.enteredAt) ?? open[0] ?? visible[0];
}

// B-GRV-PROCESSO-ENTRADA-REENVIO (F2) — anular um repetido. PURAS: a mesma régua no banco e na memória.
const DUPLICATE_VOID_MESSAGES: Readonly<Record<DuplicateVoidEffect, string>> = {
  stage: "Só se anula como repetido o processo que ainda está em remoção ou recepção.",
  payment: "O processo já tem pagamento registrado ou cobrança on-line em aberto.",
  fiscal_document: "O processo já tem nota fiscal emitida ou em emissão.",
  notification: "O processo já tem notificação emitida.",
  exit: "O processo já tem saída registrada.",
  release: "O processo já tem liberação iniciada ou pedida.",
  hold: "O processo está bloqueado por ordem ativa.",
  restriction: "O processo tem restrição ativa. Registre a restrição no processo que fica e encerre a deste antes.",
  auction: "O processo já está em leilão.",
  evidence: "O processo já tem vistoria concluída, foto, pertence ou documento registrado, e isso é prova.",
  adjustment: "O processo tem ajuste maior que a cobrança. Confira os lançamentos antes.",
};

/** O motivo é o mesmo da anulação comum; o `code` diz qual efeito impede, e é por ele que a tela escolhe a frase. */
export function duplicateVoidEffectError(effect: DuplicateVoidEffect): ImpoundError {
  return new ImpoundError(409, `VOID_EFFECT_${effect.toUpperCase()}`, "void_effect_exists", DUPLICATE_VOID_MESSAGES[effect]);
}

export function duplicateNotSameFactError(): ImpoundError {
  return new ImpoundError(409, "IMPOUND_CONFLICT", "duplicate_not_same_fact", "Os dois processos não são a mesma entrada: confira pátio, placa, chassi e o horário das aberturas.");
}

/** O que chegou não pode sumir a favor do que não chegou: sem entrada, o que fica não gera diária e a estada se perderia. */
export function survivorNotArrivedError(): ImpoundError {
  return new ImpoundError(409, "IMPOUND_CONFLICT", "survivor_not_arrived", "O processo que fica ainda não tem a chegada registrada. Registre a chegada nele e tente de novo.");
}

export function voidRetryError(): ImpoundError {
  return new ImpoundError(409, "IMPOUND_CONFLICT", "void_retry", "A vaga mudou enquanto o processo era anulado. Nada foi gravado; tente de novo.");
}

const REPEATED_STAGES: readonly ImpoundStatus[] = ["IN_REMOVAL", "RECEPTION"];
export function assertRepeatedStage(status: ImpoundStatus): void {
  if (!REPEATED_STAGES.includes(status)) throw duplicateVoidEffectError("stage");
}

type OpenedIdentity = Pick<ImpoundProcess, "id" | "yardId" | "createdAt" | "vehiclePlate" | "vehicleChassis" | "vehicleRenavam" | "removalDocumentNumber">;

/** O que fica é a mesma entrada: mesmo pátio, aberto antes, dentro da janela, com a identificação igual e sem conflito. */
export function isSameOpening(duplicate: OpenedIdentity, original: OpenedIdentity): boolean {
  if (duplicate.id === original.id || !duplicate.yardId || duplicate.yardId !== original.yardId) return false;
  const distance = duplicate.createdAt.getTime() - original.createdAt.getTime();
  if (distance <= 0 || distance > DUPLICATE_OPEN_WINDOW_MS) return false;
  const pairs = (["vehiclePlate", "vehicleChassis", "vehicleRenavam", "removalDocumentNumber"] as const)
    .map((field) => [duplicate[field]?.trim().toUpperCase(), original[field]?.trim().toUpperCase()] as const);
  const same = pairs.map(([left, right]) => Boolean(left) && left === right);
  const conflict = pairs.slice(0, 3).some(([left, right]) => Boolean(left) && Boolean(right) && left !== right);
  if (conflict) return false;
  return same[0]! || same[1]! || same[3]!;
}

// Nomes gravados no evento de correção (`changedPatchFields`). A correção da data de entrada pode levar a placa junto, por
// isso vale o CAMPO corrigido, e não o motivo do evento.
const IDENTITY_FIELDS: readonly string[] = ["vehiclePlate", "vehicleChassis", "vehicleRenavam", "removalDocumentNumber"];

/** Identificação corrigida depois da abertura, ou passagem trazida do sistema antigo: a hora e a placa não provam o mesmo fato. */
export function identityIsNotFromOpening(events: readonly { readonly type: string; readonly payload: unknown }[]): boolean {
  return events.some((event) => {
    if (event.type === "LEGACY_IMPORT") return true;
    const fields = (event.payload as { readonly fields?: unknown } | null)?.fields;
    return event.type === "ADJUSTMENT" && Array.isArray(fields) && fields.some((field) => IDENTITY_FIELDS.includes(String(field)));
  });
}

export const DUPLICATE_REVERSAL_TEXT = "Anulação de processo repetido";
type LedgerLine = Pick<ProcessCharge, "id" | "kind" | "totalAmount" | "currency" | "clientActionId" | "adjustmentOfChargeId">;
export type DuplicateReversal = { readonly chargeId: string; readonly currency: string; readonly cents: number };

/** O que falta para cada cobrança chegar a zero. Ajuste maior que a cobrança, ou sem cobrança, recusa: nunca cria dívida. */
export function duplicateChargeReversals(lines: readonly LedgerLine[]): readonly DuplicateReversal[] {
  const cents = (value: string) => Math.round(Number(value) * 100);
  const isPlainAdjustment = (line: LedgerLine) => line.kind === "ADJUSTMENT" && line.clientActionId === undefined;
  const net = new Map(lines.filter((line) => !isPlainAdjustment(line)).map((line) => [line.id, { chargeId: line.id, currency: line.currency, cents: cents(line.totalAmount) }]));
  for (const line of lines.filter(isPlainAdjustment)) {
    const target = line.adjustmentOfChargeId === undefined ? undefined : net.get(line.adjustmentOfChargeId);
    if (!target) throw duplicateVoidEffectError("adjustment");
    target.cents += cents(line.totalAmount);
  }
  const reversals = [...net.values()];
  if (reversals.some((item) => item.cents < 0)) throw duplicateVoidEffectError("adjustment");
  return reversals.filter((item) => item.cents > 0);
}

/** Um ajuste negativo novo por cobrança; nenhuma linha antiga muda. */
export function toDuplicateReversalCharge(input: VoidProcessInput, reversal: DuplicateReversal) {
  const amount = (reversal.cents / 100).toFixed(2);
  const kind = "ADJUSTMENT" as const;
  return {
    tenantId: input.tenantId, processId: input.processId, kind, description: DUPLICATE_REVERSAL_TEXT,
    quantity: "1.00", unitAmount: amount, totalAmount: `-${amount}`, currency: reversal.currency,
    adjustmentOfChargeId: reversal.chargeId, actorId: input.actorId, occurredAt: input.occurredAt,
  };
}

/** Evento da anulação na cadeia; o do repetido também diz qual processo ficou. */
export function voidEventDraft(input: VoidProcessInput, from: string, voidActionId: string): CustodyEventDraft {
  return {
    type: "STATUS_CHANGE",
    payload: { from, to: "CANCELLED", voidActionId, ...(input.duplicateOfProcessId ? { duplicateOfProcessId: input.duplicateOfProcessId } : {}) },
    occurredAt: input.occurredAt, actorId: input.actorId,
  };
}

export type ChainSnapshot = {
  readonly head: { readonly seq: number; readonly hash: string | null };
  readonly events: readonly CustodyEvent[];
  readonly crossAnchors: readonly CrossAnchor[];
};

// Resultado de uma escrita de vistoria que TAMBÉM encadeia um CustodyEvent (PHOTO_SET / INSPECTION).
export type AddInspectionPhotoResult = {
  readonly photo: InspectionPhoto;
  readonly process: ImpoundProcess;
};
export type CompleteInspectionResult = {
  readonly inspection: IntakeInspection;
  readonly process: ImpoundProcess;
};

export type InvalidateInspectionPhotoResult = {
  readonly photo: InspectionPhoto;
  readonly process: ImpoundProcess;
};

// B-LEG-M10-04b — fatos mínimos para classificar replay/conflito de foto antes do storage.
export type InspectionPhotoReplayFacts = {
  readonly id: string;
  readonly stage: PhotoStage;
  readonly position: PhotoPosition;
  readonly status: string;
  readonly checksumSha256?: string;
  readonly sizeBytes?: number;
  readonly createdAt: Date;
};

// Cross-anchor (I2): registro em store INDEPENDENTE na MESMA operação do append (no Prisma = audit_logs). No
// InMemory é uma lista própria — exposta p/ teste, sem PII (só tenantId/processId/seq/hash).
export type CustodyAuditAnchor = {
  readonly tenantId: string;
  readonly processId: string;
  readonly seq: number;
  readonly hash: string;
};

export type SpotAccessScope = {
  readonly branchId?: string;
  readonly yardId: string;
};

export type ServiceOrderLinkInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly serviceOrderId: string;
  readonly actorId: string;
  readonly scope: EffectiveUserAccessScope;
};

export type ServiceOrderLinkResult = {
  readonly processId: string;
  readonly serviceOrderId: string;
  readonly linkedAt: Date;
  readonly linkedBy: string | null;
};

export function serviceOrderLinkNotFound(): ImpoundError {
  return new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process or service order was not found.");
}

export function serviceOrderLinkConflict(reason: string): ImpoundError {
  return new ImpoundError(409, "IMPOUND_CONFLICT", reason, "Service order cannot be linked to this process.");
}

// As duas implementações usam as mesmas guardas, na mesma ordem, já com os objetos travados ou em memória.
export function validateServiceOrderLink(input: {
  scope: EffectiveUserAccessScope;
  process: { yardId?: string | null; profileId: string; status: string; serviceOrderId?: string | null };
  order: { yardId?: string | null; status: string; custodyProfileId?: string | null };
  usedByOther: boolean;
}): "replay" | "link" {
  const { scope, process, order } = input;
  if (!canAccessRequiredYard(scope, process.yardId)) throw serviceOrderLinkNotFound();
  if (!canAccessRequiredYard(scope, order.yardId)) throw serviceOrderLinkNotFound();
  if (order.yardId && order.yardId !== process.yardId) throw serviceOrderLinkConflict("yard_mismatch");
  if (input.usedByOther) throw serviceOrderLinkConflict("service_order_already_linked");
  if (process.serviceOrderId) return "replay"; // O chamador já rejeitou uma OS diferente.
  if (process.status !== "IN_REMOVAL" && process.status !== "RECEPTION") {
    throw serviceOrderLinkConflict("process_state_disallows_service_order_link");
  }
  if (order.status !== "completed") throw new ImpoundError(422, "IMPOUND_INVALID", "work_order_not_completed", "Service order is not completed.");
  if (!order.custodyProfileId) throw new ImpoundError(422, "IMPOUND_INVALID", "work_order_not_removal", "Service order is not a removal.");
  if (order.custodyProfileId !== process.profileId) throw new ImpoundError(422, "IMPOUND_INVALID", "custody_profile_mismatch", "Custody profile does not match.");
  return "link";
}

// B-LEG-M10-03 (03a-B) — opções de OS elegível para o vínculo. A lista SÓ mostra o que o PUT aceitaria: a
// elegibilidade de cada candidata é decidida pela MESMA função validateServiceOrderLink (decisão do dono 27/12
// 15:29), nunca por uma cópia da regra. O que a função recusar (404/409/422) ou devolver "replay" fica de fora.
export type ServiceOrderLinkOptionsInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly actorId: string;
  readonly search?: string;
  readonly limit: number;
  readonly offset: number;
  readonly scope: EffectiveUserAccessScope;
};

// Projeção curta do plano (EM-B.3.3): nada de tenant, dinheiro ou PII além do rótulo do veículo.
export type ServiceOrderLinkOption = {
  readonly id: string;
  readonly code: string;
  readonly vehicleLabel: string | null;
  readonly completedAt: Date | null;
};

// Página da busca: `total` conta as elegíveis que casam com a busca, não as da organização.
export type ServiceOrderLinkOptionsPage = {
  readonly items: readonly ServiceOrderLinkOption[];
  readonly total: number;
};

// Rótulo do veículo: a placa normalizada do check-in (a MESMA referência do fluxo de chegada), nunca texto livre.
export function serviceOrderLinkOptionLabel(serviceDetails: Readonly<Record<string, unknown>> | null | undefined): string | null {
  return resolveCheckinReference(serviceDetails);
}

// Busca casa com os dois campos de texto que a projeção publica (código e rótulo), sem diferenciar caixa. O rótulo é a
// placa normalizada: o termo digitado com hífen ou espaço é comparado na mesma forma.
export function serviceOrderLinkOptionMatches(option: ServiceOrderLinkOption, search: string | undefined): boolean {
  if (!search) return true;
  if (option.code.toLowerCase().includes(search.toLowerCase())) return true;
  const plate = normalizePlateKey(search);
  return plate !== "" && (option.vehicleLabel?.includes(plate) ?? false);
}

// Ordenação determinística (as duas implementações): conclusão mais recente primeiro; empate → id.
export function compareServiceOrderLinkOptions(left: ServiceOrderLinkOption, right: ServiceOrderLinkOption): number {
  const leftAt = left.completedAt?.getTime() ?? Number.NEGATIVE_INFINITY;
  const rightAt = right.completedAt?.getTime() ?? Number.NEGATIVE_INFINITY;
  if (leftAt !== rightAt) return rightAt - leftAt;
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

export type ServiceOrderLinkCandidate = {
  readonly order: { readonly yardId?: string | null; readonly status: string; readonly custodyProfileId?: string | null };
  readonly usedByOther: boolean;
  readonly option: ServiceOrderLinkOption;
};

// B-LEG-M10-03 (03c) — a seleção é UMA para as duas implementações: elegibilidade (a função do PUT), busca, ordem e só
// então a página. Nenhum corte acontece antes: uma OS elegível antiga continua alcançável pela busca e pelas páginas.
export function pageServiceOrderLinkOptions(
  input: Pick<ServiceOrderLinkOptionsInput, "scope" | "search" | "limit" | "offset"> & { readonly process: Parameters<typeof validateServiceOrderLink>[0]["process"] },
  candidates: readonly ServiceOrderLinkCandidate[],
): ServiceOrderLinkOptionsPage {
  const eligible = candidates.filter(({ order, usedByOther, option }) => {
    try {
      return validateServiceOrderLink({ scope: input.scope, process: input.process, order, usedByOther }) === "link"
        && serviceOrderLinkOptionMatches(option, input.search);
    } catch (error) {
      // Recusa do PUT vira ausência na lista; qualquer outra falha continua sendo falha.
      if (error instanceof ImpoundError) return false;
      throw error;
    }
  }).map(({ option }) => option).sort(compareServiceOrderLinkOptions);
  return { items: eligible.slice(input.offset, input.offset + input.limit), total: eligible.length };
}

export const RECEPTION_PENDING_ACTION = "impound.reception_pending";

export type RecordReceptionPendingInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly scope: EffectiveUserAccessScope;
  readonly actorId: string;
  readonly reason: unknown;
};

export function receptionPendingContext(
  process: ImpoundProcess | undefined,
  scope: EffectiveUserAccessScope,
): "eligible" | "not_found" | "reception_required" {
  if (!process || !canAccessRequiredYard(scope, process.yardId)) return "not_found";
  return process.status === "RECEPTION" ? "eligible" : "reception_required";
}

export function receptionPendingReason(process: ImpoundProcess | undefined, input: RecordReceptionPendingInput): string {
  const context = receptionPendingContext(process, input.scope);
  if (context === "not_found") {
    throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
  }
  if (context === "reception_required") {
    throw new ImpoundError(409, "IMPOUND_CONFLICT", "reception_required", "O processo deve estar em recepção.");
  }
  return assertNonEmptyString(input.reason, "reason", 500);
}

function memoryDelivery(order: WorkOrder | undefined): ImpoundProcessDelivery | undefined {
  if (order?.status !== "completed") return undefined;
  return { deliveredAt: order.completedAt, deliveredBy: order.completedBy };
}

export interface ImpoundRepository {
  recordReceptionPending(input: RecordReceptionPendingInput): Promise<void>;
  listLatestReceptionPending(tenantId: string, processIds: readonly string[]): Promise<ReadonlyMap<string, ReceptionPending>>;
  readReceptionDocuments(input: ReceptionDocumentScope): Promise<ReceptionDocumentsView>;
  confirmReceptionDocuments(input: ConfirmReceptionDocuments): Promise<ReceptionDocumentsView>;
  linkServiceOrder(input: ServiceOrderLinkInput): Promise<ServiceOrderLinkResult>;
  // B-LEG-M10-03 (03a-B/03c) — GET de opções para o vínculo: mesmo recorte do PUT, projeção curta, busca e página.
  listServiceOrderLinkOptions(input: ServiceOrderLinkOptionsInput): Promise<ServiceOrderLinkOptionsPage>;
  createProcess(input: CreateImpoundProcessInput): Promise<ImpoundProcess>;
  // B-GRV-PROCESSO-ENTRADA-REENVIO — o processo que ESTE envio já abriu, com a impressão do pedido gravado.
  findProcessByOpenAction(tenantId: string, openActionId: string): Promise<ImpoundProcess & { readonly openRequestHash: string } | undefined>;
  // Processos abertos da placa (normalizada) no pátio, do mais novo ao mais antigo.
  findOpenProcessesByPlate(tenantId: string, yardId: string, plate: string): Promise<readonly ImpoundProcess[]>;
  listProcesses(input: ListImpoundProcessInput): Promise<ListImpoundProcessResult>;
  aggregateExits(input: ImpoundExitAggregateQuery): Promise<ImpoundExitAggregates>;
  countAuctionEligibleWithoutLotByVehicleType(input: ListImpoundProcessInput): Promise<Array<{ vehicleTypeId: string | null; name: string | null; count: number }>>;
  // B-LEG-M08-03b — resumo escopado (tenant + filial/pátio/perfil) para o insights; scope undefined = org inteira.
  listScopedProcesses(tenantId: string, scope?: { allowedYardIds: readonly string[]; allowedProfileIds: readonly string[]; allowedBranchIds: readonly string[] }): Promise<readonly ImpoundProcessSummary[]>;
  findExitSummary(tenantId: string, processId: string): Promise<ImpoundProcessExitSummary | undefined>;
  findActiveAuctionLot(tenantId: string, processId: string): Promise<ActiveAuctionLot | null>;
  /** Nome do pátio e do tipo e a vaga do processo recebido. Quem chama já conferiu o alcance sobre ele. */
  findProcessPlace(process: ImpoundProcess): Promise<ImpoundProcessPlace>;
  findProcessById(tenantId: string, processId: string): Promise<ImpoundProcess | undefined>;
  serviceOrderOf(input: { readonly tenantId: string; readonly processId: string }): Promise<string | null>;
  listLegalRestrictions(tenantId: string, processId: string): Promise<readonly ProcessLegalRestriction[]>;
  listActiveLegalRestrictions(tenantId: string, processIds: readonly string[]): Promise<readonly ProcessLegalRestriction[]>;
  createLegalRestriction(input: CreateLegalRestrictionInput): Promise<ProcessLegalRestriction>;
  updateLegalRestriction(input: UpdateLegalRestrictionInput): Promise<ProcessLegalRestriction | undefined>;
  getOperationalProfile(tenantId: string, processId: string): Promise<ProcessOperationalProfile | undefined>;
  upsertOperationalProfile(input: UpsertOperationalProfileInput): Promise<ProcessOperationalProfile>;
  // Ω5P PR-16 — read-port do owner-portal: o processo MAIS RECENTE por placa normalizada (1º fator). O 2º fator
  // (Renavam) é confrontado em TEMPO CONSTANTE na CAMADA DE SEGURANÇA do portal (não no banco) — assim o banco
  // nunca vira oráculo de Renavam e a distinção interna NOT_FOUND×FACTOR_MISMATCH (I10) é preservada.
  findLatestByPlate(tenantId: string, plate: string): Promise<ImpoundProcess | undefined>;
  updateProcess(input: UpdateImpoundProcessInput): Promise<ImpoundProcess | undefined>;
  createLateEntryGrant(input: CreateLateEntryGrantInput): Promise<LateEntryGrant>;
  findLateEntryGrant(tenantId: string, requesterUserId: string, scope: "impound_entry", validOn: string): Promise<LateEntryGrant | undefined>;
  listEvents(tenantId: string, processId: string): Promise<readonly CustodyEvent[]>;
  // B-AUTORIZACAO-INTERNA-DESFAZER — a história das autorizações de saída desfeitas nas liberações deste processo.
  listApprovalUndos(tenantId: string, processId: string): Promise<readonly ApprovalUndoDetail[]>;
  // Trilha do cross-anchor (audit_logs / lista InMemory) para a reconciliação do verifyChain (I2). Só seq/hash.
  listAuditAnchors(tenantId: string, processId: string): Promise<readonly CrossAnchor[]>;

  // Transição atômica (lock FOR UPDATE + guarda de expectedFrom + update de status/efeitos + append do
  // STATUS_CHANGE + cross-anchor) — a legalidade/guarda de negócio é decidida ANTES pelo serviço.
  applyTransition(input: ApplyTransitionInput): Promise<ImpoundProcess>;
  // Append de evento não-transição (ex. SPOT_ASSIGNED), atômico com o head e o cross-anchor.
  appendEvent(input: AppendEventInput): Promise<AppendEventResult>;
  // B-LEG-M01-01a — saída para outro destino: ProcessExit + status + evento + vaga + freeze numa única tx.
  performOtherDestinationExit(input: OtherDestinationExitInput): Promise<ImpoundProcessExitResult>;
  // Troca de pátio: a passagem não fecha; `yard_id` só muda na chegada. Cada método é uma transação.
  checkYardTransferDestination(input: YardTransferDestination): Promise<void>;
  /** O que `checkYardTransferDestination` aceita: pátio ativo da organização, diferente do atual, e vaga livre dele. */
  listYardTransferOptions(query: YardTransferOptionsQuery): Promise<readonly YardTransferOption[]>;
  startYardTransfer(input: StartYardTransferInput): Promise<YardTransfer>;
  receiveYardTransfer(input: ReceiveYardTransferInput): Promise<ReceivedYardTransfer>;
  cancelYardTransfer(input: CancelYardTransferInput): Promise<YardTransfer>;
  findYardTransfer(tenantId: string, processId: string, transferId: string): Promise<YardTransfer | undefined>;
  listYardTransfersInTransit(query: YardTransferInTransitQuery): Promise<readonly YardTransferView[]>;
  // Depois da recusa por dívida, e fora dela: diárias vencidas e diferença do guincho viram cobrança a pagar.
  postRefusedExitDebt(input: RefusedExitDebtInput): Promise<void>;
  holdProcessAtomic(input: HoldProcessInput): Promise<ImpoundHoldResult>;
  releaseHoldAtomic(input: ReleaseHoldInput): Promise<ImpoundHoldResult>;
  assertNoActiveExitHold(tenantId: string, processId: string): Promise<void>;
  getVoidFinancialFacts(tenantId: string, processId: string): Promise<{ hasIssuedCharge: boolean; hasSentNotification: boolean; hasExit: boolean }>;
  voidProcessAtomic(input: VoidProcessInput): Promise<ImpoundVoidResult>;
  reenterProcessAtomic(input: ReenterProcessInput): Promise<ImpoundReentryResult>;
  // B-LEG-M01-01b — saída judicial: ato JUDICIAL + status RELEASED_BY_COURT + evento + vaga + freeze condicional
  // + termo versionado, tudo na MESMA tx. O débito (snapshot/saldo) já vem apurado pelo serviço.
  performJudicialExit(input: JudicialExitInput): Promise<ImpoundProcessExitResult>;
  // PR-06 (F-1) — abertura do SWEEP em UMA tx: create + abertura + RECEPTION (entered_at=completedAt). Sem half-open.
  openFromRemovalAtomic(input: OpenFromRemovalInput): Promise<ImpoundProcess>;

  // ── PR-06: vistoria de recepção (I3) ──────────────────────────────────────────────────────────────────────
  findInspectionByProcess(tenantId: string, processId: string): Promise<IntakeInspection | undefined>;
  upsertInspection(input: UpsertIntakeInspectionInput): Promise<IntakeInspection>;
  addInspectionPhoto(input: AddInspectionPhotoInput): Promise<AddInspectionPhotoResult>;
  findInspectionPhotoByClientActionKey(tenantId: string, inspectionId: string, clientActionKey: string): Promise<InspectionPhotoReplayFacts | undefined>;
  listInspectionPhotos(tenantId: string, inspectionId: string): Promise<readonly InspectionPhoto[]>;
  // Ω5P PR-17b — leitura ESTREITA de TODAS as fotos de vistoria do PROCESSO (não de 1 inspectionId isolada) —
  // usada para RECOMPUTAR o opaqueRef contra o CONJUNTO COMPLETO (requisito C4: sem early-return). Nenhum
  // storage_key/fileUrl aqui (é o mesmo InspectionPhoto público, minimizado).
  listInspectionPhotosByProcess(tenantId: string, processId: string): Promise<readonly InspectionPhoto[]>;
  // B-RAP-REPARO-REAPRESENTACAO (P-REPARO-SITUACAO-SERVIDOR) — includeInvalidated leva à LISTA do portal também a
  // foto invalidada depois do aceite (status + motivo), para a autoridade ver a recusa ao recarregar. Download segue stored-only.
  listRepairPhotos(tenantId: string, inspectionId: string, presentationId: string, includeInvalidated?: boolean): Promise<readonly InspectionPhoto[]>;
  // Ω5P PR-17b — leitura ESTREITA do Attachment BRUTO de UMA foto (storage_key/provider) — SÓ chamada DEPOIS que
  // o opaqueRef do cliente já foi validado por HMAC. undefined = não encontrada/removida/fora do processo.
  getInspectionPhotoAttachment(tenantId: string, processId: string, attachmentId: string, includeInvalidated?: boolean): Promise<InspectionPhotoAttachment | undefined>;
  // vfd-013 — invalidação (nunca delete físico): marca status=invalidated + motivo/autor/data e encadeia
  // PHOTO_INVALIDATED. Histórico lista stored + invalidated (a foto invalidada NÃO some da trilha).
  invalidateInspectionPhoto(input: InvalidateInspectionPhotoInput): Promise<InvalidateInspectionPhotoResult>;
  listInspectionPhotosHistory(tenantId: string, inspectionId: string): Promise<readonly InspectionPhoto[]>;
  completeInspection(input: CompleteInspectionInput): Promise<CompleteInspectionResult>;
  // B-LEG-M02-10b — correção da vistoria CONCLUÍDA por versão nova: versão, projeção vigente e evento INSPECTION
  // numa única transação (Prisma) / operação (memória). A versão 1 é materializada na primeira correção.
  correctInspectionVersion(input: CorrectInspectionVersionInput): Promise<CorrectInspectionVersionResult>;
  listInspectionVersions(tenantId: string, processId: string): Promise<readonly IntakeInspectionVersion[]>;
  // Estado bruto para a guarda I3 (inspeção + conjuntos armazenados + conjuntos obrigatórios configurados).
  getIntakeState(tenantId: string, processId: string): Promise<IntakeState | undefined>;
  // B-LEG-M02-09 — fatos da fila de conferência, em LOTE, para os processos já recortados pelo serviço: vistoria,
  // fotos armazenadas (só estágio/posição), conjuntos do perfil, T.R.V. anexado e nomes de pátio/tipo. Tudo dentro
  // da organização; nenhum storage_key/fileUrl.
  listInspectionReviewFacts(tenantId: string, processes: readonly ImpoundProcess[]): Promise<readonly InspectionReviewFacts[]>;

  // ── PR-06: ocupação ATÔMICA (I1 real, 1 tx cross-módulo) ──────────────────────────────────────────────────
  findSpotAccessScope(tenantId: string, spotId: string): Promise<SpotAccessScope | undefined>;
  assignSpotAtomic(input: AssignSpotAtomicInput): Promise<ImpoundProcess>;
  vacateSpotAtomic(input: VacateSpotAtomicInput): Promise<ImpoundProcess>;
  moveSpotAtomic(input: MoveSpotAtomicInput): Promise<ImpoundProcess>;

  // ── PR-06: verify-snapshot (I2, leitura consistente num só ponto) ─────────────────────────────────────────
  readChainSnapshot(tenantId: string, processId: string): Promise<ChainSnapshot | undefined>;

  // VOLTA conf-pr676-seg-7-559 (AT-01) — unidade de trabalho da correção da data de entrada (porta em
  // impound-entry-correction.ts). Opcional: sem ela, a correção da entrada falha fechada (nunca em passos soltos).
  runEntryCorrection?<T>(tenantId: string, processId: string, work: (scope: EntryCorrectionScope) => Promise<T>): Promise<T>;

  // B-LEG-M12-12C — leituras da prévia e da criação com itens de cobrança. As MESMAS entradas do motor de diárias
  // (loadAccrualContext): escopo e catálogo da diária do PERFIL, filial do PÁTIO. undefined = perfil fora da organização.
  loadEntryPricingContext(tenantId: string, profileId: string, yardId: string | undefined): Promise<EntryPricingContext | undefined>;
  // Catálogos ATIVOS da organização com custody_profile_id = perfil (o serviço impõe a ordem created_at ASC, id ASC).
  listProfileRemovalCatalogs(tenantId: string, profileId: string): Promise<readonly EntryCatalogRef[]>;

  reset?(): void;
}

// Ω5P PR-17b — carrega TAMBÉM fileName/contentType/storageProvider/storageKey (nunca no InspectionPhoto público
// — §2.8) para alimentar getInspectionPhotoAttachment (leitura estreita pós-HMAC do owner-portal).
type StoredInspectionPhoto = InspectionPhoto & {
  readonly tenantId: string;
  readonly inspectionId: string;
  readonly fileUrl: string;
  readonly fileName?: string;
  readonly contentType?: string;
  readonly sizeBytes?: number;
  readonly storageProvider?: string;
  readonly storageKey?: string;
  readonly checksumSha256?: string;
  readonly uploadedBy?: string;
  readonly clientActionId?: string;
};

// Retrato em memória da história necessária aos portões e à origem de cobrança.
type MemoryYardTransferHistory = {
  readonly id: string;
  readonly tenantId: string;
  readonly processId: string;
  readonly fromYardId: string;
  readonly toYardId: string;
  readonly status: "IN_TRANSIT" | "RECEIVED" | "CANCELLED";
  readonly authorizationDocumentId: string;
  readonly createdAt: Date;
  readonly closedAt?: Date;
  /** A troca inteira; ausente só na história semeada por teste. */
  readonly record?: YardTransfer;
};

export class InMemoryImpoundRepository implements ImpoundRepository {
  private readonly processes = new Map<string, ImpoundProcess>();
  private readonly receptionPendingByProcess = new Map<string, ReceptionPending[]>();
  private readonly receptionDocumentConfirmations = new Map<string, ReceptionDocumentConfirmation>();
  // B-GRV-PROCESSO-ENTRADA-REENVIO — chave do envio por processo; espelha o índice único parcial do banco.
  private readonly openActions = new Map<string, ImpoundOpenAction>();
  private readonly legalRestrictions = new Map<string, ProcessLegalRestriction>();
  private readonly operationalProfiles = new Map<string, ProcessOperationalProfile>();
  private readonly events: CustodyEvent[] = [];
  private readonly anchors: CustodyAuditAnchor[] = [];
  private readonly inspections = new Map<string, IntakeInspection>(); // keyed by processId (1 por processo)
  private readonly inspectionVersions: IntakeInspectionVersion[] = []; // B-LEG-M02-10b — só-inserção
  private readonly photos: StoredInspectionPhoto[] = [];
  private readonly profileRequiredSets = new Map<string, readonly string[] | null>();
  private readonly dailySuspensions: DailySuspensionRecord[] = [];
  // B-LEG-M01-02 (conserto do achado 1) — data de saída por processo para o filtro de período "exit". Test-only:
  // em produção a data nasce em impound_releases.released_at (consumação da liberação, bloco 06).
  private readonly releaseDates = new Map<string, Date>();
  // B-LEG-M08-03b — test-only: fatos de papel/contato para o person_gap da lista em memória.
  private readonly processPartyRoles = new Map<string, Map<string, { role: string; partyId: string; endedAt?: Date }[]>>();
  private readonly partyContacts = new Map<string, { street?: string; postalCode?: string; isCurrent?: boolean }[]>();
  private readonly lateEntryGrants: LateEntryGrant[] = [];
  private readonly processExits = new Map<string, ProcessExit>();
  private readonly yardTransferHistory = new Map<string, MemoryYardTransferHistory>();
  private readonly yardTransferReceipts = new Map<string, string>();
  private readonly holds = new Map<string, ImpoundHold>();
  private readonly voidActions = new Map<string, ImpoundVoidAction>();
  private readonly reentries = new Map<string, ImpoundReentry>();
  private readonly reentryOriginQueue = new Map<string, Promise<void>>();
  private readonly voidFinancialFacts = new Map<string, { hasIssuedCharge: boolean; hasSentNotification: boolean; hasExit: boolean }>();
  private readonly entryCorrectionQueue = new Map<string, Promise<void>>();
  // B-LEG-M12-12C — test-only: o retrato de cobrança do perfil (escopo + catálogo da diária) e o vínculo
  // catálogo→perfil (custody_profile_id). Em produção os dois vivem só no PostgreSQL (jurisdiction_profiles e
  // service_catalog); a memória não tem essas colunas, então o teste as declara por aqui.
  private readonly entryPricingProfiles = new Map<string, { readonly scope?: EntryPricingContext["profileScope"]; readonly dailyServiceCatalogId?: string }>();
  private readonly removalCatalogLinks: { readonly tenantId: string; readonly profileId: string; readonly serviceCatalogId: string }[] = [];

  // yardRepository OPCIONAL: habilita a alocação atômica cross-módulo (I1). Em memória a "atomicidade" é
  // single-thread; a corrida/rollback REAL (1 tx Postgres) roda no teste DB-gated.
  private auctionEventLookup?: (tenantId: string, processId: string) => ActiveAuctionLot | null;
  private vehicleTypeNameLookup?: (tenantId: string, vehicleTypeId: string) => string | null | Promise<string | null>;
  constructor(private readonly yardRepository?: YardRepository) {}

  private judicialTermPrintLookup: ((tenantId: string, processId: string) => boolean) | null = null;

  /** A impressão mora no repositório de documentos; sem quem a informe, o termo conta como não impresso. */
  setJudicialTermPrintLookup(lookup: (tenantId: string, processId: string) => boolean): void {
    this.judicialTermPrintLookup = lookup;
  }

  private judicialTermPrinted(tenantId: string, processId: string): boolean {
    return this.judicialTermPrintLookup?.(tenantId, processId) ?? false;
  }

  setAuctionEventLookup(lookup: (tenantId: string, processId: string) => ActiveAuctionLot | null): void {
    this.auctionEventLookup = lookup;
  }

  setVehicleTypeNameLookup(lookup: (tenantId: string, vehicleTypeId: string) => string | null | Promise<string | null>): void {
    this.vehicleTypeNameLookup = lookup;
  }

  private hasActiveAuctionLot(tenantId: string, processId: string): boolean {
    return this.auctionEventLookup ? this.auctionEventLookup(tenantId, processId) !== null : false;
  }

  async findProcessByOpenAction(tenantId: string, openActionId: string): Promise<ImpoundProcess & { readonly openRequestHash: string } | undefined> {
    return this.processByOpenAction(tenantId, openActionId);
  }

  private processByOpenAction(tenantId: string, openActionId: string): ImpoundProcess & { readonly openRequestHash: string } | undefined {
    for (const process of this.processes.values()) {
      const action = this.openActions.get(process.id);
      if (process.tenantId === tenantId && action?.openActionId === openActionId) {
        return { ...process, openRequestHash: action.openRequestHash };
      }
    }
    return undefined;
  }

  async findOpenProcessesByPlate(tenantId: string, yardId: string, plate: string): Promise<readonly ImpoundProcess[]> {
    const target = normalizePlateKey(plate);
    return [...this.processes.values()]
      .filter((process) => process.tenantId === tenantId && process.yardId === yardId && !process.voidedAt
        && OPEN_PROCESS_STATUSES.has(process.status) && normalizePlateKey(process.vehiclePlate ?? "") === target)
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
  }

  async createProcess(input: CreateImpoundProcessInput): Promise<ImpoundProcess> {
    // Idempotência OS→custódia (D-Ω5P-RECON-B) — espelha o índice PARCIAL único (tenant, service_order).
    if (input.serviceOrderId) {
      const clash = [...this.processes.values()].some(
        (process) => process.tenantId === input.tenantId && process.serviceOrderId === input.serviceOrderId,
      );
      if (clash) {
        throw new ImpoundError(409, "IMPOUND_CONFLICT", "duplicate_service_order", "A custody process already exists for this service order.");
      }
    }

    // A chave repetida é recusada antes de qualquer gravação, como o índice único faz no banco. Sem `await` até o `set` da
    // chave: com um, dois envios simultâneos passavam os dois por aqui antes de qualquer um gravar.
    if (input.openAction && this.processByOpenAction(input.tenantId, input.openAction.openActionId)) {
      throw new ImpoundError(409, "IMPOUND_CONFLICT", "duplicate", "A record with this natural key already exists.");
    }

    const now = new Date();
    const base: ImpoundProcess = {
      id: input.id ?? randomUUID(),
      tenantId: input.tenantId,
      vehiclePlate: input.vehiclePlate,
      vehicleChassis: input.vehicleChassis,
      vehicleRenavam: input.vehicleRenavam,
      vehicleBrand: input.vehicleBrand,
      vehicleModel: input.vehicleModel,
      vehicleColor: input.vehicleColor,
      vehicleYear: input.vehicleYear,
      vehicleCategory: input.vehicleCategory,
      vehicleTypeId: input.vehicleTypeId,
      removalDocumentNumber: input.removalDocumentNumber,
      sealNumber: input.sealNumber,
      engineNumber: input.engineNumber,
      removalCalledTime: input.removalCalledTime,
      removalArrivalTime: input.removalArrivalTime,
      removalDistanceKm: input.removalDistanceKm,
      removalOriginCity: input.removalOriginCity,
      removalDestinationCity: input.removalDestinationCity,
      driverName: input.driverName,
      ownerName: input.ownerName,
      ownerPostalCode: input.ownerPostalCode,
      ownerStreet: input.ownerStreet,
      ownerNumber: input.ownerNumber,
      ownerComplement: input.ownerComplement,
      ownerNeighborhood: input.ownerNeighborhood,
      ownerCity: input.ownerCity,
      ownerState: input.ownerState,
      ownerIbge: input.ownerIbge,
      vehicleUnidentified: input.vehicleUnidentified,
      unidentifiedReason: input.unidentifiedReason,
      yardId: input.yardId,
      profileId: input.profileId,
      branchId: input.branchId,
      uopId: input.uopId,
      authorityUnitId: input.authorityUnitId,
      supplierId: input.supplierId,
      towDriverId: input.towDriverId,
      authorityCredentialId: input.authorityCredentialId,
      status: "IN_REMOVAL",
      enteredAt: undefined,
      declaredEnteredAt: input.declaredEnteredAt,
      frozenAt: undefined,
      originAuthority: input.originAuthority,
      originAgentName: input.originAgentName,
      authorityCaseNumber: input.authorityCaseNumber,
      incidentReportNumber: input.incidentReportNumber,
      legalBasis: input.legalBasis,
      serviceOrderId: input.serviceOrderId,
      financialInstitutionId: input.financialInstitutionId,
      financialInstitutionName: input.financialInstitutionName,
      identityId: input.identityId,
      originProcessId: input.originProcessId,
      custodySeqHead: 0,
      custodyHashHead: undefined,
      createdBy: input.createdBy,
      updatedBy: input.updatedBy,
      createdAt: now,
      updatedAt: now,
    };
    this.processes.set(base.id, base);
    if (input.openAction) this.openActions.set(base.id, input.openAction);
    // Evento de abertura (seq=1) na MESMA operação. T-27: se a abertura falha, o processo recém-inserido NÃO
    // sobrevive — paridade com a transação única do PostgreSQL (registro + abertura + âncora).
    let process: ImpoundProcess;
    try {
      process = this.appendInternal(base, input.openingEvent).process;
    } catch (error) {
      this.removeProcessForRollback(input.tenantId, base.id);
      throw error;
    }
    if (!input.charges || input.charges.length === 0) return process;
    // B-LEG-M12-12C — itens de cobrança da entrada na MESMA unidade: processo, abertura, encargos e os eventos
    // CHARGE_ACCRUAL mudam juntos ou nada muda. A atomicidade real é a do PostgreSQL (T-D4); este dublê repõe o
    // estado do processo e do ledger de memória na exceção, como a correção da entrada faz.
    const { getMemoryChargeRepositoryForTests } = await import("../charging/charge.service.js");
    const ledger = getMemoryChargeRepositoryForTests();
    const restoreLedger = ledger.captureProcessCharges(input.tenantId, process.id);
    try {
      for (const draft of input.charges) {
        await assertEntryChargeTariffUnchanged(input.tenantId, draft);
        const charge = await ledger.createManualCharge({
          tenantId: input.tenantId,
          processId: process.id,
          kind: draft.kind,
          description: draft.description,
          quantity: draft.quantity,
          unitAmount: draft.unitAmount,
          totalAmount: draft.totalAmount,
          currency: draft.currency,
          actorId: input.openingEvent.actorId,
          occurredAt: input.openingEvent.occurredAt,
        });
        // O dublê do ledger não recebe a proveniência pelo lançamento avulso (CreateManualChargeInput não tem
        // tariffId e o charging está fora do escopo deste bloco): ela é carimbada no MESMO registro que o dublê
        // guardou. No PostgreSQL, tariff_id vai no próprio INSERT.
        Object.assign(charge as { tariffId?: string }, { tariffId: draft.tariffId });
      }
    } catch (error) {
      restoreLedger();
      this.removeProcessForRollback(input.tenantId, process.id);
      throw error;
    }
    return (await this.findProcessById(input.tenantId, process.id)) ?? process;
  }

  // B-LEG-M12-12C — desfaz um processo recém-criado (registro, eventos e âncoras) quando a unidade da criação falha.
  private removeProcessForRollback(tenantId: string, processId: string): void {
    this.processes.delete(processId);
    this.openActions.delete(processId);
    for (let index = this.events.length - 1; index >= 0; index -= 1) {
      const event = this.events[index]!;
      if (event.tenantId === tenantId && event.processId === processId) this.events.splice(index, 1);
    }
    for (let index = this.anchors.length - 1; index >= 0; index -= 1) {
      const anchor = this.anchors[index]!;
      if (anchor.tenantId === tenantId && anchor.processId === processId) this.anchors.splice(index, 1);
    }
  }

  async loadEntryPricingContext(tenantId: string, profileId: string, yardId: string | undefined): Promise<EntryPricingContext | undefined> {
    const { getMemoryJurisdictionRepositoryForTests } = await import("../jurisdiction/jurisdiction.service.js");
    const profile = this.entryPricingProfiles.get(`${tenantId}:${profileId}`)
      ?? await getMemoryJurisdictionRepositoryForTests().findProfileById(tenantId, profileId);
    const { getMemoryBranchRepositoryForTests } = await import("../branches/branch.service.js");
    const yard = yardId ? await this.yardRepository?.findYardById(tenantId, yardId) : undefined;
    const yardBranchId = yard?.branchId ?? (yardId ? await getMemoryBranchRepositoryForTests().findYardBranchId(tenantId, yardId) : undefined);
    let dailyServiceCatalogName: string | undefined;
    if (profile?.dailyServiceCatalogId) {
      const { getMemoryServiceCatalogRepositoryForTests } = await import("../service-catalog/service-catalog.service.js");
      dailyServiceCatalogName = (await getMemoryServiceCatalogRepositoryForTests().findById(tenantId, profile.dailyServiceCatalogId))?.name;
    }
    return {
      profileScope: profile?.scope,
      dailyServiceCatalogId: profile?.dailyServiceCatalogId,
      dailyServiceCatalogName,
      yardBranchId: yardBranchId || undefined,
    };
  }

  async listProfileRemovalCatalogs(tenantId: string, profileId: string): Promise<readonly EntryCatalogRef[]> {
    const { getMemoryServiceCatalogRepositoryForTests } = await import("../service-catalog/service-catalog.service.js");
    const catalogs = getMemoryServiceCatalogRepositoryForTests();
    const rows: { id: string; name: string; createdAt: Date }[] = [];
    for (const link of this.removalCatalogLinks) {
      if (link.tenantId !== tenantId || link.profileId !== profileId) continue;
      const catalog = await catalogs.findById(tenantId, link.serviceCatalogId);
      if (catalog && catalog.isActive) rows.push({ id: catalog.id, name: catalog.name, createdAt: catalog.createdAt });
    }
    return rows;
  }

  // B-LEG-M12-12C — test-only (ver o comentário dos campos).
  setEntryPricingProfileForTests(
    tenantId: string,
    profileId: string,
    profile: { readonly scope?: EntryPricingContext["profileScope"]; readonly dailyServiceCatalogId?: string },
  ): void {
    this.entryPricingProfiles.set(`${tenantId}:${profileId}`, profile);
  }

  linkRemovalCatalogForTests(tenantId: string, profileId: string, serviceCatalogId: string): void {
    this.removalCatalogLinks.push({ tenantId, profileId, serviceCatalogId });
  }

  // PR-06 (F-1) — abertura ATÔMICA do sweep: create (IN_REMOVAL) + evento de abertura, numa operação
  // (single-thread InMemory / 1 tx no Prisma). A chegada é confirmada depois (FSM IN_REMOVAL→RECEPTION).
  // Ω-VID PR-05 — a semeadura da identidade agregadora e o AUTO-link de checklist são DB-gated (o InMemory não
  // injeta os repositórios de vehicle-identity/checklist): aqui os hints de veículo do input são OPCIONAIS e
  // ignorados (a prova autoritativa — identity_id setado, FK/CHECK, links AUTO — roda contra o Postgres vivo).
  async openFromRemovalAtomic(input: OpenFromRemovalInput): Promise<ImpoundProcess> {
    if (input.serviceOrderId) {
      const clash = [...this.processes.values()].some(
        (process) => process.tenantId === input.tenantId && process.serviceOrderId === input.serviceOrderId,
      );
      if (clash) {
        throw new ImpoundError(409, "IMPOUND_CONFLICT", "duplicate_service_order", "A custody process already exists for this service order.");
      }
    }
    const now = new Date();
    const base: ImpoundProcess = {
      id: randomUUID(),
      tenantId: input.tenantId,
      vehicleUnidentified: true,
      unidentifiedReason: input.unidentifiedReason,
      profileId: input.profileId,
      status: "IN_REMOVAL",
      enteredAt: undefined,
      frozenAt: undefined,
      originAuthority: input.originAuthority,
      vehiclePlate: input.vehiclePlate,
      vehicleModel: input.vehicleModel,
      vehicleColor: input.vehicleColor,
      ownerName: input.ownerName,
      vehicleChassis: input.vehicleChassis,
      vehicleRenavam: input.vehicleRenavam,
      removalDocumentNumber: input.removalDocumentNumber,
      driverName: input.driverName,
      serviceOrderId: input.serviceOrderId,
      yardId: input.yardId,
      custodySeqHead: 0,
      custodyHashHead: undefined,
      createdBy: input.actorId,
      updatedBy: input.actorId,
      createdAt: now,
      updatedAt: now,
    };
    this.processes.set(base.id, base);
    const opened = this.appendInternal(base, {
      type: "STATUS_CHANGE",
      payload: { from: null, to: "IN_REMOVAL", reason: "process_opened" },
      occurredAt: input.completedAt,
      actorId: input.actorId,
    });
    return opened.process;
  }

  async listProcesses(input: ListImpoundProcessInput): Promise<ListImpoundProcessResult> {
    const search = input.search?.trim().toLowerCase();
    const authority = input.authority?.trim().toLowerCase();
    const processIds = input.processIds === undefined ? undefined : new Set(input.processIds);
    // A4/T-25 — o filtro por restrição ATIVA é resolvido ANTES da paginação e do total, num único percurso,
    // sempre com o tenant do chamador no predicado (M20). Índice por tipo: `Map.get`, sem despacho por `type`.
    const activeByType = input.restrictionType !== undefined || input.includeQueueTotals
      ? this.activeRestrictionProcessIdsByType(input.tenantId, new Date())
      : undefined;
    const activeIds = input.restrictionType === "ANY" || input.includeQueueTotals
      ? new Set([...activeByType!.values()].flatMap((ids) => [...ids]))
      : undefined;
    const restrictionProcessIds = input.restrictionType === undefined ? undefined
      : input.restrictionType === "ANY" ? activeIds
      : activeByType!.get(input.restrictionType) ?? new Set<string>();
    const deliveredIds = input.delivered === true ? await this.deliveredProcessIds(input.tenantId) : undefined;
    const photoGapIds = input.missingRequiredEntryPhotos === true
      ? new Set((await Promise.all([...this.processes.values()].filter((process) => process.tenantId === input.tenantId)
        .map(async (process) => (await this.hasMissingRequiredEntryPhotos(process)) ? process.id : undefined)))
        .filter((id): id is string => id !== undefined))
      : undefined;
    const filtered = [...this.processes.values()]
      .filter((process) => process.tenantId === input.tenantId)
      .filter((process) => processIds === undefined || processIds.has(process.id))
      .filter((process) => input.statuses === undefined || (input.statuses as readonly string[]).includes(process.status))
      .filter((process) => input.yardId === undefined || process.yardId === input.yardId)
      .filter((process) => !input.unassignedYard || process.yardId == null)
      .filter((process) => input.profileId === undefined || process.profileId === input.profileId)
      .filter((process) => input.branchId === undefined || process.branchId === input.branchId)
      .filter((process) => input.uopId === undefined || process.uopId === input.uopId || process.authorityUnitId === input.uopId)
      .filter((process) => input.supplierId === undefined || process.supplierId === input.supplierId)
      .filter((process) => input.towDriverId === undefined || process.towDriverId === input.towDriverId)
      .filter((process) => input.vehicleTypeId === undefined || process.vehicleTypeId === input.vehicleTypeId)
      .filter((process) => input.financialInstitutionId === undefined || process.financialInstitutionId === input.financialInstitutionId)
      .filter((process) => input.financed === undefined || (process.financialInstitutionId !== undefined) === input.financed)
      .filter((process) => restrictionProcessIds === undefined || restrictionProcessIds.has(process.id))
      .filter((process) => input.personGap === undefined || this.personGapMatches(process, input.personGap))
      .filter((process) => deliveredIds === undefined || deliveredIds.has(process.id))
      .filter(
        (process) =>
          input.allowedYardIds === undefined ||
          input.allowedProfileIds === undefined ||
          (process.yardId !== undefined && input.allowedYardIds.includes(process.yardId)) ||
          input.allowedProfileIds.includes(process.profileId) ||
          (input.allowedBranchIds !== undefined && process.branchId !== undefined && input.allowedBranchIds.includes(process.branchId)),
      )
      .filter((process) => input.plate === undefined || (process.vehiclePlate ?? "").toUpperCase() === input.plate.toUpperCase())
      .filter((process) => search === undefined || matchesSearch(process, search))
      .filter((process) => !input.releaseQueueSearch || matchesReleaseQueueSearch(process, input.releaseQueueSearch.term, input.releaseQueueSearch.personalDataRead))
      .filter((process) => authority === undefined || (process.originAuthority ?? "").toLowerCase().includes(authority))
      .filter((process) => input.exactAuthority === undefined || process.originAuthority === input.exactAuthority)
      .filter((process) => photoGapIds === undefined || photoGapIds.has(process.id))
      .filter((process) => matchesPeriod(
        process,
        input,
        input.exitKinds === undefined
          ? this.releaseDates.get(process.id)
          : [...this.processExits.values()].find((candidate) => candidate.tenantId === input.tenantId && candidate.processId === process.id)?.exitAt,
      ))
      .filter((process) => {
        if (input.exitKinds === undefined && input.destinationType === undefined && input.yardDaysMin === undefined && input.yardDaysMax === undefined && input.termPending !== true) return true;
        const exit = [...this.processExits.values()].find((candidate) => candidate.tenantId === input.tenantId && candidate.processId === process.id);
        return exit !== undefined && exitMatches(exit, process, input)
          && (input.termPending !== true || !this.judicialTermPrinted(input.tenantId, process.id));
      })
      .filter((process) => {
        if (input.withoutActiveAuctionLot === true && this.hasActiveAuctionLot(input.tenantId, process.id)) return false;
        return true;
      });
    const sorted = sortProcesses(filtered, input);
    const ownerOrder = input.releaseOwnerOrder;
    if (ownerOrder) {
      sorted.sort((a, b) => compareReleaseQueueOwners(
        releaseQueueOwnerName(a.ownerName, ownerOrder.personalDataRead),
        releaseQueueOwnerName(b.ownerName, ownerOrder.personalDataRead),
        ownerOrder.descending,
      ) || a.id.localeCompare(b.id));
    }
    const page = sorted.slice(input.offset, input.offset + input.limit);
    const items = input.includeListColumns ? await Promise.all(page.map((process) => this.withListColumns(process))) : page;
    const summary = input.includeQueueTotals ? this.aggregateReleaseQueue(filtered, activeIds!) : {};
    return {
      items,
      ...summary,
      total: sorted.length,
      limit: input.limit,
      offset: input.offset,
    };
  }

  private aggregateReleaseQueue(processes: readonly ImpoundProcess[], activeIds: ReadonlySet<string>) {
    const restricted = new Map<string, number>();
    for (const process of processes) {
      if (activeIds.has(process.id)) restricted.set(process.status, (restricted.get(process.status) ?? 0) + 1);
    }
    return {
      queueTotals: releaseQueueTotals(processes.map((process) => ({
        status: process.status, yardId: process.yardId ?? null, originAuthority: process.originAuthority, count: 1,
      })), restricted),
    };
  }

  async aggregateExits(input: ImpoundExitAggregateQuery): Promise<ImpoundExitAggregates> {
    const rows = [...this.processExits.values()].flatMap((exit) => {
      const process = this.processes.get(exit.processId);
      if (!process || process.tenantId !== input.tenantId || !input.exitKinds.includes(exit.kind)) return [];
      if (!exitMatches(exit, process, input)) return [];
      if (exit.exitAt < input.periodStart || exit.exitAt > endOfBusinessDay(input.periodEnd)) return [];
      if (input.allowedYardIds !== undefined && input.allowedProfileIds !== undefined
        && !(process.yardId !== undefined && input.allowedYardIds.includes(process.yardId))
        && !input.allowedProfileIds.includes(process.profileId)
        && !(input.allowedBranchIds !== undefined && process.branchId !== undefined && input.allowedBranchIds.includes(process.branchId))) return [];
      return [{ exit, process, yardDays: completedYardDays(process.enteredAt, exit.exitAt) }];
    });
    return buildMemoryExitAggregates(rows, input);
  }

  async countAuctionEligibleWithoutLotByVehicleType(input: ListImpoundProcessInput): Promise<Array<{ vehicleTypeId: string | null; name: string | null; count: number }>> {
    const eligible = [...this.processes.values()].filter((process) => process.tenantId === input.tenantId
      && process.status === "AUCTION_ELIGIBLE"
      && (input.withoutActiveAuctionLot !== true || !this.hasActiveAuctionLot(input.tenantId, process.id))
      && (input.allowedYardIds === undefined || input.allowedProfileIds === undefined
        || (process.yardId !== undefined && input.allowedYardIds.includes(process.yardId))
        || input.allowedProfileIds.includes(process.profileId)
        || (input.allowedBranchIds !== undefined && process.branchId !== undefined && input.allowedBranchIds.includes(process.branchId))));
    const counts = new Map<string | null, number>();
    for (const process of eligible) {
      const key = process.vehicleTypeId ?? null;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return Promise.all([...counts.entries()].map(async ([vehicleTypeId, count]) => ({
      vehicleTypeId,
      name: vehicleTypeId !== null && this.vehicleTypeNameLookup ? await this.vehicleTypeNameLookup(input.tenantId, vehicleTypeId) : null,
      count,
    })));
  }

  // B-LEG-M01-04a (A4/T-25) — processos da organização com restrição ATIVA (valid_from já vigente e sem
  // valid_to), indexados por tipo. O tipo é CHAVE de Map: não há comparação nem despacho por `type`.
  private activeRestrictionProcessIdsByType(tenantId: string, now: Date): Map<LegalRestrictionType, Set<string>> {
    const byType = new Map<LegalRestrictionType, Set<string>>();
    for (const restriction of this.legalRestrictions.values()) {
      if (restriction.tenantId !== tenantId || restriction.validTo || restriction.validFrom > now) continue;
      const bucket = byType.get(restriction.type) ?? new Set<string>();
      bucket.add(restriction.processId);
      byType.set(restriction.type, bucket);
    }
    return byType;
  }

  private async deliveredProcessIds(tenantId: string): Promise<ReadonlySet<string>> {
    const own = [...this.processes.values()].filter((process) => process.tenantId === tenantId);
    const deliveries = await Promise.all(own.map((process) => this.deliveryOf(process)));
    return new Set(own.filter((_, index) => deliveries[index] !== undefined).map((process) => process.id));
  }

  // FP-5a — a entrega é a conclusão da OS vinculada, espelho do mapDelivery (Prisma).
  private async deliveryOf(process: ImpoundProcess): Promise<ImpoundProcessDelivery | undefined> {
    if (!process.serviceOrderId) return undefined;
    const { getMemoryWorkOrderRepositoryForTests } = await import("../work-orders/work-order.service.js");
    return memoryDelivery(getMemoryWorkOrderRepositoryForTests().liveWorkOrder(process.tenantId, process.serviceOrderId));
  }

  // B-LEG-M08-03b — predicado de lacuna de pessoa, espelho do buildWhere (Prisma).
  private personGapMatches(process: ImpoundProcess, gap: PersonGap): boolean {
    const rolesByParty = this.processPartyRoles.get(process.id);
    const roles = [...(rolesByParty?.values() ?? [])].flat();
    const owners = roles.filter((r) => r.role === "OWNER" && !r.endedAt);
    // O nome informado no cadastro também é proprietário: só falta quem não tem nem a pessoa nem o nome.
    if (gap === "missing_owner") return owners.length === 0 && !process.ownerName;
    return owners.some((owner) => {
      const contacts = this.partyContacts.get(owner.partyId) ?? [];
      return !contacts.some((c) => c.isCurrent !== false && (c.street != null || c.postalCode != null));
    });
  }

  private async hasMissingRequiredEntryPhotos(process: ImpoundProcess): Promise<boolean> {
    const inspection = this.inspections.get(process.id);
    if (!inspection || inspection.tenantId !== process.tenantId) return true;
    const required = resolveRequiredPhotoSets(
      this.profileRequiredSets.get(`${process.tenantId}:${process.profileId}`) ?? null,
      await this.resolveProcessInspectionType(process),
    );
    const stored = new Set(
      this.photos
        .filter(
          (photo) =>
            photo.tenantId === process.tenantId
            && photo.inspectionId === inspection.id
            && photo.status === "stored"
            && photo.stage === "ENTRY",
        )
        .map((photo) => photo.position),
    );
    return required.some((position) => !stored.has(position));
  }

  // B-LEG-M01-02 — "Saída" (data de saída consumada) e "Ent." (passagens da mesma identidade de veículo na
  // organização; sem identidade = 1). Espelha o repositório Prisma.
  private async withListColumns(process: ImpoundProcess): Promise<ImpoundProcessListRow> {
    const identityId = process.identityId;
    const entryCount = identityId === undefined
      ? 1
      : [...this.processes.values()].filter((other) => other.tenantId === process.tenantId && other.identityId === identityId).length;
    const releasedAt = this.releaseDates.get(process.id);
    // B-LEG-M01-01b — resumo do ato de saída (filas R/O). O DTO aplica a máscara de furto/judicial (A-10/A-11).
    const exit = [...this.processExits.values()].find((candidate) => candidate.tenantId === process.tenantId && candidate.processId === process.id);
    const exitSummary = exit
      ? { kind: exit.kind, destinationType: exit.destinationType, destinationLabel: exit.destinationLabel, exitAt: exit.exitAt, reason: exit.reason, courtCaseNumber: exit.courtCaseNumber, courtName: exit.courtName, officerName: exit.officerName, orderReference: exit.orderReference, debtOpenAmount: exit.debtOpenAmount, termIssued: exit.kind === "JUDICIAL" }
      : undefined;
    const vehicleTypeName = await this.vehicleTypeNameOf(process);
    const yardName = await this.yardNameOf(process);
    const lot = await this.findActiveAuctionLot(process.tenantId, process.id);
    const activeAuctionEvent = lot ? { id: lot.id, name: lot.name } : null;
    const delivery = await this.deliveryOf(process);
    return { ...process, entryCount, vehicleTypeName, yardName, activeAuctionEvent, ...(delivery ? { delivery } : {}), ...(releasedAt !== undefined ? { releasedAt } : {}), ...(exitSummary ? { exit: exitSummary, termIssued: exitSummary.termIssued } : {}) };
  }

  async findExitSummary(tenantId: string, processId: string): Promise<ImpoundProcessExitSummary | undefined> {
    const exit = [...this.processExits.values()].find((candidate) => candidate.tenantId === tenantId && candidate.processId === processId);
    if (!exit) return undefined;
    return {
      kind: exit.kind, destinationType: exit.destinationType, destinationLabel: exit.destinationLabel, exitAt: exit.exitAt, reason: exit.reason,
      courtCaseNumber: exit.courtCaseNumber, courtName: exit.courtName, officerName: exit.officerName, orderReference: exit.orderReference,
      orderDocumentId: exit.orderDocumentId, authorizationDocumentId: exit.authorization?.documentId, debtOpenAmount: exit.debtOpenAmount,
      termIssued: exit.kind === "JUDICIAL",
    };
  }

  async readReceptionDocuments(input: ReceptionDocumentScope): Promise<ReceptionDocumentsView> {
    assertReceptionDocumentScope(await this.findProcessById(input.tenantId, input.processId), input);
    const attachments = await this.listReceptionDocumentTypes(input);
    assertReceptionDocumentScope(await this.findProcessById(input.tenantId, input.processId), input);
    return receptionDocumentsView(this.receptionDocumentConfirmations.get(input.processId), attachments);
  }

  async confirmReceptionDocuments(input: ConfirmReceptionDocuments): Promise<ReceptionDocumentsView> {
    assertReceptionDocumentScope(await this.findProcessById(input.tenantId, input.processId), input);
    const attachments = await this.listReceptionDocumentTypes(input);
    const candidate = this.processes.get(input.processId);
    const process = candidate?.tenantId === input.tenantId ? candidate : undefined;
    assertReceptionDocumentScope(process, input);
    if (process.serviceOrderId) {
      const { getMemoryWorkOrderRepositoryForTests } = await import("../work-orders/work-order.service.js");
      const order = getMemoryWorkOrderRepositoryForTests().liveWorkOrder(input.tenantId, process.serviceOrderId);
      const delivery = memoryDelivery(order);
      assertDistinctReceptionActor(delivery?.deliveredBy, input.userId);
    }
    const current = this.receptionDocumentConfirmations.get(input.processId);
    const next = nextReceptionDocumentConfirmation(input, process, current, attachments);
    if (next !== current) this.receptionDocumentConfirmations.set(input.processId, next);
    return receptionDocumentsView(next, next.present);
  }

  async recordReceptionPending(input: RecordReceptionPendingInput): Promise<void> {
    const { getMemoryWorkOrderRepositoryForTests } = await import("../work-orders/work-order.service.js");
    const candidate = this.processes.get(input.processId);
    const process = candidate?.tenantId === input.tenantId ? candidate : undefined;
    const reason = receptionPendingReason(process, input);
    if (process?.serviceOrderId) {
      const order = getMemoryWorkOrderRepositoryForTests().liveWorkOrder(input.tenantId, process.serviceOrderId);
      const delivery = memoryDelivery(order);
      assertDistinctReceptionActor(delivery?.deliveredBy, input.actorId);
    }
    const key = `${input.tenantId}:${input.processId}`;
    const records = this.receptionPendingByProcess.get(key) ?? [];
    records.push({ reason, actorId: input.actorId, recordedAt: new Date() });
    this.receptionPendingByProcess.set(key, records);
  }

  async listLatestReceptionPending(tenantId: string, processIds: readonly string[]): Promise<ReadonlyMap<string, ReceptionPending>> {
    const latest = new Map<string, ReceptionPending>();
    for (const processId of processIds) {
      const pending = this.receptionPendingByProcess.get(`${tenantId}:${processId}`)?.at(-1);
      if (pending) latest.set(processId, pending);
    }
    return latest;
  }

  private async listReceptionDocumentTypes(input: ReceptionDocumentScope): Promise<string[]> {
    const { getMemoryAttachmentRepositoryForTests } = await import("../attachments/attachment.service.js");
    const items = await getMemoryAttachmentRepositoryForTests().listAttachments(
      input.tenantId, CUSTODY_DOCUMENT_ENTITY_TYPE, input.processId,
    );
    return items.flatMap(({ status, metadata }) => status === "stored" && typeof metadata.documentType === "string"
      ? [metadata.documentType] : []);
  }

  async findProcessPlace(process: ImpoundProcess): Promise<ImpoundProcessPlace> {
    const spot = await this.occupiedSpot(process.tenantId, process);
    return {
      yardName: await this.yardNameOf(process),
      vehicleTypeName: await this.vehicleTypeNameOf(process),
      currentSpot: spot ? { id: spot.id, code: spot.code } : null,
    };
  }

  private async yardNameOf(process: ImpoundProcess): Promise<string | null> {
    return process.yardId ? (await this.yardRepository?.findYardById(process.tenantId, process.yardId))?.name ?? null : null;
  }

  private async vehicleTypeNameOf(process: ImpoundProcess): Promise<string | null> {
    return process.vehicleTypeId !== undefined && this.vehicleTypeNameLookup
      ? this.vehicleTypeNameLookup(process.tenantId, process.vehicleTypeId)
      : null;
  }

  async findActiveAuctionLot(tenantId: string, processId: string): Promise<ActiveAuctionLot | null> {
    return this.auctionEventLookup?.(tenantId, processId) ?? null;
  }

  async findProcessById(tenantId: string, processId: string): Promise<ImpoundProcess | undefined> {
    const process = this.processes.get(processId);
    return process?.tenantId === tenantId ? process : undefined;
  }

  async serviceOrderOf(input: { readonly tenantId: string; readonly processId: string }): Promise<string | null> {
    const process = this.processes.get(input.processId);
    return process?.tenantId === input.tenantId ? process.serviceOrderId ?? null : null;
  }

  async listScopedProcesses(tenantId: string, scope?: { allowedYardIds: readonly string[]; allowedProfileIds: readonly string[]; allowedBranchIds: readonly string[] }): Promise<readonly ImpoundProcessSummary[]> {
    return [...this.processes.values()]
      .filter((p) => p.tenantId === tenantId)
      .filter((p) => scope === undefined
        || (p.yardId !== undefined && scope.allowedYardIds.includes(p.yardId))
        || scope.allowedProfileIds.includes(p.profileId)
        || (p.branchId !== undefined && scope.allowedBranchIds.includes(p.branchId)))
      .map((p) => ({ id: p.id, yardId: p.yardId, profileId: p.profileId, branchId: p.branchId, createdAt: p.createdAt }));
  }

  async listLegalRestrictions(tenantId: string, processId: string): Promise<readonly ProcessLegalRestriction[]> {
    return [...this.legalRestrictions.values()].filter((item) => item.tenantId === tenantId && item.processId === processId)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }

  async listActiveLegalRestrictions(tenantId: string, processIds: readonly string[]): Promise<readonly ProcessLegalRestriction[]> {
    const now = new Date();
    return [...this.legalRestrictions.values()].filter((item) => item.tenantId === tenantId
      && processIds.includes(item.processId) && item.validFrom <= now && !item.validTo);
  }

  async createLegalRestriction(input: CreateLegalRestrictionInput): Promise<ProcessLegalRestriction> {
    if (!await this.findProcessById(input.tenantId, input.processId)) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    const now = new Date();
    const item: ProcessLegalRestriction = {
      ...input, id: randomUUID(), createdAt: now, updatedAt: now, updatedBy: input.createdBy,
    };
    this.legalRestrictions.set(item.id, item);
    return item;
  }

  // Encerramento/correção SEM delete físico (§1.2). Restrição de outro tenant ou processo → undefined (404 na
  // superfície); já encerrada → 409; data anterior ao início → 400 (o CHECK do banco é a segunda trava).
  async updateLegalRestriction(input: UpdateLegalRestrictionInput): Promise<ProcessLegalRestriction | undefined> {
    const current = this.legalRestrictions.get(input.restrictionId);
    if (!current || current.tenantId !== input.tenantId || current.processId !== input.processId) return undefined;
    if (input.validTo !== undefined) {
      if (current.validTo) throw new ImpoundError(409, "IMPOUND_CONFLICT", "restriction_closed", "A restrição já está encerrada.");
      if (input.validTo < current.validFrom) {
        throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_validity", "O encerramento antecede o início da vigência.");
      }
    }
    const updated: ProcessLegalRestriction = {
      ...current,
      ...(input.reason === undefined ? {} : { reason: input.reason }),
      ...(input.validTo === undefined ? {} : { validTo: input.validTo }),
      ...(input.closureReason === undefined ? {} : { closureReason: input.closureReason }),
      updatedBy: input.updatedBy,
      updatedAt: new Date(),
    };
    this.legalRestrictions.set(updated.id, updated);
    return updated;
  }

  async getOperationalProfile(tenantId: string, processId: string): Promise<ProcessOperationalProfile | undefined> {
    const profile = this.operationalProfiles.get(processId);
    return profile?.tenantId === tenantId ? profile : undefined;
  }

  async upsertOperationalProfile(input: UpsertOperationalProfileInput): Promise<ProcessOperationalProfile> {
    if (!await this.findProcessById(input.tenantId, input.processId)) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    const now = new Date();
    const current = await this.getOperationalProfile(input.tenantId, input.processId);
    const profile: ProcessOperationalProfile = current
      ? { ...current, removalKm: input.removalKm ?? current.removalKm,
          removalPlatformType: input.removalPlatformType ?? current.removalPlatformType,
          updatedBy: input.updatedBy, updatedAt: now }
      : { id: randomUUID(), tenantId: input.tenantId, processId: input.processId,
          removalKm: input.removalKm, removalPlatformType: input.removalPlatformType,
          createdBy: input.updatedBy, updatedBy: input.updatedBy, createdAt: now, updatedAt: now };
    this.operationalProfiles.set(profile.processId, profile);
    return profile;
  }

  async findLatestByPlate(tenantId: string, plate: string): Promise<ImpoundProcess | undefined> {
    const target = normalizePlateKey(plate);
    return pickPlatePassage([...this.processes.values()]
      .filter((process) => process.tenantId === tenantId && normalizePlateKey(process.vehiclePlate ?? "") === target));
  }

  async updateProcess(input: UpdateImpoundProcessInput): Promise<ImpoundProcess | undefined> {
    const current = await this.findProcessById(input.tenantId, input.processId);
    if (!current) return undefined;
    const apply = (field: string | undefined, patch: string | null | undefined): string | undefined =>
      patch === undefined ? field : patch ?? undefined;
    const updated: ImpoundProcess = {
      ...current,
      vehiclePlate: apply(current.vehiclePlate, input.vehiclePlate),
      vehicleChassis: apply(current.vehicleChassis, input.vehicleChassis),
      vehicleRenavam: apply(current.vehicleRenavam, input.vehicleRenavam),
      vehicleBrand: apply(current.vehicleBrand, input.vehicleBrand),
      vehicleModel: apply(current.vehicleModel, input.vehicleModel),
      vehicleColor: apply(current.vehicleColor, input.vehicleColor),
      vehicleYear: input.vehicleYear === undefined ? current.vehicleYear : input.vehicleYear ?? undefined,
      vehicleTypeId: apply(current.vehicleTypeId, input.vehicleTypeId),
      removalDocumentNumber: apply(current.removalDocumentNumber, input.removalDocumentNumber),
      driverName: apply(current.driverName, input.driverName),
      ownerName: apply(current.ownerName, input.ownerName),
      ownerPostalCode: apply(current.ownerPostalCode, input.ownerPostalCode),
      ownerStreet: apply(current.ownerStreet, input.ownerStreet),
      ownerNumber: apply(current.ownerNumber, input.ownerNumber),
      ownerComplement: apply(current.ownerComplement, input.ownerComplement),
      ownerNeighborhood: apply(current.ownerNeighborhood, input.ownerNeighborhood),
      ownerCity: apply(current.ownerCity, input.ownerCity),
      ownerState: apply(current.ownerState, input.ownerState),
      ownerIbge: apply(current.ownerIbge, input.ownerIbge),
      enteredAt: input.enteredAt ?? current.enteredAt,
      ...(input.billingEntryLock === undefined ? {} : {
        billingEntryLockedAt: input.billingEntryLock?.lockedAt,
        billingEnteredAt: input.billingEntryLock?.enteredAt ?? undefined,
      }),
      originAgentName: apply(current.originAgentName, input.originAgentName),
      authorityCaseNumber: apply(current.authorityCaseNumber, input.authorityCaseNumber),
      incidentReportNumber: apply(current.incidentReportNumber, input.incidentReportNumber),
      legalBasis: apply(current.legalBasis, input.legalBasis),
      supplierId: apply(current.supplierId, input.supplierId),
      towDriverId: apply(current.towDriverId, input.towDriverId),
      authorityCredentialId: apply(current.authorityCredentialId, input.authorityCredentialId),
      financialInstitutionId: input.financialInstitutionId === undefined ? current.financialInstitutionId : input.financialInstitutionId ?? undefined,
      financialInstitutionName:
        input.financialInstitutionName === undefined ? current.financialInstitutionName : input.financialInstitutionName ?? undefined,
      updatedBy: input.updatedBy ?? current.updatedBy,
      updatedAt: new Date(),
    };
    this.processes.set(updated.id, updated);
    return this.appendInternal(updated, input.event).process;
  }

  async createLateEntryGrant(input: CreateLateEntryGrantInput): Promise<LateEntryGrant> {
    const existing = await this.findLateEntryGrant(input.tenantId, input.requesterUserId, input.scope, input.validOn);
    if (existing) return existing;
    const grant: LateEntryGrant = { ...input, id: randomUUID(), createdAt: new Date() };
    this.lateEntryGrants.push(grant);
    return grant;
  }

  async findLateEntryGrant(tenantId: string, requesterUserId: string, scope: "impound_entry", validOn: string): Promise<LateEntryGrant | undefined> {
    return this.lateEntryGrants.find((grant) => grant.tenantId === tenantId && grant.requesterUserId === requesterUserId && grant.scope === scope && grant.validOn === validOn);
  }

  async listEvents(tenantId: string, processId: string): Promise<readonly CustodyEvent[]> {
    return this.events
      .filter((event) => event.tenantId === tenantId && event.processId === processId)
      .sort((left, right) => left.seq - right.seq);
  }

  async listApprovalUndos(tenantId: string, processId: string): Promise<readonly ApprovalUndoDetail[]> {
    const { getMemoryReleaseRepositoryForTests } = await import("../release/release.service.js");
    return getMemoryReleaseRepositoryForTests().listUndosByProcess(tenantId, processId).map((undo) => ({
      undoId: undo.id,
      approvedAt: undo.approvedAt,
      authorityReference: undo.authorityReference,
      samePersonReason: undo.samePersonReason,
      undoneAt: undo.undoneAt,
      reason: undo.reason,
    }));
  }

  async listAuditAnchors(tenantId: string, processId: string): Promise<readonly CrossAnchor[]> {
    return this.anchors
      .filter((anchor) => anchor.tenantId === tenantId && anchor.processId === processId)
      .map((anchor) => ({ seq: anchor.seq, hash: anchor.hash }));
  }

  // A mesma regra do banco, para o runtime em memória (não roda em produção). A prova do arremate é só do banco.
  private assertPhysicalExitAllowed(process: ImpoundProcess, to: MudancaDoProcesso["to"]): void {
    if (!isPhysicalExit({ from: process, to })) return;
    this.assertNoOpenYardTransfer(process.tenantId, process.id);
    if (process.status === "AUCTION_CLOSED") return; // renajud leiloado memory
    const now = new Date();
    if ([...this.legalRestrictions.values()].some((item) =>
      item.tenantId === process.tenantId && item.processId === process.id && isActiveRenajud(item, now))) {
      throw physicalExitBlockedError(to.status);
    }
  }

  /** Espelho do Prisma: no retorno a entrada nunca é antes do dia seguinte à saída. */
  private arrivalEnteredAt(process: ImpoundProcess, arrivalAt: Date): Date {
    const entryFloor = [...this.reentries.values()]
      .find((item) => item.tenantId === process.tenantId && item.newProcessId === process.id)?.declaredEnteredAt;
    return entryFloor && entryFloor > arrivalAt ? entryFloor : arrivalAt;
  }

  async applyTransition(input: ApplyTransitionInput): Promise<ImpoundProcess> {
    const process = await this.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    // Anti-corrida (single-thread InMemory prova a LÓGICA; a corrida real = teste DB-gated).
    const versionChanged = input.expectedCustodySeq !== undefined && process.custodySeqHead !== input.expectedCustodySeq;
    if (process.status !== input.expectedFrom || versionChanged) {
      throw new ImpoundError(409, "IMPOUND_CONFLICT", "concurrent_custody_append", "The custody process changed concurrently; retry.");
    }
    await this.assertPhysicalExitAllowed(process, { status: input.to }); // renajud transition memory
    if (process.status === "JUDICIAL_HOLD") await this.assertNoActiveExitHold(input.tenantId, input.processId);
    const patched: ImpoundProcess = {
      ...process,
      status: input.to,
      enteredAt: input.setEnteredAt ? process.enteredAt ?? process.declaredEnteredAt ?? this.arrivalEnteredAt(process, input.event.occurredAt) : process.enteredAt,
      frozenAt: input.setFrozenAt ? input.freezeAt ?? input.event.occurredAt : process.frozenAt,
      sealNumber: input.sealNumber ?? process.sealNumber,
    };
    const eventCount = this.events.length;
    const anchorCount = this.anchors.length;
    try {
      const { process: withHead } = this.appendInternal(patched, input.event);
      if (!input.sealNumber) return withHead;
      const sealed = this.appendInternal(withHead, {
        type: "SEAL",
        payload: { sealNumber: input.sealNumber },
        occurredAt: input.event.occurredAt,
        actorId: input.event.actorId,
      });
      return sealed.process;
    } catch (error) {
      this.events.length = eventCount;
      this.anchors.length = anchorCount;
      this.processes.set(process.id, process);
      throw error;
    }
  }

  // B-LEG-M01-01a ? dubl? em mem?ria do ato de sa?da para outro destino: ato append-only, STATUS_CHANGE,
  async holdProcessAtomic(input: HoldProcessInput): Promise<ImpoundHoldResult> {
    const process = await this.findProcessById(input.tenantId, input.processId);
    if (!process || process.yardId !== input.yardId) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    if (process.status !== "AUCTION_CLOSED") assertHoldableOrigin(process.status);
    if (this.holds.has(`${input.tenantId}:${input.processId}`)) {
      throw new ImpoundError(409, "IMPOUND_CONFLICT", "hold_already_active", "O processo já está bloqueado.");
    }
    const hold: ImpoundHold = {
      id: randomUUID(), tenantId: input.tenantId, processId: input.processId,
      originStatus: process.status, foundation: input.foundation, activatedAt: input.occurredAt,
      createdBy: input.actorId,
    };
    const nextStatus = process.status === "AUCTION_CLOSED" ? process.status : "JUDICIAL_HOLD";
    const appended = this.appendInternal({ ...process, status: nextStatus }, {
      type: "STATUS_CHANGE",
      payload: { from: process.status, to: nextStatus, action: "HOLD", holdId: hold.id },
      occurredAt: input.occurredAt, actorId: input.actorId,
    });
    this.holds.set(`${input.tenantId}:${input.processId}`, hold);
    return { process: appended.process, hold };
  }

  async releaseHoldAtomic(input: ReleaseHoldInput): Promise<ImpoundHoldResult> {
    const process = await this.findProcessById(input.tenantId, input.processId);
    if (!process || process.yardId !== input.yardId) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    const key = `${input.tenantId}:${input.processId}`;
    const active = this.holds.get(key);
    if (!active || (active.originStatus !== "AUCTION_CLOSED" && process.status !== "JUDICIAL_HOLD")) {
      throw new ImpoundError(409, "IMPOUND_CONFLICT", "hold_not_active", "Não há bloqueio ativo a levantar.");
    }
    const hold: ImpoundHold = {
      ...active, releasedAt: input.occurredAt, releasedBy: input.actorId,
      releaseReason: input.reason, releaseDocumentReference: input.documentReference,
    };
    const appended = this.appendInternal({ ...process, status: active.originStatus }, {
      type: "STATUS_CHANGE",
      payload: { from: process.status, to: active.originStatus, action: "HOLD_RELEASE", holdId: hold.id,
        documentReference: input.documentReference },
      occurredAt: input.occurredAt, actorId: input.actorId,
    });
    this.holds.delete(key);
    return { process: appended.process, hold };
  }

  async assertNoActiveExitHold(tenantId: string, processId: string): Promise<void> {
    if (this.holds.has(`${tenantId}:${processId}`)) {
      throw new ImpoundError(409, "IMPOUND_CONFLICT", "impound_exit_held", "A saída está bloqueada por ordem ativa.");
    }
  }

  // Vaga que o processo ocupa agora (no máximo uma: índice único do banco).
  private async occupiedSpot(tenantId: string, process: ImpoundProcess) {
    if (!this.yardRepository || !process.yardId) return undefined;
    return (await this.yardRepository.listSpotsByYard({ tenantId, yardId: process.yardId })).find((spot) => spot.currentProcessId === process.id);
  }

  private async occupiedSpotId(tenantId: string, process: ImpoundProcess): Promise<string | undefined> {
    return (await this.occupiedSpot(tenantId, process))?.id;
  }

  // Anular libera a vaga; no repetido, ela passa para o que fica quando ele não tem uma: o veículo está lá.
  private async settleSpotOfVoided(input: VoidProcessInput, process: ImpoundProcess): Promise<void> {
    const spotId = await this.occupiedSpotId(input.tenantId, process);
    if (!spotId) return;
    const move = { tenantId: input.tenantId, spotId, actorId: input.actorId, occurredAt: input.occurredAt };
    const original = input.duplicateOfProcessId ? await this.findProcessById(input.tenantId, input.duplicateOfProcessId) : undefined;
    const inherits = original !== undefined && (await this.occupiedSpotId(input.tenantId, original)) === undefined;
    await this.vacateSpotAtomic({ ...move, processId: process.id });
    if (inherits) await this.assignSpotAtomic({ ...move, processId: original.id });
  }

  private async assertVoidableDuplicate(input: VoidProcessInput, process: ImpoundProcess): Promise<readonly DuplicateReversal[]> {
    const { getMemoryChargeRepositoryForTests } = await import("../charging/charge.service.js");
    const lines = await getMemoryChargeRepositoryForTests().listCharges({ tenantId: input.tenantId, processId: process.id });
    const reversals = duplicateChargeReversals(lines);
    input.assertCanZeroCharges?.(reversals.length > 0);
    const original = await this.findProcessById(input.tenantId, input.duplicateOfProcessId!);
    if (!original) throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    if (!OPEN_PROCESS_STATUSES.has(original.status) || !isSameOpening(process, original)) throw duplicateNotSameFactError();
    if (process.enteredAt && !original.enteredAt) throw survivorNotArrivedError();
    const events = [...(await this.listEvents(input.tenantId, process.id)), ...(await this.listEvents(input.tenantId, original.id))];
    if (identityIsNotFromOpening(events)) throw duplicateNotSameFactError();
    assertRepeatedStage(process.status);
    if (lines.some((line) => line.settledAt !== undefined)) throw duplicateVoidEffectError("payment");
    const inspection = await this.findInspectionByProcess(input.tenantId, process.id);
    const photos = await this.listInspectionPhotosByProcess(input.tenantId, process.id);
    if (inspection?.completedAt || inspection?.internalObjects?.trim() || photos.length > 0) throw duplicateVoidEffectError("evidence");
    return reversals;
  }

  seedVoidFinancialFactsForTests(tenantId: string, processId: string, facts: { hasIssuedCharge?: boolean; hasSentNotification?: boolean; hasExit?: boolean }): void {
    this.voidFinancialFacts.set(`${tenantId}:${processId}`, {
      hasIssuedCharge: facts.hasIssuedCharge === true,
      hasSentNotification: facts.hasSentNotification === true,
      hasExit: facts.hasExit === true,
    });
  }

  async getVoidFinancialFacts(tenantId: string, processId: string): Promise<{ hasIssuedCharge: boolean; hasSentNotification: boolean; hasExit: boolean }> {
    const facts = this.voidFinancialFacts.get(`${tenantId}:${processId}`);
    return {
      hasIssuedCharge: facts?.hasIssuedCharge === true,
      hasSentNotification: facts?.hasSentNotification === true,
      hasExit: facts?.hasExit === true || [...this.processExits.values()].some((row) => row.tenantId === tenantId && row.processId === processId),
    };
  }

  async voidProcessAtomic(input: VoidProcessInput): Promise<ImpoundVoidResult> {
    const key = `${input.tenantId}:${input.actorId}:${input.clientActionId}`;
    const existingVoid = this.voidActions.get(key);
    if (existingVoid) {
      if (existingVoid.requestHash === input.requestHash) {
        const process = await this.findProcessById(input.tenantId, existingVoid.processId);
        if (!process) throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
        return { process, voidAction: existingVoid };
      }
      throw new ImpoundError(409, "VOID_IDEMPOTENCY_CONFLICT", "void_client_action_payload_mismatch", "The client action was already used with different data.");
    }
    const process = await this.findProcessById(input.tenantId, input.processId);
    if (!process || process.yardId !== input.yardId) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    this.assertNoOpenYardTransfer(input.tenantId, input.processId);
    const reversals = input.duplicateOfProcessId ? await this.assertVoidableDuplicate(input, process) : [];
    const facts = await this.getVoidFinancialFacts(input.tenantId, input.processId);
    if ((facts.hasIssuedCharge && !input.duplicateOfProcessId) || facts.hasSentNotification || facts.hasExit || ["RELEASED", "AUCTION_CLOSED", "TRANSFERRED_OUT", "RELEASED_BY_COURT", "CLOSED", "CANCELLED"].includes(process.status)) {
      throw new ImpoundError(409, "IMPOUND_CONFLICT", "void_effect_exists", "O processo já tem efeitos que impedem a anulação.");
    }
    await this.assertPhysicalExitAllowed(process, { status: "CANCELLED" }); // renajud void memory
    const action: ImpoundVoidAction = {
      id: randomUUID(), tenantId: input.tenantId, processId: input.processId,
      actorId: input.actorId, clientActionId: input.clientActionId, requestHash: input.requestHash,
      reason: input.reason, occurredAt: input.occurredAt, duplicateOfProcessId: input.duplicateOfProcessId,
    };
    if (reversals.length > 0) {
      const { getMemoryChargeRepositoryForTests } = await import("../charging/charge.service.js");
      for (const reversal of reversals) await getMemoryChargeRepositoryForTests().createManualCharge({ ...toDuplicateReversalCharge(input, reversal) });
    }
    await this.settleSpotOfVoided(input, process);
    const current = (await this.findProcessById(input.tenantId, input.processId))!; // os ajustes e a vaga moveram a cadeia
    const appended = this.appendInternal({
      ...current, status: "CANCELLED", voidedAt: input.occurredAt,
      // B-GRV-ANULADO-GERA-DIARIA — anular congela as diárias no instante do ato; congelamento anterior é preservado.
      // Quem ainda não chegou ao pátio não tem diária a congelar (no banco, congelar exige a entrada).
      frozenAt: current.frozenAt ?? (current.enteredAt ? input.occurredAt : undefined),
    }, voidEventDraft(input, process.status, action.id));
    this.voidActions.set(key, action);
    return { process: appended.process, voidAction: action };
  }

  async withReentryOriginLock<T>(tenantId: string, originProcessId: string, work: () => Promise<T>): Promise<T> {
    const key = `${tenantId}:${originProcessId}`;
    const run = (this.reentryOriginQueue.get(key) ?? Promise.resolve()).then(work);
    const settled = run.then(() => undefined, () => undefined);
    this.reentryOriginQueue.set(key, settled);
    try {
      return await run;
    } finally {
      if (this.reentryOriginQueue.get(key) === settled) this.reentryOriginQueue.delete(key);
    }
  }

  hasOpenReturn(tenantId: string, originProcessId: string): boolean {
    return [...this.processes.values()].some((process) =>
      process.tenantId === tenantId && process.originProcessId === originProcessId
      && !process.voidedAt && OPEN_PROCESS_STATUSES.has(process.status),
    );
  }

  reenterProcessAtomic(input: ReenterProcessInput): Promise<ImpoundReentryResult> {
    return this.withReentryOriginLock(input.tenantId, input.originProcessId, () => this.reenterWithOriginLocked(input));
  }

  private async reenterWithOriginLocked(input: ReenterProcessInput): Promise<ImpoundReentryResult> {
    const origin = await this.findProcessById(input.tenantId, input.originProcessId);
    if (!origin || origin.yardId !== input.yardId) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    const replay = [...this.reentries.values()].find((item) =>
      item.tenantId === input.tenantId && item.actorId === input.actorId && item.clientActionId === input.clientActionId,
    );
    if (replay) {
      if (replay.requestHash !== input.requestHash) {
        throw new ImpoundError(409, "REENTRY_IDEMPOTENCY_CONFLICT", "reentry_client_action_payload_mismatch", "The client action was already used with different data.");
      }
      const process = await this.findProcessById(input.tenantId, replay.newProcessId);
      if (!process) throw new ImpoundError(409, "IMPOUND_CONFLICT", "reentry_process_missing", "The reentry process could not be loaded.");
      return { process, reentry: replay };
    }
    if (!(REENTRY_ORIGIN_STATUSES as readonly string[]).includes(origin.status)) {
      throw new ImpoundError(409, "IMPOUND_CONFLICT", "reentry_origin_not_exited", "The origin process has not exited custody.");
    }
    const childPassages = [...this.processes.values()].filter((item) => item.tenantId === input.tenantId && item.originProcessId === origin.id).length;
    if (childPassages > 0) {
      throw new ImpoundError(409, "IMPOUND_CONFLICT", "reentry_origin_already_reentered", "The origin process already has a later passage.");
    }
    const originExitAt = [...this.processExits.values()].find((item) => item.tenantId === input.tenantId && item.processId === origin.id)?.exitAt
      ?? this.releaseDates.get(origin.id);
    if (!originExitAt) {
      throw new ImpoundError(409, "IMPOUND_CONFLICT", "reentry_origin_exit_missing", "The origin exit instant is missing.");
    }
    const newProcessId = randomUUID();
    const declaredEnteredAt = new Date(originExitAt.getTime() + 86_400_000);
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
    const reentry: ImpoundReentry = {
      id: randomUUID(), tenantId: input.tenantId, originProcessId: origin.id, newProcessId: process.id,
      actorId: input.actorId, clientActionId: input.clientActionId, requestHash: input.requestHash,
      reason: input.reason, originExitAt, declaredEnteredAt, occurredAt: input.occurredAt,
    };
    this.reentries.set(`${input.tenantId}:${origin.id}`, reentry);
    this.appendInternal(origin, { type: "REENTRY_LINKED", payload: { newProcessId: process.id, reason: input.reason }, occurredAt: input.occurredAt, actorId: input.actorId });
    return { process, reentry };
  }

  // B-LEG-M01-01a ? dubl? em mem?ria do ato de sa?da para outro destino: ato append-only, STATUS_CHANGE,
  // status TRANSFERRED_OUT. Pátio da mesma organização não passa por aqui: é `startYardTransfer`.
  async performOtherDestinationExit(input: OtherDestinationExitInput): Promise<ImpoundProcessExitResult> {
    const process = await this.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    assertOtherDestinationExitOrigin(process.status);
    await this.assertNoActiveExitHold(input.tenantId, input.processId);
    await this.assertPhysicalExitAllowed(process, { status: "TRANSFERRED_OUT" }); // renajud exits memory
    const authorization = await this.confirmExitAuthorization(input, process);
    const exitId = randomUUID();
    const { debt, towIncreaseCents } = await this.settleExitDebt(input, exitId);
    const exit: ProcessExit = {
      id: exitId,
      tenantId: input.tenantId,
      processId: input.processId,
      kind: "OTHER_DESTINATION",
      destinationType: input.destinationType,
      destinationRef: input.destinationRef,
      destinationLabel: IMPOUND_EXIT_DESTINATION_LABELS[input.destinationType],
      exitAt: input.exitAt,
      recordedAt: input.recordedAt,
      reason: input.reason,
      debtOpenAmount: debt.openAmount,
      debtSnapshot: exitDebtSnapshot(debt, towIncreaseCents, input.recordedAt),
      authorization,
      createdBy: input.actorId,
      createdAt: input.recordedAt,
    };
    this.processExits.set(exit.id, exit);

    if (this.yardRepository && process.yardId) {
      const occupiedSpot = (await this.yardRepository.listSpotsByYard({ tenantId: input.tenantId, yardId: process.yardId })).find(
        (spot) => spot.currentProcessId === process.id,
      );
      if (occupiedSpot) {
        await this.yardRepository.vacate({ tenantId: input.tenantId, spotId: occupiedSpot.id, actorId: input.actorId, expectedProcessId: input.processId });
      }
    }

    // Relido: diária e reajuste moveram a ponta da trilha.
    const current = (await this.findProcessById(input.tenantId, input.processId)) ?? process;
    const patched: ImpoundProcess = { ...current, status: "TRANSFERRED_OUT", frozenAt: current.frozenAt ?? input.recordedAt };
    const appended = this.appendInternal(patched, {
      type: "STATUS_CHANGE",
      payload: { from: process.status, to: "TRANSFERRED_OUT", reason: input.reason },
      occurredAt: input.recordedAt,
      actorId: input.actorId,
    });

    return { process: appended.process, exit };
  }

  /** Documentos que sustentam um ato de saída ou troca: não se apagam. */
  exitDocumentsInUse(tenantId: string): ReadonlySet<string> {
    const used = new Set([...this.processExits.values()].flatMap((exit) => {
      if (exit.tenantId !== tenantId) return [];
      const ids: string[] = [];
      if (exit.authorization) ids.push(exit.authorization.documentId);
      if (exit.orderDocumentId) ids.push(exit.orderDocumentId); // JUDICIAL_KEEPS_ITS_MANDADO
      return ids;
    }));
    for (const transfer of this.yardTransferHistory.values()) {
      if (transfer.tenantId === tenantId) used.add(transfer.authorizationDocumentId);
    }
    return used;
  }

  private async confirmExitAuthorization(input: Pick<OtherDestinationExitInput, "tenantId" | "processId" | "actorId" | "authorization">, process: ImpoundProcess): Promise<ExitAuthorization> {
    const { authorization } = input;
    const { getMemoryReleaseRepositoryForTests } = await import("../release/release.service.js");
    const query = { tenantId: input.tenantId, processId: input.processId, userId: input.actorId };
    const approvals = await Promise.all(
      acceptedExitDocumentTypes(authorization.kind).map((documentType) => getMemoryReleaseRepositoryForTests().readApproval({ ...query, documentType })),
    );
    if (!approvals.some(({ documents }) => documents.some((document) => document.id === authorization.documentId))) throw releaseDocumentRequired();
    const seizureNumbers = [process.incidentReportNumber, process.authorityCaseNumber];
    if (authorization.kind === "POLICE_REPORT" && sameNumber(authorization.reference, seizureNumbers)) throw policeReportIsSeizure();
    const checkedLegacy = approvals.some((approval) => approval.checkedLegacy);
    if (checkedLegacy && !authorization.samePersonReason) throw secondPersonRequired();
    return { ...authorization, samePersonReason: checkedLegacy ? authorization.samePersonReason : undefined };
  }

  // B-SAIDA-JUDICIAL-MANDADO — mesmo mandado que o Prisma: guardado, desta passagem, do tipo mandado, antes de gravar.
  private async confirmJudicialOrderDocument(input: JudicialExitInput): Promise<void> {
    const { getMemoryReleaseRepositoryForTests } = await import("../release/release.service.js");
    const approvals = await getMemoryReleaseRepositoryForTests().readApproval({
      tenantId: input.tenantId, processId: input.processId, documentType: "mandado", userId: input.actorId,
    });
    if (!approvals.documents.some((document) => document.id === input.orderDocumentId)) throw judicialOrderDocumentRequired();
  }

  // Mesmo saldo do Prisma, lido na hora de gravar (a memória não tem trava: a leitura fica colada na escrita).
  private async readJudicialDebt(input: JudicialExitInput): Promise<{ readonly amount: string; readonly snapshot: JudicialExitInput["debtSnapshot"] }> {
    const { computeReleaseChargeState, getMemoryChargeRepositoryForTests } = await import("../charging/charge.service.js");
    const charges = getMemoryChargeRepositoryForTests();
    const context = await charges.loadAccrualContext(input.tenantId, input.processId);
    const lines = await charges.listCharges({ tenantId: input.tenantId, processId: input.processId });
    const summary = summarizeCappedCharges(context, lines, input.recordedAt);
    return {
      amount: centsToMoney(summary.dueCents), // JUDICIAL_DEBT_AFTER_LOCK
      snapshot: context && !context.legacyHold ? judicialDebtSnapshot(computeReleaseChargeState(context, lines, input.recordedAt), summary.totalCents) : input.debtSnapshot,
    };
  }

  private async settleExitDebt(input: OtherDestinationExitInput, exitId: string): Promise<{ readonly debt: ExitDebt; readonly towIncreaseCents: number }> {
    const { createDefaultChargeService, getMemoryChargeRepositoryForTests } = await import("../charging/charge.service.js");
    const charges = await createDefaultChargeService();
    const act = { tenantId: input.tenantId, processId: input.processId, actorId: input.actorId };
    const closing = await charges.accrueProcess(input.tenantId, input.processId, input.recordedAt, input.actorId);
    if (closing.errors > 0) throw exitChargesMissing();
    const mayOwe = leavesOwing(input);
    const tow = await charges.reconcileRemovalToExit({ ...act, releaseId: exitId, occurredAt: input.recordedAt, readOnly: !mayOwe });
    const lines = await getMemoryChargeRepositoryForTests().listCharges(act);
    const context = await getMemoryChargeRepositoryForTests().loadAccrualContext(input.tenantId, input.processId);
    const debt = summarizeExitDebt(lines, false, context, input.recordedAt);
    if (debt.nothingPosted && !mayOwe) throw exitNoChargesPosted();
    const towDue = !mayOwe && tow.deltaCents > 0;
    if ((!debt.isSettled || towDue) && !mayOwe) throw exitDebtsUnsettled();
    assertConfirmedDebt(input.confirmedDebtAmount, debt.openAmount);
    return { debt, towIncreaseCents: mayOwe ? tow.deltaCents : 0 };
  }

  // Na troca a dívida vai junto: não exigir quitação nem reconciliar guincho.
  private async settleTransferDebt(input: StartYardTransferInput): Promise<ExitDebt> {
    const { createDefaultChargeService, getMemoryChargeRepositoryForTests } = await import("../charging/charge.service.js");
    const charges = await createDefaultChargeService();
    const closing = await charges.accrueProcess(input.tenantId, input.processId, input.recordedAt, input.actorId);
    if (closing.errors > 0) throw exitChargesMissing();
    const lines = await getMemoryChargeRepositoryForTests().listCharges({ tenantId: input.tenantId, processId: input.processId });
    const context = await getMemoryChargeRepositoryForTests().loadAccrualContext(input.tenantId, input.processId);
    const debt = summarizeExitDebt(lines, false, context, input.recordedAt);
    assertConfirmedDebt(input.confirmedDebtAmount, debt.openAmount);
    return debt;
  }

  async postRefusedExitDebt(input: RefusedExitDebtInput): Promise<void> {
    const process = await this.findProcessById(input.tenantId, input.processId);
    if (!process || !(OTHER_DESTINATION_EXIT_ORIGINS as readonly string[]).includes(process.status)) return;
    const { createDefaultChargeService } = await import("../charging/charge.service.js");
    const charges = await createDefaultChargeService();
    await charges.accrueProcess(input.tenantId, input.processId, input.occurredAt, input.actorId);
    if (input.includeRemoval) await charges.reconcileRemovalToExit({ ...input, releaseId: randomUUID() });
  }

  // ── Troca de pátio com recebimento: o mesmo comportamento do banco. Sem transação real, o que foi gravado volta atrás em erro.
  async checkYardTransferDestination(input: YardTransferDestination): Promise<void> {
    this.assertNoOpenYardTransfer(input.tenantId, input.processId);
    const yards = this.requireYardRepository();
    const process = await this.findProcessById(input.tenantId, input.processId);
    const spot = await yards.findSpotById(input.tenantId, input.destinationSpotId);
    const area = spot && await yards.findAreaById(input.tenantId, spot.areaId);
    assertYardTransferDestination({
      fromYardId: process?.yardId ?? null,
      destinationYardId: input.destinationYardId,
      yard: await yards.findYardById(input.tenantId, input.destinationYardId),
      spot: spot && area && { yardId: area.yardId, free: spot.status === "FREE" && !spot.currentProcessId },
    });
    const { getMemoryAuctionEventRepositoryForTests } = await import("../auction/auction.service.js");
    const events = getMemoryAuctionEventRepositoryForTests();
    const lot = await events.findActiveLotForProcess(input.tenantId, input.processId);
    if (lot && (await events.get(input.tenantId, lot.eventId))?.status !== "CANCELLED") throw yardTransferLotActive();
  }

  async listYardTransferOptions(query: YardTransferOptionsQuery): Promise<readonly YardTransferOption[]> {
    this.assertNoOpenYardTransfer(query.tenantId, query.processId);
    const yards = this.requireYardRepository();
    const { items } = await yards.listYards({ tenantId: query.tenantId, active: true, limit: Number.MAX_SAFE_INTEGER, offset: 0 });
    const others = items.filter((yard) => yard.id !== query.fromYardId).sort((left, right) => left.name.localeCompare(right.name));
    return Promise.all(others.map(async (yard) => ({
      id: yard.id,
      name: yard.name,
      spots: (await yards.listSpotsByYard({ tenantId: query.tenantId, yardId: yard.id }))
        .filter((spot) => spot.status === "FREE" && !spot.currentProcessId)
        .sort((left, right) => left.code.localeCompare(right.code))
        .map((spot) => ({ id: spot.id, code: spot.code, vehicleClass: spot.vehicleClass, covered: spot.covered })),
    })));
  }

  async startYardTransfer(input: StartYardTransferInput): Promise<YardTransfer> {
    const yards = this.requireYardRepository();
    const process = await this.findProcessById(input.tenantId, input.processId);
    if (!process) throw exitNotFound();
    this.assertNoOpenYardTransfer(input.tenantId, input.processId);
    assertYardTransferOrigin(process.status);
    const fromYardId = process.yardId;
    if (!fromYardId) throw exitNotFound();
    await this.assertNoActiveExitHold(input.tenantId, input.processId);
    await this.assertPhysicalExitAllowed(process, { yardId: input.destinationYardId });
    const authorization = await this.confirmExitAuthorization(input, process);
    await this.checkYardTransferDestination(input);
    const { getMemoryChargeRepositoryForTests } = await import("../charging/charge.service.js");
    const occupied = (await yards.listSpotsByYard({ tenantId: input.tenantId, yardId: fromYardId }))
      .filter((spot) => spot.currentProcessId === input.processId)
      .map((spot) => spot.id);

    this.assertNoOpenYardTransfer(input.tenantId, input.processId); // daqui até a reserva não há espera
    const reserved: YardTransfer = {
      id: randomUUID(),
      tenantId: input.tenantId,
      processId: input.processId,
      fromYardId,
      toYardId: input.destinationYardId,
      fromSpotId: occupied[0],
      toSpotId: input.destinationSpotId,
      status: "IN_TRANSIT",
      authorization,
      reason: input.reason,
      createdBy: input.actorId,
      createdAt: input.recordedAt,
    };
    const undo = [
      this.captureProcessState(input.tenantId, input.processId),
      getMemoryChargeRepositoryForTests().captureProcessCharges(input.tenantId, input.processId),
      yards.snapshotSpots?.(input.tenantId, [...occupied, input.destinationSpotId]),
      () => this.yardTransferHistory.delete(reserved.id),
    ];
    this.recordYardTransfer(reserved);
    try {
      const debt = await this.settleTransferDebt(input);
      for (const spotId of occupied) {
        await yards.vacate({ tenantId: input.tenantId, spotId, actorId: input.actorId, expectedProcessId: input.processId });
      }
      await yards.allocate({ tenantId: input.tenantId, spotId: input.destinationSpotId, processId: input.processId, actorId: input.actorId });
      const transfer = this.recordYardTransfer({
        ...reserved, debtOpenAmount: debt.openAmount, debtSnapshot: transferDebtSnapshot(debt, input.recordedAt),
      });
      await this.appendYardTransferEvent(transfer, "started", input.actorId, input.recordedAt);
      return transfer;
    } catch (error) {
      for (const restore of undo) restore?.();
      throw error;
    }
  }

  async receiveYardTransfer(input: ReceiveYardTransferInput): Promise<ReceivedYardTransfer> {
    const { getMemoryAuthorityRemovalRepositoryForTests } = await import("../authority/authority-removal.runtime.js");
    const before = await this.findYardTransfer(input.tenantId, input.processId, input.transferId);
    if (!before) throw exitNotFound();
    const spot = await this.requireYardRepository().findSpotById(input.tenantId, before.toSpotId);
    const current = this.yardTransferHistory.get(input.transferId)?.record;
    if (current?.status === "RECEIVED" && current.closedBy === input.actorId &&
        this.yardTransferReceipts.get(current.id) === input.clientActionId) {
      return { transfer: current, removalCallIds: [], replayed: true };
    }
    const process = this.processes.get(input.processId);
    if (!process || process.tenantId !== input.tenantId) throw exitNotFound();
    const transfer = this.requireOpenYardTransfer(input);
    assertYardTransferArrival(input, {
      vehiclePlate: process.vehiclePlate || null,
      toSpotId: transfer.toSpotId,
      toSpotCode: spot?.code ?? null,
      available: spot?.id === transfer.toSpotId && spot.status === "OCCUPIED" && spot.currentProcessId === input.processId,
    });
    const restoreCustody = this.captureProcessState(input.tenantId, input.processId);
    const received = this.recordYardTransfer({
      ...transfer, status: "RECEIVED", closedAt: input.occurredAt, closedBy: input.actorId, divergenceNote: input.divergenceNote,
    });
    try {
      this.assertPhysicalExitAllowed(process, { yardId: transfer.toYardId });
      this.appendInternal({ ...process, yardId: transfer.toYardId, updatedBy: input.actorId }, {
        type: "YARD_TRANSFER",
        payload: { phase: "received", from: transfer.fromYardId, to: transfer.toYardId, transferId: transfer.id, clientActionId: input.clientActionId },
        occurredAt: input.occurredAt,
        actorId: input.actorId,
      });
    } catch (error) {
      restoreCustody();
      this.recordYardTransfer(transfer);
      throw error;
    }
    this.yardTransferReceipts.set(transfer.id, input.clientActionId);
    if (!process.serviceOrderId) return { transfer: received, removalCallIds: [] };
    const removalCallIds = getMemoryAuthorityRemovalRepositoryForTests().moveOpenCallsToYard(input.tenantId, process.serviceOrderId, transfer.toYardId);
    return { transfer: received, removalCallIds };
  }

  async cancelYardTransfer(input: CancelYardTransferInput): Promise<YardTransfer> {
    if (!await this.findProcessById(input.tenantId, input.processId)) throw exitNotFound();
    const transfer = this.requireOpenYardTransfer(input);
    const cancelled = this.recordYardTransfer({
      ...transfer, status: "CANCELLED", closedAt: input.occurredAt, closedBy: input.actorId, cancelReason: input.reason,
    });
    try {
      const yards = this.requireYardRepository();
      if ((await yards.findSpotById(input.tenantId, transfer.toSpotId))?.currentProcessId === input.processId) {
        await yards.vacate({ tenantId: input.tenantId, spotId: transfer.toSpotId, actorId: input.actorId, expectedProcessId: input.processId });
      }
      await this.appendYardTransferEvent(cancelled, "cancelled", input.actorId, input.occurredAt);
      return cancelled;
    } catch (error) {
      this.recordYardTransfer(transfer);
      throw error;
    }
  }

  async findYardTransfer(tenantId: string, processId: string, transferId: string): Promise<YardTransfer | undefined> {
    const transfer = this.yardTransferHistory.get(transferId)?.record;
    return transfer?.tenantId === tenantId && transfer.processId === processId ? transfer : undefined;
  }

  async listYardTransfersInTransit(query: YardTransferInTransitQuery): Promise<readonly YardTransferView[]> {
    const reached = (yardId: string) => query.yardIds === undefined || query.yardIds.includes(yardId);
    const open = [...this.yardTransferHistory.values()].flatMap(({ record }) =>
      record && record.tenantId === query.tenantId && record.status === "IN_TRANSIT"
      && (!query.processId || record.processId === query.processId)
      && (reached(record.fromYardId) || reached(record.toYardId)) ? [record] : []);
    open.sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime() || left.id.localeCompare(right.id));
    const yards = this.requireYardRepository();
    return Promise.all(open.map(async (transfer) => {
      const process = await this.findProcessById(query.tenantId, transfer.processId);
      return {
        id: transfer.id,
        processId: transfer.processId,
        vehiclePlate: process?.vehiclePlate,
        vehicleBrand: process?.vehicleBrand,
        vehicleModel: process?.vehicleModel,
        fromYardId: transfer.fromYardId,
        fromYardName: (await yards.findYardById(query.tenantId, transfer.fromYardId))?.name ?? "",
        toYardId: transfer.toYardId,
        toYardName: (await yards.findYardById(query.tenantId, transfer.toYardId))?.name ?? "",
        toSpotId: transfer.toSpotId,
        toSpotCode: (await yards.findSpotById(query.tenantId, transfer.toSpotId))?.code ?? "",
        authorizedBy: transfer.createdBy,
        startedAt: transfer.createdAt,
      };
    }));
  }

  private requireOpenYardTransfer(input: { readonly tenantId: string; readonly processId: string; readonly transferId: string }): YardTransfer {
    const transfer = this.yardTransferHistory.get(input.transferId)?.record;
    if (!transfer || transfer.tenantId !== input.tenantId || transfer.processId !== input.processId) throw exitNotFound();
    if (transfer.status !== "IN_TRANSIT") throw yardTransferClosed();
    return transfer;
  }

  private recordYardTransfer(transfer: YardTransfer): YardTransfer {
    this.yardTransferHistory.set(transfer.id, { ...transfer, authorizationDocumentId: transfer.authorization.documentId, record: transfer });
    return transfer;
  }

  private async appendYardTransferEvent(transfer: YardTransfer, phase: "started" | "received" | "cancelled", actorId: string, occurredAt: Date): Promise<void> {
    const process = await this.findProcessById(transfer.tenantId, transfer.processId); // relido: as diárias moveram a ponta da trilha
    if (!process) throw exitNotFound();
    this.appendInternal(process, {
      type: "YARD_TRANSFER", payload: { phase, from: transfer.fromYardId, to: transfer.toYardId }, occurredAt, actorId,
    });
  }

  // B-LEG-M01-01b — dublê em memória da saída judicial (espelha o Prisma): ato JUDICIAL append-only,
  // STATUS_CHANGE, status RELEASED_BY_COURT, freeze condicional (frozenAt anterior sagrado), liberação da vaga e
  // termo versionado no MESMO singleton de documentos. A atomicidade REAL é a do PostgreSQL (T-08 -db).
  async performJudicialExit(input: JudicialExitInput): Promise<ImpoundProcessExitResult> {
    const process = await this.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    assertJudicialExitOrigin(process.status);
    this.assertNoOpenYardTransfer(input.tenantId, input.processId);
    await this.confirmJudicialOrderDocument(input); // JUDICIAL_NEEDS_MANDADO
    const debt = await this.readJudicialDebt(input);
    assertConfirmedDebt(input.confirmedDebtAmount, debt.amount);
    const exit: ProcessExit = {
      id: randomUUID(),
      tenantId: input.tenantId,
      processId: input.processId,
      kind: "JUDICIAL",
      destinationType: "AUTHORITY",
      destinationRef: input.officerFunctionalId,
      destinationLabel: IMPOUND_EXIT_DESTINATION_LABELS.AUTHORITY,
      exitAt: input.exitAt,
      recordedAt: input.recordedAt,
      courtCaseNumber: input.courtCaseNumber,
      courtName: input.courtName,
      officerName: input.officerName,
      orderReference: input.orderReference,
      orderDocumentId: input.orderDocumentId,
      debtOpenAmount: debt.amount,
      debtSnapshot: debt.snapshot,
      createdBy: input.actorId,
      createdAt: input.recordedAt,
    };
    this.processExits.set(exit.id, exit);

    if (this.yardRepository && process.yardId) {
      const occupiedSpot = (await this.yardRepository.listSpotsByYard({ tenantId: input.tenantId, yardId: process.yardId })).find(
        (spot) => spot.currentProcessId === process.id,
      );
      if (occupiedSpot) {
        await this.yardRepository.vacate({ tenantId: input.tenantId, spotId: occupiedSpot.id, actorId: input.actorId, expectedProcessId: input.processId });
      }
    }

    const patched: ImpoundProcess = { ...process, status: "RELEASED_BY_COURT", frozenAt: process.frozenAt ?? input.recordedAt }; // T35
    const appended = this.appendInternal(patched, {
      type: "STATUS_CHANGE",
      payload: { from: process.status, to: "RELEASED_BY_COURT", reason: null },
      occurredAt: input.recordedAt,
      actorId: input.actorId,
    });

    const { buildJudicialReleaseTermPayload, getMemoryImpoundDocumentRepositoryForTests } = await import("./impound.document.service.js");
    const judicialYard = process.yardId && this.yardRepository
      ? await this.yardRepository.findYardById(input.tenantId, process.yardId)
      : undefined;
    const subject = {
      yardName: judicialYard?.name,
      timeZone: judicialYard?.timezone,
      vehiclePlate: process.vehiclePlate,
      vehicleBrand: process.vehicleBrand,
      vehicleModel: process.vehicleModel,
      enteredAt: process.enteredAt,
      exitAt: input.exitAt,
      courtCaseNumber: input.courtCaseNumber,
      courtName: input.courtName,
      officerName: input.officerName,
      officerFunctionalId: input.officerFunctionalId,
      orderReference: input.orderReference,
      debtOpenAmount: debt.amount,
    };
    const documentRepository = getMemoryImpoundDocumentRepositoryForTests();
    const term = await documentRepository.createDocument({
      tenantId: input.tenantId,
      processId: input.processId,
      documentType: "JUDICIAL_RELEASE_TERM",
      title: "TERMO DE LIBERAÇÃO DE VEÍCULO REMOVIDO AO PÁTIO",
      payload: buildJudicialReleaseTermPayload(subject),
      issuedBy: input.actorId,
    });
    documentRepository.registerProcessForTests(input.tenantId, input.processId);
    documentRepository.registerJudicialReleaseForTests(input.tenantId, input.processId, subject);
    return { process: appended.process, exit, termDocumentId: term.documentId };
  }

  async linkServiceOrder(input: ServiceOrderLinkInput): Promise<ServiceOrderLinkResult> {
    // Carrega os módulos antes de ler qualquer estado; depois disso não há await até a gravação.
    const [{ getMemoryWorkOrderRepositoryForTests }, { getMemoryServiceCatalogRepositoryForTests }] = await Promise.all([
      import("../work-orders/work-order.service.js"), import("../service-catalog/service-catalog.service.js"),
    ]);
    const process = this.processes.get(input.processId);
    const order = getMemoryWorkOrderRepositoryForTests().liveWorkOrder(input.tenantId, input.serviceOrderId);
    if (!process || process.tenantId !== input.tenantId || !order) throw serviceOrderLinkNotFound();
    const catalog = order.serviceCatalogId ? getMemoryServiceCatalogRepositoryForTests().findForCustodyLink(input.tenantId, order.serviceCatalogId) : undefined;
    const usedByOther = [...this.processes.values()].some((other) => other.tenantId === input.tenantId && other.id !== process.id && other.serviceOrderId === order.id);
    // Não revelar conflitos de um processo fora do alcance.
    if (!canAccessRequiredYard(input.scope, process.yardId) || !canAccessRequiredYard(input.scope, order.yardId)) throw serviceOrderLinkNotFound();
    if (order.yardId && order.yardId !== process.yardId) throw serviceOrderLinkConflict("yard_mismatch");
    if (usedByOther) throw serviceOrderLinkConflict("service_order_already_linked");
    if (process.serviceOrderId && process.serviceOrderId !== order.id) throw serviceOrderLinkConflict("process_already_linked");
    const decision = validateServiceOrderLink({ scope: input.scope, process, order: { ...order, custodyProfileId: catalog?.custodyProfileId }, usedByOther });
    if (decision === "replay") {
      const event = this.events.find((item) => item.tenantId === input.tenantId && item.processId === process.id && item.type === "ADJUSTMENT" && item.payload !== null && typeof item.payload === "object" && "kind" in item.payload && "serviceOrderId" in item.payload && item.payload.kind === "service_order_linked" && item.payload.serviceOrderId === order.id);
      return { processId: process.id, serviceOrderId: order.id, linkedAt: event?.occurredAt ?? process.createdAt, linkedBy: event?.actorId ?? null };
    }
    const now = new Date();
    this.appendInternal({ ...process, serviceOrderId: order.id }, { type: "ADJUSTMENT", payload: { kind: "service_order_linked", serviceOrderId: order.id }, occurredAt: now, actorId: input.actorId });
    return { processId: process.id, serviceOrderId: order.id, linkedAt: now, linkedBy: input.actorId };
  }

  async listServiceOrderLinkOptions(input: ServiceOrderLinkOptionsInput): Promise<ServiceOrderLinkOptionsPage> {
    const [{ getMemoryWorkOrderRepositoryForTests }, { getMemoryServiceCatalogRepositoryForTests }] = await Promise.all([
      import("../work-orders/work-order.service.js"), import("../service-catalog/service-catalog.service.js"),
    ]);
    const process = this.processes.get(input.processId);
    if (!process || process.tenantId !== input.tenantId) throw serviceOrderLinkNotFound();
    // O mesmo recorte do PUT: processo fora do alcance do ator é recurso inexistente.
    if (!canAccessRequiredYard(input.scope, process.yardId)) throw serviceOrderLinkNotFound();
    // Processo já vinculado: o PUT só aceitaria replay da mesma OS; não há opção de vínculo novo.
    if (process.serviceOrderId) return { items: [], total: 0 };
    // Candidatas: todas as OS concluídas da organização, sem teto; quem estreita e pagina é a seleção comum.
    const listed = await getMemoryWorkOrderRepositoryForTests().list({ tenantId: input.tenantId, status: "completed", limit: Number.MAX_SAFE_INTEGER, offset: 0 });
    const catalogRepository = getMemoryServiceCatalogRepositoryForTests();
    const usedByOther = new Set([...this.processes.values()]
      .filter((other) => other.tenantId === input.tenantId && other.id !== process.id && other.serviceOrderId)
      .map((other) => other.serviceOrderId));
    return pageServiceOrderLinkOptions({ ...input, process }, listed.items.map((order) => ({
      order: { ...order, custodyProfileId: order.serviceCatalogId ? catalogRepository.findForCustodyLink(input.tenantId, order.serviceCatalogId)?.custodyProfileId : undefined },
      usedByOther: usedByOther.has(order.id),
      option: { id: order.id, code: order.code, vehicleLabel: serviceOrderLinkOptionLabel(order.serviceDetails), completedAt: order.completedAt ?? null },
    })));
  }

  async appendEvent(input: AppendEventInput): Promise<AppendEventResult> {
    const process = await this.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    return this.appendInternal(process, input.event);
  }

  // Período sem diária (leilão). Não abre um segundo período aberto no mesmo processo.
  async openDailySuspension(tenantId: string, processId: string, startedAt: Date, reason: string): Promise<boolean> {
    const repair = reason === REPAIR_DAILY_SUSPENSION;
    const existsOpen = this.dailySuspensions.some(
      (suspension) => suspension.tenantId === tenantId && suspension.processId === processId && suspension.endedAt === undefined
        && (suspension.reason === REPAIR_DAILY_SUSPENSION) === repair,
    );
    if (existsOpen) return false;
    this.dailySuspensions.push({ tenantId, processId, startedAt, reason });
    return true;
  }

  async closeDailySuspension(
    tenantId: string, processId: string, endedAt: Date, options?: { cancelFutureLegacyFreeze?: true; reason?: string },
  ): Promise<boolean> {
    const index = this.dailySuspensions.findIndex(
      (suspension) => suspension.tenantId === tenantId && suspension.processId === processId
        && suspension.endedAt === undefined
        && (options?.reason === undefined ? suspension.reason !== REPAIR_DAILY_SUSPENSION : options.reason === suspension.reason),
    );
    if (index < 0) return false;
    const open = this.dailySuspensions[index]!;
    const cancelled = options?.cancelFutureLegacyFreeze && open.reason === "LEGACY_FREEZE" && endedAt < open.startedAt;
    if (cancelled) {
      for (const [position, period] of this.dailySuspensions.entries()) {
        if (period.tenantId === tenantId && period.processId === processId && period.reason === "AUCTION"
          && period.startedAt <= endedAt && period.endedAt?.getTime() === open.startedAt.getTime()) {
          this.dailySuspensions[position] = { ...period, endedAt };
        }
      }
    }
    this.dailySuspensions[index] = { ...open, startedAt: cancelled ? endedAt : open.startedAt, endedAt };
    return true;
  }

  async listDailySuspensions(tenantId: string, processId: string): Promise<readonly DailySuspension[]> {
    return this.dailySuspensions
      .filter((suspension) => suspension.tenantId === tenantId && suspension.processId === processId)
      .sort((left, right) => left.startedAt.getTime() - right.startedAt.getTime())
      .map((suspension) => ({
        from: suspension.startedAt,
        to: suspension.endedAt,
        ...(suspension.reason === REPAIR_DAILY_SUSPENSION ? { restartOnReturn: true as const } : {}),
      }));
  }

  async clearLegacyFreeze(tenantId: string, processId: string, statusBeforeTransition?: ImpoundStatus): Promise<boolean> {
    const process = await this.findProcessById(tenantId, processId);
    if (!process) return false;
    if (!process.frozenAt) return false;
    if (!["ACTIVE_CUSTODY", "AUCTION_ELIGIBLE", "AUCTION_PREP", "LOTTED", "AUCTIONED"].includes(process.status)) return false;
    const memoryLegacySuspensionOpened = this.openLegacySuspension({ ...process, status: statusBeforeTransition ?? process.status });
    void memoryLegacySuspensionOpened;
    this.processes.set(process.id, { ...process, frozenAt: undefined });
    return true;
  }

  // Passagem encerrada que reabre (venda corrigida para sem lance): a cobrança volta a usar a data de entrada do registro.
  async releaseBillingEntry(tenantId: string, processId: string): Promise<void> {
    const process = await this.findProcessById(tenantId, processId);
    if (process) this.processes.set(process.id, { ...process, billingEntryLockedAt: undefined, billingEnteredAt: undefined });
  }

  // Gêmeo em memória do convertLegacyFreezeTx: antes de descongelar um processo em leilão, converte o congelamento
  // antigo em período LEGACY_FREEZE (não cobra o tempo de leilão — R1; não mexe no que já foi lançado).
  private openLegacySuspension(process: ImpoundProcess): boolean {
    if (!process.frozenAt) return false;
    if (!["AUCTION_PREP", "LOTTED", "AUCTIONED"].includes(process.status)) return false;
    const existsOpen = this.dailySuspensions.some(
      (suspension) => suspension.tenantId === process.tenantId && suspension.processId === process.id && suspension.endedAt === undefined
        && suspension.reason !== REPAIR_DAILY_SUSPENSION,
    );
    if (existsOpen) return false;
    this.dailySuspensions.push({ tenantId: process.tenantId, processId: process.id, startedAt: process.frozenAt, reason: "LEGACY_FREEZE" });
    return true;
  }

  // ── PR-06: vistoria (I3) ────────────────────────────────────────────────────────────────────────────────
  async findInspectionByProcess(tenantId: string, processId: string): Promise<IntakeInspection | undefined> {
    const inspection = this.inspections.get(processId);
    return inspection?.tenantId === tenantId ? inspection : undefined;
  }

  // Ω-VID PR-05 FIX-JUNTA — input.confirmedPlateKey (reconciliação de identity_id na vistoria) é OPCIONAL e
  // IGNORADO aqui: o módulo vehicle-identities não é injetado no InMemory e ImpoundProcess de memória nem carrega
  // identity_id. A prova autoritativa do SPLIT da colisão-por-reuso (identity_id re-apontado, CONFIRMED) é
  // DB-gated (mesma política do openFromRemovalAtomic InMemory, que também ignora a semeadura).
  async upsertInspection(input: UpsertIntakeInspectionInput): Promise<IntakeInspection> {
    const process = await this.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    const now = new Date();
    const current = await this.findInspectionByProcess(input.tenantId, input.processId);
    const apply = (field: string | undefined, patch: string | null | undefined): string | undefined =>
      patch === undefined ? field : patch ?? undefined;
    const applyNumber = (field: number | undefined, patch: number | null | undefined): number | undefined =>
      patch === undefined ? field : patch ?? undefined;
    const applyBoolean = (field: boolean | undefined, patch: boolean | null | undefined): boolean | undefined =>
      patch === undefined ? field : patch ?? undefined;
    const applyDate = (field: Date | undefined, patch: Date | null | undefined): Date | undefined =>
      patch === undefined ? field : patch ?? undefined;
    const base: IntakeInspection = current ?? {
      id: randomUUID(),
      tenantId: input.tenantId,
      processId: input.processId,
      inspectedAt: input.inspectedAt ?? now,
      signatureStatus: "ABSENT",
      completedAt: undefined,
      createdBy: input.actorId,
      updatedBy: input.actorId,
      createdAt: now,
      updatedAt: now,
    };
    if (current) {
      const enforceDraftRevision = input.expectedDraftRevision !== undefined;
      if (enforceDraftRevision) {
        if (entryDraftContentMatches(current, input)) {
          return current;
        }
        if (input.expectedDraftRevision !== entryDraftRevision(current)) {
          throw new ImpoundError(409, "IMPOUND_CONFLICT", "entry_draft_conflict", "O rascunho mudou desde a captura; recarregue antes de salvar.");
        }
      }
    }
    const updated: IntakeInspection = {
      ...base,
      inspectedAt: input.inspectedAt ?? base.inspectedAt,
      agentName: apply(base.agentName, input.agentName),
      bodyworkState: apply(base.bodyworkState, input.bodyworkState),
      paintState: apply(base.paintState, input.paintState),
      tiresState: apply(base.tiresState, input.tiresState),
      internalObjects: apply(base.internalObjects, input.internalObjects),
      missingEquipment: apply(base.missingEquipment, input.missingEquipment),
      odometerKm: apply(base.odometerKm, input.odometerKm),
      // B-LEG-M02-13a — Ficha de Avaliação (6 campos opcionais; mesma semântica PATCH).
      doorCount: applyNumber(base.doorCount, input.doorCount),
      manufactureYear: applyNumber(base.manufactureYear, input.manufactureYear),
      plateCondition: apply(base.plateCondition, input.plateCondition),
      fuelType: apply(base.fuelType, input.fuelType),
      fuelQuantity: apply(base.fuelQuantity, input.fuelQuantity),
      hasKey: applyBoolean(base.hasKey, input.hasKey),
      observations: apply(base.observations, input.observations),
      signerName: apply(base.signerName, input.signerName),
      signatureStatus: input.signatureStatus ?? base.signatureStatus,
      signedAt: applyDate(base.signedAt, input.signedAt),
      updatedBy: input.actorId ?? base.updatedBy,
      updatedAt: now,
    };
    this.inspections.set(input.processId, updated);
    return updated;
  }

  async addInspectionPhoto(input: AddInspectionPhotoInput): Promise<AddInspectionPhotoResult> {
    const process = await this.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    const inspection = await this.findInspectionByProcess(input.tenantId, input.processId);
    if (!inspection || inspection.id !== input.inspectionId) {
      throw new ImpoundError(404, "IMPOUND_INSPECTION_NOT_FOUND", "inspection_not_found", "Intake inspection was not found for this process.");
    }
    const photo: StoredInspectionPhoto = {
      id: randomUUID(),
      tenantId: input.tenantId,
      inspectionId: input.inspectionId,
      stage: input.stage,
      position: input.position,
      fileUrl: input.fileUrl,
      status: "stored",
      createdAt: new Date(),
      // Ω5P PR-17b — persistidos SÓ p/ alimentar getInspectionPhotoAttachment (nunca no InspectionPhoto público).
      fileName: input.fileName,
      contentType: input.contentType,
      sizeBytes: input.sizeBytes,
      storageProvider: input.storageProvider,
      storageKey: input.storageKey,
      checksumSha256: input.checksumSha256,
      uploadedBy: input.actorId,
      clientActionId: input.clientActionId,
      presentationId: input.presentationId,
      releaseId: input.releaseId,
    };
    this.photos.push(photo);
    // PHOTO_SET encadeado (prova hash) — etapa/posição + attachmentId.
    const { process: withEvent } = this.appendInternal(process, {
      type: "PHOTO_SET",
      payload: {
        stage: input.stage,
        position: input.position,
        attachmentId: photo.id,
        ...(input.presentationId ? { presentationId: input.presentationId } : {}),
      },
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    const publicPhoto: InspectionPhoto = {
      id: photo.id,
      stage: photo.stage,
      position: photo.position,
      status: photo.status,
      createdAt: photo.createdAt,
      presentationId: photo.presentationId,
      releaseId: photo.releaseId,
    };
    return { photo: publicPhoto, process: withEvent };
  }

  async findInspectionPhotoByClientActionKey(
    tenantId: string,
    inspectionId: string,
    clientActionKey: string,
  ): Promise<InspectionPhotoReplayFacts | undefined> {
    const photo = this.photos.find(
      (entry) => entry.tenantId === tenantId
        && entry.inspectionId === inspectionId
        && entry.clientActionId === clientActionKey,
    );
    if (!photo) return undefined;
    return {
      id: photo.id,
      stage: photo.stage,
      position: photo.position,
      status: photo.status,
      checksumSha256: photo.checksumSha256,
      sizeBytes: photo.sizeBytes,
      createdAt: photo.createdAt,
    };
  }

  async listInspectionPhotos(tenantId: string, inspectionId: string): Promise<readonly InspectionPhoto[]> {
    const stored = this.photos.filter(
      (photo) => photo.tenantId === tenantId && photo.inspectionId === inspectionId && photo.status === "stored",
    );
    const duplicateChecksums = duplicatePhotoChecksums(stored);
    return stored
      .map((photo) => ({
        id: photo.id,
        stage: photo.stage,
        position: photo.position,
        status: photo.status,
        createdAt: photo.createdAt,
        duplicate: photo.checksumSha256 !== undefined && duplicateChecksums.has(photo.checksumSha256),
      }));
  }

  async listRepairPhotos(tenantId: string, inspectionId: string, presentationId: string, includeInvalidated = false): Promise<readonly InspectionPhoto[]> {
    return this.photos
      .filter((photo) => photo.tenantId === tenantId && photo.inspectionId === inspectionId
        && (photo.status === "stored" || (includeInvalidated && photo.status === "invalidated"))
        && photo.stage === "REPAIRS" && photo.presentationId === presentationId)
      .map(({ id, stage, position, status, createdAt, presentationId: linkedPresentationId, releaseId, invalidatedAt, invalidatedReason }) => ({
        id, stage, position, status, createdAt, presentationId: linkedPresentationId, releaseId,
        ...(status === "invalidated" && { invalidatedAt, invalidatedReason }),
      }));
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
    const photo = this.photos.find(
      (candidate) =>
        candidate.tenantId === tenantId &&
        candidate.inspectionId === inspection.id &&
        candidate.id === attachmentId &&
        (candidate.status === "stored" || (includeInvalidated === true && candidate.status === "invalidated")),
    );
    if (!photo) return undefined;
    return {
      attachmentId: photo.id,
      tenantId: photo.tenantId,
      fileName: photo.fileName,
      contentType: photo.contentType,
      sizeBytes: photo.sizeBytes,
      storageProvider: photo.storageProvider,
      storageKey: photo.storageKey,
      status: photo.status,
    };
  }

  async invalidateInspectionPhoto(input: InvalidateInspectionPhotoInput): Promise<InvalidateInspectionPhotoResult> {
    const process = await this.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    const inspection = await this.findInspectionByProcess(input.tenantId, input.processId);
    if (!inspection || inspection.id !== input.inspectionId) {
      throw new ImpoundError(404, "IMPOUND_INSPECTION_NOT_FOUND", "inspection_not_found", "Intake inspection was not found for this process.");
    }
    const index = this.photos.findIndex(
      (photo) =>
        photo.tenantId === input.tenantId &&
        photo.inspectionId === input.inspectionId &&
        photo.id === input.attachmentId &&
        photo.status === "stored",
    );
    if (index === -1) {
      throw new ImpoundError(404, "IMPOUND_PHOTO_NOT_FOUND", "photo_not_found", "Inspection photo was not found.");
    }
    const stored = this.photos[index];
    const updated: StoredInspectionPhoto = {
      ...stored,
      status: "invalidated",
      invalidatedReason: input.reason,
      invalidatedBy: input.actorId,
      invalidatedAt: input.occurredAt,
    };
    this.photos[index] = updated;
    // NUNCA delete físico: o blob (storageKey/provider) permanece; só o status muda e o evento entra na cadeia.
    const { process: withEvent } = this.appendInternal(process, {
      type: "PHOTO_INVALIDATED",
      payload: { attachmentId: updated.id, reason: input.reason },
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    return {
      photo: {
        id: updated.id,
        stage: updated.stage,
        position: updated.position,
        status: updated.status,
        createdAt: updated.createdAt,
        invalidatedReason: updated.invalidatedReason,
        invalidatedBy: updated.invalidatedBy,
        invalidatedAt: updated.invalidatedAt,
      },
      process: withEvent,
    };
  }

  async listInspectionPhotosHistory(tenantId: string, inspectionId: string): Promise<readonly InspectionPhoto[]> {
    const history = this.photos.filter((photo) => photo.tenantId === tenantId && photo.inspectionId === inspectionId);
    const duplicateChecksums = duplicatePhotoChecksums(history.filter((photo) => photo.status === "stored"));
    return history
      .map((photo) => ({
        id: photo.id,
        stage: photo.stage,
        position: photo.position,
        status: photo.status,
        createdAt: photo.createdAt,
        duplicate: photo.checksumSha256 !== undefined && duplicateChecksums.has(photo.checksumSha256),
        invalidatedReason: photo.invalidatedReason,
        invalidatedBy: photo.invalidatedBy,
        invalidatedAt: photo.invalidatedAt,
      }));
  }

  async completeInspection(input: CompleteInspectionInput): Promise<CompleteInspectionResult> {
    // Read and write the in-memory state in the same turn so a concurrent replay sees the first completion.
    const process = this.processes.get(input.processId);
    if (process?.tenantId !== input.tenantId) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    const inspection = this.inspections.get(input.processId);
    if (inspection?.tenantId !== input.tenantId) {
      throw new ImpoundError(404, "IMPOUND_INSPECTION_NOT_FOUND", "inspection_not_found", "Intake inspection was not found for this process.");
    }
    // B-FECHA-RECEPCAO-TELA (F1a) — mesma regra do Prisma: concluir é uma vez só, e os dados mínimos são
    // conferidos no ponto da escrita (daqui em diante tudo é síncrono: nada entra no meio).
    if (inspection.completedAt) return { inspection, process };
    if (!hasMinimumIntakeData(inspection)) {
      throw new ImpoundError(409, "IMPOUND_GUARD_FAILED", "reception_inspection_incomplete", "Reception inspection is incomplete: minimum_data_missing.");
    }
    const completed: IntakeInspection = {
      ...inspection,
      completedAt: input.occurredAt,
      completedBy: input.actorId,
      updatedBy: input.actorId ?? inspection.updatedBy,
      updatedAt: new Date(),
    };
    this.inspections.set(input.processId, completed);
    // INSPECTION encadeado (marcação de vistoria concluída).
    const { process: withEvent } = this.appendInternal(process, {
      type: "INSPECTION",
      payload: { inspectionId: inspection.id },
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    return { inspection: completed, process: withEvent };
  }

  // B-LEG-M02-10b — paridade de CAMINHO com o Prisma (mesma ordem, mesmas guardas, mesmos erros). Tudo é
  // calculado e validado ANTES de qualquer escrita; depois, as escritas são síncronas (sem ponto de falha no meio).
  // Durabilidade, concorrência e RLS só valem no -db (§2 do plano: Map não é prova).
  async correctInspectionVersion(input: CorrectInspectionVersionInput): Promise<CorrectInspectionVersionResult> {
    const process = await this.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    const current = await this.findInspectionByProcess(input.tenantId, input.processId);
    if (!current) {
      throw new ImpoundError(404, "IMPOUND_INSPECTION_NOT_FOUND", "inspection_not_found", "Intake inspection was not found for this process.");
    }
    if (!current.completedAt) throw inspectionNotCompletedError();
    const versions = await this.listInspectionVersions(input.tenantId, input.processId);
    const latest = versions.at(-1);
    assertExpectedInspectionVersion(latest?.version ?? 1, input.expectedVersion);
    const corrected: IntakeInspection = {
      ...applyInspectionCorrection(current, input.patch),
      updatedBy: input.actorId,
      updatedAt: new Date(),
    };
    assertCorrectedInspectionHasMinimumData(corrected);
    const photos = await this.listInspectionPhotos(input.tenantId, current.id);
    const now = new Date();
    const previous: IntakeInspectionVersion = latest ?? {
      id: randomUUID(),
      tenantId: input.tenantId,
      processId: input.processId,
      inspectionId: current.id,
      version: 1,
      state: "ORIGINAL",
      snapshot: buildInspectionVersionSnapshot(current, photos),
      authorId: current.completedBy,
      createdAt: now,
    };
    const version: IntakeInspectionVersion = {
      id: randomUUID(),
      tenantId: input.tenantId,
      processId: input.processId,
      inspectionId: current.id,
      version: previous.version + 1,
      state: "CORRECTION",
      snapshot: buildInspectionVersionSnapshot(corrected, photos),
      reason: input.reason,
      authorId: input.actorId,
      previousVersionId: previous.id,
      createdAt: now,
    };
    if (!latest) this.inspectionVersions.push(previous);
    this.inspections.set(input.processId, corrected);
    this.inspectionVersions.push(version);
    this.appendInternal(process, {
      type: "INSPECTION",
      payload: { inspectionId: current.id, versionId: version.id, version: version.version },
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    return { inspection: corrected, version, previous };
  }

  // Prepara a versão original sem publicá-la antes de o termo e a impressão serem bem-sucedidos.
  async prepareInspectionVersionForDocument(tenantId: string, processId: string): Promise<{
    version: IntakeInspectionVersion;
    commit: () => void;
  }> {
    const process = await this.findProcessById(tenantId, processId);
    const inspection = await this.findInspectionByProcess(tenantId, processId);
    if (!inspection?.completedAt) throw inspectionNotCompletedError();
    const latest = (await this.listInspectionVersions(tenantId, processId)).at(-1);
    const photos = latest ? [] : await this.listInspectionPhotos(tenantId, inspection.id);
    const version: IntakeInspectionVersion = latest ?? {
      id: randomUUID(), tenantId, processId, inspectionId: inspection.id, version: 1,
      state: "ORIGINAL", snapshot: buildInspectionVersionSnapshot(inspection, photos),
      authorId: inspection.completedBy, createdAt: new Date(),
    };
    return { version, commit: () => {
      const current = this.inspections.get(processId);
      const currentLatest = this.inspectionVersions.filter((v) => v.tenantId === tenantId && v.processId === processId).at(-1);
      if (this.processes.get(processId) !== process || current !== inspection || currentLatest?.id !== latest?.id) {
        throw new ImpoundError(409, "IMPOUND_INSPECTION_CONFLICT", "inspection_changed", "A vistoria foi alterada durante a emissão.");
      }
      if (!latest) this.inspectionVersions.push(version);
    } };
  }

  async listInspectionVersions(tenantId: string, processId: string): Promise<readonly IntakeInspectionVersion[]> {
    return this.inspectionVersions
      .filter((version) => version.tenantId === tenantId && version.processId === processId)
      .sort((left, right) => left.version - right.version);
  }

  async listInspectionReviewFacts(tenantId: string, processes: readonly ImpoundProcess[]): Promise<readonly InspectionReviewFacts[]> {
    const { getMemoryAttachmentRepositoryForTests } = await import("../attachments/attachment.service.js");
    const { getMemoryVehicleTypeRepositoryForTests } = await import("../vehicle-types/vehicle-types.service.js");
    const attachments = getMemoryAttachmentRepositoryForTests();
    const vehicleTypes = getMemoryVehicleTypeRepositoryForTests();
    const facts: InspectionReviewFacts[] = [];
    for (const process of processes) {
      if (process.tenantId !== tenantId) continue;
      const inspection = this.inspections.get(process.id);
      const ownInspection = inspection && inspection.tenantId === tenantId ? inspection : undefined;
      const photos = ownInspection
        ? this.photos
          .filter((photo) => photo.tenantId === tenantId && photo.inspectionId === ownInspection.id && photo.status === "stored")
          .map((photo) => ({ stage: photo.stage, position: photo.position }))
        : [];
      const documents = await attachments.listAttachments(tenantId, "custody_document", process.id);
      const hasRemovalDocument = documents.some((document) => document.status === "stored" && document.metadata.documentType === "trv");
      const yard = process.yardId && this.yardRepository ? await this.yardRepository.findYardById(tenantId, process.yardId) : undefined;
      const vehicleType = process.vehicleTypeId ? await vehicleTypes.findById(tenantId, process.vehicleTypeId) : undefined;
      facts.push({
        processId: process.id,
        ...(ownInspection ? { inspection: ownInspection } : {}),
        photos,
        profileRequiredSets: this.profileRequiredSets.get(`${tenantId}:${process.profileId}`) ?? null,
        hasRemovalDocument,
        ...(yard ? { yardName: yard.name } : {}),
        ...(vehicleType ? { vehicleTypeName: vehicleType.name, vehicleInspectionType: resolveYardVehicleInspectionType(vehicleType) } : {}),
      });
    }
    return facts;
  }

  private async resolveProcessInspectionType(process: ImpoundProcess): Promise<string | undefined> {
    if (!process.vehicleTypeId) return undefined;
    const { getMemoryVehicleTypeRepositoryForTests } = await import("../vehicle-types/vehicle-types.service.js");
    const vehicleType = await getMemoryVehicleTypeRepositoryForTests().findById(process.tenantId, process.vehicleTypeId);
    return vehicleType ? resolveYardVehicleInspectionType(vehicleType) : undefined;
  }

  async getIntakeState(tenantId: string, processId: string): Promise<IntakeState | undefined> {
    const process = await this.findProcessById(tenantId, processId);
    if (!process) return undefined;
    const inspection = await this.findInspectionByProcess(tenantId, processId);
    const storedSets = inspection
      ? [...new Set((await this.listInspectionPhotos(tenantId, inspection.id))
        .filter((photo) => photo.stage === "ENTRY")
        .map((photo) => photo.position))]
      : [];
    const profileRequiredSets = this.profileRequiredSets.get(`${tenantId}:${process.profileId}`) ?? null;
    return { inspection, storedSets, profileRequiredSets, vehicleInspectionType: await this.resolveProcessInspectionType(process) };
  }

  // ── PR-06: ocupação atômica (I1) ────────────────────────────────────────────────────────────────────────
  async assignSpotAtomic(input: AssignSpotAtomicInput): Promise<ImpoundProcess> {
    const yard = this.requireYardRepository();
    const process = await this.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    this.assertNoOpenYardTransfer(input.tenantId, input.processId);
    const yardId = (await this.findSpotAccessScope(input.tenantId, input.spotId))?.yardId;
    await this.assertPhysicalExitAllowed(process, { yardId }); // renajud assign memory
    if (process.status === "TRANSFERRED_OUT") throw new ImpoundError(409, "IMPOUND_CONFLICT", "process_left_yard", "O veículo já saiu do pátio e não ocupa vaga.");
    if (isPhysicalExit({ from: process, to: { yardId } })) throw yardTransferUnavailable();
    // Alocação PRIMEIRO (I1a/I1b): erro aqui NÃO deixa evento órfão (nem entra no append).
    await yard.allocate({ tenantId: input.tenantId, spotId: input.spotId, processId: input.processId, actorId: input.actorId });
    try {
      const withYard: ImpoundProcess = { ...process, yardId, updatedAt: new Date() };
      this.processes.set(withYard.id, withYard);
      const { process: withEvent } = this.appendInternal(withYard, {
        type: "SPOT_ASSIGNED",
        payload: { spotId: input.spotId },
        occurredAt: input.occurredAt,
        actorId: input.actorId,
      });
      return withEvent;
    } catch (error) {
      // Compensa (memória não tem tx real; a atomicidade REAL = 1 tx Postgres no teste DB-gated).
      await yard.vacate({ tenantId: input.tenantId, spotId: input.spotId, actorId: input.actorId, expectedProcessId: input.processId }).catch(() => undefined);
      throw error;
    }
  }

  async vacateSpotAtomic(input: VacateSpotAtomicInput): Promise<ImpoundProcess> {
    const yard = this.requireYardRepository();
    const process = await this.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    this.assertNoOpenYardTransfer(input.tenantId, input.processId);
    await yard.vacate({ tenantId: input.tenantId, spotId: input.spotId, actorId: input.actorId, expectedProcessId: input.processId });
    const { process: withEvent } = this.appendInternal(process, {
      type: "SPOT_MOVED",
      payload: { from: input.spotId, to: null },
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    return withEvent;
  }

  async moveSpotAtomic(input: MoveSpotAtomicInput): Promise<ImpoundProcess> {
    const yard = this.requireYardRepository();
    const process = await this.findProcessById(input.tenantId, input.processId);
    if (!process) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    this.assertNoOpenYardTransfer(input.tenantId, input.processId);
    const fromYardId = (await this.findSpotAccessScope(input.tenantId, input.fromSpotId))?.yardId;
    const toYardId = (await this.findSpotAccessScope(input.tenantId, input.toSpotId))?.yardId;
    await this.assertPhysicalExitAllowed(process, { yardId: toYardId }); // renajud move memory
    if (isPhysicalExit({ from: process, to: { yardId: toYardId } })) {
      const source = await yard.findSpotById(input.tenantId, input.fromSpotId);
      if (source?.currentProcessId === input.processId) throw yardTransferUnavailable();
    }
    await yard.move({ tenantId: input.tenantId, fromSpotId: input.fromSpotId, toSpotId: input.toSpotId, actorId: input.actorId, expectedProcessId: input.processId });
    const crossYard = fromYardId !== undefined && toYardId !== undefined && fromYardId !== toYardId;
    const moved: ImpoundProcess = crossYard ? { ...process, yardId: toYardId, updatedAt: new Date() } : process;
    if (crossYard) this.processes.set(moved.id, moved);
    const { process: withEvent } = this.appendInternal(moved, {
      type: crossYard ? "YARD_TRANSFER" : "SPOT_MOVED",
      payload: { from: input.fromSpotId, to: input.toSpotId },
      occurredAt: input.occurredAt,
      actorId: input.actorId,
    });
    return withEvent;
  }

  async readChainSnapshot(tenantId: string, processId: string): Promise<ChainSnapshot | undefined> {
    const process = await this.findProcessById(tenantId, processId);
    if (!process) return undefined;
    const events = await this.listEvents(tenantId, processId);
    const crossAnchors = await this.listAuditAnchors(tenantId, processId);
    return { head: { seq: process.custodySeqHead, hash: process.custodyHashHead ?? null }, events, crossAnchors };
  }

  private requireYardRepository(): YardRepository {
    if (!this.yardRepository) {
      throw new ImpoundError(501, "IMPOUND_NOT_ENABLED", "occupancy_not_wired", "Spot occupancy is not wired in this runtime.");
    }
    return this.yardRepository;
  }

  async findSpotAccessScope(tenantId: string, spotId: string): Promise<SpotAccessScope | undefined> {
    const yard = this.requireYardRepository();
    const spot = await yard.findSpotById(tenantId, spotId);
    if (!spot) return undefined;
    const area = await yard.findAreaById(tenantId, spot.areaId);
    if (!area) return undefined;
    const destinationYard = await yard.findYardById(tenantId, area.yardId);
    if (!destinationYard) return undefined;
    return { branchId: destinationYard.branchId, yardId: destinationYard.id };
  }

  // Registro de conjuntos obrigatórios por perfil (espelha JurisdictionProfile.required_photo_sets no Prisma).
  setProfileRequiredSetsForTests(tenantId: string, profileId: string, sets: readonly string[] | null): void {
    this.profileRequiredSets.set(`${tenantId}:${profileId}`, sets);
  }

  async undoReleasedInYard(input: { tenantId: string; processId: string; spotId: string; actorId: string; occurredAt: Date }): Promise<() => void> {
    const process = await this.findProcessById(input.tenantId, input.processId);
    if (!process || process.status !== "RELEASED") throw new ImpoundError(409, "IMPOUND_CONFLICT", "concurrent_custody_append", "The custody process changed.");
    const eventCount = this.events.length;
    const anchorCount = this.anchors.length;
    const reopened = this.appendInternal({ ...process, status: "ACTIVE_CUSTODY", frozenAt: undefined, billingEntryLockedAt: undefined, billingEnteredAt: undefined }, {
      type: "STATUS_CHANGE", payload: { from: "RELEASED", to: "ACTIVE_CUSTODY", reason: "settlement_reversal" }, occurredAt: input.occurredAt, actorId: input.actorId,
    });
    this.appendInternal(reopened.process, { type: "SPOT_ASSIGNED", payload: { spotId: input.spotId }, occurredAt: input.occurredAt, actorId: input.actorId });
    return () => { this.events.length = eventCount; this.anchors.length = anchorCount; this.processes.set(process.id, process); };
  }

  // B-LEG-M01-02 — test-only: insere um processo ARBITRÁRIO (status/enteredAt/createdAt) para exercitar a
  // listagem de servidor (total, paginação, filtros, busca) sem dirigir a FSM inteira. Não é superfície de produto.
  seedProcessForTests(process: ImpoundProcess): void {
    this.processes.set(process.id, process);
  }

  // Semente exclusiva de teste.
  seedYardTransferForTests(transfer: MemoryYardTransferHistory): void {
    if (this.yardTransferHistory.has(transfer.id)) throw new Error("duplicate memory transfer id");
    if (transfer.status === "RECEIVED" && !transfer.closedAt) throw new Error("received transfer requires closedAt");
    this.yardTransferHistory.set(transfer.id, transfer);
  }

  findEntryYardFromHistory(tenantId: string, processId: string): string | undefined {
    return [...this.yardTransferHistory.values()]
      .filter((row) => row.tenantId === tenantId && row.processId === processId && row.status === "RECEIVED" && row.closedAt)
      .sort((left, right) => left.closedAt!.getTime() - right.closedAt!.getTime() || left.id.localeCompare(right.id))[0]?.fromYardId;
  }

  assertNoOpenYardTransfer(tenantId: string, processId: string): void {
    const open = [...this.yardTransferHistory.values()].some(
      (row) => row.tenantId === tenantId && row.processId === processId && row.status === "IN_TRANSIT",
    );
    if (open) throw yardTransferInTransit();
  }

  seedProcessExitForTests(exit: ProcessExit): void {
    this.processExits.set(`${exit.tenantId}:${exit.processId}`, exit);
  }

  // B-LEG-M01-02 (conserto do achado 1) — test-only: data de saída do processo (espelha impound_releases.released_at).
  seedReleaseForTests(processId: string, releasedAt: Date): void {
    this.releaseDates.set(processId, releasedAt);
  }

  seedProcessPartyRoleForTests(processId: string, partyId: string, role: string, endedAt?: Date): void {
    const byParty = this.processPartyRoles.get(processId) ?? new Map<string, { role: string; partyId: string; endedAt?: Date }[]>();
    const rows = byParty.get(partyId) ?? [];
    rows.push({ role, partyId, endedAt });
    byParty.set(partyId, rows);
    this.processPartyRoles.set(processId, byParty);
  }

  seedPartyContactForTests(partyId: string, contact: { street?: string; postalCode?: string; isCurrent?: boolean }): void {
    const rows = this.partyContacts.get(partyId) ?? [];
    rows.push(contact);
    this.partyContacts.set(partyId, rows);
  }

  async findProfileRequiredSets(tenantId: string, profileId: string): Promise<readonly string[] | null> {
    return this.profileRequiredSets.get(`${tenantId}:${profileId}`) ?? null;
  }

  // VOLTA conf-pr676-seg-7-559 (AT-01) — a unidade de trabalho da correção da entrada em memória. O estado do
  // PROCESSO (registro, eventos, âncoras e o ledger do repositório de cobrança de memória) é capturado antes e
  // reposto na exceção; nada de outro processo é tocado. Correções do mesmo processo são serializadas entre si. A
  // atomicidade real (transação) é a do PostgreSQL; este dublê só prova a lógica.
  async runEntryCorrection<T>(tenantId: string, processId: string, work: (scope: EntryCorrectionScope) => Promise<T>): Promise<T> {
    const { createMemoryChargeService, getMemoryChargeRepositoryForTests } = await import("../charging/charge.service.js");
    const chargeRepository = getMemoryChargeRepositoryForTests();
    const charges = createMemoryChargeService();
    const key = `${tenantId}:${processId}`;
    const previous = this.entryCorrectionQueue.get(key) ?? Promise.resolve();
    const run = previous.then(async () => {
      const restoreCustody = this.captureProcessState(tenantId, processId);
      const restoreLedger = chargeRepository.captureProcessCharges(tenantId, processId);
      try {
        return await work({
          impound: this,
          reconcileDailyAccrual: (input) =>
            charges.reconcileDailyAccrual(input.tenantId, input.processId, input.actorId, new Date(), input.previousEnteredAt),
        });
      } catch (error) {
        restoreLedger();
        restoreCustody();
        throw error;
      }
    });
    const settled = run.then(() => undefined, () => undefined);
    this.entryCorrectionQueue.set(key, settled);
    try {
      return await run;
    } finally {
      if (this.entryCorrectionQueue.get(key) === settled) this.entryCorrectionQueue.delete(key);
    }
  }

  async findProcessByIdForUpdate(tenantId: string, processId: string): Promise<ImpoundProcess | undefined> {
    return this.findProcessById(tenantId, processId);
  }

  captureOnlineSettlementState(tenantId: string, processId: string): () => void {
    const restoreProcess = this.captureProcessState(tenantId, processId);
    const belongs = (row: { tenantId: string; processId: string }) => row.tenantId === tenantId && row.processId === processId;
    const suspensions = this.dailySuspensions.filter(belongs);
    return () => {
      for (let index = this.dailySuspensions.length - 1; index >= 0; index -= 1) {
        if (belongs(this.dailySuspensions[index]!)) this.dailySuspensions.splice(index, 1);
      }
      this.dailySuspensions.push(...suspensions);
      restoreProcess();
    };
  }

  // Captura o registro, os eventos e as âncoras de UM processo; a função devolvida repõe exatamente esse estado
  // (remove o que foi acrescentado depois), sem tocar outro processo.
  private captureProcessState(tenantId: string, processId: string): () => void {
    const process = this.processes.get(processId);
    const events = new Set(this.events);
    const anchors = new Set(this.anchors);
    const suspensions = this.dailySuspensions.filter((row) => row.tenantId === tenantId && row.processId === processId);
    return () => {
      if (process) this.processes.set(processId, process);
      else this.processes.delete(processId);
      for (let index = this.dailySuspensions.length - 1; index >= 0; index -= 1) {
        const row = this.dailySuspensions[index]!;
        if (row.tenantId === tenantId && row.processId === processId) this.dailySuspensions.splice(index, 1);
      }
      this.dailySuspensions.push(...suspensions);
      for (let index = this.events.length - 1; index >= 0; index -= 1) {
        const event = this.events[index]!;
        if (event.tenantId === tenantId && event.processId === processId && !events.has(event)) this.events.splice(index, 1);
      }
      for (let index = this.anchors.length - 1; index >= 0; index -= 1) {
        const anchor = this.anchors[index]!;
        if (anchor.tenantId === tenantId && anchor.processId === processId && !anchors.has(anchor)) this.anchors.splice(index, 1);
      }
    };
  }

  reset(): void {
    this.legalRestrictions.clear();
    this.operationalProfiles.clear();
    this.entryCorrectionQueue.clear();
    this.processes.clear();
    this.receptionDocumentConfirmations.clear();
    this.receptionPendingByProcess.clear();
    this.openActions.clear();
    this.events.length = 0;
    this.anchors.length = 0;
    this.inspections.clear();
    this.inspectionVersions.length = 0;
    this.photos.length = 0;
    this.profileRequiredSets.clear();
    this.dailySuspensions.length = 0;
    this.releaseDates.clear();
    this.processExits.clear();
    this.yardTransferHistory.clear();
    this.yardTransferReceipts.clear();
    this.lateEntryGrants.length = 0;
    this.entryPricingProfiles.clear();
    this.removalCatalogLinks.length = 0;
    this.processPartyRoles.clear();
    this.partyContacts.clear();
  }

  getAuditAnchorsForTests(): readonly CustodyAuditAnchor[] {
    return [...this.anchors];
  }

  // O NÚCLEO do append (I2): seq contíguo, prev = head ?? GENESIS, hash do preimage endurecido, atualiza a
  // âncora (custody_seq_head/custody_hash_head) e grava o cross-anchor — tudo na MESMA operação (atômico no
  // Prisma via tx; aqui via single-thread). O evento entra append-only: nunca é mutado/removido pela API.
  private appendInternal(process: ImpoundProcess, draft: CustodyEventDraft): AppendEventResult {
    const seq = process.custodySeqHead + 1;
    const prevHash = process.custodyHashHead ?? genesisHash(process.tenantId, process.id);
    const hash = computeEventHash({
      prevHash,
      seq,
      type: draft.type,
      payload: draft.payload,
      occurredAt: draft.occurredAt,
      actorId: draft.actorId ?? null,
    });
    const event: CustodyEvent = {
      id: randomUUID(),
      tenantId: process.tenantId,
      processId: process.id,
      seq,
      type: draft.type,
      payload: draft.payload,
      occurredAt: draft.occurredAt,
      actorId: draft.actorId,
      prevHash,
      hash,
      createdAt: new Date(),
    };
    this.events.push(event);
    const updatedProcess: ImpoundProcess = {
      ...process,
      custodySeqHead: seq,
      custodyHashHead: hash,
      updatedAt: new Date(),
    };
    this.processes.set(updatedProcess.id, updatedProcess);
    this.anchors.push({ tenantId: process.tenantId, processId: process.id, seq, hash });
    return { process: updatedProcess, event };
  }
}

// O leilão em memória compõe o repositório de custódia de memória por este tipo (sem acoplar a interface inteira).
export type MemoryImpoundAuctionDep = Pick<InMemoryImpoundRepository, "clearLegacyFreeze" | "openDailySuspension" | "closeDailySuspension" | "listDailySuspensions">;

// Período sem diária devolvido pelo repositório de custódia (structuralmente idêntico a AccrualSuspension).
export type DailySuspension = {
  readonly from: Date;
  readonly to?: Date;
  readonly restartOnReturn?: true;
};

type DailySuspensionRecord = {
  readonly tenantId: string;
  readonly processId: string;
  readonly startedAt: Date;
  readonly endedAt?: Date;
  readonly reason: string;
};

function duplicatePhotoChecksums(
  photos: readonly Pick<StoredInspectionPhoto, "checksumSha256" | "position">[],
): ReadonlySet<string> {
  const positionsByChecksum = new Map<string, Set<string>>();
  for (const photo of photos) {
    if (!photo.checksumSha256) continue;
    const positions = positionsByChecksum.get(photo.checksumSha256) ?? new Set<string>();
    positions.add(photo.position);
    positionsByChecksum.set(photo.checksumSha256, positions);
  }
  return new Set(
    [...positionsByChecksum.entries()]
      .filter(([, positions]) => positions.size > 1)
      .map(([checksum]) => checksum),
  );
}

// B-LEG-M01-02 — busca de servidor multi-campo (placa normalizada, chassi, RENAVAM, fabricante, modelo, cor,
// autoridade solicitante). A autoridade entra para preservar a regressão da tela (a busca global do velho casa
// placa OU autoridade).
// Dependências futuras (docto de remoção bloco 03, proprietário M08) entram aqui quando os campos existirem.
function matchesSearch(process: ImpoundProcess, search: string): boolean {
  const fields = [
    process.vehiclePlate,
    process.vehicleChassis,
    process.vehicleRenavam,
    process.vehicleBrand,
    process.vehicleModel,
    process.vehicleColor,
    process.removalDocumentNumber,
    process.originAuthority,
  ];
  if (fields.some((value) => value !== undefined && value.toLowerCase().includes(search))) return true;

  // Placa normalizada (Mercosul com/sem hífen): a busca "ZZZ-9Z99" tem de achar "ZZZ9Z99" gravada, e vice-versa.
  const normalizedSearch = normalizePlateKey(search);
  if (normalizedSearch.length > 0 && process.vehiclePlate !== undefined && normalizePlateKey(process.vehiclePlate).includes(normalizedSearch)) {
    return true;
  }
  // B-LEG-M01-03 (aceite 013) — chassi e RENAVAM também casam pela chave canônica: busca "9bw zz" acha "9BWZZ",
  // e "001.234.567-89" acha "00123456789".
  const normalizedChassis = normalizeChassisKey(search);
  if (normalizedChassis.length > 0 && process.vehicleChassis !== undefined && normalizeChassisKey(process.vehicleChassis).includes(normalizedChassis)) {
    return true;
  }
  const normalizedRenavam = /\p{L}/u.test(search) ? "" : normalizeRenavamKey(search); // placa e chassi não são RENAVAM
  if (normalizedRenavam.length > 0 && process.vehicleRenavam !== undefined && normalizeRenavamKey(process.vehicleRenavam).includes(normalizedRenavam)) {
    return true;
  }
  return false;
}

// Filtro de período. "entry" filtra entered_at; "exit" filtra a data de saída (impound_releases.released_at,
// consumação da liberação — bloco 06). periodEnd = fim do dia de negócio (inclusive) — aceite 009, dia 15 incluso.
// Sem data (e.g. liberado sem release de saída) e com intervalo pedido, o processo NÃO casa: nunca se inventa data.
function matchesPeriod(process: ImpoundProcess, input: ListImpoundProcessInput, releasedAt?: Date): boolean {
  if (input.periodStart === undefined && input.periodEnd === undefined) return true;
  const field = input.periodField ?? "entry";
  const value = field === "exit" ? releasedAt : process.enteredAt;
  if (value === undefined) return false;
  if (input.periodStart !== undefined && value.getTime() < input.periodStart.getTime()) return false;
  if (input.periodEnd !== undefined && value.getTime() > endOfBusinessDay(input.periodEnd).getTime()) return false;
  return true;
}

function completedYardDays(enteredAt: Date | undefined, exitAt: Date): number | undefined {
  if (!enteredAt) return undefined;
  return Math.floor((exitAt.getTime() - enteredAt.getTime()) / 86_400_000);
}

function exitMatches(
  exit: ProcessExit,
  process: ImpoundProcess,
  input: Pick<ListImpoundProcessInput, "exitKinds" | "destinationType" | "yardDaysMin" | "yardDaysMax">,
): boolean {
  if (input.exitKinds !== undefined && !input.exitKinds.includes(exit.kind)) return false;
  if (input.destinationType !== undefined && exit.destinationType !== input.destinationType) return false;
  const days = completedYardDays(process.enteredAt, exit.exitAt);
  if ((input.yardDaysMin !== undefined || input.yardDaysMax !== undefined) && days === undefined) return false;
  if (input.yardDaysMin !== undefined && days! < input.yardDaysMin) return false;
  if (input.yardDaysMax !== undefined && days! > input.yardDaysMax) return false;
  return true;
}

function buildMemoryExitAggregates(
  rows: readonly { exit: ProcessExit; process: ImpoundProcess; yardDays: number | undefined }[],
  input: ImpoundExitAggregateQuery,
): ImpoundExitAggregates {
  const bucket = (key: string, label: string, map: Map<string, { label: string; count: number }>) => {
    const current = map.get(key);
    map.set(key, { label, count: (current?.count ?? 0) + 1 });
  };
  const destinations = new Map<string, { label: string; count: number }>();
  const courts = new Map<string, { label: string; count: number }>();
  const yards = new Map<string, { label: string; count: number }>();
  const yardDays = new Map<string, { label: string; count: number }>([
    ["0_7", { label: "0 a 7 dias", count: 0 }],
    ["8_30", { label: "8 a 30 dias", count: 0 }],
    ["31_60", { label: "31 a 60 dias", count: 0 }],
    ["61_90", { label: "61 a 90 dias", count: 0 }],
    ["over_90", { label: "Mais de 90 dias", count: 0 }],
  ]);
  for (const row of rows) {
    bucket(row.exit.destinationType, row.exit.destinationLabel, destinations);
    if (row.exit.kind === "JUDICIAL" && row.exit.courtName) bucket(row.exit.courtName, row.exit.courtName, courts);
    if (row.process.yardId) bucket(row.process.yardId, row.process.yardId, yards);
    if (row.yardDays !== undefined) {
      const key = row.yardDays <= 7 ? "0_7" : row.yardDays <= 30 ? "8_30" : row.yardDays <= 60 ? "31_60" : row.yardDays <= 90 ? "61_90" : "over_90";
      const current = yardDays.get(key)!;
      yardDays.set(key, { ...current, count: current.count + 1 });
    }
  }
  const monthStart = new Date(Date.UTC(input.asOf.getUTCFullYear(), input.asOf.getUTCMonth() - 5, 1));
  const monthlySeries = Array.from({ length: 6 }, (_, index) => {
    const start = new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() + index, 1));
    const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
    const monthRows = rows.filter(({ exit }) => exit.exitAt >= start && exit.exitAt < end);
    return {
      month: start.toISOString().slice(0, 7),
      otherDestinations: monthRows.filter(({ exit }) => exit.kind === "OTHER_DESTINATION").length,
      judicial: monthRows.filter(({ exit }) => exit.kind === "JUDICIAL").length,
    };
  });
  const currentMonth = Date.UTC(input.asOf.getUTCFullYear(), input.asOf.getUTCMonth(), 1);
  const previousMonth = Date.UTC(input.asOf.getUTCFullYear(), input.asOf.getUTCMonth() - 1, 1);
  const ordinal = input.asOf.getUTCDate();
  const current = rows.filter(({ exit }) => exit.exitAt.getTime() >= currentMonth && exit.exitAt <= input.asOf).length;
  const previous = rows.filter(({ exit }) => exit.exitAt.getTime() >= previousMonth && exit.exitAt.getTime() < currentMonth && exit.exitAt.getUTCDate() <= ordinal).length;
  const delta = current - previous;
  const toBuckets = (map: Map<string, { label: string; count: number }>) => [...map].map(([key, value]) => ({ key, ...value }));
  return {
    total: rows.length,
    monthlySeries,
    byDestination: toBuckets(destinations),
    byYardDays: toBuckets(yardDays),
    byCourt: toBuckets(courts),
    byYard: toBuckets(yards),
    trend: { current, previous, delta, direction: delta > 0 ? "up" : delta < 0 ? "down" : "stable" },
    periodStart: input.periodStart,
    periodEnd: input.periodEnd,
  };
}

// Ordenação de servidor (B-LEG-M01-02): campo da allowlist mapeado para o processo; valores vazios ao fim,
// independente da direção (o Prisma usa nulls: "last"); desempate por id, como no Prisma.
function sortProcesses(items: readonly ImpoundProcess[], input: ListImpoundProcessInput): ImpoundProcess[] {
  const copy = [...items];
  const field = input.sortBy;
  const byId = (left: ImpoundProcess, right: ImpoundProcess) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
  if (field === undefined) {
    return copy.sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime() || byId(left, right));
  }
  const direction = input.sortDir === "asc" ? 1 : -1;
  const accessor = (process: ImpoundProcess): string | number | undefined => {
    switch (field) {
      case "entered_at":
        return process.enteredAt?.getTime();
      case "vehicle_plate":
        return process.vehiclePlate;
      case "vehicle_brand":
        return process.vehicleBrand;
      case "vehicle_model":
        return process.vehicleModel;
      case "vehicle_color":
        return process.vehicleColor;
      case "status":
        return process.status;
      case "origin_authority":
        return process.originAuthority;
      case "created_at":
        return process.createdAt.getTime();
    }
  };
  return copy.sort((left, right) => {
    const a = accessor(left);
    const b = accessor(right);
    const aEmpty = a === undefined || a === "";
    const bEmpty = b === undefined || b === "";
    if (aEmpty && bEmpty) return byId(left, right);
    if (aEmpty) return 1;
    if (bEmpty) return -1;
    const compared = typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), "pt-BR", { sensitivity: "base", numeric: true });
    return direction * compared || byId(left, right);
  });
}

// B-LEG-M12-12C — a tarifa do item, relida no momento da gravação, ainda é a que o serviço resolveu (mesmo catálogo,
// mesmo preço, mesma moeda). Mudou entre a resolução e a gravação ⇒ 422: não se grava preço que o operador não viu.
async function assertEntryChargeTariffUnchanged(tenantId: string, draft: EntryChargeDraft): Promise<void> {
  const { getMemoryTariffRepositoryForTests } = await import("../tariffs/tariff.service.js");
  const { toMoneyString } = await import("../charging/charge.validators.js");
  const tariff = await getMemoryTariffRepositoryForTests().findById(tenantId, draft.tariffId);
  if (
    !tariff ||
    !tariffMatchesService(tariff, draft.serviceCatalogId) ||
    toMoneyString(tariff.unitPrice) !== draft.unitAmount ||
    (tariff.currency || "BRL") !== draft.currency
  ) {
    throw new ImpoundError(422, "CHARGE_INVALID", "entry_charge_preview_stale", "A tarifa mudou entre a prévia e o salvamento; confira os itens de novo.");
  }
}
