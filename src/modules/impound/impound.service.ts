import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { releaseQueueStatuses } from "./impound.release-queue-selection.js";
import { assertCreationRequirements } from "../creation-requirements/creation-requirements.js";
import { applyM01AdminBornBlock } from "../core-saas/permissions/catalog.js";

import { deriveBusinessDate, parseBusinessDate } from "../../config/business-time.js";
import { env } from "../../config/env.js";
import { createLogger as createNoticeLogger } from "../../infra/logging/logger.js";
import {
  deleteStoredAttachmentFile,
  resolveStoredAttachmentDownload,
  saveAttachmentFile,
  type AttachmentDownload,
  type AttachmentUpload,
} from "../attachments/attachment.storage.js";
import type { EntryUnitReader } from "../authority/authority-unit.repository.js";
import type { BranchRepository } from "../branches/branch.repository.js";
import type { Branch } from "../branches/branch.types.js";
import {
  assertEntryChargeDecimal12_2,
  multiplyMoney,
  parseCurrency,
  parseManualChargeKind,
  parseMoney,
  toMoneyString,
} from "../charging/charge.validators.js";
import { readChecklistStorageConfig } from "../checklists/storage/checklist-storage.factory.js";
import {
  canReadBranchResource,
  resolveReadableBranchResourceScope,
  RlsYardBranchReader,
} from "../core-saas/access-scope/branch-resource-scope.js";
import {
  canAccessRequiredYard,
  canAccessScopedResource,
  canManageUserTarget,
  canReadUserTarget,
  isSamePerson,
  resolveEffectiveActorAccessScope,
  type EffectiveUserAccessScope,
  type UserAccessScopeReader,
} from "../core-saas/access-scope/user-access-scope.js";
import { resolveUsersReach } from "../core-saas/access-scope/user-target-reach.js";
import { UploadGateError, uploadGateStatus, verifyUploadContent } from "../evidence/upload-gate.js";
import type { NfseListFilter } from "../fiscal/nfse-read.service.js";
import { normalizePlateKey } from "../portal-shared/index.js";
import { parseOptionalVehicleCategory } from "../price-tables/price-table.validators.js";
import { NO_CURRENT_TARIFF_WARNING, NO_DAILY_SERVICE_WARNING } from "../charging/charge.types.js";
import { resolveDailyTariff, type TariffResolver } from "../tariffs/tariff-resolution.js";
import { tariffMatchesService, type TariffRepository } from "../tariffs/tariff.repository.js";
import type { Tariff } from "../tariffs/tariff.types.js";
import type { VehicleTypeRepository } from "../vehicle-types/vehicle-types.repository.js";
import type { OccupancyService } from "../yard/yard.service.js";
import { getMemoryYardRepositoryForTests } from "../yard/yard.service.js";
import type { ExitSamePersonNotice, ExitSamePersonNoticeInput } from "./impound-exit.notifications.js";
import { toYardScopeFilter, yardProcessInScope } from "./impound.checklist-link.repository.js";
import { yardSyncClientRunKey } from "./impound.checklist-link.service.js";
import { verifyChain, type VerifyChainResult } from "./impound.hashchain.js";
import {
  intakeCompletenessGaps,
  isIntakeComplete,
  resolveRequiredPhotoSets,
} from "./impound.intake.js";
import type {
  CorrectInspectionVersionResult,
  InspectionCorrectionPatch,
  InspectionPhoto,
  InspectionPhotoAttachment,
  IntakeInspection,
  IntakeInspectionVersion,
  PhotoStage,
} from "./impound.intake.types.js";
import {
  parseInspectedAt,
  parseNullableDate,
  parseNullableDoorCount,
  parseNullableFuelQuantity,
  parseNullableFuelType,
  parseNullableHasKey,
  parseNullableManufactureYear,
  parseNullableOdometer,
  parseNullablePlateCondition,
  parsePhotoPosition,
  parsePhotoStage,
  parseSignatureStatus,
} from "./impound.intake.validators.js";
import {
  INSPECTION_REVIEW_MAX_PROCESSES,
  buildInspectionReview,
  parseInspectionReviewQuery,
  type InspectionReviewResult,
} from "./impound.inspection-review.js";
import { impoundOpenRequestHash, type OpenRequestParsers } from "./impound.open-request.js";
import {
  authorityCredentialInactiveError,
  defaultRemovalPartyReader,
  removalPartyNotFoundError,
  supplierInactiveError,
  towDriverInactiveError,
  towDriverSupplierMismatchError,
  type RemovalParties,
  type RemovalPartiesCheck,
  type RemovalPartiesPatch,
  type RemovalPartyReader,
} from "./impound.removal-parties.js";
import { SIMPLE_PREENTRY_MODE, assertOpeningRequirements, normalizeSimplePreentry } from "./impound.preentry.js";
import { runEntryCorrection, type EntryCorrectionFacts } from "./impound-entry-correction.js";
import {
  createDefaultEntryOptionReaders,
  loadEntryOptions,
  loadSpotOptions,
  type EntryChargeSuggestion,
  type EntryOptionReaders,
  type EntryOptions,
} from "./impound.entry-options.js";
import {
  parseLegalRestrictionCreate,
  parseLegalRestrictionUpdate,
} from "./impound.legal-restrictions.validators.js";
import { parseOperationalProfileBody } from "./impound.operational-profile.validators.js";
import { duplicateNotSameFactError, InMemoryImpoundRepository, receptionPendingContext, type ImpoundRepository } from "./impound.repository.js";
import type { ImpoundExitService } from "./impound.exit.service.js";
import { CLOSED_DESTINATIONS, exitAuthorizationRequired, exitNotFound, isExitDebtChanged,
  isExitDebtsUnsettled, parseExitAuthorization } from "./impound-exit-authorization.js";
import {
  closeLegacyDailiesByDefault,
  legacyConferencePendingError,
  legacyDailiesUnpostableError,
  type LegacyExitDailiesCloser,
} from "./legacy-exit-guard.js";
import {
  assertYardTransferOrigin,
  parseCancelYardTransferBody,
  parseReceiveYardTransferBody,
  type ReceivedYardTransfer,
  type YardTransfer,
  type YardTransferOption,
  type YardTransferStarted,
  type YardTransferView,
} from "./impound-yard-transfer.js";
import { assertHoldableOrigin, isDistinctReceptionActor, resolveTransition } from "./impound.transitions.js";
import type {
  RefusedExitDebtInput,
  CustodyEvent,
  CustodyEventDraft,
  EntryChargeDraft,
  EntryPricingContext,
  ImpoundActorContext,
  ExitDocumentEntry,
  ImpoundOpenAction,
  ImpoundProcess,
  ImpoundProcessDetail,
  ImpoundProcessExitResult,
  ImpoundHoldResult,
  ImpoundVoidResult,
  ImpoundReentryResult,
  IssuingLetterhead,
  ImpoundExitAggregates,
  ImpoundExitKind,
  ImpoundProcessListRow,
  AuctionFunnelResult,
  ImpoundQueue,
  ImpoundStatus,
  LegalRestrictionAlert,
  LegalRestrictionType,
  ListImpoundProcessInput,
  ListImpoundProcessResult,
  PersonGap,
  LateEntryGrant,
  ProcessLegalRestriction,
  ProcessOperationalProfile,
  ReentryReason,
} from "./impound.types.js";
import { AUCTION_FUNNEL_STATUSES, ImpoundError, LEGAL_RESTRICTION_TYPES, PERSON_GAPS, REENTRY_REASONS, assertOtherDestinationExitOrigin } from "./impound.types.js";
import {
  assertIdentity,
  assertManualEntryMinimum,
  assertNoSealWrite,
  assertNonEmptyString,
  nullableString,
  nullableYear,
  optionalString,
  parseLateEntryScope,
  parseLimit,
  parseChassis,
  parseOffset,
  parseOptionalDate,
  parseOptionalClock,
  parseOptionalDistance,
  parseOptionalQueue,
  parseOptionalExitDestinationType,
  parseOptionalExitKind,
  parseOptionalYardDays,
  assertYardDaysRange,
  parseOptionalAnalyticsGroup,
  parseOptionalReason,
  parseOtherDestinationExitBody,
  parseOptionalStatus,
  parseInspectionCorrectionReason,
  parseOptionalUuid,
  parsePeriodField,
  parsePlate,
  parseRenavam,
  parseRequiredUuid,
  parseSearch,
  parseSortBy,
  parseSortDir,
  parseStatus,
  readOptionalBoolean,
} from "./impound.validators.js";
import { RECEPTION_DOCUMENT_TYPES } from "./reception-documents.rules.js";

export type InspectionView = {
  readonly inspection: IntakeInspection;
  readonly photos: readonly InspectionPhoto[];
  readonly requiredSets: readonly string[];
  readonly complete: boolean;
};

type RawRecord = Record<string, unknown>;

// B-LEG-M10-04b — ramo estreito do guincho (PUT da vistoria de entrada). Lista FECHADA dos campos de
// recepção aceitos (pares de grafia já lidos por saveInspection). expected_draft_revision, stage e
// phase são os únicos metadados permitidos.
const entryDraftAllowedFields: ReadonlySet<string> = new Set([
  "inspected_at", "inspectedAt",
  "agent_name", "agentName",
  "bodywork_state", "bodyworkState",
  "paint_state", "paintState",
  "tires_state", "tiresState",
  "internal_objects", "internalObjects",
  "missing_equipment", "missingEquipment",
  "odometer_km", "odometerKm",
  "door_count", "doorCount",
  "manufacture_year", "manufactureYear",
  "plate_condition", "plateCondition",
  "fuel_type", "fuelType",
  "fuel_quantity", "fuelQuantity",
  "has_key", "hasKey",
  "observations",
  "signer_name", "signerName",
  "signature_status", "signatureStatus",
  "signed_at", "signedAt",
  "expected_draft_revision", "expectedDraftRevision",
  "stage", "phase",
]);

// Os cinco nomes de PLACA são recusados pela PRESENÇA (mesmo vazio/null): o ramo estreito do guincho
// nunca confirma nem altera a identidade do veículo (A-06/R2).
const entryPlateAliases = [
  "confirmed_plate", "confirmedPlate",
  "vehicle_plate", "vehiclePlate",
  "plate",
] as const;

// Valida o corpo do PUT estreito em DOIS passos com motivos distintos (E-M4): (1) presença de qualquer
// alias de placa → 400 entry_plate_not_allowed; (2) campo fora da lista fechada → 400 entry_field_not_allowed.
function assertNarrowEntryDraftBody(body: RawRecord): void {
  if (entryPlateAliases.some((alias) => Object.hasOwn(body, alias))) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "entry_plate_not_allowed", "A confirmação/edição de placa não é permitida no canal estreito de entrada.");
  }
  for (const key of Object.keys(body)) {
    if (!entryDraftAllowedFields.has(key)) {
      throw new ImpoundError(400, "IMPOUND_INVALID", "entry_field_not_allowed", `Campo não permitido no canal estreito de entrada: "${key}".`);
    }
  }
}

// B-LEG-M10-04b — predicado ESTREITO da foto ENTRY: quem tem só a chave do guincho jamais empresta a
// autorização de DOCUMENTS/REPAIRS/EXIT; o pátio (impound:inspect) continua pelo predicado legado.
function canRecordEntryPhoto(permissions: readonly string[], stage: PhotoStage): boolean {
  return stage === "ENTRY" && permissions.includes("impound:record_entry_inspection");
}

// B-LEG-M12-12b — opções do modal de entrada manual (setor/filial e UOP).
export type EntryBranchOption = { readonly id: string; readonly name: string; readonly kind: Branch["kind"] };
export type EntryBranchOptions = {
  readonly yardId?: string;
  readonly sectors: readonly EntryBranchOption[];
  // `uops`: unidades de Órgãos e unidades que valem para o pátio. `formerUops`: UOPs de filial, só para o filtro
  // da lista achar os processos antigos; a abertura não as oferece.
  readonly uops: readonly { readonly id: string; readonly name: string }[];
  readonly formerUops: readonly EntryBranchOption[];
  readonly defaultBranchId?: string;
  readonly defaultUopId?: string;
};

// O setor informado na entrada fica preso ao recorte quando o usuário tem recorte por filial (regra do create).
function restrictsEntryBranch(scope: EffectiveUserAccessScope): boolean {
  return !scope.organizationWide && scope.branchIds.size > 0;
}

const ENTRY_BRANCH_PAGE = 100;
const ENTRY_BRANCH_MAX_PAGES = 20;

async function listAllEntryBranches(
  reader: Pick<BranchRepository, "list">,
  filter: { readonly tenantId: string; readonly kind: Branch["kind"]; readonly status: string; readonly yardId?: string },
): Promise<Branch[]> {
  const rows: Branch[] = [];
  for (let page = 0; page < ENTRY_BRANCH_MAX_PAGES; page += 1) {
    const result = await reader.list({ ...filter, limit: ENTRY_BRANCH_PAGE, offset: page * ENTRY_BRANCH_PAGE });
    rows.push(...result.items);
    if (result.items.length < ENTRY_BRANCH_PAGE || rows.length >= result.total) break;
  }
  return rows;
}

function singleLinkedUnitId(units: readonly { readonly id: string; readonly linked: boolean }[]): string | undefined {
  const linked = units.filter((unit) => unit.linked);
  return linked.length === 1 ? linked[0].id : undefined;
}

function toEntryBranchOption(branch: Branch): EntryBranchOption {
  return { id: branch.id, name: branch.name, kind: branch.kind };
}

function byEntryBranchName(a: { readonly name: string }, b: { readonly name: string }): number {
  return a.name.localeCompare(b.name, "pt-BR");
}

type FinancialInstitutionRef = { readonly id: string; readonly name: string } | undefined;
type FinancialInstitutionResolver = (tenantId: string, financialInstitutionId: string) => Promise<FinancialInstitutionRef>;

// B-LEG-M01-02 — expansão de fila → conjunto de estados. "em pátio" = custódia ativa + recepção + bloqueio +
// leilão (espelha o modo A do velho). "liberados" = liberado (definitivo ou para reparo).
// B-LEG-M01-04a (E7/A17) — filtro da lista por tipo de restrição ATIVA. Valor fora da allowlist é 400; vazio
// é "sem filtro" (nunca "sem restrição": a ausência de consulta não vira sinal verde — T-03).
function parseOptionalRestrictionType(value: unknown): LegalRestrictionType | "ANY" | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (value === "ANY") return "ANY";
  if (typeof value !== "string" || !(LEGAL_RESTRICTION_TYPES as readonly string[]).includes(value)) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_restriction_type", "Tipo de restrição inválido.");
  }
  return value as LegalRestrictionType;
}

// B-LEG-M08-03b — person_gap na lista: allowlist; inválido é 422 com reason (C3 passo 6).
function parseOptionalPersonGap(value: unknown): PersonGap | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !(PERSON_GAPS as readonly string[]).includes(value)) {
    throw new ImpoundError(422, "IMPOUND_INVALID", "person_gap", "Filtro person_gap inválido.");
  }
  return value as PersonGap;
}

function statusesForQueue(queue: ImpoundQueue): readonly ImpoundStatus[] {
  switch (queue) {
    case "in_yard":
      return ["ACTIVE_CUSTODY", "RECEPTION", "JUDICIAL_HOLD", "AUCTION_ELIGIBLE", "AUCTION_PREP", "LOTTED", "AUCTIONED", "AUCTION_CLOSED"];
    case "released":
      return ["RELEASED", "RELEASED_FOR_REPAIR"];
    // B-LEG-M01-01b — fila R (outros destinos) agrega as duas saídas físicas; fila O (oficial de justiça) só a
    // judicial. O ⊂ R. A fila "released" (liberação padrão) NÃO se mistura com estas (conjuntos distintos).
    case "other_destinations":
      return ["TRANSFERRED_OUT", "RELEASED_BY_COURT"];
    case "judicial":
      return ["RELEASED_BY_COURT"];
    case "auction":
      return AUCTION_FUNNEL_STATUSES;
    // FP-5a — "receber" termina em ACTIVE_CUSTODY; até lá o veículo entregue continua à vista do operador do pátio.
    case "awaiting_receipt":
      return ["IN_REMOVAL", "RECEPTION"];
  }
}

function exitKindsForQueue(queue: ImpoundQueue | undefined): readonly ImpoundExitKind[] | undefined {
  if (queue === "other_destinations") return ["OTHER_DESTINATION", "JUDICIAL"];
  if (queue === "judicial") return ["JUDICIAL"];
  return undefined;
}

// B-LEG-M01-02 — janela padrão da fila de liberados: as saídas desde o MESMO dia de negócio de 3 meses atrás, em São
// Paulo (meia-noite local). Dia que não existe no mês de destino (31/05 → 31/02) cai no último dia desse mês.
export function releasedWindowStart(now: Date): Date {
  const [year, month, day] = deriveBusinessDate(now).split("-").map(Number);
  const target = new Date(Date.UTC(year, month - 1 - 3, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  const civil = `${target.getUTCFullYear()}-${String(target.getUTCMonth() + 1).padStart(2, "0")}-${String(Math.min(day, lastDay)).padStart(2, "0")}`;
  return parseBusinessDate(civil);
}

// B-LEG-M12-12C §3.2.4 — "não aceita data futura" na granularidade que o campo da tela oferece (minuto): o minuto
// corrente é aceito, qualquer minuto depois dele é recusado. Sem constante de tolerância arbitrária.
export const ENTRY_DATE_MINUTE_MS = 60_000;
export function isAfterCurrentMinute(declared: Date, now: Date): boolean {
  return Math.floor(declared.getTime() / ENTRY_DATE_MINUTE_MS) > Math.floor(now.getTime() / ENTRY_DATE_MINUTE_MS);
}

// B-LEG-M12-12C §3.3.1 — teto de itens de cobrança por criação.
export const ENTRY_CHARGE_ITEMS_MAX = 12;

// A MESMA frase de ChargeService.getEntryTariffWarning (charge.service.ts) — a tela não diz duas coisas diferentes.
export const NO_CURRENT_TARIFF_MESSAGE = NO_CURRENT_TARIFF_WARNING.message;

const ENTRY_CHARGE_KIND_LABELS = { REMOVAL: "Remoção", ADDITIONAL: "Adicional" } as const;

// Vocabulário de itens_planilha_setor.its_tipo_cobranca; sem modo = "Por valor".
const BILLING_MODE_LABELS: Record<string, string> = {
  DAILY: "Por dia",
  UNIT: "Unitária",
  DISTANCE: "Por KM rodado",
  HOURLY: "Por hora",
  AMOUNT: "Por valor",
};

function billingModeLabel(mode: string | undefined): string {
  return (mode && BILLING_MODE_LABELS[mode]) || "Por valor";
}

export type EntryChargePreviewItem = {
  readonly source: "PROFILE_REMOVAL";
  readonly serviceCatalogId: string;
  readonly serviceCatalogName: string;
  readonly kind: "REMOVAL";
  readonly kindLabel: string;
  readonly billingMode: string | null;
  readonly billingModeLabel: string;
  readonly quantity: string;
  readonly unitAmount: string;
  readonly totalAmount: string;
  readonly currency: string;
  readonly tariffId: string;
  readonly editable: true;
};

export type EntryChargePreviewDaily = {
  readonly serviceCatalogId: string;
  readonly serviceCatalogName: string;
  readonly billingMode: string | null;
  readonly billingModeLabel: string;
  readonly quantity: string;
  readonly unitAmount: string;
  readonly currency: string;
  readonly tariffId: string;
  readonly previewOnly: true;
};

export type EntryChargePreview = {
  readonly entryDate: Date;
  readonly currency: string;
  readonly items: readonly EntryChargePreviewItem[];
  readonly daily: EntryChargePreviewDaily | null;
  readonly warnings: readonly { readonly code: "NO_REMOVAL_SERVICE" | "NO_CURRENT_TARIFF" | "NO_DAILY_SERVICE"; readonly message: string }[];
};

type ParsedEntryChargeItem = {
  readonly kind: "REMOVAL" | "ADDITIONAL";
  readonly tariffId: string;
  readonly serviceCatalogId: string;
  readonly quantity: string;
  readonly echoUnitAmount?: string;
  readonly echoCurrency?: string;
  readonly description?: string;
};

// §3.2.3 — data ilegível ⇒ 400 invalid_date com field (o modal volta ao passo do campo).
function parseDeclaredEntryDate(value: unknown): Date | undefined {
  try {
    return parseOptionalDate(value, "enteredAt");
  } catch {
    throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_date", "enteredAt must be a valid date.", "enteredAt");
  }
}

function assertEntryDateNotFuture(declared: Date, now: Date): void {
  if (isAfterCurrentMinute(declared, now)) {
    throw new ImpoundError(422, "IMPOUND_INVALID", "entry_date_in_future", "A data de entrada não pode ser futura.", "enteredAt");
  }
}

// As MESMAS entradas do motor (loadAccrualContext): escopo do perfil, filial do PÁTIO, categoria, data. A filial que
// dá a tabela é SÓ a do pátio (yards.branch_id), como no motor: pátio sem filial ⇒ tabela geral. O setor da entrada
// NÃO entra na resolução (Emenda VOLTA-J762) — prévia, criação e motor leem a mesma fonte, por esta função única.
function entryTariffInput(
  tenantId: string,
  serviceCatalogId: string,
  context: EntryPricingContext,
  entry: { readonly vehicleCategory: string | undefined; readonly date: Date },
) {
  return {
    tenantId,
    serviceCatalogId,
    scope: context.profileScope,
    branchId: context.yardBranchId,
    vehicleCategory: entry.vehicleCategory,
    date: entry.date,
  };
}

function chargeItemRequired(): ImpoundError {
  return new ImpoundError(422, "IMPOUND_INVALID", "required_field", "Cada item de cobrança precisa da tarifa e do serviço.", "chargeItems");
}

// §3.3.1 — forma e regras de conjunto dos itens; nenhuma consulta aqui (a tarifa é recarregada depois).
function parseEntryChargeItems(value: unknown): ParsedEntryChargeItem[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_charge_items", "chargeItems must be a list.", "chargeItems");
  }
  if (value.length > ENTRY_CHARGE_ITEMS_MAX) {
    throw new ImpoundError(422, "CHARGE_INVALID", "too_many_charge_items", `No máximo ${ENTRY_CHARGE_ITEMS_MAX} itens de cobrança por processo.`);
  }
  const items: ParsedEntryChargeItem[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_charge_items", "chargeItems must be a list of objects.", "chargeItems");
    }
    const record = raw as RawRecord;
    const kind = parseManualChargeKind(record.kind);
    if (kind === "ADJUSTMENT") {
      throw new ImpoundError(422, "CHARGE_INVALID", "adjustment_not_allowed_on_create", "Ajuste não é item de cobrança da entrada.");
    }
    const rawTariffId = record.tariff_id ?? record.tariffId;
    const rawServiceCatalogId = record.service_catalog_id ?? record.serviceCatalogId;
    if (optionalString(rawTariffId) === undefined || optionalString(rawServiceCatalogId) === undefined) throw chargeItemRequired();
    const echoUnit = record.unit_amount ?? record.unitAmount;
    const echoCurrency = record.currency;
    assertEntryChargeDecimal12_2(record.quantity ?? "1", "0", "quantity");
    items.push({
      kind,
      tariffId: parseRequiredUuid(rawTariffId, "tariffId"),
      serviceCatalogId: parseRequiredUuid(rawServiceCatalogId, "serviceCatalogId"),
      quantity: parseMoney(record.quantity ?? "1", "quantity"),
      echoUnitAmount: echoUnit === undefined || echoUnit === null || echoUnit === "" ? undefined : toMoneyString(Number(parseMoney(echoUnit, "unitAmount"))),
      echoCurrency: echoCurrency === undefined || echoCurrency === null || echoCurrency === "" ? undefined : parseCurrency(echoCurrency),
      description: optionalString(record.description, 280),
    });
  }
  const tariffIds = new Set<string>();
  for (const item of items) {
    if (tariffIds.has(item.tariffId)) {
      throw new ImpoundError(422, "CHARGE_INVALID", "charge_item_duplicated", "O mesmo item de cobrança foi enviado duas vezes.");
    }
    tariffIds.add(item.tariffId);
  }
  if (items.filter((item) => item.kind === "REMOVAL").length > 1) {
    throw new ImpoundError(422, "CHARGE_INVALID", "removal_duplicated", "Só pode haver um item de remoção por processo.");
  }
  return items;
}

// B-GRV-PROCESSO-ENTRADA-REENVIO — os validadores deste arquivo que a impressão digital do pedido reusa.
const OPEN_REQUEST_PARSERS: OpenRequestParsers = {
  enteredAt: parseDeclaredEntryDate,
  chargeItems: parseEntryChargeItems,
  postalCode: optionalPostalCode,
  state: optionalState,
  ibge: optionalIbge,
};
const OPEN_SAME_PLATE_MAX = 5;

function canSeeOpenedProcess(scope: EffectiveUserAccessScope, process: ImpoundProcess): boolean {
  return canAccessScopedResource(scope, { yardId: process.yardId, authorityId: process.profileId });
}

function openActionConflictError(processId?: string): ImpoundError {
  return new ImpoundError(
    409,
    "IMPOUND_CONFLICT",
    "client_action_conflict",
    "Este envio já abriu um processo, com outros dados.",
    undefined,
    processId === undefined ? undefined : { processId },
  );
}

// O envio abriu um processo que alguém anulou depois: repetir a chave não o traz de volta nem abre outro em silêncio.
function openProcessVoidedError(): ImpoundError {
  return new ImpoundError(
    409,
    "IMPOUND_CONFLICT",
    "open_process_voided",
    "O processo aberto por este envio foi anulado. Para registrar a entrada, abra outro processo.",
  );
}

// B-GRV-PROCESSO-ENTRADA-REENVIO (F2) — zerar cobrança é desconto: exige as mesmas chaves da dispensa manual, além da anulação.
function canWaiveCharges(actor: ImpoundActorContext): boolean {
  return actor.permissions.includes("charging:create") && actor.permissions.includes("screen:impound_charges");
}

function voidChargePermissionError(): ImpoundError {
  return new ImpoundError(403, "IMPOUND_FORBIDDEN", "void_charge_permission_required", "Este processo tem cobrança. Anulá-lo exige também a permissão de lançar ajuste de cobrança.");
}

// B-LEG-M10-03 (03a-B) — o limite das opções de vínculo é 1..50 (plano EM-B.3.3), não o 1..100 da lista geral;
// ausente = o teto. Fora da faixa → o mesmo contrato de erro do parseLimit vigente (invalid_limit).
function parseServiceOrderLinkOptionsLimit(value: unknown): number {
  if (value === undefined || value === null || value === "") return 50;
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 50) {
    throw new ImpoundError(400, "IMPOUND_FILTER_INVALID", "invalid_limit", "limit must be between 1 and 50.");
  }
  return parsed;
}

export class ImpoundService {
  // occupancy é OPCIONAL: em PR-05 assignSpot é exercitado por teste com o OccupancyService de memória; o wire
  // HTTP (autoridade/impound dirige a alocação) é PR-06.
  constructor(
    private readonly repository: ImpoundRepository,
    private readonly occupancy?: OccupancyService,
    private readonly accessScopes?: UserAccessScopeReader,
    private readonly financialInstitutionResolver?: FinancialInstitutionResolver,
    private readonly repairPresentations?: {
      findById(tenantId: string, processId: string, presentationId: string): Promise<{
        readonly releaseId: string;
        readonly presentedAt?: Date;
        readonly voidedAt?: Date;
      } | undefined>;
    },
    private readonly entryBranches?: Pick<BranchRepository, "findById" | "findYardBranchId" | "list">,
    // B-LEG-M12-12C — DI opcional (testes); o padrão segue a persistência do processo, como entryBranchReader().
    private readonly vehicleTypes?: Pick<VehicleTypeRepository, "findById">,
    private readonly tariffResolver?: TariffResolver,
    private readonly tariffs?: Pick<TariffRepository, "findById">,
    private readonly entryCompositionReader?: {
      getEntryComposition(tenantId: string, processId: string): Promise<unknown | undefined>;
    },
    // B-LEG-M03-CONFERENCIA-PERIODO — DI opcional (testes); fica no FIM para não deslocar nenhum chamador posicional.
    private readonly closeLegacyDailies: LegacyExitDailiesCloser = closeLegacyDailiesByDefault,
    // B-FECHA-RECEPCAO-TELA F0 — DI opcional (testes); o padrão segue a persistência do processo.
    private readonly entryOptionReaders?: EntryOptionReaders,
    private readonly resolveLateEntryReach: typeof resolveUsersReach = resolveUsersReach,
    private readonly samePersonNotice?: ExitSamePersonNotice,
    // B-LEG-M09-06 (G-CAMPOS) — DI opcional (testes); o padrão segue a persistência do processo.
    private readonly removalPartyReader: RemovalPartyReader = defaultRemovalPartyReader,
    // Unidades de Órgãos e unidades (campo UOP) — DI opcional (testes); o padrão segue a persistência do processo.
    private readonly entryUnits?: EntryUnitReader,
  ) {}

  // B-LEG-M09-06 (G-CAMPOS) — confere só o que MUDOU: um cadastro inativado depois não trava a correção de outro
  // campo. O par prestador × guincheiro é conferido sempre que um dos dois muda, com o valor FINAL dos dois.
  private async resolveRemovalParties(actor: ImpoundActorContext, current: RemovalParties, patch: RemovalPartiesPatch, tx?: Prisma.TransactionClient): Promise<RemovalPartiesPatch> {
    const changed = (field: keyof RemovalParties) => patch[field] !== undefined && (patch[field] ?? undefined) !== current[field];
    const supplierChanged = changed("supplierId");
    const towDriverChanged = changed("towDriverId");
    const credentialChanged = changed("authorityCredentialId");
    if (!supplierChanged && !towDriverChanged && !credentialChanged) return patch;
    const reader = this.removalPartyReader;
    const reach = tx ? await reader.readReach(actor, tx) : await this.resolveScope(actor);
    const supplierId = patch.supplierId === undefined ? current.supplierId : patch.supplierId ?? undefined;
    const towDriverId = patch.towDriverId === undefined ? current.towDriverId : patch.towDriverId ?? undefined;
    if (supplierChanged && supplierId) {
      const supplier = await reader.findSupplier(actor, supplierId, tx);
      if (!supplier) throw removalPartyNotFoundError("supplier_not_found");
      if (!supplier.isActive) throw supplierInactiveError();
    }
    if ((supplierChanged || towDriverChanged) && towDriverId) {
      const towDriver = await reader.findTowDriver(actor, towDriverId, tx);
      // Guincheiro já gravado que saiu do alcance: com o prestador trocado, o par não pode ser confirmado.
      if (!towDriver) throw towDriverChanged ? removalPartyNotFoundError("tow_driver_not_found") : towDriverSupplierMismatchError();
      if (towDriverChanged && !towDriver.isActive) throw towDriverInactiveError();
      if (towDriver.supplierId !== supplierId) throw towDriverSupplierMismatchError();
    }
    if (credentialChanged && patch.authorityCredentialId) {
      const credential = await reader.findAuthorityCredential(actor, patch.authorityCredentialId, tx);
      // Fora do alcance de quem grava responde igual à inexistente, antes da situação.
      if (!credential || !canAccessRequiredYard(reach, credential.yardId)) throw removalPartyNotFoundError("authority_credential_not_found");
      if (credential.status !== "ACTIVE") throw authorityCredentialInactiveError();
    }
    return patch;
  }

  // As mesmas regras, de novo, na transação que grava: entre a conferência acima e a gravação o cadastro pode mudar.
  private removalPartiesCheck(actor: ImpoundActorContext, patch: RemovalPartiesPatch): RemovalPartiesCheck | undefined {
    if (patch.supplierId === undefined && patch.towDriverId === undefined && patch.authorityCredentialId === undefined) return undefined;
    return async (tx, locked) => { await this.resolveRemovalParties(actor, locked ?? {}, patch, tx); };
  }

  // B-LEG-M12-07 — resolve a financeira (id → nome) dentro do tenant. A FK composta é o backstop DB; esta
  // resolução dá o 404 amigável antes do INSERT/UPDATE e alimenta o NOME exibido no DTO.
  private async resolveFinancialInstitution(tenantId: string, financialInstitutionId: string): Promise<FinancialInstitutionRef> {
    if (this.financialInstitutionResolver) {
      return this.financialInstitutionResolver(tenantId, financialInstitutionId);
    }
    const { resolveFinancialInstitutionForTenant } = await import("../financial-institutions/financial-institution.service.js");
    return resolveFinancialInstitutionForTenant(tenantId, financialInstitutionId);
  }

  private async resolveOptionalFinancialInstitution(tenantId: string, rawId: unknown): Promise<{ id: string; name: string } | undefined> {
    const financialInstitutionId = parseOptionalUuid(rawId, "financialInstitutionId");
    if (!financialInstitutionId) return undefined;
    const financeira = await this.resolveFinancialInstitution(tenantId, financialInstitutionId);
    if (!financeira) {
      throw new ImpoundError(404, "FINANCIAL_INSTITUTION_NOT_FOUND", "not_found", "Financial institution was not found for this organization.");
    }
    return financeira;
  }

  async list(actor: ImpoundActorContext, query: RawRecord): Promise<ListImpoundProcessResult> {
    return this.listInScope(actor, query);
  }

  private async listInScope(actor: ImpoundActorContext, query: RawRecord, fixedScope?: EffectiveUserAccessScope): Promise<ListImpoundProcessResult> {
    const queue = parseOptionalQueue(query.queue);
    const releaseQueue = readOptionalBoolean(query.release_queue) === true;
    this.assertExitQueueReadPermission(actor, queue);
    const canReadNfse = actor.permissions.includes("fiscal_documents:read");
    const requestedNfse = query.nfse_situation;
    let nfseSituation: NfseListFilter | undefined;
    if (requestedNfse !== undefined) {
      this.assertPermission(actor, "fiscal_documents:read", "permission_required", "The NFS-e filter requires fiscal document read access.");
      const { NFSE_LIST_FILTERS } = await import("../fiscal/nfse-read.service.js");
      nfseSituation = NFSE_LIST_FILTERS.find((value) => value === requestedNfse);
      if (!nfseSituation) {
        throw new ImpoundError(400, "IMPOUND_FILTER_INVALID", "invalid_nfse_situation", "Invalid NFS-e situation.");
      }
    }
    const now = new Date();
    const status = parseOptionalStatus(query.status);
    // B-LEG-M01-02 (conserto do achado 2): fila + situação combinam por E. Quando os dois vêm, a situação
    // restringe o conjunto da fila; situação fora do conjunto da fila não casa nada.
    // B-LEG-M01-11 (11a) — deep link do painel: `group=situation:<status>` abre a MESMA população do grupo;
    // combinado com queue/status vira interseção (situação fora da fila não casa nada, como no status).
    const groupStatus = parseOptionalAnalyticsGroup(query.group);
    const queueStatuses = releaseQueue ? releaseQueueStatuses(readOptionalBoolean(query.include_eligible) === true) : undefined;
    const baseStatuses = queue || queueStatuses
      ? (queue ? statusesForQueue(queue) : queueStatuses!).filter((candidate) =>
        (queueStatuses === undefined || queueStatuses.includes(candidate)) && (status === undefined || candidate === status))
      : status
        ? [status]
        : undefined;
    const statuses =
      groupStatus === undefined
        ? baseStatuses
        : baseStatuses === undefined
          ? [groupStatus]
          : baseStatuses.includes(groupStatus)
            ? [groupStatus]
            : [];

    // B-LEG-M01-02 (conserto do achado 1): a fila de liberados filtra pela DATA DE SAÍDA (janela padrão de 3 meses);
    // as demais filas filtram pela entrada. O campo explícito do cliente, quando enviado, prevalece.
    const periodFieldRaw = query.period_field ?? query.periodField;
    const periodField = periodFieldRaw !== undefined && String(periodFieldRaw).trim() !== ""
      ? parsePeriodField(periodFieldRaw)
      : queue === "released" || queue === "other_destinations" || queue === "judicial" ? "exit" : "entry";

    let periodStart = parseOptionalDate(query.period_start ?? query.periodStart, "periodStart");
    const periodEnd = parseOptionalDate(query.period_end ?? query.periodEnd, "periodEnd");
    // A navegação pelo indicador fiscal usa o universo do resumo. Períodos explícitos continuam valendo.
    if (queue === "released" && !nfseSituation && periodField === "exit" && periodStart === undefined && periodEnd === undefined) {
      periodStart = releasedWindowStart(now);
    }

    const scope = fixedScope ?? await this.resolveScope(actor);
    const vehicleTypeId = parseOptionalUuid(
      query.vehicle_type_id ?? query.vehicleTypeId ?? query.vehicle_type ?? query.vehicleType ?? query.type,
      "vehicleTypeId",
    );
    const branchId = parseOptionalUuid(query.branch_id ?? query.branchId, "branchId");
    const uopId = parseOptionalUuid(query.uop_id ?? query.uopId, "uopId");
    const supplierId = parseOptionalUuid(query.supplier_id ?? query.supplierId, "supplierId");
    const towDriverId = parseOptionalUuid(query.tow_driver_id ?? query.towDriverId, "towDriverId");
    const financialInstitutionId = parseOptionalUuid(
      query.financial_institution_id ?? query.financialInstitutionId,
      "financialInstitutionId",
    );
    const financed = readOptionalBoolean(query.financed);
    const restrictionType = parseOptionalRestrictionType(query.restriction_type ?? query.restrictionType);
    const withoutActiveAuctionLot = readOptionalBoolean(query.without_auction_lot ?? query.withoutAuctionLot);
    const personGap = parseOptionalPersonGap(query.person_gap ?? query.personGap);
    const destinationType = parseOptionalExitDestinationType(query.destination_type ?? query.destinationType);
    const requestedKind = parseOptionalExitKind(query.kind ?? query.exit_kind ?? query.exitKind);
    const yardDaysMin = parseOptionalYardDays(query.yard_days_min ?? query.yardDaysMin, "yard_days_min");
    const yardDaysMax = parseOptionalYardDays(query.yard_days_max ?? query.yardDaysMax, "yard_days_max");
    assertYardDaysRange(yardDaysMin, yardDaysMax);
    const termPending = readOptionalBoolean(query.term_pending ?? query.termPending) === true;
    const queueKinds = exitKindsForQueue(queue);
    if (termPending && queue !== "judicial") {
      throw new ImpoundError(400, "IMPOUND_FILTER_INVALID", "exit_queue_required", "term_pending requires queue=judicial.");
    }
    if ((destinationType !== undefined || requestedKind !== undefined || yardDaysMin !== undefined || yardDaysMax !== undefined) && queueKinds === undefined) {
      throw new ImpoundError(400, "IMPOUND_FILTER_INVALID", "exit_queue_required", "Exit filters require queue=other_destinations or queue=judicial.");
    }
    const hasExitFilter = termPending || destinationType !== undefined || requestedKind !== undefined || yardDaysMin !== undefined || yardDaysMax !== undefined
      || (periodField === "exit" && (periodStart !== undefined || periodEnd !== undefined));
    const exitKinds = !hasExitFilter ? undefined : requestedKind === undefined ? queueKinds : queueKinds?.filter((kind) => kind === requestedKind);
    const includeQueueTotals = readOptionalBoolean(query.queue_totals) === true;
    const search = parseSearch(query.search ?? query.q);
    const personalDataRead = actor.permissions.includes("parties:read_personal");
    const rawYard = query.yard_id ?? query.yardId;
    const unassignedYard = releaseQueue && rawYard === "none";
    const rawAuthority = query.authority ?? query.origin_authority;
    const ownerOrder = releaseQueue && query.sort_by === "release_owner";
    const sortDir = parseSortDir(query.sort_dir ?? query.sortDir);
    const input: ListImpoundProcessInput = {
      tenantId: actor.tenantId,
      statuses,
      ...(includeQueueTotals ? { includeQueueTotals } : {}),
      yardId: unassignedYard ? undefined : parseOptionalUuid(rawYard, "yardId"),
      ...(unassignedYard ? { unassignedYard } : {}),
      profileId: parseOptionalUuid(query.profile_id ?? query.profileId, "profileId"),
      ...(branchId === undefined ? {} : { branchId }),
      ...(uopId === undefined ? {} : { uopId }),
      ...(supplierId === undefined ? {} : { supplierId }),
      ...(towDriverId === undefined ? {} : { towDriverId }),
      ...(vehicleTypeId === undefined ? {} : { vehicleTypeId }),
      ...(financialInstitutionId === undefined ? {} : { financialInstitutionId }),
      ...(financed === undefined ? {} : { financed }),
      ...(restrictionType === undefined ? {} : { restrictionType }),
      ...(withoutActiveAuctionLot === undefined ? {} : { withoutActiveAuctionLot }),
      ...(personGap === undefined ? {} : { personGap }),
      ...(queue === "awaiting_receipt" ? { delivered: true } : {}),
      ...(scope.organizationWide
        ? {}
        : {
            allowedBranchIds: [...scope.branchIds],
            allowedYardIds: [...scope.yardIds],
            allowedProfileIds: [...scope.authorityIds],
          }),
      plate: parsePlate(query.plate ?? query.vehicle_plate),
      search: releaseQueue ? undefined : search,
      ...(releaseQueue && search ? { releaseQueueSearch: { term: search.toLowerCase(), personalDataRead } } : {}),
      authority: releaseQueue ? undefined : optionalString(rawAuthority),
      ...(releaseQueue && typeof rawAuthority === "string" ? { exactAuthority: rawAuthority } : {}),
      periodStart,
      periodEnd,
      periodField,
      ...(exitKinds === undefined ? {} : { exitKinds }),
      ...(destinationType === undefined ? {} : { destinationType }),
      ...(yardDaysMin === undefined ? {} : { yardDaysMin }),
      ...(yardDaysMax === undefined ? {} : { yardDaysMax }),
      ...(termPending ? { termPending } : {}),
      sortBy: ownerOrder ? undefined : parseSortBy(query.sort_by ?? query.sortBy),
      sortDir,
      ...(ownerOrder ? { releaseOwnerOrder: { descending: sortDir === "desc", personalDataRead } } : {}),
      ...(readOptionalBoolean(query.missing_required_entry_photos ?? query.missingRequiredEntryPhotos) === true
        ? { missingRequiredEntryPhotos: true }
        : {}),
      includeListColumns: true,
      limit: parseLimit(query.limit),
      offset: parseOffset(query.offset),
    };
    const fiscalProcesses = nfseSituation === undefined ? undefined
      : statuses && !statuses.includes("RELEASED") ? []
      : await this.filterNfseList(actor, input.yardId, now, nfseSituation);
    const result = await this.repository.listProcesses({
      ...input,
      ...(fiscalProcesses === undefined ? {} : { processIds: fiscalProcesses.map(({ processId }) => processId) }),
    });
    const named = await this.withEntryBranchNamesMany(actor.tenantId, result.items);
    let items = await this.withRestrictionAlerts(actor.tenantId, named);
    if (canReadNfse && items.length > 0) {
      const { projectNfseListProcess } = await import("../fiscal/nfse-read-list-row.js");
      const releasedIds = items.filter(({ status }) => status === "RELEASED").map(({ id }) => id);
      const fiscalRows = fiscalProcesses ?? await this.readNfseList(actor, input.yardId, now, releasedIds);
      const byId = new Map(fiscalRows.map((process) => [process.processId, process]));
      items = items.map((item) => {
        const process = item.status === "RELEASED" ? byId.get(item.id) : undefined;
        return { ...item, nfse: process ? projectNfseListProcess(process, now) : null };
      });
    }
    if (queue !== "awaiting_receipt" || items.length === 0) return { ...result, items };
    const pending = await this.repository.listLatestReceptionPending(actor.tenantId, items.map(({ id }) => id));
    return { ...result, items: items.map((item) => ({ ...item, receptionPending: pending.get(item.id) ?? null })) };
  }

  private async filterNfseList(actor: ImpoundActorContext, yardId: string | undefined, now: Date, situation: NfseListFilter) {
    const { filterNfseListProcesses } = await import("../fiscal/nfse-read.service.js");
    return filterNfseListProcesses(await this.readNfseList(actor, yardId, now), situation, now);
  }

  private async readNfseList(actor: ImpoundActorContext, yardId: string | undefined, now: Date, processIds?: readonly string[]) {
    if (processIds?.length === 0) return [];
    const { createDefaultFiscalDocumentService } = await import("../fiscal/fiscal-document.service.js");
    const fiscal = await createDefaultFiscalDocumentService();
    return fiscal.readNfseForImpoundList(actor, yardId, now, processIds);
  }

  async exitAggregates(actor: ImpoundActorContext, query: RawRecord): Promise<ImpoundExitAggregates> {
    const queue = parseOptionalQueue(query.queue);
    if (queue !== "other_destinations" && queue !== "judicial") {
      throw new ImpoundError(400, "IMPOUND_FILTER_INVALID", "invalid_exit_queue", "queue must be other_destinations or judicial.");
    }
    this.assertExitQueueReadPermission(actor, queue);
    const requestedKind = parseOptionalExitKind(query.kind ?? query.exit_kind ?? query.exitKind);
    const destinationType = parseOptionalExitDestinationType(query.destination_type ?? query.destinationType);
    const yardDaysMin = parseOptionalYardDays(query.yard_days_min ?? query.yardDaysMin, "yard_days_min");
    const yardDaysMax = parseOptionalYardDays(query.yard_days_max ?? query.yardDaysMax, "yard_days_max");
    assertYardDaysRange(yardDaysMin, yardDaysMax);
    const asOf = parseOptionalDate(query.as_of ?? query.asOf, "asOf") ?? new Date();
    const defaultStart = new Date(Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth() - 5, 1));
    const periodStart = parseOptionalDate(query.period_start ?? query.periodStart, "periodStart") ?? defaultStart;
    const periodEnd = parseOptionalDate(query.period_end ?? query.periodEnd, "periodEnd") ?? asOf;
    if (periodStart > periodEnd) {
      throw new ImpoundError(400, "IMPOUND_FILTER_INVALID", "invalid_period_range", "period_start must be less than or equal to period_end.");
    }
    const queueKinds = exitKindsForQueue(queue)!;
    const exitKinds = requestedKind === undefined ? queueKinds : queueKinds.filter((kind) => kind === requestedKind);
    const scope = await this.resolveScope(actor);
    return this.repository.aggregateExits({
      tenantId: actor.tenantId,
      exitKinds,
      ...(destinationType === undefined ? {} : { destinationType }),
      ...(yardDaysMin === undefined ? {} : { yardDaysMin }),
      ...(yardDaysMax === undefined ? {} : { yardDaysMax }),
      periodStart,
      periodEnd,
      asOf,
      ...(scope.organizationWide ? {} : {
        allowedBranchIds: [...scope.branchIds],
        allowedYardIds: [...scope.yardIds],
        allowedProfileIds: [...scope.authorityIds],
      }),
    });
  }

  private assertExitQueueReadPermission(actor: ImpoundActorContext, queue: ImpoundQueue | undefined): void {
    if (queue === "other_destinations") {
      this.assertPermission(actor, "impound:read_other_destinations", "exit_queue_forbidden", "A fila de outros destinos exige permissão própria.");
    } else if (queue === "judicial") {
      this.assertPermission(actor, "impound:read_judicial_removals", "judicial_queue_forbidden", "A fila de ordens judiciais exige permissão própria.");
    }
  }

  // A4 — motivos EM TEXTO das restrições ATIVAS de cada linha da página. Duas restrições simultâneas não se
  // fundem (uma entrada por restrição); processo sem restrição devolve vetor VAZIO, nunca "sem restrição"
  // (T-03). case_number não desce para a lista (A9/M9/M19).
  private async withRestrictionAlerts(
    tenantId: string,
    items: readonly ImpoundProcessListRow[],
  ): Promise<ImpoundProcessListRow[]> {
    if (items.length === 0) return [];
    const active = await this.repository.listActiveLegalRestrictions(
      tenantId,
      items.map((item) => item.id),
    );
    const byProcess = new Map<string, LegalRestrictionAlert[]>();
    for (const restriction of active) {
      const alerts = byProcess.get(restriction.processId) ?? [];
      alerts.push({ type: restriction.type, reason: restriction.reason });
      byProcess.set(restriction.processId, alerts);
    }
    return items.map((item) => ({ ...item, restrictionAlerts: byProcess.get(item.id) ?? [] }));
  }

  // B-LEG-M12-12b — opções do modal de entrada e do filtro da lista, lidas sob `impound:read`.
  async listBranchOptions(actor: ImpoundActorContext, query: RawRecord): Promise<EntryBranchOptions> {
    const scope = await this.resolveScope(actor);
    const reader = await this.entryBranchReader();
    const yardId = parseOptionalUuid(query.yard_id ?? query.yardId, "yardId");
    if (yardId && !scope.organizationWide && !scope.yardIds.has(yardId)) {
      const yardBranchId = await reader.findYardBranchId(actor.tenantId, yardId);
      if (!yardBranchId || !scope.branchIds.has(yardBranchId)) {
        throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Yard was not found.");
      }
    }
    const readable = await resolveReadableBranchResourceScope(scope, {
      listYardBranches: async (yardIds, tenantId) => {
        if (!this.entryBranches && env.CORE_SAAS_PERSISTENCE === "prisma") {
          const { prisma } = await import("../../database/prisma.js");
          return new RlsYardBranchReader(prisma).listYardBranches(yardIds, tenantId);
        }
        const yards = await Promise.all(yardIds.map(async (id) => {
          const branchId = await reader.findYardBranchId(tenantId, id);
          return branchId === undefined ? [] : [{ yardId: id, branchId: branchId || null }];
        }));
        return yards.flat();
      },
    }, actor.tenantId);
    const sectorRows = readable.organizationWide || readable.branchIds.size > 0 ? [
      ...(await listAllEntryBranches(reader, { tenantId: actor.tenantId, kind: "SETOR", status: "active" })),
      ...(await listAllEntryBranches(reader, { tenantId: actor.tenantId, kind: "FILIAL", status: "active" })),
    ] : [];
    const sectors = sectorRows
      .filter((branch) => canReadBranchResource(readable, branch.id))
      .map(toEntryBranchOption)
      .sort(byEntryBranchName);
    const units = yardId ? [...(await (await this.entryUnitReader()).listEntryUnits(actor.tenantId, yardId))].sort(byEntryBranchName) : [];
    const formerUops = yardId
      ? (await listAllEntryBranches(reader, { tenantId: actor.tenantId, kind: "UOP", yardId, status: "active" }))
          .map(toEntryBranchOption)
          .sort(byEntryBranchName)
      : [];
    const inherited = yardId ? await this.inheritedEntryBranchId(actor.tenantId, scope, yardId) : undefined;
    // O modal envia o setor sugerido como campo explícito da entrada.
    const defaultCandidates = restrictsEntryBranch(scope) ? sectors.filter((sector) => scope.branchIds.has(sector.id)) : sectors;
    const defaultBranchId = inherited && defaultCandidates.some((sector) => sector.id === inherited)
      ? inherited
      : defaultCandidates.length === 1 ? defaultCandidates[0].id : undefined;
    return {
      yardId,
      sectors,
      uops: units.map(({ id, name }) => ({ id, name })),
      formerUops,
      defaultBranchId,
      defaultUopId: singleLinkedUnitId(units),
    };
  }

  // B-FECHA-RECEPCAO-TELA F0 — pátios do recorte, perfis normativos e tipos de veículo da abertura (só id e nome).
  async listEntryOptions(actor: ImpoundActorContext): Promise<EntryOptions> {
    const scope = await this.resolveScope(actor);
    return loadEntryOptions(actor.tenantId, scope, this.entryOptionReaders ?? (await createDefaultEntryOptionReaders()));
  }

  async listSpotOptions(actor: ImpoundActorContext, query: RawRecord) {
    const yardId = parseOptionalUuid(query.yard_id, "yardId");
    return loadSpotOptions(actor.tenantId, await this.resolveScope(actor), yardId);
  }

  // B-FECHA-RECEPCAO-TELA F0 — a MESMA conta da prévia, sem quantia nenhuma, para quem não vê preço. O recorte é mais
  // estreito que o da prévia: exige o pátio do próprio usuário; recorte de autoridade igual ao perfil não abre pátio alheio.
  async suggestEntryCharge(actor: ImpoundActorContext, query: RawRecord): Promise<EntryChargeSuggestion> {
    const yardId = parseOptionalUuid(query.yard_id ?? query.yardId, "yardId");
    if (yardId && !canAccessRequiredYard(await this.resolveScope(actor), yardId)) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    const preview = await this.previewEntryCharges(actor, query);
    return {
      items: preview.items.map((item) => ({
        tariffId: item.tariffId,
        serviceCatalogId: item.serviceCatalogId,
        serviceCatalogName: item.serviceCatalogName,
        kind: item.kind,
        kindLabel: item.kindLabel,
        quantity: item.quantity,
      })),
    };
  }

  // B-LEG-M02-09 — fila de conferência de vistorias e fotos (modo F do velho): todos os veículos em pátio do recorte
  // do ator, com as contagens de foto de entrada/saída, a vistoria (predicado I3) e o documento de remoção.
  async listInspectionReview(actor: ImpoundActorContext, query: RawRecord): Promise<InspectionReviewResult> {
    const parsed = parseInspectionReviewQuery(query);
    const search = parseSearch(query.search ?? query.q);
    const scope = await this.resolveScope(actor);
    const universe = await this.repository.listProcesses({
      tenantId: actor.tenantId,
      statuses: statusesForQueue("in_yard"),
      ...(scope.organizationWide
        ? {}
        : {
            allowedBranchIds: [...scope.branchIds],
            allowedYardIds: [...scope.yardIds],
            allowedProfileIds: [...scope.authorityIds],
          }),
      search,
      sortBy: "entered_at",
      sortDir: "asc",
      limit: INSPECTION_REVIEW_MAX_PROCESSES,
      offset: 0,
    });
    const facts = await this.repository.listInspectionReviewFacts(actor.tenantId, universe.items);
    return buildInspectionReview(universe.items, facts, parsed, universe.total > universe.items.length, new Date());
  }

  async create(actor: ImpoundActorContext, body: RawRecord): Promise<ImpoundProcess> {
    return (await this.openOrReplay(actor, body)).process;
  }

  // B-GRV-PROCESSO-ENTRADA-REENVIO — o mesmo envio devolve o processo que ele já abriu (`replayed`), sem gravar nada. A
  // identificação e o recorte de pátio vêm antes da chave. A corrida é decidida pelo índice único do banco: a transação
  // do perdedor se desfaz inteira e ele relê. Qualquer recusa relê a chave: tarifa mudada ou autorização vencida depois do
  // primeiro envio não transformam a repetição em erro.
  async openOrReplay(actor: ImpoundActorContext, body: RawRecord): Promise<{ readonly process: ImpoundProcess; readonly replayed: boolean }> {
    const mode = body.entry_mode;
    if (mode === SIMPLE_PREENTRY_MODE) body = normalizeSimplePreentry(body); // EM-M1003-B-R2:web-gate
    assertOpeningRequirements(body);
    const opening = await this.resolveOpening(actor, body);
    const openActionId = parseOptionalUuid(body.client_action_id ?? body.clientActionId, "clientActionId")?.toLowerCase();
    const key = openActionId === undefined ? undefined : { openActionId, openRequestHash: impoundOpenRequestHash(body, OPEN_REQUEST_PARSERS) };
    if (key !== undefined) {
      const known = await this.findOpenReplay(actor, opening.scope, key);
      if (known !== undefined) return { process: known, replayed: true };
    }
    try {
      return { process: await this.createOnce(actor, body, opening, key), replayed: false };
    } catch (error) {
      const late = key === undefined ? undefined : await this.findOpenReplay(actor, opening.scope, key);
      if (late === undefined) throw error;
      return { process: late, replayed: true };
    }
  }

  // A chave só devolve o processo ao MESMO autor, com o MESMO pedido, com o pátio ainda ao alcance e se ele não foi anulado. Fora disso, 409; o
  // número do processo só vai a quem o abriu e ainda o vê.
  private async findOpenReplay(actor: ImpoundActorContext, scope: EffectiveUserAccessScope, key: ImpoundOpenAction): Promise<ImpoundProcess | undefined> {
    const found = await this.repository.findProcessByOpenAction(actor.tenantId, key.openActionId);
    if (found === undefined) return undefined;
    if (found.createdBy !== actor.userId) throw openActionConflictError();
    if (!canSeeOpenedProcess(scope, found)) throw openActionConflictError();
    if (found.voidedAt !== undefined) throw openProcessVoidedError();
    if (found.openRequestHash !== key.openRequestHash) throw openActionConflictError(found.id);
    return this.withEntryBranchNames(actor.tenantId, found);
  }

  // Aviso, nunca trava: a reentrada da mesma placa é legítima e quem chama confirma. Só cita processo que a pessoa vê.
  private async assertNoOpenSamePlate(actor: ImpoundActorContext, scope: EffectiveUserAccessScope, yardId: string, vehiclePlate: string | undefined): Promise<void> {
    if (!vehiclePlate) return;
    const open = await this.repository.findOpenProcessesByPlate(actor.tenantId, yardId, vehiclePlate);
    if (open.length === 0) return;
    const processes = open
      .filter((process) => canSeeOpenedProcess(scope, process))
      .slice(0, OPEN_SAME_PLATE_MAX)
      .map((process) => ({ id: process.id, status: process.status, openedAt: process.createdAt.toISOString() }));
    throw new ImpoundError(
      409,
      "IMPOUND_CONFLICT",
      "open_process_same_plate",
      "Já existe processo aberto desta placa neste pátio.",
      undefined,
      processes.length > 0 ? { processes } : undefined,
    );
  }

  private async resolveOpening(actor: ImpoundActorContext, body: RawRecord) {
    const vehicleUnidentified = readOptionalBoolean(body.vehicle_unidentified ?? body.vehicleUnidentified) ?? false;
    const vehiclePlate = parsePlate(body.vehicle_plate ?? body.vehiclePlate);
    const vehicleChassis = parseChassis(body.vehicle_chassis ?? body.vehicleChassis);
    const vehicleRenavam = parseRenavam(body.vehicle_renavam ?? body.vehicleRenavam);
    const unidentifiedReason = optionalString(body.unidentified_reason ?? body.unidentifiedReason, 500);
    const profileId = parseRequiredUuid(body.profile_id ?? body.profileId, "profileId");

    // D-Ω5P-09 / CHECK identity (app-level; belt-and-suspenders com o CHECK do banco).
    assertIdentity({ vehiclePlate, vehicleChassis, vehicleRenavam, vehicleUnidentified, unidentifiedReason });

    const scope = await this.resolveScope(actor);
    // B-LEG-M12-12 — pátio da entrada manual: informado ou herdado do recorte do usuário (0 no velho).
    const yardId = this.resolveEntryYardId(body, scope);
    const simple = body.entry_mode === SIMPLE_PREENTRY_MODE;
    if (!canAccessScopedResource(scope, { yardId, authorityId: profileId }) ||
      (simple && (!canAccessRequiredYard(scope, yardId) ||
        (!scope.organizationWide && scope.authorityIds.size > 0 && !scope.authorityIds.has(profileId))))) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    return { vehicleUnidentified, vehiclePlate, vehicleChassis, vehicleRenavam, unidentifiedReason, profileId, scope, yardId };
  }

  private async createOnce(
    actor: ImpoundActorContext,
    body: RawRecord,
    opening: Awaited<ReturnType<ImpoundService["resolveOpening"]>>,
    openAction: ImpoundOpenAction | undefined,
  ): Promise<ImpoundProcess> {
    const { vehicleUnidentified, vehiclePlate, vehicleChassis, vehicleRenavam, unidentifiedReason, profileId, scope, yardId } = opening;
    const warnOpenProcess = readOptionalBoolean(body.warn_open_process ?? body.warnOpenProcess) ?? false;
    const confirmOpenProcess = readOptionalBoolean(body.confirm_open_process ?? body.confirmOpenProcess) ?? false;
    const branchId = await this.resolveEntryBranchId(actor.tenantId, body, scope, yardId);
    const uop = await this.resolveEntryUop(actor.tenantId, body, yardId);

    const vehicleBrand = optionalString(body.vehicle_brand ?? body.vehicleBrand, 80);
    const vehicleModel = optionalString(body.vehicle_model ?? body.vehicleModel, 80);
    const vehicleColor = optionalString(body.vehicle_color ?? body.vehicleColor, 40);
    const removalDocumentNumber = optionalString(body.removal_document_number ?? body.removalDocumentNumber, 80);
    // RN-PP-016 — o conjunto mínimo do velho é exigido AQUI (servidor), não só no formulário.
    assertManualEntryMinimum({ vehicleBrand, vehicleModel, vehicleColor, removalDocumentNumber, yardId });

    // B-LEG-M12-12C — UM relógio por chamada: a data declarada, a autorização diária, a tarifa e o evento de
    // abertura usam o mesmo `now` (sem duas leituras que possam discordar).
    const now = new Date();
    const entryDate = await this.resolveDeclaredEntryDate(actor, body, now);
    // §3.3.3 — categoria do veículo derivada do tipo quando não informada (a diária e a prévia dependem dela).
    const vehicleTypeId = parseOptionalUuid(body.vehicle_type_id ?? body.vehicleTypeId, "vehicleTypeId");
    if (!vehicleTypeId) throw new ImpoundError(422, "IMPOUND_INVALID", "vehicle_type_required", "Informe o tipo de veículo.", "vehicleTypeId");
    assertCreationRequirements("impoundProcess", { vehicle_type_id: vehicleTypeId });
    const vehicleCategory = await this.resolveEntryVehicleCategory(
      actor.tenantId,
      parseOptionalVehicleCategory(body.vehicle_category ?? body.vehicleCategory),
      vehicleTypeId,
    );
    const simple = body.entry_mode === SIMPLE_PREENTRY_MODE;
    const charges = simple ? [] : await this.resolveEntryCharges(actor, body, {
      profileId,
      yardId,
      vehicleCategory,
      date: entryDate.declaredAt ?? now,
    });
    const financeira = simple ? undefined : await this.resolveOptionalFinancialInstitution(actor.tenantId, body.financial_institution_id ?? body.financialInstitutionId);
    const removalParties: RemovalParties = simple ? {} : {
      supplierId: parseOptionalUuid(body.supplier_id ?? body.supplierId, "supplierId"),
      towDriverId: parseOptionalUuid(body.tow_driver_id ?? body.towDriverId, "towDriverId"),
      authorityCredentialId: parseOptionalUuid(body.authority_credential_id ?? body.authorityCredentialId, "authorityCredentialId"),
    };
    await this.resolveRemovalParties(actor, {}, removalParties);
    if (warnOpenProcess && !confirmOpenProcess) await this.assertNoOpenSamePlate(actor, scope, yardId, vehiclePlate);
    const created = await this.repository.createProcess({
      tenantId: actor.tenantId,
      simplePreentry: simple,
      vehiclePlate,
      vehicleChassis,
      vehicleRenavam,
      vehicleBrand,
      vehicleModel,
      vehicleColor,
      vehicleYear: nullableYear(body.vehicle_year ?? body.vehicleYear) ?? undefined,
      vehicleCategory,
      vehicleTypeId,
      removalDocumentNumber,
      sealNumber: optionalString(body.seal_number ?? body.sealNumber, 80),
      engineNumber: optionalString(body.engine_number ?? body.engineNumber, 120),
      removalCalledTime: parseOptionalClock(body.removal_called_time ?? body.removalCalledTime, "removalCalledTime"),
      removalArrivalTime: parseOptionalClock(body.removal_arrival_time ?? body.removalArrivalTime, "removalArrivalTime"),
      removalDistanceKm: parseOptionalDistance(body.removal_distance_km ?? body.removalDistanceKm, "removalDistanceKm"),
      removalOriginCity: optionalString(body.removal_origin_city ?? body.removalOriginCity, 160),
      removalDestinationCity: optionalString(body.removal_destination_city ?? body.removalDestinationCity, 160),
      driverName: optionalString(body.driver_name ?? body.driverName, 160),
      ownerName: optionalString(body.owner_name ?? body.ownerName, 160),
      ownerPostalCode: optionalPostalCode(body.owner_postal_code ?? body.ownerPostalCode),
      ownerStreet: optionalString(body.owner_street ?? body.ownerStreet, 160),
      ownerNumber: optionalString(body.owner_number ?? body.ownerNumber, 30),
      ownerComplement: optionalString(body.owner_complement ?? body.ownerComplement, 120),
      ownerNeighborhood: optionalString(body.owner_neighborhood ?? body.ownerNeighborhood, 120),
      ownerCity: optionalString(body.owner_city ?? body.ownerCity, 120),
      ownerState: optionalState(body.owner_state ?? body.ownerState),
      ownerIbge: optionalIbge(body.owner_ibge ?? body.ownerIbge),
      vehicleUnidentified,
      unidentifiedReason,
      yardId,
      profileId,
      branchId,
      ...uop,
      originAuthority: assertNonEmptyString(body.origin_authority ?? body.originAuthority, "originAuthority", 200),
      originAgentName: optionalString(body.origin_agent_name ?? body.originAgentName, 160),
      authorityCaseNumber: optionalString(body.authority_case_number ?? body.authorityCaseNumber, 80),
      incidentReportNumber: optionalString(body.incident_report_number ?? body.incidentReportNumber, 80),
      legalBasis: optionalString(body.legal_basis ?? body.legalBasis, 240),
      serviceOrderId: parseOptionalUuid(body.service_order_id ?? body.serviceOrderId, "serviceOrderId"),
      financialInstitutionId: financeira?.id,
      financialInstitutionName: financeira?.name,
      ...removalParties,
      checkRemovalParties: this.removalPartiesCheck(actor, removalParties),
      createdBy: actor.userId,
      updatedBy: actor.userId,
      declaredEnteredAt: entryDate.declaredAt,
      charges: charges.length > 0 ? charges : undefined,
      openAction,
      // Evento de abertura da cadeia (I2): STATUS_CHANGE null→IN_REMOVAL. A chave `entryDate` só existe quando há
      // data declarada (§3.2.7): o hash dos processos sem declaração não muda.
      openingEvent: {
        type: "STATUS_CHANGE",
        payload: {
          from: null,
          to: "IN_REMOVAL",
          reason: simple ? "simple_preentry_created" : "process_opened",
          ...(simple ? { source: "RECEPTION_WEB" } : {}),
          ...(entryDate.declaredAt
            ? {
                entryDate: {
                  declaredAt: entryDate.declaredAt.toISOString(),
                  reason: entryDate.reason ?? null,
                  lateEntryGrantId: entryDate.lateEntryGrantId ?? null,
                },
              }
            : {}),
        },
        occurredAt: now,
        actorId: actor.userId,
      },
    });
    // A criação simples não faz leitura que possa falhar após o commit.
    return simple ? created : this.withEntryBranchNames(actor.tenantId, created);
  }

  // B-LEG-M12-12C §3.2 — data de entrada declarada na criação. Ordem obrigatória: parse → futura → dia de negócio
  // (assim "amanhã" devolve entry_date_in_future, nunca late_entry_grant_required). Declarar a data na criação NÃO é
  // uma correção (§3.2.6): não exige impound:correct_entry_date; fora do dia de negócio exige motivo + autorização
  // diária concedida por outra pessoa (a trava real de retroatividade).
  private async resolveDeclaredEntryDate(
    actor: ImpoundActorContext,
    body: RawRecord,
    now: Date,
  ): Promise<{ readonly declaredAt?: Date; readonly reason?: string; readonly lateEntryGrantId?: string }> {
    const declaredAt = parseDeclaredEntryDate(body.entered_at ?? body.enteredAt);
    if (!declaredAt) return {};
    assertEntryDateNotFuture(declaredAt, now);
    if (deriveBusinessDate(declaredAt) !== deriveBusinessDate(now)) {
      const reason = assertNonEmptyString(body.entry_date_reason ?? body.entryDateReason, "entryDateReason", 500);
      const grant = await this.repository.findLateEntryGrant(actor.tenantId, actor.userId, "impound_entry", deriveBusinessDate(now));
      if (!grant) {
        throw new ImpoundError(
          403,
          "IMPOUND_LATE_ENTRY_FORBIDDEN",
          "late_entry_grant_required",
          "Lançamento fora do prazo exige autorização diária válida.",
          "enteredAt",
        );
      }
      return { declaredAt, reason, lateEntryGrantId: grant.id };
    }
    return { declaredAt, reason: optionalString(body.entry_date_reason ?? body.entryDateReason, 500) };
  }

  // B-LEG-M12-12C §3.3.3 — o tipo informado tem de existir NA organização (404, nunca um tipo de outra); sem
  // categoria explícita, a do tipo vale. A categoria explícita (já validada contra VEHICLE_CATEGORIES) vence.
  private async resolveEntryVehicleCategory(
    tenantId: string,
    explicit: string | undefined,
    vehicleTypeId: string | undefined,
  ): Promise<string | undefined> {
    if (!vehicleTypeId) return explicit;
    const vehicleType = await (await this.vehicleTypeReader()).findById(tenantId, vehicleTypeId);
    if (!vehicleType) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    return explicit ?? vehicleType.category;
  }

  private async vehicleTypeReader(): Promise<Pick<VehicleTypeRepository, "findById">> {
    if (this.vehicleTypes) return this.vehicleTypes;
    if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
      const { getMemoryVehicleTypeRepositoryForTests } = await import("../vehicle-types/vehicle-types.service.js");
      return getMemoryVehicleTypeRepositoryForTests();
    }
    const { createPrismaVehicleTypeRepository } = await import("../vehicle-types/vehicle-types-prisma.repository.js");
    return createPrismaVehicleTypeRepository();
  }

  private async resolveTariffFn(): Promise<TariffResolver> {
    if (this.tariffResolver) return this.tariffResolver;
    const { createResolveTariff } = await import("../tariffs/tariff-resolution.js");
    return createResolveTariff();
  }

  private async tariffReader(): Promise<Pick<TariffRepository, "findById">> {
    if (this.tariffs) return this.tariffs;
    if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
      const { getMemoryTariffRepositoryForTests } = await import("../tariffs/tariff.service.js");
      return getMemoryTariffRepositoryForTests();
    }
    const { createPrismaTariffRepository } = await import("../tariffs/tariff-prisma.repository.js");
    return createPrismaTariffRepository();
  }

  // B-LEG-M12-12C §3.3.1 — itens de cobrança da entrada. O cliente devolve a tarifa que viu; o servidor RECARREGA
  // a tarifa e grava SEMPRE o preço dela (nenhuma quantia do body é gravada). O eco divergente (a tarifa mudou entre
  // a prévia e o salvamento) recusa: não se grava preço que o operador não viu. A tarifa tem de ser a que o motor
  // escolheria para este contexto (guarda de aplicabilidade). Q8 = A (A25): sem itens, com sugestão de remoção na
  // prévia ⇒ 422 entry_charge_items_required; prévia vazia (ou indisponível) mantém o salvamento sem itens.
  private async resolveEntryCharges(
    actor: ImpoundActorContext,
    body: RawRecord,
    entry: {
      readonly profileId: string;
      readonly yardId: string;
      readonly vehicleCategory: string | undefined;
      readonly date: Date;
    },
  ): Promise<EntryChargeDraft[]> {
    const rawItems = body.charge_items ?? body.chargeItems;
    const items = parseEntryChargeItems(rawItems);
    if (items.length > 0) await this.assertEntryChargeItemsAllowed(actor, items, entry);
    if (items.length === 0) {
      await this.assertEntryChargeItemsOptional(actor.tenantId, entry);
      return [];
    }
    const context = await this.repository.loadEntryPricingContext(actor.tenantId, entry.profileId, entry.yardId);
    if (!context) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    const tariffs = await this.tariffReader();
    const resolve = await this.resolveTariffFn();
    const drafts: EntryChargeDraft[] = [];
    for (const item of items) {
      const tariff = await tariffs.findById(actor.tenantId, item.tariffId);
      if (!tariff) {
        throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
      }
      if (!tariffMatchesService(tariff, item.serviceCatalogId)) {
        throw new ImpoundError(422, "CHARGE_INVALID", "charge_item_source_mismatch", "O item de cobrança não corresponde ao serviço da tarifa.");
      }
      const unitAmount = toMoneyString(tariff.unitPrice);
      const currency = tariff.currency || "BRL";
      if ((item.echoUnitAmount !== undefined && item.echoUnitAmount !== unitAmount) || (item.echoCurrency !== undefined && item.echoCurrency !== currency)) {
        throw new ImpoundError(422, "CHARGE_INVALID", "entry_charge_preview_stale", "O valor do item mudou desde a prévia. Confira os itens e salve de novo.");
      }
      const applicable = await resolve(entryTariffInput(actor.tenantId, item.serviceCatalogId, context, entry));
      if (!applicable || applicable.id !== tariff.id) {
        throw new ImpoundError(422, "CHARGE_INVALID", "entry_charge_tariff_not_applicable", "A tarifa do item não vale para este processo.");
      }
      assertEntryChargeDecimal12_2(item.quantity, unitAmount, "quantity");
      drafts.push({
        kind: item.kind,
        tariffId: tariff.id,
        serviceCatalogId: item.serviceCatalogId,
        description: item.description ?? tariff.name ?? ENTRY_CHARGE_KIND_LABELS[item.kind],
        quantity: item.quantity,
        unitAmount,
        totalAmount: multiplyMoney(item.quantity, unitAmount),
        currency,
      });
    }
    return drafts;
  }

  // B-FECHA-RECEPCAO-TELA F0 — quem pode mandar item na abertura. Com charging:create, como sempre. Sem ela, só UM item, e
  // só o que o servidor sugere para este pátio: mesma tarifa, mesmo serviço, remoção, quantidade 1, sem descrição própria.
  // Quem não vê preço (sem charging:read) não manda valor: comparar o palpite com a tarifa revelaria o preço.
  private async assertEntryChargeItemsAllowed(
    actor: ImpoundActorContext,
    items: readonly ParsedEntryChargeItem[],
    entry: { readonly profileId: string; readonly yardId: string; readonly vehicleCategory: string | undefined; readonly date: Date },
  ): Promise<void> {
    const forbidden = () =>
      new ImpoundError(403, "IMPOUND_FORBIDDEN", "charge_items_forbidden", "O registro de itens de cobrança exige permissão específica.");
    const canReadCharges = actor.permissions.includes("charging:read");
    if (!canReadCharges && items.some((item) => item.echoUnitAmount !== undefined)) throw forbidden();
    if (actor.permissions.includes("charging:create")) return;
    const context = canAccessRequiredYard(await this.resolveScope(actor), entry.yardId)
      ? await this.repository.loadEntryPricingContext(actor.tenantId, entry.profileId, entry.yardId)
      : undefined;
    if (!context) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    const suggested = await this.findSuggestedRemoval(actor.tenantId, entry.profileId, context, entry, await this.resolveTariffFn());
    const [item] = items;
    const isSuggested =
      suggested !== undefined &&
      items.length === 1 &&
      item.tariffId === suggested.tariff.id &&
      item.serviceCatalogId === suggested.catalogId &&
      item.kind === "REMOVAL" &&
      item.quantity === toMoneyString(1) &&
      item.description === undefined;
    if (!isSuggested) throw forbidden();
  }

  // Q8 = A — a prévia é auxílio, nunca portão: se ela não resolve (erro do resolvedor, perfil sem catálogo,
  // sem tarifa vigente), o salvamento sem itens segue permitido (A17).
  private async assertEntryChargeItemsOptional(
    tenantId: string,
    entry: { readonly profileId: string; readonly yardId: string; readonly vehicleCategory: string | undefined; readonly date: Date },
  ): Promise<void> {
    let suggested: unknown;
    try {
      const context = await this.repository.loadEntryPricingContext(tenantId, entry.profileId, entry.yardId);
      if (!context) return;
      suggested = await this.findSuggestedRemoval(tenantId, entry.profileId, context, entry, await this.resolveTariffFn());
    } catch {
      return;
    }
    if (suggested) {
      throw new ImpoundError(
        422,
        "CHARGE_INVALID",
        "entry_charge_items_required",
        "Confirme os itens de cobrança sugeridos para salvar o processo.",
        "chargeItems",
      );
    }
  }

  // §3.3.4 item 6 — entre os catálogos ATIVOS ligados ao perfil (created_at ASC, id ASC), o primeiro com tarifa
  // vigente no contexto.
  private async findSuggestedRemoval(
    tenantId: string,
    profileId: string,
    context: EntryPricingContext,
    entry: { readonly vehicleCategory: string | undefined; readonly date: Date },
    resolve: TariffResolver,
  ): Promise<{ readonly catalogId: string; readonly catalogName: string; readonly tariff: Tariff } | undefined> {
    // A ordem determinística é do serviço (não depende de o repositório ordenar): created_at ASC, id ASC.
    const catalogs = [...(await this.repository.listProfileRemovalCatalogs(tenantId, profileId))].sort(
      (left, right) => left.createdAt.getTime() - right.createdAt.getTime() || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
    );
    for (const catalog of catalogs) {
      const tariff = await resolve(entryTariffInput(tenantId, catalog.id, context, entry));
      if (tariff) return { catalogId: catalog.id, catalogName: catalog.name, tariff };
    }
    return undefined;
  }

  // B-LEG-M12-12C §3.3.4 — prévia dos itens de cobrança da entrada (leitura; nada é lançado). Mesmo recorte do
  // create: fora dele, 404 (nunca 403, não vaza existência).
  async previewEntryCharges(actor: ImpoundActorContext, query: RawRecord): Promise<EntryChargePreview> {
    const profileId = parseOptionalUuid(query.profile_id ?? query.profileId, "profileId");
    if (!profileId) throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_uuid", "profileId must be a valid UUID.", "profileId");
    const yardId = parseOptionalUuid(query.yard_id ?? query.yardId, "yardId");
    if (!yardId) throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_uuid", "yardId must be a valid UUID.", "yardId");
    // Aceito por compatibilidade e só validado: a filial da tabela é a do pátio (entryTariffInput).
    parseOptionalUuid(query.branch_id ?? query.branchId, "branchId");
    const vehicleTypeId = parseOptionalUuid(query.vehicle_type_id ?? query.vehicleTypeId, "vehicleTypeId");
    const explicitCategory = parseOptionalVehicleCategory(query.vehicle_category ?? query.vehicleCategory);
    const now = new Date();
    const declaredAt = parseDeclaredEntryDate(query.entered_at ?? query.enteredAt);
    if (declaredAt) assertEntryDateNotFuture(declaredAt, now);

    const scope = await this.resolveScope(actor);
    if (!canAccessScopedResource(scope, { yardId, authorityId: profileId })) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    const context = await this.repository.loadEntryPricingContext(actor.tenantId, profileId, yardId);
    if (!context) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    const vehicleCategory = await this.resolveEntryVehicleCategory(actor.tenantId, explicitCategory, vehicleTypeId);
    const date = declaredAt ?? now;
    const entry = { vehicleCategory, date };
    const resolve = await this.resolveTariffFn();
    const warnings: { code: "NO_REMOVAL_SERVICE" | "NO_CURRENT_TARIFF" | "NO_DAILY_SERVICE"; message: string }[] = [];

    const removal = await this.findSuggestedRemoval(actor.tenantId, profileId, context, entry, resolve);
    const items: EntryChargePreviewItem[] = [];
    if (removal) {
      const unitAmount = toMoneyString(removal.tariff.unitPrice);
      items.push({
        source: "PROFILE_REMOVAL",
        serviceCatalogId: removal.catalogId,
        serviceCatalogName: removal.catalogName,
        kind: "REMOVAL",
        kindLabel: ENTRY_CHARGE_KIND_LABELS.REMOVAL,
        billingMode: removal.tariff.billingMode ?? null,
        billingModeLabel: billingModeLabel(removal.tariff.billingMode),
        quantity: "1",
        unitAmount,
        totalAmount: multiplyMoney("1", unitAmount),
        currency: removal.tariff.currency || "BRL",
        tariffId: removal.tariff.id,
        editable: true,
      });
    } else {
      warnings.push({ code: "NO_REMOVAL_SERVICE", message: "Nenhum item de remoção sugerido para este perfil e tipo de veículo." });
    }

    let daily: EntryChargePreviewDaily | null = null;
    if (context.dailyServiceCatalogId) {
      const { serviceCatalogId: dailyServiceCatalogId, ...input } = entryTariffInput(actor.tenantId, context.dailyServiceCatalogId, context, entry);
      const tariff = await resolveDailyTariff(resolve, { ...input, dailyServiceCatalogId });
      if (tariff) {
        daily = {
          serviceCatalogId: context.dailyServiceCatalogId,
          serviceCatalogName: context.dailyServiceCatalogName ?? tariff.name ?? "Diária",
          billingMode: tariff.billingMode ?? null,
          billingModeLabel: billingModeLabel(tariff.billingMode),
          quantity: "1",
          unitAmount: toMoneyString(tariff.unitPrice),
          currency: tariff.currency || "BRL",
          tariffId: tariff.id,
          previewOnly: true,
        };
      }
    }
    // A MESMA frase de ChargeService.getEntryTariffWarning (a tela não diz duas coisas diferentes).
    if (!context.dailyServiceCatalogId) warnings.push(NO_DAILY_SERVICE_WARNING);
    else if (!daily) warnings.push(NO_CURRENT_TARIFF_WARNING);

    return {
      entryDate: date,
      currency: items[0]?.currency ?? daily?.currency ?? "BRL",
      items,
      daily,
      warnings,
    };
  }

  // Ω5P PR-16 — READ-PORT do owner-portal (BFF público, ator de SISTEMA escopado ao tenant vinculado; SEM RBAC
  // HTTP, SEM attachAuthenticatedActor). Resolve o processo pela placa normalizada. O portal confere o
  // documento do proprietário e registra o resultado no log I10.
  async findByIdentity(tenantId: string, plate: string): Promise<ImpoundProcess | undefined> {
    const normalized = parsePlate(plate);
    if (!normalized) return undefined;
    return this.repository.findLatestByPlate(tenantId, normalized);
  }

  // Ω5P PR-17 — READ-PORT do owner-portal (dossiê): resolve o processo pelo ID que veio da SESSÃO JWE verificada
  // (nunca do corpo). Escopado ao tenant VINCULADO ao deploy — o RLS garante que uma sessão de A jamais lê B
  // (findProcessById filtra tenant_id). undefined = processo inexistente NAQUELE tenant (cross-tenant ou removido).
  async findByIdForPortal(tenantId: string, processId: string): Promise<ImpoundProcess | undefined> {
    return this.repository.findProcessById(tenantId, processId);
  }

  // Ω5P PR-17 — READ-PORT do owner-portal (dossiê, card de fotos): SÓ a CONTAGEM de conjuntos de fotos com ≥1
  // imagem armazenada — NENHUM byte de foto, NENHUM storage_key/fileUrl (§2.8). É o "placeholder honesto"
  // (PD-Ω5P-FOTOS / CORTE PR-17b): o proprietário vê QUANTOS conjuntos existem, não as imagens. 0 se não há vistoria.
  async countAvailablePhotoSets(tenantId: string, processId: string): Promise<number> {
    const state = await this.repository.getIntakeState(tenantId, processId);
    return state?.storedSets.length ?? 0;
  }

  // Ω5P PR-17b — READ-PORT do owner-portal (fotos): lista {attachmentId, capturedAt} de TODAS as fotos do
  // processo — usada para o servidor RECOMPUTAR o opaqueRef contra o CONJUNTO COMPLETO (requisito C4, sem
  // early-return). Nenhum set/fileUrl/storage_key aqui — só o suficiente para o HMAC + o rótulo de data.
  async listInspectionPhotosForPortal(tenantId: string, processId: string): Promise<readonly { attachmentId: string; capturedAt: Date }[]> {
    const photos = await this.repository.listInspectionPhotosByProcess(tenantId, processId);
    return photos.map((photo) => ({ attachmentId: photo.id, capturedAt: photo.createdAt }));
  }

  // Ω5P PR-17b — READ-PORT do owner-portal (fotos): Attachment BRUTO de UMA foto — SÓ chamado DEPOIS do
  // opaqueRef já validado pelo servidor (nunca o id do cliente cru). undefined = não encontrada/cross-processo.
  async getInspectionPhotoAttachmentForPortal(tenantId: string, processId: string, attachmentId: string): Promise<InspectionPhotoAttachment | undefined> {
    return this.repository.getInspectionPhotoAttachment(tenantId, processId, attachmentId);
  }

  async linkServiceOrder(actor: ImpoundActorContext, processId: string, body: RawRecord) {
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((key) => key !== "service_order_id")) {
      throw new ImpoundError(400, "IMPOUND_INVALID", "unknown_field", "Only service_order_id is accepted.");
    }
    return this.repository.linkServiceOrder({ tenantId: actor.tenantId, actorId: actor.userId,
      processId: parseRequiredUuid(processId, "processId"), serviceOrderId: parseRequiredUuid(body.service_order_id, "service_order_id"),
      scope: await this.resolveScope(actor) });
  }

  // B-LEG-M10-03 (03a-B) — opções de OS elegível: a mesma guarda (impound:update na rota) e o mesmo recorte do
  // PUT; a projeção curta e a elegibilidade ficam no repositório (validateServiceOrderLink decide por candidata).
  async listServiceOrderLinkOptions(actor: ImpoundActorContext, processId: string, query: RawRecord) {
    const page = { limit: parseServiceOrderLinkOptionsLimit(query.limit), offset: parseOffset(query.offset) };
    const result = await this.repository.listServiceOrderLinkOptions({ tenantId: actor.tenantId, actorId: actor.userId,
      processId: parseRequiredUuid(processId, "processId"), search: parseSearch(query.search),
      ...page, scope: await this.resolveScope(actor) });
    return { ...result, ...page };
  }

  async get(actor: ImpoundActorContext, processId: string): Promise<ImpoundProcess> {
    return this.withEntryBranchNames(actor.tenantId, (await this.getWithScope(actor, processId)).process);
  }

  async getIssuingLetterhead(actor: ImpoundActorContext, processId: string): Promise<IssuingLetterhead> {
    const letterheadProcess = (await this.getWithScope(actor, processId)).process;
    if (!letterheadProcess.yardId) {
      throw new ImpoundError(404, "IMPOUND_LETTERHEAD_NOT_FOUND", "letterhead_not_found", "Issuing letterhead was not found.");
    }

    const reader = await this.entryBranchReader();
    const letterheadBranchId = await reader.findYardBranchId(actor.tenantId, letterheadProcess.yardId);
    if (!letterheadBranchId) {
      throw new ImpoundError(404, "IMPOUND_LETTERHEAD_NOT_FOUND", "letterhead_not_found", "Issuing letterhead was not found.");
    }
    const letterheadBranch = await reader.findById(actor.tenantId, letterheadBranchId);
    if (!letterheadBranch) {
      throw new ImpoundError(404, "IMPOUND_LETTERHEAD_NOT_FOUND", "letterhead_not_found", "Issuing letterhead was not found.");
    }

    return {
      source: "BRANCH",
      branchId: letterheadBranch.id,
      displayName: letterheadBranch.tradeName?.trim() || letterheadBranch.name,
      cnpj: letterheadBranch.cnpj,
      phone: letterheadBranch.phone,
      companyEmail: letterheadBranch.companyEmail,
      address: {
        postalCode: letterheadBranch.postalCode,
        street: letterheadBranch.street,
        number: letterheadBranch.number,
        district: letterheadBranch.district,
        city: letterheadBranch.city,
        state: letterheadBranch.state,
      },
    };
  }

  private async withEntryBranchNames(tenantId: string, process: ImpoundProcess): Promise<ImpoundProcess> {
    return (await this.withEntryBranchNamesMany(tenantId, [process]))[0];
  }

  // B-LEG-M12-12b — nomes do setor e da UOP no processo (lista e detalhe). Cada filial é lida UMA vez por
  // chamada, dentro da organização do ator; filial que não existe mais fica sem nome (nunca inventado).
  private async withEntryBranchNamesMany(tenantId: string, processes: readonly ImpoundProcess[]): Promise<ImpoundProcess[]> {
    const ids = new Set<string>();
    for (const process of processes) {
      if (process.branchId) ids.add(process.branchId);
      if (process.uopId) ids.add(process.uopId);
    }
    const unitIds = [...new Set(processes.flatMap((process) => process.authorityUnitId ?? []))];
    if (ids.size === 0 && unitIds.length === 0) return [...processes];
    const unitNames = unitIds.length === 0 ? new Map<string, string>() : await (await this.entryUnitReader()).unitNames(tenantId, unitIds);
    const reader = await this.entryBranchReader();
    const names = new Map<string, string>();
    for (const id of ids) {
      const branch = await reader.findById(tenantId, id);
      if (branch) names.set(id, branch.name);
    }
    return processes.map((process) => ({
      ...process,
      branchName: process.branchId ? names.get(process.branchId) : undefined,
      uopName: process.authorityUnitId ? unitNames.get(process.authorityUnitId) : process.uopId ? names.get(process.uopId) : undefined,
    }));
  }

  /**
   * F12 — alcance da VISTORIA de custódia: a mesma regra da porta que lista e cria (`yardProcessInScope`:
   * filial, UOP, pátio ou órgão). Só a vistoria usa; `get` e as demais telas de custódia seguem em pátio ou órgão.
   */
  async assertYardChecklistReach(actor: ImpoundActorContext, processId: string): Promise<void> {
    const process = await this.repository.findProcessById(actor.tenantId, parseRequiredUuid(processId, "processId"));
    const scope = process && (await this.resolveScope(actor));
    if (!process || !scope || (!scope.organizationWide && !yardProcessInScope(process, toYardScopeFilter(scope)))) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
  }

  async readReceptionDocuments(actor: ImpoundActorContext, processId: string) {
    return this.repository.readReceptionDocuments({
      tenantId: actor.tenantId,
      processId: parseRequiredUuid(processId, "processId"),
      scope: await this.resolveScope(actor),
    });
  }

  async confirmReceptionDocuments(actor: ImpoundActorContext, processId: string, body: Record<string, unknown>) {
    this.assertPermission(actor, "impound:receive", "reception_documents_forbidden", "Confirmar a conferência exige a permissão de recepção.");
    const { paper, version } = body;
    if (!Array.isArray(paper) || paper.some((type) => !RECEPTION_DOCUMENT_TYPES.some((expected) => expected === type))) {
      throw new ImpoundError(400, "IMPOUND_VALIDATION_ERROR", "invalid_reception_documents", "Informe os documentos em papel.", "paper");
    }
    if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 0) {
      throw new ImpoundError(400, "IMPOUND_VALIDATION_ERROR", "invalid_reception_documents_version", "Informe a versão da conferência.", "version");
    }
    return this.repository.confirmReceptionDocuments({
      tenantId: actor.tenantId,
      processId: parseRequiredUuid(processId, "processId"),
      scope: await this.resolveScope(actor),
      userId: actor.userId,
      version,
      paper: RECEPTION_DOCUMENT_TYPES.filter((type) => paper.includes(type)),
    });
  }

  async recordReceptionPending(actor: ImpoundActorContext, processId: string, body: RawRecord): Promise<void> {
    this.assertPermission(actor, "impound:receive", "reception_pending_forbidden", "Registrar a pendência exige a permissão de recepção.");
    await this.repository.recordReceptionPending({
      tenantId: actor.tenantId,
      processId: parseRequiredUuid(processId, "processId"),
      scope: await this.resolveScope(actor),
      actorId: actor.userId,
      reason: body.reason,
    });
  }

  private async getWithScope(
    actor: ImpoundActorContext,
    processId: string,
  ): Promise<{ readonly process: ImpoundProcess; readonly scope: EffectiveUserAccessScope }> {
    const process = await this.repository.findProcessById(actor.tenantId, parseRequiredUuid(processId, "processId"));
    if (!process) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    const scope = await this.resolveScope(actor);
    if (!canAccessScopedResource(scope, { yardId: process.yardId, authorityId: process.profileId })) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    return { process, scope };
  }

  /** Dos processos pedidos, os que a pessoa pode abrir: o mesmo recorte da ficha, numa leitura só. */
  async reachableProcessIds(actor: ImpoundActorContext, processIds: readonly string[]): Promise<ReadonlySet<string>> {
    if (processIds.length === 0 || !actor.permissions.includes("impound:read")) return new Set();
    const scope = await this.resolveScope(actor);
    const { items } = await this.repository.listProcesses({ tenantId: actor.tenantId, processIds, limit: processIds.length, offset: 0 });
    return new Set(items.filter((item) => canAccessScopedResource(scope, { yardId: item.yardId, authorityId: item.profileId })).map(({ id }) => id));
  }

  async releaseQueueExportView(actor: ImpoundActorContext) {
    const scope = await this.resolveScope(actor);
    const key = JSON.stringify([
      actor.permissions.includes("parties:read_personal"),
      scope.organizationWide,
      [...scope.branchIds].sort(),
      [...scope.yardIds].sort(),
      [...scope.authorityIds].sort(),
    ]);
    return { key, list: (query: RawRecord) => this.listInScope(actor, query, scope) };
  }

  /** A planilha usa a seleção da lista, incluindo todos os filtros e o alcance congelado para a geração. */
  async processSheetExportView(actor: ImpoundActorContext) {
    const view = await this.releaseQueueExportView(actor);
    return {
      key: JSON.stringify([view.key, actor.permissions.includes("fiscal_documents:read")]),
      list: async (query: RawRecord) => {
        const result = await view.list(query);
        const facts = await this.repository.listInspectionReviewFacts(actor.tenantId, result.items);
        return { ...result, facts };
      },
    };
  }

  private async resolveScope(actor: ImpoundActorContext): Promise<EffectiveUserAccessScope> {
    if (!this.accessScopes) {
      return {
        organizationWide: true,
        branchIds: new Set(),
        yardIds: new Set(),
        teamIds: new Set(),
        authorityIds: new Set(),
      };
    }
    return resolveEffectiveActorAccessScope(this.accessScopes, actor);
  }

  // B-LEG-M12-12 — leitor de filiais da entrada manual. Opcional por DI (teste); o padrão segue a persistência
  // do processo, como os demais resolvedores do módulo.
  private async entryBranchReader(): Promise<Pick<BranchRepository, "findById" | "findYardBranchId" | "list">> {
    if (this.entryBranches) return this.entryBranches;
    if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
      const { getMemoryBranchRepositoryForTests } = await import("../branches/branch.service.js");
      return getMemoryBranchRepositoryForTests();
    }
    const { createPrismaBranchRepository } = await import("../branches/branch-prisma.repository.js");
    return createPrismaBranchRepository();
  }

  private async entryUnitReader(): Promise<EntryUnitReader> {
    if (this.entryUnits) return this.entryUnits;
    const { createPrismaAuthorityUnitRepository, getMemoryAuthorityUnitRepository } = await import("../authority/authority-unit.repository.js");
    return env.CORE_SAAS_PERSISTENCE === "prisma" ? createPrismaAuthorityUnitRepository() : getMemoryAuthorityUnitRepository();
  }

  // Pátio é obrigatório na entrada (RN-PP-016). Omitido, herda do recorte do usuário quando há UM pátio
  // concedido; sem herança possível, recusa com a mensagem do campo (nunca escolhe um pátio arbitrário).
  private resolveEntryYardId(body: RawRecord, scope: EffectiveUserAccessScope): string {
    const explicit = parseOptionalUuid(body.yard_id ?? body.yardId, "yardId");
    if (explicit) return explicit;
    if (scope.yardIds.size === 1) return [...scope.yardIds][0];
    throw new ImpoundError(400, "IMPOUND_INVALID", "required_field", "yardId is required.", "yardId");
  }

  // Setor/filial do processo: informado (validado por organização e tipo) ou herdado — recorte do usuário
  // com UMA filial, senão a filial do pátio. O vínculo é aditivo: sem herança, o processo segue sem setor.
  private async resolveEntryBranchId(
    tenantId: string,
    body: RawRecord,
    scope: EffectiveUserAccessScope,
    yardId: string,
  ): Promise<string | undefined> {
    const explicit = parseOptionalUuid(body.branch_id ?? body.branchId, "branchId");
    if (explicit) {
      const branch = await this.requireEntryBranch(tenantId, explicit, "branchId", ["FILIAL", "SETOR"]);
      if (restrictsEntryBranch(scope) && !scope.branchIds.has(branch.id)) {
        throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
      }
      return branch.id;
    }
    return this.inheritedEntryBranchId(tenantId, scope, yardId);
  }

  // Herança do setor quando a entrada não o informa: recorte do usuário com UMA filial, senão a filial do
  // pátio. Usada pelo `create` e pelas listas do modal (B-LEG-M12-12b), para o padrão da tela ser o do servidor.
  private async inheritedEntryBranchId(
    tenantId: string,
    scope: EffectiveUserAccessScope,
    yardId: string,
  ): Promise<string | undefined> {
    const reader = await this.entryBranchReader();
    const inherited = scope.branchIds.size === 1
      ? [...scope.branchIds][0]
      : (await reader.findYardBranchId(tenantId, yardId)) || undefined;
    if (!inherited) return undefined;
    const branch = await reader.findById(tenantId, inherited);
    return branch && (branch.kind === "FILIAL" || branch.kind === "SETOR") ? branch.id : undefined;
  }

  // UOP da entrada: a unidade de Órgãos e unidades informada (da organização, tipo UOP, ativa e do pátio) ou, sem
  // informar, a ÚNICA ligada ao pátio. O id de uma UOP de filial (tela aberta antes da troca) ainda é aceito, com a
  // regra antiga. Vínculo aditivo: sem herança, o processo segue sem UOP.
  private async resolveEntryUop(
    tenantId: string,
    body: RawRecord,
    yardId: string,
  ): Promise<{ readonly uopId?: string; readonly authorityUnitId?: string }> {
    const reader = await this.entryUnitReader();
    const explicit = parseOptionalUuid(body.uop_id ?? body.uopId, "uopId");
    if (!explicit) {
      const inherited = singleLinkedUnitId(await reader.listEntryUnits(tenantId, yardId));
      return inherited ? { authorityUnitId: inherited } : {};
    }
    const unit = await reader.findById(tenantId, explicit);
    if (unit) {
      if (unit.kind !== "UOP") {
        throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_unit_kind", "Escolha uma unidade do tipo Unidade operacional.", "uopId");
      }
      if (!unit.isActive) {
        throw new ImpoundError(422, "IMPOUND_INVALID", "uop_inactive", "A UOP está inativa. Escolha uma UOP ativa.", "uopId");
      }
      if (!(await reader.listEntryUnits(tenantId, yardId)).some((option) => option.id === unit.id)) {
        throw new ImpoundError(400, "IMPOUND_INVALID", "uop_yard_mismatch", "A UOP não atende o pátio escolhido.", "uopId");
      }
      return { authorityUnitId: unit.id };
    }
    const uop = await this.requireEntryBranch(tenantId, explicit, "uopId", ["UOP"]);
    if (uop.yardId && uop.yardId !== yardId) {
      throw new ImpoundError(400, "IMPOUND_INVALID", "uop_yard_mismatch", "A UOP não atende o pátio escolhido.", "uopId");
    }
    return { uopId: uop.id };
  }

  private async requireEntryBranch(
    tenantId: string,
    branchId: string,
    field: string,
    kinds: readonly Branch["kind"][],
  ): Promise<Branch> {
    const reader = await this.entryBranchReader();
    const branch = await reader.findById(tenantId, branchId);
    if (!branch) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    if (!kinds.includes(branch.kind)) {
      throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_branch_kind", `${field} must be a ${kinds.join(" or ")} branch.`);
    }
    return branch;
  }

  // PR-06 (D-Ω5P-REC-03) — abertura de custódia pelo SWEEP (ator = SISTEMA, fora do RBAC HTTP). Cria o processo
  // (IN_REMOVAL, identidade a confirmar pela vistoria — D-Ω5P-REC-10) e NÃO fixa a entrada: a confirmação de
  // chegada (FSM IN_REMOVAL→RECEPTION) é um passo separado. IDEMPOTENTE: 409 duplicate_service_order (índice
  // PARCIAL único) é ENGOLIDO — 2º tick / criação-manual concorrente não duplicam.
  async openFromRemoval(input: {
    readonly tenantId: string;
    readonly serviceOrderId: string;
    readonly profileId: string;
    readonly originAuthority: string;
    readonly completedAt: Date;
    // B-CADASTROS-COMPLETOS F2 — pátio da OS de origem (opcional na assinatura: ~60 callers antigos não passam;
    // o repositório Prisma recusa a ausência com 422 removal_yard_required antes de gravar).
    readonly yardId?: string;
    // Ω-VID PR-05 — hints do veículo (WorkOrder.service_details) encaminhados ao repositório p/ semear a
    // identidade agregadora na MESMA tx. Opcionais: o sweep os extrai; os demais callers não precisam passá-los.
    readonly vehiclePlate?: string;
    readonly vehicleBrand?: string;
    readonly vehicleModel?: string;
    readonly vehicleColor?: string;
    readonly vehicleChassis?: string;
    readonly vehicleRenavam?: string;
    readonly removalDocumentNumber?: string;
    readonly driverName?: string;
    readonly ownerName?: string;
  }): Promise<{ readonly opened: boolean; readonly processId?: string }> {
    // F-1 — abertura ATÔMICA (create + abertura + RECEPTION numa ÚNICA tx): nenhum half-open pode nascer.
    try {
      const process = await this.repository.openFromRemovalAtomic({
        tenantId: input.tenantId,
        serviceOrderId: input.serviceOrderId,
        profileId: input.profileId,
        originAuthority: input.originAuthority,
        unidentifiedReason: "Aguardando vistoria de recepção",
        completedAt: input.completedAt,
        actorId: undefined,
        yardId: input.yardId,
        vehiclePlate: parsePlate(input.vehiclePlate),
        vehicleBrand: input.vehicleBrand,
        vehicleModel: input.vehicleModel,
        vehicleColor: input.vehicleColor,
        vehicleChassis: parseChassis(input.vehicleChassis),
        vehicleRenavam: parseRenavam(input.vehicleRenavam),
        removalDocumentNumber: optionalString(input.removalDocumentNumber, 80),
        driverName: optionalString(input.driverName, 160),
        ownerName: optionalString(input.ownerName, 160),
      });
      return { opened: true, processId: process.id };
    } catch (error) {
      if (error instanceof ImpoundError && error.reason === "duplicate_service_order") {
        return { opened: false };
      }
      throw error;
    }
  }

  async update(actor: ImpoundActorContext, processId: string, body: RawRecord): Promise<ImpoundProcess> {
    const current = await this.get(actor, processId);
    assertNoSealWrite(body);
    if (current.status === "IN_REMOVAL") {
      throw new ImpoundError(409, "IMPOUND_CONFLICT", "process_not_confirmed", "Only a confirmed custody process can be corrected.");
    }
    // Alterações parciais não podem apagar os critérios obrigatórios, inclusive via alias camelCase.
    for (const [snake, camel] of [["owner_name", "ownerName"], ["vehicle_plate", "vehiclePlate"], ["vehicle_model", "vehicleModel"], ["vehicle_color", "vehicleColor"]] as const) {
      for (const key of [snake, camel]) {
        if (Object.prototype.hasOwnProperty.call(body, key)) {
          const value = body[key];
          const visible = typeof value === "string" ? value.replace(/[\u200B-\u200D\u2060\uFEFF]/g, "").trim() : "";
          if (!visible || (snake === "vehicle_plate" && !normalizePlateKey(visible))) {
            throw new ImpoundError(422, "IMPOUND_INVALID", "creation_requirement_missing", "Informe o proprietário, a placa, o modelo e a cor do veículo.", snake, { missing: [snake] });
          }
        }
      }
    }
    const rawFinancialInstitution = Object.prototype.hasOwnProperty.call(body, "financial_institution_id")
      ? body.financial_institution_id
      : body.financialInstitutionId;
    const financeira =
      rawFinancialInstitution === undefined
        ? undefined
        : rawFinancialInstitution === null || rawFinancialInstitution === ""
          ? null
          : await this.resolveOptionalFinancialInstitution(actor.tenantId, rawFinancialInstitution);
    const rawVehicleTypeId = Object.prototype.hasOwnProperty.call(body, "vehicle_type_id")
      ? body.vehicle_type_id : body.vehicleTypeId;
    const vehicleTypeId = parseNullableUuid(rawVehicleTypeId, "vehicleTypeId");
    if (current.vehicleTypeId && vehicleTypeId === null) {
      throw new ImpoundError(422, "IMPOUND_INVALID", "vehicle_type_required", "Informe o tipo de veículo.", "vehicleTypeId");
    }
    const removalParties = await this.resolveRemovalParties(actor, current, {
      supplierId: parseNullableUuid(patchValue(body, "supplier_id", "supplierId"), "supplierId"),
      towDriverId: parseNullableUuid(patchValue(body, "tow_driver_id", "towDriverId"), "towDriverId"),
      authorityCredentialId: parseNullableUuid(patchValue(body, "authority_credential_id", "authorityCredentialId"), "authorityCredentialId"),
    });
    const checkRemovalParties = this.removalPartiesCheck(actor, removalParties);
    const patch = {
      vehiclePlate: normalizePlatePatch(body.vehicle_plate ?? body.vehiclePlate),
      vehicleChassis: normalizeChassisPatch(body.vehicle_chassis ?? body.vehicleChassis),
      vehicleRenavam: normalizeRenavamPatch(body.vehicle_renavam ?? body.vehicleRenavam),
      vehicleBrand: nullableString(body.vehicle_brand ?? body.vehicleBrand, 80),
      vehicleModel: nullableString(body.vehicle_model ?? body.vehicleModel, 80),
      vehicleColor: nullableString(body.vehicle_color ?? body.vehicleColor, 40),
      vehicleYear: nullableYear(body.vehicle_year ?? body.vehicleYear),
      vehicleCategory: body.vehicle_category === undefined && body.vehicleCategory === undefined
        ? undefined
        : parseOptionalVehicleCategory(body.vehicle_category ?? body.vehicleCategory) ?? null,
      vehicleTypeId,
      removalDocumentNumber: nullableString(body.removal_document_number ?? body.removalDocumentNumber, 80),
      driverName: nullableString(body.driver_name ?? body.driverName, 160),
      ownerName: nullableString(body.owner_name ?? body.ownerName, 160),
      ownerPostalCode: nullablePostalCode(body.owner_postal_code ?? body.ownerPostalCode),
      ownerStreet: nullableString(body.owner_street ?? body.ownerStreet, 160),
      ownerNumber: nullableString(body.owner_number ?? body.ownerNumber, 30),
      ownerComplement: nullableString(body.owner_complement ?? body.ownerComplement, 120),
      ownerNeighborhood: nullableString(body.owner_neighborhood ?? body.ownerNeighborhood, 120),
      ownerCity: nullableString(body.owner_city ?? body.ownerCity, 120),
      ownerState: nullableState(body.owner_state ?? body.ownerState),
      ownerIbge: nullableIbge(body.owner_ibge ?? body.ownerIbge),
      enteredAt: parseEntryDatePatch(body.entered_at ?? body.enteredAt),
      originAgentName: nullableString(body.origin_agent_name ?? body.originAgentName, 160),
      authorityCaseNumber: nullableString(body.authority_case_number ?? body.authorityCaseNumber, 80),
      incidentReportNumber: nullableString(body.incident_report_number ?? body.incidentReportNumber, 80),
      legalBasis: nullableString(body.legal_basis ?? body.legalBasis, 240),
      financialInstitutionId: financeira === undefined ? undefined : financeira ? financeira.id : null,
      financialInstitutionName: financeira === null ? null : financeira?.name,
      ...removalParties,
    };
    const changedFields = changedPatchFields(current, patch);
    if (changedFields.length === 0) return current;
    let entryDateReason: string | undefined;
    let lateEntryGrantId: string | undefined;
    if (patch.enteredAt !== undefined) {
      if (!actor.permissions.includes("impound:correct_entry_date")) {
        throw new ImpoundError(403, "IMPOUND_FORBIDDEN", "correct_entry_date_forbidden", "A correção da data de entrada exige permissão específica.");
      }
      entryDateReason = assertNonEmptyString(body.entry_date_reason ?? body.entryDateReason, "entryDateReason", 500);
      if (deriveBusinessDate(patch.enteredAt) !== deriveBusinessDate(new Date())) {
        const grant = await this.repository.findLateEntryGrant(actor.tenantId, actor.userId, "impound_entry", deriveBusinessDate(new Date()));
        if (!grant) {
          throw new ImpoundError(403, "IMPOUND_LATE_ENTRY_FORBIDDEN", "late_entry_grant_required", "Lançamento fora do prazo exige autorização diária válida.");
        }
        lateEntryGrantId = grant.id;
      }
    }
    const normalizedProcessId = parseRequiredUuid(processId, "processId");
    const buildEvent = (fields: readonly string[], facts?: EntryCorrectionFacts): CustodyEventDraft => ({
      type: "ADJUSTMENT",
      payload: entryDateReason
        ? { fields: [...fields], reason: "entry_date_corrected", correctionReason: entryDateReason, lateEntryGrantId: lateEntryGrantId ?? null,
            ...(facts?.recordOnly ? { chargingEffect: "none", previousEnteredAt: facts.previousEnteredAt?.toISOString() ?? null } : {}) }
        : { fields: [...fields], reason: "metadata_corrected" },
      occurredAt: new Date(),
      actorId: actor.userId,
    });
    // VOLTA conf-pr676-seg-7-559 (AT-01) — a correção da data de entrada e a reconciliação das diárias são UMA
    // unidade de trabalho: entrada, evento, ledger, eventos financeiros e cadeia mudam juntos ou nada muda. A entrada
    // ANTERIOR e o "nada mudou" são relidos SOB a trava da unidade, nunca do retrato lido acima.
    if (patch.enteredAt !== undefined) {
      return runEntryCorrection(this.repository, {
        tenantId: actor.tenantId,
        processId: normalizedProcessId,
        actorId: actor.userId,
        patch: { ...patch, checkRemovalParties },
        changedFields: (locked) => changedPatchFields(locked, patch),
        buildEvent,
      });
    }
    // Metadado do bem/origem — NUNCA status (a FSM é o único caminho de status).
    const updated = await this.repository.updateProcess({
      tenantId: actor.tenantId,
      processId: normalizedProcessId,
      ...patch,
      checkRemovalParties,
      updatedBy: actor.userId,
      event: buildEvent(changedFields),
    });
    if (!updated) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    return updated;
  }

  async grantLateEntry(actor: ImpoundActorContext, body: RawRecord): Promise<LateEntryGrant> {
    if (!actor.permissions.includes("late_entry:grant")) {
      throw new ImpoundError(403, "IMPOUND_FORBIDDEN", "late_entry_grant_forbidden", "A autorização diária exige permissão específica.");
    }
    const requesterUserId = parseRequiredUuid(body.requester_user_id ?? body.requesterUserId, "requesterUserId");
    const sameUser = isSamePerson(requesterUserId, actor.userId);
    if (sameUser) {
      throw new ImpoundError(403, "IMPOUND_FORBIDDEN", "late_entry_self_approval", "O aprovador deve ser distinto do solicitante.");
    }
    const reach = await this.resolveLateEntryReach({
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      userIds: [requesterUserId],
    });
    const target = reach.scopeOf(requesterUserId);
    if (!canReadUserTarget(reach.actorScope, target, sameUser)) { // usuario-alvo=liberacao-fora-hora
      throw new ImpoundError(404, "NOT_FOUND", "user_not_found", "User was not found for this organization.");
    }
    if (!canManageUserTarget(reach.actorScope, target, sameUser)) {
      throw new ImpoundError(403, "FORBIDDEN", "target_not_manageable", "Esta pessoa está fora do seu alcance.");
    }
    const validOn = deriveBusinessDate(parseOptionalDate(body.valid_on ?? body.validOn, "validOn") ?? new Date());
    if (validOn !== deriveBusinessDate(new Date())) {
      throw new ImpoundError(400, "IMPOUND_INVALID", "late_entry_day_invalid", "A autorização vale somente para o dia de negócio atual.");
    }
    return this.repository.createLateEntryGrant({
      tenantId: actor.tenantId,
      requesterUserId,
      approverUserId: actor.userId,
      scope: parseLateEntryScope(body.scope),
      reason: assertNonEmptyString(body.reason, "reason", 500),
      validOn,
    });
  }

  async listEvents(actor: ImpoundActorContext, processId: string): Promise<readonly CustodyEvent[]> {
    const { id } = await this.get(actor, processId);
    const events = await this.repository.listEvents(actor.tenantId, id);
    if (!events.some((event) => event.type === "RELEASE_APPROVAL_UNDONE")) return events;
    const undos = new Map((await this.repository.listApprovalUndos(actor.tenantId, id)).map((undo) => [undo.undoId, undo]));
    return events.map((event) => {
      if (event.type !== "RELEASE_APPROVAL_UNDONE") return event;
      return { ...event, approvalUndo: undos.get(String((event.payload as { undoId?: unknown } | null)?.undoId)) };
    });
  }

  // Serviço ÚNICO da FSM (RN-CUS-03). resolveTransition = portão 1 (legalidade) + portão 2 (guarda); o repo
  // aplica a decisão sob lock na MESMA tx do append do STATUS_CHANGE.
  async transition(actor: ImpoundActorContext, processId: string, body: RawRecord): Promise<ImpoundProcess> {
    const { process, scope } = await this.getWithScope(actor, processId);
    const to = parseStatus(body.to);
    if (process.status === "JUDICIAL_HOLD") {
      await this.repository.assertNoActiveExitHold(actor.tenantId, process.id);
    }
    const reason = parseOptionalReason(body.reason);
    const sealInput = body.sealNumber ?? body.seal_number;
    if (sealInput !== undefined && !(process.status === "IN_REMOVAL" && to === "RECEPTION")) {
      throw new ImpoundError(400, "IMPOUND_INVALID", "seal_only_on_reception", "Lacre só pode ser confirmado na chegada.");
    }
    const sealNumber = sealInput === undefined ? undefined : optionalString(sealInput, 80);

    // Os insumos da guarda de recebimento vêm das leituras do servidor.
    const receiving = process.status === "RECEPTION" && to === "ACTIVE_CUSTODY";
    // B-LEG-M10-03 03d (fix d14appxfix) — o recebimento final é ato próprio de recepção: além de impound:transition
    // (que a rota já exige), exige impound:receive. Histórico: a confirmação e a pendência já exigiam; a ativação faltava.
    if (receiving) {
      this.assertPermission(actor, "impound:receive", "reception_forbidden", "Receber o veículo exige a permissão de recepção.");
    }
    const inspectionComplete = receiving ? await this.resolveInspectionComplete(process) : undefined;
    const [receptionDocumentsConfirmed, deliveredBy] = inspectionComplete
      ? await Promise.all([
        this.hasConfirmedReceptionDocuments(process, scope),
        this.resolveReceptionDeliveredBy(process),
      ])
      : [];
    const entryCompositionRequired = to === "ACTIVE_CUSTODY" && process.regime?.entryCompositionRequired === true;
    let entryCompositionResolved = false;
    if (entryCompositionRequired) {
      const reader = this.entryCompositionReader ?? await this.defaultEntryCompositionReader();
      entryCompositionResolved = (await reader.getEntryComposition(actor.tenantId, process.id)) !== undefined;
    }

    const decision = resolveTransition(process, to, {
      reason,
      inspectionComplete,
      receptionDocumentsConfirmed,
      receptionActorId: actor.userId,
      receptionDeliveredBy: deliveredBy,
      entryCompositionRequired,
      entryCompositionResolved,
    });
    const now = new Date();
    return this.repository.applyTransition({
      tenantId: actor.tenantId,
      processId: process.id,
      expectedFrom: decision.from,
      expectedCustodySeq: receiving ? process.custodySeqHead : undefined,
      to: decision.to,
      setEnteredAt: decision.setEnteredAt,
      setFrozenAt: decision.setFrozenAt,
      sealNumber,
      event: {
        type: "STATUS_CHANGE",
        payload: { from: decision.from, to: decision.to, reason: decision.reason ?? null },
        occurredAt: now,
        actorId: actor.userId,
      },
    });
  }

  private async resolveReceptionDeliveredBy(process: ImpoundProcess): Promise<string | undefined> {
    if (!process.serviceOrderId) return undefined;
    const repository = env.CORE_SAAS_PERSISTENCE === "prisma"
      ? await (await import("../work-orders/work-order-prisma.repository.js")).createPrismaWorkOrderRepository()
      : (await import("../work-orders/work-order.service.js")).getMemoryWorkOrderRepositoryForTests();
    const order = await repository.findById(process.tenantId, process.serviceOrderId);
    return order?.status === "completed" ? order.completedBy : undefined;
  }

  private async defaultEntryCompositionReader() {
    const { createDefaultChargeService } = await import("../charging/charge.service.js");
    const service = await createDefaultChargeService();
    return {
      getEntryComposition: (tenantId: string, processId: string) => service.getEntryCompositionReceipt(tenantId, processId),
    };
  }

  // B-LEG-M01-01a - saida para outro destino (ato imutavel ProcessExit). A FSM generica nao basta: este fluxo
  async holdProcess(actor: ImpoundActorContext, processId: string, body: RawRecord): Promise<ImpoundHoldResult> {
    if (applyM01AdminBornBlock(["impound:hold"], actor.roles).length === 0) {
      throw new ImpoundError(403, "IMPOUND_FORBIDDEN", "hold_forbidden", "O bloqueio exige permissão própria.");
    }
    this.assertPermission(actor, "impound:hold", "hold_forbidden", "O bloqueio exige permissão própria.");
    const { process, scope } = await this.getWithScope(actor, processId);
    if (!process.yardId || !canAccessRequiredYard(scope, process.yardId)) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    if (process.status !== "AUCTION_CLOSED") assertHoldableOrigin(process.status);
    return this.repository.holdProcessAtomic({
      tenantId: actor.tenantId, processId: process.id, yardId: process.yardId!, actorId: actor.userId,
      foundation: assertNonEmptyString(body.foundation, "foundation", 2000), occurredAt: new Date(),
    });
  }

  async releaseHold(actor: ImpoundActorContext, processId: string, body: RawRecord): Promise<ImpoundHoldResult> {
    if (applyM01AdminBornBlock(["impound:hold"], actor.roles).length === 0) {
      throw new ImpoundError(403, "IMPOUND_FORBIDDEN", "hold_forbidden", "O levantamento exige permissão própria.");
    }
    this.assertPermission(actor, "impound:hold", "hold_forbidden", "O levantamento exige permissão própria.");
    const { process, scope } = await this.getWithScope(actor, processId);
    if (!process.yardId || !canAccessRequiredYard(scope, process.yardId)) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    return this.repository.releaseHoldAtomic({
      tenantId: actor.tenantId, processId: process.id, yardId: process.yardId!, actorId: actor.userId,
      reason: assertNonEmptyString(body.reason, "reason", 2000),
      documentReference: assertNonEmptyString(body.document_reference ?? body.documentReference, "documentReference", 280),
      occurredAt: new Date(),
    });
  }

  async voidProcess(actor: ImpoundActorContext, processId: string, body: RawRecord): Promise<ImpoundVoidResult> {
    if (applyM01AdminBornBlock(["impound:void"], actor.roles).length === 0) {
      throw new ImpoundError(403, "IMPOUND_FORBIDDEN", "void_forbidden", "A anulação exige permissão própria.");
    }
    this.assertPermission(actor, "impound:void", "void_forbidden", "A anulação exige permissão própria.");
    const { process, scope } = await this.getWithScope(actor, processId);
    if (!process.yardId || !canAccessRequiredYard(scope, process.yardId)) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    const reason = assertNonEmptyString(body.reason, "reason", 2000);
    const clientActionId = parseRequiredUuid(body.client_action_id ?? body.clientActionId, "clientActionId");
    const duplicateOfProcessId = parseOptionalUuid(body.duplicate_of_process_id ?? body.duplicateOfProcessId, "duplicateOfProcessId");
    if (duplicateOfProcessId !== undefined) return this.voidDuplicate(actor, process.id, process.yardId, { duplicateOfProcessId, reason, clientActionId });
    const { hasIssuedCharge, hasSentNotification, hasExit } = await this.repository.getVoidFinancialFacts(actor.tenantId, process.id);
    const blocksVoid = hasIssuedCharge || hasSentNotification;
    if (blocksVoid || hasExit) {
      throw new ImpoundError(409, "IMPOUND_CONFLICT", "void_effect_exists", "O processo já tem efeitos que impedem a anulação.");
    }
    return this.repository.voidProcessAtomic({
      tenantId: actor.tenantId, processId: process.id, yardId: process.yardId,
      actorId: actor.userId, clientActionId, reason,
      requestHash: createHash("sha256").update(JSON.stringify({ processId: process.id, reason })).digest("hex"),
      occurredAt: new Date(),
    });
  }

  // O processo que fica passa pelo mesmo alcance do repetido (fora dele, 404 igual ao inexistente). Todo o resto é decidido
  // pelo repositório sob a trava, inclusive se há cobrança a zerar: por isso a permissão vai junto como função.
  private async voidDuplicate(
    actor: ImpoundActorContext,
    processId: string,
    yardId: string,
    request: { readonly duplicateOfProcessId: string; readonly reason: string; readonly clientActionId: string },
  ): Promise<ImpoundVoidResult> {
    const { process: original, scope } = await this.getWithScope(actor, request.duplicateOfProcessId);
    if (!original.yardId || !canAccessRequiredYard(scope, original.yardId)) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    if (original.id === processId || original.yardId !== yardId) throw duplicateNotSameFactError();
    return this.repository.voidProcessAtomic({
      tenantId: actor.tenantId, processId, yardId, actorId: actor.userId,
      clientActionId: request.clientActionId, reason: request.reason, duplicateOfProcessId: original.id,
      requestHash: createHash("sha256").update(JSON.stringify({ processId, reason: request.reason, duplicateOfProcessId: original.id })).digest("hex"),
      occurredAt: new Date(),
      assertCanZeroCharges: (hasChargeToZero) => {
        if (hasChargeToZero && !canWaiveCharges(actor)) throw voidChargePermissionError();
      },
    });
  }

  async reenterProcess(actor: ImpoundActorContext, processId: string, body: RawRecord): Promise<ImpoundReentryResult> {
    const { process: origin, scope } = await this.getWithScope(actor, processId);
    if (!origin.yardId || !canAccessRequiredYard(scope, origin.yardId)) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    const reasonRaw = assertNonEmptyString(body.reason, "reason", 80).trim().toUpperCase();
    if (!(REENTRY_REASONS as readonly string[]).includes(reasonRaw)) {
      throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_reentry_reason", "reason must be ERROR_CORRECTION, CUSTODY_EXTENSION or NEW_REMOVAL.");
    }
    const reason = reasonRaw as ReentryReason;
    const clientActionId = parseRequiredUuid(body.client_action_id ?? body.clientActionId, "clientActionId");
    return this.repository.reenterProcessAtomic({
      tenantId: actor.tenantId, originProcessId: origin.id, yardId: origin.yardId,
      actorId: actor.userId, clientActionId, reason,
      requestHash: createHash("sha256").update(JSON.stringify({ processId: origin.id, reason })).digest("hex"),
      occurredAt: new Date(),
    });
  }

  // B-LEG-M01-01a - saida para outro destino (ato imutavel ProcessExit). A FSM generica nao basta: este fluxo
  // grava o ato final, libera a vaga e congela as diárias. Pátio da mesma organização não é saída: a passagem continua
  // aberta e a resposta é a troca, que o destino confirma ao receber.
  async exitToOtherDestination(actor: ImpoundActorContext, processId: string, body: RawRecord): Promise<ImpoundProcessExitResult | YardTransferStarted> {
    const process = await this.processForAuthorizedExit(actor, processId);
    const draft = parseOtherDestinationExitBody(body);
    const closedDestination = CLOSED_DESTINATIONS[draft.destinationType]; // REPAIR_AND_YARD_CLOSED
    if (closedDestination) throw closedDestination();
    const authorization = parseExitAuthorization(body, draft.destinationType);
    const isYardTransfer = draft.destinationType === "SAME_TENANT_YARD";
    if (isYardTransfer) assertYardTransferOrigin(process.status);
    else assertOtherDestinationExitOrigin(process.status);
    const now = new Date();
    const EXIT_FORWARD_SKEW_MS = 5 * 60_000;
    if (draft.exitAt.getTime() > now.getTime() + EXIT_FORWARD_SKEW_MS) {
      throw new ImpoundError(400, "IMPOUND_INVALID", "exit_at_in_future", "exit_at nao pode estar no futuro alem da tolerancia.");
    }
    if (process.enteredAt && draft.exitAt.getTime() < process.enteredAt.getTime()) {
      throw new ImpoundError(400, "IMPOUND_INVALID", "exit_at_before_entry", "exit_at nao pode anteceder a entrada.");
    }
    const destination = isYardTransfer
      ? {
          tenantId: actor.tenantId,
          processId: process.id,
          destinationYardId: parseRequiredUuid(body.destination_yard_id ?? body.destinationYardId, "destinationYardId"),
          destinationSpotId: parseRequiredUuid(body.destination_spot_id ?? body.destinationSpotId, "destinationSpotId"),
        }
      : undefined;
    if (destination) await this.repository.checkYardTransferDestination(destination);
    // Veículo do sistema antigo: a varredura pode estar atrasada, e depois da saída ninguém lança mais. Processo comum: nada.
    // A conta vai até a hora do registro: data digitada no passado não apaga diária.
    const closing = await this.closeLegacyDailies(actor.tenantId, process.id, now, actor.userId);
    if (closing.hold) throw legacyConferencePendingError();
    if (closing.errors > 0) throw legacyDailiesUnpostableError(); // LEGACY_EXIT_CLOSE_DAILIES
    const refused: RefusedExitDebtInput = { tenantId: actor.tenantId, processId: process.id, actorId: actor.userId, occurredAt: now, includeRemoval: !isYardTransfer };
    try {
      if (destination) {
        const yardTransfer = await this.repository.startYardTransfer({
          ...destination,
          reason: draft.reason,
          authorization,
          confirmedDebtAmount: draft.confirmedDebtAmount,
          actorId: actor.userId,
          recordedAt: now,
        });
        if (yardTransfer.authorization.samePersonReason) {
          await this.notifySamePersonExit({
            tenantId: yardTransfer.tenantId,
            processId: yardTransfer.processId,
            exitId: yardTransfer.id,
            authorId: yardTransfer.createdBy,
            yardId: yardTransfer.fromYardId,
          });
        }
        return { yardTransfer };
      }
      const result = await this.repository.performOtherDestinationExit({
        tenantId: actor.tenantId,
        processId: process.id,
        destinationType: draft.destinationType,
        destinationRef: draft.destinationRef,
        exitAt: draft.exitAt,
        reason: draft.reason,
        authorization,
        confirmedDebtAmount: draft.confirmedDebtAmount,
        actorId: actor.userId,
        recordedAt: now,
      });
      // B-SAIDA-SEM-AUTORIZACAO (avisos) — mesma pessoa conferiu o antigo e autorizou: avisa os outros, nunca o autor.
      if (result.exit.authorization?.samePersonReason) {
        await this.notifySamePersonExit({ tenantId: actor.tenantId, processId: process.id, exitId: result.exit.id, authorId: actor.userId });
      }
      return result;
    } catch (error) {
      // Valor mudou na hora: o mesmo lançamento que a recusa por débito faz, para o extrato mostrar o valor novo.
      if (isExitDebtsUnsettled(error) || isExitDebtChanged(error)) await this.postRefusedExitDebt(refused); // REFUSED_DEBT_BECOMES_PAYABLE
      throw error;
    }
  }

  // Permissão, alcance e bloqueio de quem autoriza a saída: a gravação e a leitura das opções passam por aqui.
  private async processForAuthorizedExit(actor: ImpoundActorContext, processId: string): Promise<ImpoundProcess> {
    this.assertPermission(actor, "impound:transition", "exit_forbidden", "A saida para outro destino exige permissao de transicao.");
    const { process, scope } = await this.getWithScope(actor, processId);
    if (!canAccessRequiredYard(scope, process.yardId)) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    if (!actor.permissions.includes("release:approve")) throw exitAuthorizationRequired(); // EXIT_NEEDS_APPROVER
    await this.repository.assertNoActiveExitHold(actor.tenantId, process.id);
    return process;
  }

  // Quem autoriza a saída escolhe o pátio e a vaga sem precisar ler o cadastro de pátios. O destino não depende do alcance da
  // pessoa, como na gravação.
  async listYardTransferOptions(actor: ImpoundActorContext, processId: string): Promise<readonly YardTransferOption[]> {
    const process = await this.processForAuthorizedExit(actor, processId);
    assertYardTransferOrigin(process.status);
    if (!process.yardId) throw exitNotFound();
    return this.repository.listYardTransferOptions({ tenantId: actor.tenantId, processId: process.id, fromYardId: process.yardId });
  }

  // Quem alcança o pátio de DESTINO confere a placa e recebe; não precisa alcançar o de saída.
  async receiveYardTransfer(actor: ImpoundActorContext, processId: string, transferId: string, body: RawRecord): Promise<ReceivedYardTransfer> {
    this.assertPermission(actor, "impound:transition", "yard_transfer_forbidden", "Confirmar a chegada exige permissão de transição.");
    const target = await this.reachableYardTransfer(actor, processId, transferId, "toYardId");
    return this.repository.receiveYardTransfer({ ...target, ...parseReceiveYardTransferBody(body), actorId: actor.userId, occurredAt: new Date() });
  }

  // Desfazer a troca é de quem a autoriza, no pátio de SAÍDA: a custódia continua lá.
  async cancelYardTransfer(actor: ImpoundActorContext, processId: string, transferId: string, body: RawRecord): Promise<YardTransfer> {
    this.assertPermission(actor, "release:approve", "yard_transfer_forbidden", "Cancelar a troca de pátio exige permissão para autorizar.");
    const target = await this.reachableYardTransfer(actor, processId, transferId, "fromYardId");
    return this.repository.cancelYardTransfer({ ...target, ...parseCancelYardTransferBody(body), actorId: actor.userId, occurredAt: new Date() });
  }

  async listYardTransfersInTransit(actor: ImpoundActorContext, query: RawRecord): Promise<readonly YardTransferView[]> {
    this.assertPermission(actor, "impound:read", "yard_transfer_forbidden", "A leitura das trocas de pátio exige permissão.");
    if (query.status !== undefined && query.status !== "in_transit") {
      throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_field", "status aceita somente in_transit.", "status");
    }
    const scope = await this.resolveScope(actor);
    return this.repository.listYardTransfersInTransit({
      tenantId: actor.tenantId, ...(scope.organizationWide ? {} : { yardIds: [...scope.yardIds] }), // TRANSFER_LIST_SCOPE
    });
  }

  private async reachableYardTransfer(actor: ImpoundActorContext, processId: string, transferId: string, side: "fromYardId" | "toYardId") {
    const ids = { processId: parseRequiredUuid(processId, "processId"), transferId: parseRequiredUuid(transferId, "transferId") };
    const transfer = await this.repository.findYardTransfer(actor.tenantId, ids.processId, ids.transferId);
    if (!transfer || !canAccessRequiredYard(await this.resolveScope(actor), transfer[side])) throw exitNotFound();
    return { tenantId: actor.tenantId, ...ids };
  }

  // A recusa desfez o que a saída lançaria: aqui o que falta vira cobrança a pagar. Se falhar, a resposta segue sendo a recusa.
  private async postRefusedExitDebt(input: RefusedExitDebtInput): Promise<void> {
    try {
      await this.repository.postRefusedExitDebt(input);
    } catch (error) {
      const { createLogger } = await import("../../infra/logging/logger.js");
      createLogger().error(
        { tenantId: input.tenantId, processId: input.processId, err: error instanceof Error ? error.name : "error" },
        "impound.exit: a dívida da saída recusada não foi lançada",
      );
    }
  }

  // O ato já foi gravado. Até uma falha ao inicializar o aviso deve preservar a resposta da operação.
  private async notifySamePersonExit(input: ExitSamePersonNoticeInput): Promise<void> {
    try {
      if (this.samePersonNotice) {
        await this.samePersonNotice(input);
        return;
      }
      if (env.CORE_SAAS_PERSISTENCE !== "prisma") return;
      const { createExitSamePersonNotice, readYardApprovers } = await import("./impound-exit.notifications.js");
      const { prisma } = await import("../../database/prisma.js");
      const { createDefaultNotificationService } = await import("../notifications/notification.service.js");
      await createExitSamePersonNotice({ readAudience: readYardApprovers(prisma), notifications: createDefaultNotificationService })(input);
    } catch (error) {
      createNoticeLogger().error(
        { exitId: input.exitId, error: error instanceof Error ? error.name : "unknown" },
        "O aviso de autorização pela mesma pessoa não pôde ser iniciado; a operação vale.",
      );
    }
  }

  // B-LEG-M01-01b — saída judicial dedicada (irmã de exitToOtherDestination). A permissão é conferida AQUI
  // (autoridade final) além do middleware: release:process + impound:transition. O processo vem sob o escopo do
  // ator (404 cross-tenant/fora do recorte). As guardas de débito/origem e o snapshot vivem no ImpoundExitService;
  // a transação única (ato+status+evento+vaga+freeze+termo) no repositório. NÃO usa o consume padrão de release.
  async exitByCourtOrder(actor: ImpoundActorContext, processId: string, body: RawRecord): Promise<ImpoundProcessExitResult> {
    this.assertPermission(actor, "impound:transition", "exit_forbidden", "A saída judicial exige permissão de transição.");
    this.assertPermission(actor, "release:process", "judicial_exit_forbidden", "A saída judicial exige permissão de liberação.");
    const { process } = await this.getWithScope(actor, processId);
    const exitService = await this.judicialExitService();
    return exitService.exitByCourtOrder(actor, process, body);
  }

  private judicialExit?: ImpoundExitService;
  private async judicialExitService(): Promise<ImpoundExitService> {
    if (this.judicialExit) return this.judicialExit;
    const { createDefaultImpoundExitService } = await import("./impound.exit.service.js");
    this.judicialExit = await createDefaultImpoundExitService(this.repository);
    return this.judicialExit;
  }

  // ── B-LEG-M01-04a: restrições legais e perfil operacional ─────────────────────────────────────────────────
  // A7/§1.7 — a permissão é conferida AQUI (autoridade final), não só no middleware: chamada de serviço sem
  // HTTP passa pelo mesmo portão. O recorte (pátio/autoridade) e o tenant vêm das claims em getWithScope;
  // processo de outra organização devolve 404, nunca 403 (não vaza existência).

  // A5 — dossiê: processo + restrições + perfil operacional. caseNumber só aparece nesta superfície (A9/E6).
  async getDetail(actor: ImpoundActorContext, processId: string): Promise<ImpoundProcessDetail> {
    this.assertPermission(actor, "impound:read", "legal_read_forbidden", "A leitura do dossiê exige permissão.");
    const { process, scope } = await this.getWithScope(actor, processId);
    const [named, legalRestrictions, operationalProfile, [yardTransfer], activeAuctionEvent, place] = await Promise.all([
      this.withEntryBranchNames(actor.tenantId, process),
      this.repository.listLegalRestrictions(actor.tenantId, process.id),
      this.repository.getOperationalProfile(actor.tenantId, process.id),
      this.repository.listYardTransfersInTransit({ tenantId: actor.tenantId, processId: process.id }),
      this.repository.findActiveAuctionLot(actor.tenantId, process.id),
      this.repository.findProcessPlace(process),
    ]);
    return { process: named, place, legalRestrictions, operationalProfile, activeAuctionEvent, ...(yardTransfer ? { yardTransfer } : {}), ...(await this.exitView(actor, process)), ...(await this.receptionActionsView(actor, process, scope)) };
  }

  // A ficha indica quais atos pode oferecer. A escrita volta a conferir as condições vigentes.
  private async receptionActionsView(
    actor: ImpoundActorContext,
    process: ImpoundProcess,
    scope: EffectiveUserAccessScope,
  ): Promise<Pick<ImpoundProcessDetail, "canConfirmReceptionDocuments" | "canRegisterReceptionPending" | "canReceiveVehicle">> {
    if (process.status !== "RECEPTION") return {};
    const canConfirmReceptionDocuments = actor.permissions.includes("impound:receive")
      && canSeeOpenedProcess(scope, process)
      && isDistinctReceptionActor(await this.resolveReceptionDeliveredBy(process), actor.userId);
    const canRegisterReceptionPending = canConfirmReceptionDocuments
      && receptionPendingContext(process, scope) === "eligible";
    const canReceiveVehicle = canRegisterReceptionPending
      && actor.permissions.includes("impound:transition")
      && await this.resolveInspectionComplete(process)
      && await this.hasConfirmedReceptionDocuments(process, scope);
    return { canConfirmReceptionDocuments, canRegisterReceptionPending, canReceiveVehicle };
  }

  private async hasConfirmedReceptionDocuments(process: ImpoundProcess, scope: EffectiveUserAccessScope): Promise<boolean> {
    const documents = await this.repository.readReceptionDocuments({ tenantId: process.tenantId, processId: process.id, scope });
    return documents?.checkedAt != null;
  }

  // O que a ficha mostra da saída a quem a registra (documentos para escolher) e a quem já a vê (o ato gravado). O pátio
  // já foi conferido por `getWithScope`.
  private async exitView(actor: ImpoundActorContext, process: ImpoundProcess): Promise<Pick<ImpoundProcessDetail, "exitDocuments" | "exitAct">> {
    const can = (permission: string) => (actor.permissions as readonly string[]).includes(permission);
    const canOther = can("impound:transition") && can("release:approve");
    const canJudicial = can("impound:transition") && can("release:process");
    if (process.status === "ACTIVE_CUSTODY" || process.status === "JUDICIAL_HOLD") {
      return canOther || canJudicial ? { exitDocuments: await this.listExitDocuments(actor.tenantId, process.id) } : {};
    }
    if (process.status !== "RELEASED_BY_COURT" && process.status !== "TRANSFERRED_OUT") return {};
    if (!canOther && !canJudicial && !can("impound:read_judicial_removals")) return {};
    const exit = await this.repository.findExitSummary(actor.tenantId, process.id);
    if (!exit) return {};
    const visible = exit.kind === "JUDICIAL" ? canJudicial || can("impound:read_judicial_removals") : canOther;
    if (!visible) return {};
    const documentId = exit.orderDocumentId ?? exit.authorizationDocumentId;
    const document = documentId ? await this.resolveExitDocument(actor.tenantId, process.id, documentId) : undefined;
    return { exitAct: { ...exit, document } };
  }

  private async listExitDocuments(tenantId: string, processId: string): Promise<readonly ExitDocumentEntry[]> {
    const { createDefaultAttachmentService } = await import("../attachments/attachment.service.js");
    return (await createDefaultAttachmentService()).listExitDocuments(tenantId, processId);
  }

  private async resolveExitDocument(tenantId: string, processId: string, documentId: string): Promise<ExitDocumentEntry | undefined> {
    const { createDefaultAttachmentService } = await import("../attachments/attachment.service.js");
    return (await createDefaultAttachmentService()).resolveExitDocument(tenantId, processId, documentId);
  }

  async listLegalRestrictions(actor: ImpoundActorContext, processId: string): Promise<readonly ProcessLegalRestriction[]> {
    this.assertPermission(actor, "impound:read", "legal_read_forbidden", "A leitura das restrições exige permissão.");
    const { process } = await this.getWithScope(actor, processId);
    return this.repository.listLegalRestrictions(actor.tenantId, process.id);
  }

  // A10/T-23 — registrar ou encerrar restrição NÃO toca status, arestas da FSM nem liberação (P-D6 = A:
  // restrição legal é só ALERTA; JUDICIAL_HOLD continua sendo a única trava existente).
  async createLegalRestriction(actor: ImpoundActorContext, processId: string, body: RawRecord): Promise<ProcessLegalRestriction> {
    this.assertPermission(actor, "impound:update", "legal_write_forbidden", "O registro de restrição legal exige permissão.");
    const { process } = await this.getWithScope(actor, processId);
    // E4/A16 — origin=EXTERNAL_LOOKUP é recusado aqui, com ou sem HTTP: só o adaptador interno do bloco 13 a cria.
    const draft = parseLegalRestrictionCreate(body);
    return this.repository.createLegalRestriction({
      tenantId: actor.tenantId,
      processId: process.id,
      ...draft,
      createdBy: actor.userId,
    });
  }

  async updateLegalRestriction(
    actor: ImpoundActorContext,
    processId: string,
    restrictionId: string,
    body: RawRecord,
  ): Promise<ProcessLegalRestriction> {
    this.assertPermission(actor, "impound:update", "legal_write_forbidden", "A baixa de restrição legal exige permissão.");
    const { process } = await this.getWithScope(actor, processId);
    const draft = parseLegalRestrictionUpdate(body);
    const updated = await this.repository.updateLegalRestriction({
      tenantId: actor.tenantId,
      processId: process.id,
      restrictionId: parseRequiredUuid(restrictionId, "restrictionId"),
      ...draft,
      updatedBy: actor.userId,
    });
    if (!updated) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "restriction_not_found", "A restrição não foi encontrada.");
    }
    return updated;
  }

  // §1.1 — perfil operacional: km CALCULADO da remoção e tipo de plataforma do guincho. `declared_vehicle_value`
  // é somente leitura nesta superfície (a coluna existe para a carga do M14) e não toca cobrança.
  async updateOperationalProfile(
    actor: ImpoundActorContext,
    processId: string,
    body: RawRecord,
  ): Promise<ProcessOperationalProfile> {
    this.assertPermission(actor, "impound:update", "profile_write_forbidden", "A atualização do perfil operacional exige permissão.");
    const { process } = await this.getWithScope(actor, processId);
    const draft = parseOperationalProfileBody(body);
    return this.repository.upsertOperationalProfile({
      tenantId: actor.tenantId,
      processId: process.id,
      ...draft,
      updatedBy: actor.userId,
    });
  }

  private assertPermission(actor: ImpoundActorContext, permission: string, reason: string, message: string): void {
    if (!actor.permissions.includes(permission as ImpoundActorContext["permissions"][number])) {
      throw new ImpoundError(403, "IMPOUND_FORBIDDEN", reason, message);
    }
  }

  // ── PR-06: vistoria de recepção (I3 / art. 9º I / art. 14) ────────────────────────────────────────────────
  // I3 REAL: computa a completude da vistoria do processo (dados mínimos + completed_at marcado + todos os
  // conjuntos obrigatórios do PERFIL com ≥1 foto). Fonte única da guarda RECEPTION→ACTIVE_CUSTODY.
  private async resolveInspectionComplete(process: ImpoundProcess): Promise<boolean> {
    const state = await this.repository.getIntakeState(process.tenantId, process.id);
    if (!state) return false;
    const requiredSets = resolveRequiredPhotoSets(state.profileRequiredSets, state.vehicleInspectionType);
    return isIntakeComplete(state.inspection, state.storedSets, requiredSets);
  }

  async getInspection(actor: ImpoundActorContext, processId: string): Promise<InspectionView> {
    const process = await this.get(actor, processId);
    const state = await this.repository.getIntakeState(actor.tenantId, process.id);
    if (!state?.inspection) {
      throw new ImpoundError(404, "IMPOUND_INSPECTION_NOT_FOUND", "inspection_not_found", "No intake inspection registered for this process.");
    }
    const photos = await this.repository.listInspectionPhotos(actor.tenantId, state.inspection.id);
    const requiredSets = resolveRequiredPhotoSets(state.profileRequiredSets, state.vehicleInspectionType);
    return {
      inspection: state.inspection,
      photos,
      requiredSets,
      complete: isIntakeComplete(state.inspection, state.storedSets, requiredSets),
    };
  }

  // Registra/atualiza a vistoria (dados mínimos art. 14 §1º). Idempotente por processo (@@unique tenant+process).
  // Ω-VID PR-05 FIX-JUNTA (D-Ω-VID-05-SEED): se o operador CONFIRMA a placa aqui (a vistoria é a fonte de verdade
  // da identidade — D-Ω5P-REC-10), o repositório RE-RESOLVE e RE-APONTA ImpoundProcess.identity_id para a
  // identidade CORRETA dessa placa — SPLITANDO a colisão-por-reuso que o sweep possa ter semeado (placa da OS
  // digitada errada casando o plate_key de OUTRO veículo). Metadado do agregado, fora da FSM/hash-chain.
  async saveInspection(actor: ImpoundActorContext, processId: string, body: RawRecord): Promise<IntakeInspection> {
    const process = await this.get(actor, processId);
    assertNoSealWrite(body);
    // B-LEG-M10-04b — ramo estreito do guincho: valida as chaves nominais ANTES dos parsers e da
    // reconciliação de placa. O ramo com impound:inspect preserva os parsers e a reconciliação atuais.
    const narrowEntryBranch = actor.permissions.includes("impound:record_entry_inspection");
    if (narrowEntryBranch) {
      assertNarrowEntryDraftBody(body);
      const requestedStageRaw = body.stage ?? body.phase;
      const requestedStage = typeof requestedStageRaw === "string" ? requestedStageRaw.trim().toUpperCase() : undefined;
      const acceptsEntryStage = requestedStage === undefined || requestedStage === "ENTRY";
      if (!acceptsEntryStage) {
        throw new ImpoundError(400, "IMPOUND_INVALID", "entry_stage_not_allowed", "O canal estreito de entrada só aceita a fase ENTRY.");
      }
    }
    const expectedDraftRevisionRaw = body.expected_draft_revision ?? body.expectedDraftRevision;
    const expectedDraftRevision = typeof expectedDraftRevisionRaw === "string" ? expectedDraftRevisionRaw : undefined;
    const enforceDraftRevision = narrowEntryBranch || expectedDraftRevision !== undefined;
    // B-LEG-M02-10b (A-06) — a vistoria CONCLUÍDA é prova: o PUT não a sobrescreve. A correção é por versão
    // nova, com motivo (POST .../inspection/versions). Recusa ANTES de qualquer gravação.
    const existing = await this.repository.findInspectionByProcess(actor.tenantId, process.id);
    if (existing?.completedAt) {
      throw new ImpoundError(
        409,
        "IMPOUND_INSPECTION_COMPLETED",
        "inspection_already_completed",
        "A vistoria já foi concluída; a correção é feita por uma versão nova, com motivo.",
      );
    }
    const inspectedAtRaw = body.inspected_at ?? body.inspectedAt;
    const inspectedAt =
      inspectedAtRaw === undefined || inspectedAtRaw === null || inspectedAtRaw === "" ? undefined : parseInspectedAt(inspectedAtRaw);
    return this.repository.upsertInspection({
      tenantId: actor.tenantId,
      processId: process.id,
      inspectedAt,
      agentName: nullableString(body.agent_name ?? body.agentName, 160),
      bodyworkState: nullableString(body.bodywork_state ?? body.bodyworkState, 500),
      paintState: nullableString(body.paint_state ?? body.paintState, 500),
      tiresState: nullableString(body.tires_state ?? body.tiresState, 500),
      internalObjects: nullableString(body.internal_objects ?? body.internalObjects, 2000),
      missingEquipment: nullableString(body.missing_equipment ?? body.missingEquipment, 2000),
      odometerKm: parseNullableOdometer(body.odometer_km ?? body.odometerKm),
      // B-LEG-M02-13a — Ficha de Avaliação (6 campos opcionais; snake_case com fallback camelCase).
      doorCount: parseNullableDoorCount(body.door_count ?? body.doorCount),
      manufactureYear: parseNullableManufactureYear(body.manufacture_year ?? body.manufactureYear),
      plateCondition: parseNullablePlateCondition(body.plate_condition ?? body.plateCondition),
      fuelType: parseNullableFuelType(body.fuel_type ?? body.fuelType),
      fuelQuantity: parseNullableFuelQuantity(body.fuel_quantity ?? body.fuelQuantity),
      hasKey: parseNullableHasKey(body.has_key ?? body.hasKey),
      observations: nullableString(body.observations, 2000),
      signerName: nullableString(body.signer_name ?? body.signerName, 160),
      signatureStatus: parseSignatureStatus(body.signature_status ?? body.signatureStatus),
      signedAt: parseNullableDate(body.signed_at ?? body.signedAt, "signed_at"),
      confirmedPlateKey: parseConfirmedPlateKey(body),
      expectedDraftRevision: enforceDraftRevision ? expectedDraftRevision : undefined,
      actorId: actor.userId,
    });
  }

  // B-LEG-M02-10b — correção da vistoria CONCLUÍDA por versão nova (A-06/A-07). Exige `impound:inspect`
  // (gestão + admins; o campo nunca — Q6=A) também aqui, além da rota: o serviço bloqueia chamada direta sem
  // a permissão (A-02). Processo fora da organização/filial do ator = 404 uniforme (`this.get`). O motivo é
  // obrigatório (5–500); `expected_version` é a versão vigente que o cliente viu (trava otimista).
  async correctInspection(actor: ImpoundActorContext, processId: string, body: RawRecord): Promise<CorrectInspectionVersionResult> {
    this.assertPermission(actor, "impound:inspect", "inspection_correction_forbidden", "A correção da vistoria exige permissão de vistoria.");
    const process = await this.get(actor, processId);
    assertNoSealWrite(body);
    assertNoPlateConfirmationInCorrection(body);
    const reason = parseInspectionCorrectionReason(body.reason);
    const expectedVersion = parseExpectedInspectionVersion(body.expected_version ?? body.expectedVersion);
    const patch = parseInspectionCorrectionPatch(body);
    return this.repository.correctInspectionVersion({
      tenantId: actor.tenantId,
      processId: process.id,
      expectedVersion,
      reason,
      patch,
      actorId: actor.userId,
      occurredAt: new Date(),
    });
  }

  // B-LEG-M02-10b — histórico da vistoria: as versões gravadas, em ordem, e a versão vigente. Antes da primeira
  // correção a lista vem vazia e a vigente é a 1 (o laudo da projeção, lido em GET .../inspection).
  async listInspectionVersions(
    actor: ImpoundActorContext,
    processId: string,
  ): Promise<{ readonly currentVersion: number; readonly items: readonly IntakeInspectionVersion[] }> {
    this.assertPermission(actor, "impound:read", "inspection_versions_forbidden", "A leitura do histórico da vistoria exige permissão.");
    const process = await this.get(actor, processId);
    const inspection = await this.repository.findInspectionByProcess(actor.tenantId, process.id);
    if (!inspection) {
      throw new ImpoundError(404, "IMPOUND_INSPECTION_NOT_FOUND", "inspection_not_found", "No intake inspection registered for this process.");
    }
    const items = await this.repository.listInspectionVersions(actor.tenantId, process.id);
    return { currentVersion: items.at(-1)?.version ?? 1, items };
  }

  // Anexa 1 arquivo verificado à etapa/posição da vistoria. O cliente nunca fornece file_url/storage_key:
  // os bytes passam pelo gate único (sniff→AV), depois pelo storage tenant-scoped e só então viram Attachment.
  async addInspectionPhoto(actor: ImpoundActorContext, processId: string, upload: AttachmentUpload): Promise<InspectionPhoto> {
    const process = await this.get(actor, processId);
    const inspection = await this.repository.findInspectionByProcess(actor.tenantId, process.id);
    if (!inspection) {
      throw new ImpoundError(409, "IMPOUND_INSPECTION_REQUIRED", "inspection_required", "Register the intake inspection before attaching photos.");
    }
    const stage = parsePhotoStage(upload.stage);
    const mayUploadStage = actor.permissions.includes("impound:inspect")
      || (stage === "DOCUMENTS" && actor.permissions.includes("impound:photos_upload_documents"))
      || (stage === "REPAIRS" && actor.permissions.includes("impound:photos_upload_repairs"))
      || canRecordEntryPhoto(actor.permissions, stage);
    if (!mayUploadStage) {
      throw new ImpoundError(403, "IMPOUND_PHOTO_FORBIDDEN", "forbidden", "Você não tem permissão para enviar fotos.");
    }
    const position = parsePhotoPosition(stage, upload.position);
    // B-LEG-M10-04b — replay-safe: chave durável do usuário + ação; vazio ou acima do limite falha ANTES do
    // storage. Replay igual devolve o mesmo DTO sem nova escrita; mesmo chave/conteúdo distinto = 409.
    const normalizedClientActionId = upload.clientActionId === undefined ? undefined : upload.clientActionId.trim();
    if (normalizedClientActionId !== undefined && (normalizedClientActionId.length === 0 || normalizedClientActionId.length > 128)) {
      throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_client_action_id", "client_action_id deve ter entre 1 e 128 caracteres.");
    }
    const clientActionKey = normalizedClientActionId === undefined
      ? undefined
      : yardSyncClientRunKey(actor.userId, normalizedClientActionId);
    const uploadFingerprint = createHash("sha256").update(upload.file.buffer).digest("hex");
    if (clientActionKey) {
      const existing = await this.repository.findInspectionPhotoByClientActionKey(actor.tenantId, inspection.id, clientActionKey);
      if (existing) {
        const sameFingerprint = existing.stage === stage
          && existing.position === position
          && existing.checksumSha256 === uploadFingerprint
          && existing.sizeBytes === upload.file.sizeBytes;
        if (sameFingerprint) {
          return {
            id: existing.id,
            stage: existing.stage,
            position: existing.position,
            status: existing.status,
            createdAt: existing.createdAt,
            duplicate: true,
          };
        }
        throw new ImpoundError(409, "IMPOUND_PHOTO_CONFLICT", "photo_replay_conflict", "Mesma ação com conteúdo diferente; repita a captura com uma nova chave.");
      }
    }
    let repairPresentation: { readonly id: string; readonly releaseId: string } | undefined;
    if (stage === "REPAIRS") {
      const presentationId = upload.presentationId
        ? parseRequiredUuid(upload.presentationId, "presentationId")
        : undefined;
      if (!presentationId) {
        throw new ImpoundError(400, "IMPOUND_REPAIR_PRESENTATION_REQUIRED", "repair_presentation_required", "Repair photos require a presentation obligation.");
      }
      if (!this.repairPresentations) {
        throw new ImpoundError(503, "IMPOUND_REPAIR_PRESENTATION_UNAVAILABLE", "repair_presentation_unavailable", "Repair presentation validation is unavailable.");
      }
      const linked = await this.repairPresentations.findById(actor.tenantId, process.id, presentationId);
      if (!linked) {
        throw new ImpoundError(404, "IMPOUND_REPAIR_PRESENTATION_NOT_FOUND", "repair_presentation_not_found", "Repair presentation was not found.");
      }
      if (linked.presentedAt || linked.voidedAt) {
        throw new ImpoundError(409, "IMPOUND_REPAIR_PRESENTATION_CLOSED", "repair_presentation_closed", "Repair photos can only be added to an open presentation obligation.");
      }
      repairPresentation = { id: presentationId, releaseId: linked.releaseId };
    } else if (upload.presentationId) {
      throw new ImpoundError(400, "IMPOUND_REPAIR_PRESENTATION_INVALID", "presentation_not_allowed", "presentationId is only allowed for repair photos.");
    }
    const verification = await verifyUploadContent({
      via: "V7",
      buffer: upload.file.buffer,
      declaredMimeType: upload.file.mimeType,
      allowedMimeTypes: readChecklistStorageConfig().allowedMimeTypes.filter(
        (mime) => (stage !== "ENTRY" && stage !== "REPAIRS") || mime.startsWith("image/"),
      ),
      scan: {
        tenantId: actor.tenantId,
        evidenceId: inspection.id,
        clientEvidenceId: upload.clientActionId ?? "",
      },
    }).catch((error: unknown) => {
      throw toImpoundPhotoGateError(error);
    });
    const stored = await saveAttachmentFile({
      tenantId: actor.tenantId,
      entityType: "impound_intake_inspection",
      entityId: inspection.id,
      upload: upload.file,
      verification,
    });
    try {
      const { photo } = await this.repository.addInspectionPhoto({
        tenantId: actor.tenantId,
        processId: process.id,
        inspectionId: inspection.id,
        stage,
        position,
        presentationId: repairPresentation?.id,
        releaseId: repairPresentation?.releaseId,
        fileUrl: stored.fileUrl,
        fileName: stored.fileName,
        contentType: stored.contentType,
        sizeBytes: stored.sizeBytes,
        checksumSha256: stored.checksum,
        storageProvider: stored.storageProvider,
        storageKey: stored.storageKey,
        clientActionId: clientActionKey,
        actorId: actor.userId,
        occurredAt: new Date(),
      });
      return photo;
    } catch (error) {
      await deleteStoredAttachmentFile(stored.storageKey, stored.storageProvider);
      throw error;
    }
  }

  async listRepairPhotos(
    actor: ImpoundActorContext,
    processId: string,
    presentationId: string,
    includeInvalidated = false,
  ): Promise<readonly InspectionPhoto[]> {
    const process = await this.get(actor, processId);
    const inspection = await this.repository.findInspectionByProcess(actor.tenantId, process.id);
    if (!inspection) {
      throw new ImpoundError(404, "IMPOUND_INSPECTION_NOT_FOUND", "inspection_not_found", "Intake inspection was not found for this process.");
    }
    const parsedPresentationId = parseRequiredUuid(presentationId, "presentationId");
    if (!this.repairPresentations || !await this.repairPresentations.findById(actor.tenantId, process.id, parsedPresentationId)) {
      throw new ImpoundError(404, "IMPOUND_REPAIR_PRESENTATION_NOT_FOUND", "repair_presentation_not_found", "Repair presentation was not found.");
    }
    return this.repository.listRepairPhotos(actor.tenantId, inspection.id, parsedPresentationId, includeInvalidated);
  }

  async getInspectionPhotoDownload(
    actor: ImpoundActorContext,
    processId: string,
    attachmentId: string,
    includeInvalidated = true,
  ): Promise<AttachmentDownload> {
    const process = await this.get(actor, processId);
    const attachment = await this.repository.getInspectionPhotoAttachment(
      actor.tenantId,
      process.id,
      parseRequiredUuid(attachmentId, "attachmentId"),
      includeInvalidated, // O console inclui a prova histórica; o portal pede apenas fotos válidas.
    );
    if (!attachment) {
      throw new ImpoundError(404, "IMPOUND_PHOTO_NOT_FOUND", "photo_not_found", "Inspection photo was not found.");
    }
    return resolveStoredAttachmentDownload(attachment);
  }

  // vfd-013 (D-MIG-FOTO-INVALIDA-NAO-APAGA) — invalida foto com motivo OBRIGATÓRIO; NUNCA apaga. A foto sai
  // da contagem e da galeria principal (status=invalidated) e segue no histórico com autor/data/motivo.
  async invalidateInspectionPhoto(actor: ImpoundActorContext, processId: string, photoId: string, body: RawRecord): Promise<InspectionPhoto> {
    const process = await this.get(actor, processId);
    const reason = assertNonEmptyString(body.reason, "reason", 500);
    const inspection = await this.repository.findInspectionByProcess(actor.tenantId, process.id);
    if (!inspection) {
      throw new ImpoundError(404, "IMPOUND_INSPECTION_NOT_FOUND", "inspection_not_found", "No intake inspection registered for this process.");
    }
    const result = await this.repository.invalidateInspectionPhoto({
      tenantId: actor.tenantId,
      processId: process.id,
      inspectionId: inspection.id,
      attachmentId: parseRequiredUuid(photoId, "photoId"),
      reason,
      actorId: actor.userId,
      occurredAt: new Date(),
    });
    return result.photo;
  }

  // Histórico de fotos (stored + invalidated) — a foto invalidada segue visível, com motivo/autor/data.
  async listInspectionPhotosHistory(actor: ImpoundActorContext, processId: string): Promise<readonly InspectionPhoto[]> {
    const process = await this.get(actor, processId);
    const inspection = await this.repository.findInspectionByProcess(actor.tenantId, process.id);
    if (!inspection) {
      throw new ImpoundError(404, "IMPOUND_INSPECTION_NOT_FOUND", "inspection_not_found", "No intake inspection registered for this process.");
    }
    return this.repository.listInspectionPhotosHistory(actor.tenantId, inspection.id);
  }

  // Marca a vistoria completa → valida completude (dados mínimos + conjuntos obrigatórios) ANTES + encadeia
  // INSPECTION. Depois disto a guarda I3 (RECEPTION→ACTIVE_CUSTODY) passa (defense-in-depth: a guarda re-checa).
  async completeInspection(actor: ImpoundActorContext, processId: string): Promise<IntakeInspection> {
    const process = await this.get(actor, processId);
    const state = await this.repository.getIntakeState(actor.tenantId, process.id);
    if (!state?.inspection) {
      throw new ImpoundError(404, "IMPOUND_INSPECTION_NOT_FOUND", "inspection_not_found", "No intake inspection registered for this process.");
    }
    const requiredSets = resolveRequiredPhotoSets(state.profileRequiredSets, state.vehicleInspectionType);
    const gaps = intakeCompletenessGaps(state.inspection, state.storedSets, requiredSets);
    if (gaps.length > 0) {
      throw new ImpoundError(
        409,
        "IMPOUND_GUARD_FAILED",
        "reception_inspection_incomplete",
        `Reception inspection is incomplete: ${gaps.join(", ")}.`,
      );
    }
    const { inspection } = await this.repository.completeInspection({
      tenantId: actor.tenantId,
      processId: process.id,
      actorId: actor.userId,
      occurredAt: new Date(),
    });
    return inspection;
  }

  // ── PR-06: ocupação ATÔMICA (I1 real, 1 tx cross-módulo) ──────────────────────────────────────────────────
  // assignSpot — aloca a vaga + seta yard_id + encadeia SPOT_ASSIGNED numa ÚNICA tx (repositório). Falha de
  // qualquer passo → rollback de tudo (sem vaga órfã; elimina o vacate compensatório do PR-05).
  async assignSpot(actor: ImpoundActorContext, processId: string, body: RawRecord): Promise<ImpoundProcess> {
    const { process, scope } = await this.getWithScope(actor, processId);
    const spotId = parseRequiredUuid(body.spot_id ?? body.spotId, "spotId");
    await this.assertSpotAccess(actor.tenantId, scope, spotId);
    return this.repository.assignSpotAtomic({
      tenantId: actor.tenantId,
      processId: process.id,
      spotId,
      actorId: actor.userId,
      occurredAt: new Date(),
    });
  }

  async vacateSpot(actor: ImpoundActorContext, processId: string, body: RawRecord): Promise<ImpoundProcess> {
    const { process, scope } = await this.getWithScope(actor, processId);
    const spotId = parseRequiredUuid(body.spot_id ?? body.spotId, "spotId");
    await this.assertSpotAccess(actor.tenantId, scope, spotId);
    return this.repository.vacateSpotAtomic({
      tenantId: actor.tenantId,
      processId: process.id,
      spotId,
      actorId: actor.userId,
      occurredAt: new Date(),
    });
  }

  async moveSpot(actor: ImpoundActorContext, processId: string, body: RawRecord): Promise<ImpoundProcess> {
    const { process, scope } = await this.getWithScope(actor, processId);
    const fromSpotId = parseRequiredUuid(body.from_spot_id ?? body.fromSpotId, "fromSpotId");
    const toSpotId = parseRequiredUuid(body.to_spot_id ?? body.toSpotId, "toSpotId");
    await this.assertSpotAccess(actor.tenantId, scope, fromSpotId);
    await this.assertSpotAccess(actor.tenantId, scope, toSpotId);
    return this.repository.moveSpotAtomic({
      tenantId: actor.tenantId,
      processId: process.id,
      fromSpotId,
      toSpotId,
      actorId: actor.userId,
      occurredAt: new Date(),
    });
  }

  private async assertSpotAccess(
    tenantId: string,
    scope: EffectiveUserAccessScope,
    spotId: string,
  ): Promise<void> {
    const spotScope = await this.repository.findSpotAccessScope(tenantId, spotId);
    if (!spotScope || !canAccessScopedResource(scope, spotScope)) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
  }

  // Verificação da cadeia (I2) — GET /impound-processes/:id/verify. Lê head/events/anchors num ÚNICO snapshot
  // REPEATABLE READ (verify-snapshot D-Ω5P-REC-07) → sem count_/cross_anchor_mismatch transitório sob append
  // concorrente. Recomputa do GENESIS, confronta a âncora do agregado E reconcilia o cross-anchor do audit_logs.
  async verify(actor: ImpoundActorContext, processId: string): Promise<VerifyChainResult> {
    const normalizedId = parseRequiredUuid(processId, "processId");
    await this.get(actor, normalizedId);
    const snapshot = await this.repository.readChainSnapshot(actor.tenantId, normalizedId);
    if (!snapshot) {
      throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
    }
    return verifyChain({
      tenantId: actor.tenantId,
      processId: normalizedId,
      events: snapshot.events,
      head: snapshot.head,
      crossAnchors: snapshot.crossAnchors,
    });
  }

  async auctionFunnel(actor: ImpoundActorContext): Promise<AuctionFunnelResult> {
    const scope = await this.resolveScope(actor);
    const restriction = this.scopeRestriction(scope);
    const stages = [];
    let total = 0;
    for (const status of AUCTION_FUNNEL_STATUSES) {
      const page = await this.repository.listProcesses({ tenantId: actor.tenantId, statuses: [status], ...restriction, includeListColumns: false, limit: 1, offset: 0 });
      const count = page.total;
      stages.push({ status, count });
      total += count;
    }
    const eligible = await this.repository.listProcesses({ tenantId: actor.tenantId, statuses: ["AUCTION_ELIGIBLE"], withoutActiveAuctionLot: true, ...restriction, includeListColumns: false, limit: 1, offset: 0 });
    const byVehicleType = await this.repository.countAuctionEligibleWithoutLotByVehicleType({ tenantId: actor.tenantId, statuses: ["AUCTION_ELIGIBLE"], withoutActiveAuctionLot: true, ...restriction, includeListColumns: false, limit: 1, offset: 0 });
    return { stages, total, eligible_without_lot: { total: eligible.total, by_vehicle_type: byVehicleType.map(({ vehicleTypeId, name, count }) => ({ vehicle_type_id: vehicleTypeId, name, count })) } };
  }

  private scopeRestriction(scope: EffectiveUserAccessScope) {
    return scope.organizationWide ? {} : { allowedBranchIds: [...scope.branchIds], allowedYardIds: [...scope.yardIds], allowedProfileIds: [...scope.authorityIds] };
  }
}

// Type-only usage of a parser to satisfy lint on rare code paths (plate patch normalization).
function normalizePlatePatch(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  return parsePlate(value) ?? null;
}

function normalizeChassisPatch(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  return parseChassis(value) ?? null;
}

function normalizeRenavamPatch(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  return parseRenavam(value) ?? null;
}

function parseNullableUuid(value: unknown, field: string): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  return parseOptionalUuid(value, field) ?? null;
}

// `null` explícito retira o vínculo; `??` o confundiria com campo ausente.
function patchValue(body: RawRecord, snake: string, camel: string): unknown {
  return Object.prototype.hasOwnProperty.call(body, snake) ? body[snake] : body[camel];
}

function changedPatchFields(
  current: ImpoundProcess,
  patch: Readonly<Record<string, string | number | Date | null | undefined>>,
): string[] {
  return Object.entries(patch)
    .filter(([field, value]) => {
      if (value === undefined) return false;
      const previous = (current as unknown as Record<string, unknown>)[field];
      if (value instanceof Date && previous instanceof Date) return value.getTime() !== previous.getTime();
      return previous !== (value ?? undefined);
    })
    .map(([field]) => field)
    .sort();
}

function parseEntryDatePatch(value: unknown): Date | undefined {
  if (value === undefined) return undefined;
  const parsed = parseOptionalDate(value, "enteredAt");
  if (!parsed) throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_date", "enteredAt must be a valid date.");
  return parsed;
}

function optionalPostalCode(value: unknown): string | undefined {
  const normalized = optionalString(value, 9)?.replace(/\D/g, "");
  if (normalized === undefined) return undefined;
  if (!/^\d{8}$/.test(normalized)) throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_postal_code", "CEP deve ter 8 dígitos.");
  return normalized;
}

function nullablePostalCode(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  return optionalPostalCode(value) ?? null;
}

function optionalState(value: unknown): string | undefined {
  const normalized = optionalString(value, 2)?.toUpperCase();
  if (normalized === undefined) return undefined;
  if (!/^[A-Z]{2}$/.test(normalized)) throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_state", "UF deve ter 2 letras.");
  return normalized;
}

function nullableState(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  return optionalState(value) ?? null;
}

function optionalIbge(value: unknown): string | undefined {
  const normalized = optionalString(value, 7);
  if (normalized === undefined) return undefined;
  if (!/^\d{7}$/.test(normalized)) throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_ibge", "IBGE deve ter 7 dígitos.");
  return normalized;
}

function nullableIbge(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  return optionalIbge(value) ?? null;
}

// Ω-VID PR-05 FIX-JUNTA (D-Ω-VID-05-SEED) — a placa CONFIRMADA na vistoria de recepção (o fiscal lê a placa do
// veículo físico). Aceita os aliases usuais do body; normaliza para plate_key (maiúsculas + só alfanumérico,
// mesma chave do backfill/sweep). Sem placa confirmada (ausente/vazia/lixo → "") ⇒ undefined (nenhuma
// reconciliação). Deliberadamente NÃO aplica o guard estrito de 7 alfanuméricos do seed-time: a vistoria é a
// garantia de convergência eventual e deve corrigir INDEPENDENTE do guard (BAIXA da junta — ver D-record).
function parseConfirmedPlateKey(body: RawRecord): string | undefined {
  const confirmed = parsePlate(body.confirmed_plate ?? body.confirmedPlate ?? body.vehicle_plate ?? body.vehiclePlate ?? body.plate);
  if (!confirmed) return undefined;
  const plateKey = normalizePlateKey(confirmed);
  return plateKey.length > 0 ? plateKey : undefined;
}

// B-LEG-M02-10b — campos corrigíveis do laudo, com os MESMOS parsers do PUT. Pelo menos um campo tem de vir:
// correção sem mudança declarada não é correção.
function parseInspectionCorrectionPatch(body: RawRecord): InspectionCorrectionPatch {
  // `null` explícito LIMPA o campo (mesma semântica do PUT); por isso a leitura não usa `??`, que trataria o
  // null do nome snake_case como ausente e cairia no camelCase.
  const field = (snake: string, camel: string): unknown => (Object.prototype.hasOwnProperty.call(body, snake) ? body[snake] : body[camel]);
  const inspectedAtRaw = field("inspected_at", "inspectedAt");
  const patch: InspectionCorrectionPatch = {
    inspectedAt:
      inspectedAtRaw === undefined || inspectedAtRaw === null || inspectedAtRaw === "" ? undefined : parseInspectedAt(inspectedAtRaw),
    agentName: nullableString(field("agent_name", "agentName"), 160),
    bodyworkState: nullableString(field("bodywork_state", "bodyworkState"), 500),
    paintState: nullableString(field("paint_state", "paintState"), 500),
    tiresState: nullableString(field("tires_state", "tiresState"), 500),
    internalObjects: nullableString(field("internal_objects", "internalObjects"), 2000),
    missingEquipment: nullableString(field("missing_equipment", "missingEquipment"), 2000),
    odometerKm: parseNullableOdometer(field("odometer_km", "odometerKm")),
    // B-LEG-M02-13a — Ficha de Avaliação, corrigível por versão nova (mesma semântica PATCH).
    doorCount: parseNullableDoorCount(field("door_count", "doorCount")),
    manufactureYear: parseNullableManufactureYear(field("manufacture_year", "manufactureYear")),
    plateCondition: parseNullablePlateCondition(field("plate_condition", "plateCondition")),
    fuelType: parseNullableFuelType(field("fuel_type", "fuelType")),
    fuelQuantity: parseNullableFuelQuantity(field("fuel_quantity", "fuelQuantity")),
    hasKey: parseNullableHasKey(field("has_key", "hasKey")),
    observations: nullableString(body.observations, 2000),
    signerName: nullableString(field("signer_name", "signerName"), 160),
    signatureStatus: parseSignatureStatus(field("signature_status", "signatureStatus")),
    signedAt: parseNullableDate(field("signed_at", "signedAt"), "signed_at"),
  };
  if (Object.values(patch).every((value) => value === undefined)) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "inspection_correction_empty", "Informe ao menos um campo da vistoria a corrigir.");
  }
  return patch;
}

function parseExpectedInspectionVersion(value: unknown): number {
  const parsed = typeof value === "string" && /^[0-9]+$/.test(value.trim()) ? Number(value.trim()) : value;
  if (typeof parsed !== "number" || !Number.isInteger(parsed) || parsed < 1) {
    throw new ImpoundError(
      400,
      "IMPOUND_INVALID",
      "inspection_expected_version_required",
      "Informe a versão vigente da vistoria (expected_version) que está sendo corrigida.",
      "expected_version",
    );
  }
  return parsed;
}

// A confirmação de placa (reconciliação de identidade do veículo) é ato do PUT da vistoria aberta; a correção
// não a faz. Recusada com 400 em vez de ignorada em silêncio.
function assertNoPlateConfirmationInCorrection(body: RawRecord): void {
  const keys = ["confirmed_plate", "confirmedPlate", "vehicle_plate", "vehiclePlate", "plate"];
  if (keys.some((key) => body[key] !== undefined && body[key] !== null && body[key] !== "")) {
    throw new ImpoundError(
      400,
      "IMPOUND_INVALID",
      "inspection_correction_field_not_allowed",
      "A correção da vistoria não confirma placa; isso é feito na vistoria aberta.",
    );
  }
}
// ── runtime (env-gate memory×prisma), espelha yard/jurisdiction ─────────────────────────────────────────────
// O repo de memória recebe o repo de PÁTIO de memória (mesmo singleton do OccupancyService de memória) → a
// alocação atômica (assignSpotAtomic) compõe yard+impound de forma consistente nos testes InMemory.
const memoryRepository = new InMemoryImpoundRepository(getMemoryYardRepositoryForTests());
let defaultImpoundServicePromise: Promise<ImpoundService> | undefined;

export function createMemoryImpoundService(occupancy?: OccupancyService): ImpoundService {
  return new ImpoundService(memoryRepository, occupancy, undefined, undefined, {
    findById: async (tenantId, processId, presentationId) => {
      const { getMemoryPresentationRepositoryForTests } = await import("./impound.presentation.service.js");
      return getMemoryPresentationRepositoryForTests().findById(tenantId, processId, presentationId);
    },
  });
}

export function getMemoryImpoundRepositoryForTests(): InMemoryImpoundRepository {
  return memoryRepository;
}

export async function createDefaultImpoundService(): Promise<ImpoundService> {
  if (env.CORE_SAAS_PERSISTENCE !== "prisma") {
    return createMemoryImpoundService();
  }
  defaultImpoundServicePromise ??= createPrismaImpoundService();
  return defaultImpoundServicePromise;
}

export function resetImpoundRuntimeForTests(): void {
  memoryRepository.reset();
  defaultImpoundServicePromise = undefined;
}

async function createPrismaImpoundService(): Promise<ImpoundService> {
  const { createPrismaImpoundRepository } = await import("./impound-prisma.repository.js");
  const [{ prisma }, { RlsUserAccessScopeRepository }] = await Promise.all([
    import("../../database/prisma.js"),
    import("../core-saas/repositories/user-access-scope.repository.js"),
  ]);
  return new ImpoundService(
    await createPrismaImpoundRepository(),
    undefined,
    new RlsUserAccessScopeRepository(prisma),
    undefined,
    {
      findById: async (tenantId, processId, presentationId) => {
        const { createPrismaPresentationRepository } = await import("./impound.presentation-prisma.repository.js");
        return (await createPrismaPresentationRepository()).findById(tenantId, processId, presentationId);
      },
    },
  );
}

function toImpoundPhotoGateError(error: unknown): unknown {
  if (!(error instanceof UploadGateError)) return error;
  const status = uploadGateStatus(error.kind);
  if (status === 422) {
    return new ImpoundError(422, "IMPOUND_PHOTO_REJECTED", "evidence_rejected", "Inspection photo failed the malware scan.");
  }
  if (status === 503) {
    return new ImpoundError(503, "IMPOUND_PHOTO_SCAN_UNAVAILABLE", "scan_unavailable", "Inspection photo scanner is unavailable; retry later.");
  }
  return new ImpoundError(415, "IMPOUND_PHOTO_UNSUPPORTED_MEDIA_TYPE", error.kind, error.detail);
}
