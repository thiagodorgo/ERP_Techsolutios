import { adaptProcessNfse } from "./nfse-list";
import type {
  ActiveHold,
  ExitAggregateBucket,
  ExitAggregates,
  ExitDocumentKind,
  ExitMonthlyPoint,
  ProcessExitAct,
  ProcessExitDestinationType,
  ProcessExitKind,
  ProcessExitSummary,
  ProcessDelivery,
  ProcessReceptionPending,
  ChecklistRunStatus,
  ChecklistRunSummaryItem,
  ApprovalUndoEntry,
  CustodyDocumentOption,
  CustodyEventItem,
  CustodyHistoryItem,
  CustodyEventType,
  ImpoundStatus,
  InspectionData,
  InspectionDraftResult,
  InspectionPhotoHistoryItem,
  InspectionPhotoItem,
  InspectionPhotoStage,
  InspectionPhotoStageDescriptor,
  InspectionPhotoPositionDescriptor,
  InspectionView,
  LegalRestriction,
  OperationalProfile,
  EntryChargePreview,
  EntryChargePreviewDaily,
  EntryChargePreviewItem,
  ProcessBranchOption,
  ProcessBranchOptions,
  ProcessChargeItemInput,
  ProcessCreateField,
  ProcessCreateFieldError,
  ProcessCreateResult,
  ProcessCreateWarning,
  ProcessCreatePayload,
  ProcessAuctionLink,
  ProcessDetail,
  ProcessOwnerAddress,
  ProcessesData,
  ProcessesFilters,
  ProcessesPagination,
  ProcessListItem,
  InspectionCorrectionResult,
  InspectionAssessmentFields,
  InspectionLaudo,
  InspectionVersionItem,
  InspectionVersionsData,
  InspectionVersionState,
  RepairPresentationPage,
  RestrictionAlert,
  SignatureStatus,
  VerifyResult,
  VehicleLookupApplication,
  OwnerLookupApplication,
  OwnerLookupCall,
  OwnerLookupResult,
  OwnerLookupStatus,
  VehicleLookupAvailability,
  VehicleLookupField,
  YardChecklistComparison,
  VehicleLookupItem,
  VehicleLookupQuota,
  VehicleLookupRestriction,
  VehicleLookupStatus,
  VehicleLookupVehicle,
  YardTransferOption,
  YardTransferStarted,
  YardTransferView,
  ReceptionDocuments,
  ReceptionDocumentType,
} from "./processes.types";
import { getVehicleClassLabel } from "../yards/yards.adapter";
import type { EventPayloadEntry } from "./custody-event-payload";

type ChipTone = "default" | "success" | "warning" | "danger" | "info" | "pending" | "audit";

const AUTHORITY_MAX = 200;
const PLATE_MAX = 10;
const REASON_MAX = 400;

const STATUSES: readonly ImpoundStatus[] = [
  "IN_REMOVAL", "RECEPTION", "ACTIVE_CUSTODY", "RELEASE_IN_PROGRESS", "RELEASED_FOR_REPAIR", "RELEASED",
  "AUCTION_ELIGIBLE", "AUCTION_PREP", "LOTTED", "AUCTIONED", "AUCTION_CLOSED", "DIRECT_RECYCLING",
  "JUDICIAL_HOLD", "TRANSFERRED_OUT", "RELEASED_BY_COURT", "CLOSED", "CANCELLED",
];

const EVENT_TYPES: readonly CustodyEventType[] = [
  "RECEPTION", "INSPECTION", "SPOT_ASSIGNED", "SPOT_MOVED", "YARD_TRANSFER", "PHOTO_SET", "CHARGE_ACCRUAL",
  "NOTIFICATION", "STATUS_CHANGE", "RELEASE", "RELEASE_APPROVAL_UNDONE", "SETTLEMENT_REVERSAL", "AUCTION_PREP", "AUCTION_LOTTED", "AUCTION_SOLD",
  "AUCTION_CLOSED", "ADJUSTMENT",
];

const SIGNATURE_STATUSES: readonly SignatureStatus[] = ["SIGNED", "REFUSED", "ABSENT"];

// Rótulos PT-BR de FALLBACK (o backend já devolve *Label; a UI reusa e só cai aqui se ausente). White-label.
const STATUS_LABELS: Record<ImpoundStatus, string> = {
  IN_REMOVAL: "Em remoção",
  RECEPTION: "Recepção",
  ACTIVE_CUSTODY: "Custódia ativa",
  RELEASE_IN_PROGRESS: "Liberação em andamento",
  RELEASED_FOR_REPAIR: "Liberado para reparo",
  RELEASED: "Liberado",
  AUCTION_ELIGIBLE: "Elegível a leilão",
  AUCTION_PREP: "Em preparação de leilão",
  LOTTED: "Loteado",
  AUCTIONED: "Arrematado",
  AUCTION_CLOSED: "Leilão encerrado",
  DIRECT_RECYCLING: "Reciclagem direta",
  JUDICIAL_HOLD: "Bloqueio judicial",
  TRANSFERRED_OUT: "Transferido",
  // B-LEG-M01-01b — saída por ordem judicial (EM-1).
  RELEASED_BY_COURT: "Ordem judicial",
  CLOSED: "Encerrado",
  // B-LEG-M01-05 (05c) — anulado (05a): registro e trilha continuam consultáveis.
  CANCELLED: "Anulado",
};

const EVENT_TYPE_LABELS: Record<CustodyEventType, string> = {
  RECEPTION: "Recepção",
  INSPECTION: "Vistoria",
  SPOT_ASSIGNED: "Vaga atribuída",
  SPOT_MOVED: "Vaga movida",
  YARD_TRANSFER: "Transferência de pátio",
  PHOTO_SET: "Conjunto fotográfico",
  CHARGE_ACCRUAL: "Acúmulo de diária",
  NOTIFICATION: "Notificação",
  STATUS_CHANGE: "Mudança de estado",
  RELEASE: "Liberação",
  RELEASE_APPROVAL_UNDONE: "Autorização da saída desfeita",
  SETTLEMENT_REVERSAL: "Estorno de quitação",
  AUCTION_PREP: "Preparação de leilão",
  AUCTION_LOTTED: "Loteamento",
  AUCTION_SOLD: "Arrematação",
  AUCTION_CLOSED: "Leilão encerrado",
  ADJUSTMENT: "Ajuste (correção retroativa)",
};

// §11 — Chip semântico por estado: custódia ativa=verde, recepção=azul, bloqueio judicial=vermelho,
// elegível-leilão=âmbar. Os demais estados usam a família mais próxima (neutro/andamento).
const STATUS_TONES: Record<ImpoundStatus, ChipTone> = {
  IN_REMOVAL: "pending",
  RECEPTION: "info",
  ACTIVE_CUSTODY: "success",
  RELEASE_IN_PROGRESS: "info",
  RELEASED_FOR_REPAIR: "info",
  RELEASED: "default",
  AUCTION_ELIGIBLE: "warning",
  AUCTION_PREP: "warning",
  LOTTED: "warning",
  AUCTIONED: "warning",
  AUCTION_CLOSED: "default",
  DIRECT_RECYCLING: "danger",
  JUDICIAL_HOLD: "danger",
  TRANSFERRED_OUT: "default",
  RELEASED_BY_COURT: "default",
  CLOSED: "default",
  CANCELLED: "audit",
};

const SIGNATURE_LABELS: Record<SignatureStatus, string> = {
  SIGNED: "Assinado",
  REFUSED: "Recusado (presente = notificado, art. 14 §2º)",
  ABSENT: "Ausente",
};

export function getStatusLabel(status: ImpoundStatus | string | null | undefined): string {
  return STATUS_LABELS[(status ?? "IN_REMOVAL") as ImpoundStatus] ?? "Processo";
}

export function getStatusTone(status: ImpoundStatus | string | null | undefined): ChipTone {
  return STATUS_TONES[(status ?? "IN_REMOVAL") as ImpoundStatus] ?? "default";
}

export function getEventTypeLabel(type: CustodyEventType | string | null | undefined): string {
  return EVENT_TYPE_LABELS[(type ?? "STATUS_CHANGE") as CustodyEventType] ?? "Evento";
}

export function getSignatureLabel(status: SignatureStatus | string | null | undefined): string {
  return SIGNATURE_LABELS[(status ?? "ABSENT") as SignatureStatus] ?? "Ausente";
}

// Identidade do bem para exibição (placa OU "Não identificado" — D-Ω5P-09).
export function getVehicleLabel(process: Pick<ProcessListItem, "vehiclePlate" | "vehicleUnidentified">): string {
  if (process.vehiclePlate) return process.vehiclePlate;
  if (process.vehicleUnidentified) return "Não identificado";
  return "Sem placa informada";
}

export const STATUS_OPTIONS: readonly { value: ImpoundStatus; label: string }[] = STATUSES.map((status) => ({
  value: status,
  label: STATUS_LABELS[status],
}));

// §2.8 — hashes são PROVA (não segredo): exibidos TRUNCADOS para leitura (prefixo…sufixo). Nunca truncar a
// ponto de perder o valor probatório inteiro do log; a UI só encurta o texto exibido.
export function truncateHash(hash: string | null | undefined): string {
  if (!hash) return "—";
  const value = hash.trim();
  if (value.length <= 16) return value;
  return `${value.slice(0, 10)}…${value.slice(-6)}`;
}

export { describeEventPayload } from "./custody-event-payload";
export type { EventPayloadEntry } from "./custody-event-payload";

export function adaptProcessesResponse(response: unknown, source: ProcessesData["source"] = "api", fallbackReason?: string): ProcessesData {
  const payload = readRecord(response);
  const dataRecord = readRecord(payload?.data);
  const itemsSource = Array.isArray(response)
    ? response
    : readArray(dataRecord?.items) ?? readArray(payload?.items) ?? readArray(payload?.data) ?? [];
  const items = itemsSource.map((item) => adaptListItem(item)).filter((item): item is ProcessListItem => Boolean(item));
  return { items, pagination: adaptPagination(payload, dataRecord, items.length), source, fallbackReason };
}

export function adaptProcessDetailResponse(response: unknown): ProcessDetail | null {
  const payload = readRecord(response);
  return adaptDetail(readRecord(payload?.data) ?? response);
}

/** Título e consequência do aviso da criação: falta de serviço no perfil não é falta de tarifa. */
export function createWarningText(warnings: readonly ProcessCreateWarning[]): { readonly title: string; readonly next: string } {
  return warnings.some((warning) => warning.code === "NO_DAILY_SERVICE")
    ? { title: "Processo criado, perfil sem serviço de diária", next: "" }
    : { title: "Processo criado, sem tarifa vigente", next: " A diária não será calculada até alguém cadastrar a tarifa." };
}

// B-LEG-M12-12b — a criação devolve o processo e os avisos (ex.: NO_CURRENT_TARIFF, "sem tarifa vigente").
export function adaptProcessCreateResponse(response: unknown): ProcessCreateResult {
  const payload = readRecord(response);
  const data = readRecord(payload?.data) ?? payload;
  const warnings = (readArray(data?.warnings) ?? [])
    .map((item) => readRecord(item))
    .map((item) => ({ code: readString(item, ["code"]) ?? "", message: readString(item, ["message"]) ?? "" }))
    .filter((item): item is ProcessCreateWarning => Boolean(item.code && item.message));
  return { process: adaptProcessDetailResponse(response), warnings, replayed: payload?.replayed === true };
}

// B-LEG-M12-12b — setores e UOPs do recorte (GET /impound-processes/branch-options). Linha sem id ou nome cai fora.
export function adaptBranchOptionsResponse(response: unknown): ProcessBranchOptions {
  const payload = readRecord(response);
  const data = readRecord(payload?.data) ?? payload;
  const options = (value: unknown): ProcessBranchOption[] =>
    (readArray(value) ?? [])
      .map((item) => readRecord(item))
      .map((item) => ({ id: readString(item, ["id"]) ?? "", name: readString(item, ["name"]) ?? "" }))
      .filter((item) => Boolean(item.id && item.name));
  const sectors = options(data?.sectors);
  const uops = options(data?.uops);
  const defaultBranchId = readString(data, ["defaultBranchId", "default_branch_id"]) ?? null;
  const defaultUopId = readString(data, ["defaultUopId", "default_uop_id"]) ?? null;
  return {
    sectors,
    uops,
    ...(Array.isArray(data?.formerUops) ? { formerUops: options(data.formerUops) } : {}),
    defaultBranchId: defaultBranchId && sectors.some((item) => item.id === defaultBranchId) ? defaultBranchId : null,
    defaultUopId: defaultUopId && uops.some((item) => item.id === defaultUopId) ? defaultUopId : null,
  };
}

export function adaptEventsResponse(response: unknown): CustodyEventItem[] {
  const payload = readRecord(response);
  const dataRecord = readRecord(payload?.data);
  const itemsSource = Array.isArray(response) ? response : readArray(dataRecord?.items) ?? readArray(payload?.items) ?? [];
  const events = itemsSource.map((item) => adaptEvent(item)).filter((item): item is CustodyEventItem => Boolean(item));
  // Timeline ordenada por seq (append-only na origem; a UI garante a ordem determinística).
  return events.sort((a, b) => a.seq - b.seq);
}

export function adaptVerifyResponse(response: unknown): VerifyResult | null {
  const payload = readRecord(response);
  const record = readRecord(payload?.data) ?? payload;
  if (!record) return null;
  const processId = readString(record, ["processId", "process_id"]);
  if (!processId) return null;
  return {
    processId,
    valid: readBoolean(record, ["valid"]) ?? false,
    eventCount: readNumber(record, ["eventCount", "event_count"]) ?? 0,
    headHash: readString(record, ["headHash", "head_hash"]) ?? null,
    brokenAt: readNumber(record, ["brokenAt", "broken_at"]) ?? null,
    checkedAt: readString(record, ["checkedAt", "checked_at"]) ?? new Date().toISOString(),
  };
}

export function adaptReceptionDocumentsResponse(response: unknown): ReceptionDocuments | null {
  const payload = readRecord(response);
  const record = readRecord(payload?.data) ?? payload;
  const version = record ? readNumber(record, ["version"]) : undefined;
  if (!record || version === undefined) return null;
  const items = (readArray(record.items) ?? []).flatMap((item) => {
    const entry = readRecord(item);
    const type = entry?.type;
    return type === "crlv" || type === "trv" ? [{ type: type as ReceptionDocumentType, present: entry?.present === true }] : [];
  });
  return {
    items,
    paper: (readArray(record.paper) ?? []).filter((type): type is ReceptionDocumentType => type === "crlv" || type === "trv"),
    missingCount: items.filter((item) => !item.present).length,
    version,
    checkedBy: readString(record, ["checkedBy"]) ?? null,
    checkedAt: readString(record, ["checkedAt"]) ?? null,
  };
}

export function adaptInspectionResponse(response: unknown): InspectionView {
  const payload = readRecord(response);
  const record = readRecord(payload?.data) ?? payload;
  const inspectionRecord = readRecord(record?.inspection);
  if (!inspectionRecord) return null;
  const inspection = adaptInspection(inspectionRecord);
  if (!inspection) return null;
  const photos = (readArray(record?.photos) ?? []).map((item) => adaptPhoto(item)).filter((p): p is InspectionPhotoItem => Boolean(p));
  const requiredSets = (readArray(record?.requiredSets) ?? readArray(record?.required_sets) ?? [])
    .map((value) => (typeof value === "string" ? value : String(value)))
    .filter(Boolean);
  const stages = (readArray(record?.stages) ?? []).map(adaptPhotoStageDescriptor).filter((item): item is InspectionPhotoStageDescriptor => item !== null);
  const positions = (readArray(record?.positions) ?? []).map(adaptPhotoPositionDescriptor).filter((item): item is InspectionPhotoPositionDescriptor => item !== null);
  const draftRevision = readString(record, ["draftRevision", "draft_revision"]);
  return { inspection, photos, requiredSets, complete: readBoolean(record, ["complete"]) ?? false, stages, positions, ...(draftRevision ? { draftRevision } : {}) };
}

/** B-FECHA-RECEPCAO-TELA — resposta do salvamento e da conclusão da vistoria (`{ data: vistoria }`). */
export function adaptInspectionDraftResponse(response: unknown): InspectionDraftResult | null {
  const payload = readRecord(response);
  const record = readRecord(payload?.data) ?? payload;
  const inspection = record ? adaptInspection(record) : null;
  if (!inspection) return null;
  const draftRevision = readString(record, ["draftRevision", "draft_revision"]);
  return { inspection, ...(draftRevision ? { draftRevision } : {}) };
}

export function adaptInspectionPhotoResponse(response: unknown): InspectionPhotoItem | null {
  const payload = readRecord(response);
  return adaptPhoto(payload?.data ?? response);
}

export function adaptInspectionPhotoHistoryResponse(response: unknown): InspectionPhotoHistoryItem[] {
  const payload = readRecord(response);
  const items = readArray(response) ?? readArray(payload?.data) ?? readArray(payload?.items) ?? [];
  return items.map(adaptPhotoHistoryItem).filter((item): item is InspectionPhotoHistoryItem => item !== null);
}

export function adaptRepairPresentationPage(response: unknown): RepairPresentationPage {
  const payload = readRecord(response);
  const data = readRecord(payload?.data);
  const items = readArray(response) ?? readArray(payload?.data) ?? readArray(payload?.items) ?? readArray(data?.items) ?? [];
  const rows = items.flatMap((item) => {
    const row = readRecord(item);
    const id = readString(row, ["id"]);
    const processId = readString(row, ["processId", "process_id"]);
    if (!id || !processId) return [];
    return [{
      id,
      processId,
      open: readString(row, ["presentedAt", "presented_at"]) === undefined
        && readString(row, ["voidedAt", "voided_at"]) === undefined,
    }];
  });
  return { items: rows, total: readNumber(data, ["total"]) ?? readNumber(payload, ["total"]) ?? rows.length };
}

// Agrupa as fotos por conjunto (set) — galeria por conjunto exigido (art. 9º I / art. 14).
export function groupPhotosBySet(photos: readonly InspectionPhotoItem[]): { set: string; photos: InspectionPhotoItem[] }[] {
  const bySet = new Map<string, InspectionPhotoItem[]>();
  for (const photo of photos) {
    const list = bySet.get(photo.set) ?? [];
    list.push(photo);
    bySet.set(photo.set, list);
  }
  return [...bySet.entries()].map(([set, list]) => ({ set, photos: list })).sort((a, b) => a.set.localeCompare(b.set));
}

export function filterProcesses(items: readonly ProcessListItem[], filters: { plate: string; status: ProcessesFilters["status"]; yardId: string }): ProcessListItem[] {
  const plate = normalize(filters.plate);
  return items.filter((item) => {
    if (filters.status !== "all" && item.status !== filters.status) return false;
    if (filters.yardId && item.yardId !== filters.yardId) return false;
    if (!plate) return true;
    const haystack = [item.vehiclePlate ?? "", item.originAuthority].join(" ");
    return normalize(haystack).includes(plate);
  });
}

export function validateProcessCreate(input: ProcessCreatePayload, now: Date = new Date()): ProcessCreateFieldError[] {
  const errors: ProcessCreateFieldError[] = [];

  if (!input.profileId?.trim()) errors.push({ field: "profileId", message: "Perfil normativo é obrigatório." });

  const authority = (input.originAuthority ?? "").trim();
  if (!authority) errors.push({ field: "originAuthority", message: "Autoridade solicitante é obrigatória." });
  else if (authority.length > AUTHORITY_MAX) errors.push({ field: "originAuthority", message: `Máximo de ${AUTHORITY_MAX} caracteres.` });

  const plate = (input.vehiclePlate ?? "").trim();
  if (input.vehicleUnidentified) {
    if (!(input.unidentifiedReason ?? "").trim()) {
      errors.push({ field: "unidentifiedReason", message: "Justifique por que o bem não pôde ser identificado (art. 9º)." });
    }
  }
  // Proprietário, placa, modelo e cor são critério da abertura; sem placa no veículo vale a do registro.
  if (!plate) {
    errors.push({ field: "vehiclePlate", message: input.vehicleUnidentified ? "Informe a placa do registro." : "Informe a placa." });
  } else if (plate.length > PLATE_MAX) {
    errors.push({ field: "vehiclePlate", message: `Placa deve ter no máximo ${PLATE_MAX} caracteres.` });
  }

  if ((input.unidentifiedReason ?? "").trim().length > REASON_MAX) {
    errors.push({ field: "unidentifiedReason", message: `Máximo de ${REASON_MAX} caracteres.` });
  }

  // B-LEG-M12-12b — o mínimo da entrada manual (RN-PP-016) que o servidor também exige (B-LEG-M12-12).
  for (const field of ["ownerName", "vehicleTypeId", "vehicleBrand", "vehicleModel", "vehicleColor", "removalDocumentNumber", "yardId"] as const) {
    if (!(input[field] ?? "").trim()) errors.push({ field, message: PROCESS_CREATE_REQUIRED_MESSAGES[field] });
  }
  for (const field of ["removalCalledTime", "removalArrivalTime"] as const) {
    const value = (input[field] ?? "").trim();
    if (value && !CLOCK_PATTERN.test(value)) errors.push({ field, message: "Use o formato hh:mm (ex.: 09:40)." });
  }
  const distance = (input.removalDistanceKm ?? "").trim();
  if (distance && !DISTANCE_PATTERN.test(distance.replace(",", "."))) {
    errors.push({ field: "removalDistanceKm", message: "Informe só números, sem sinal (ex.: 18,5)." });
  }

  // B-LEG-M12-12C — a data de entrada: válida, nunca no futuro (o minuto corrente vale) e, de outro dia, com motivo.
  // O servidor confere de novo (e exige a autorização diária para outro dia); aqui só se evita a ida e volta.
  if (input.enteredAt !== undefined) {
    const entered = new Date(input.enteredAt);
    if (Number.isNaN(entered.getTime())) {
      errors.push({ field: "enteredAt", message: "Informe a data e a hora da entrada." });
    } else if (Math.floor(entered.getTime() / MINUTE_MS) > Math.floor(now.getTime() / MINUTE_MS)) {
      errors.push({ field: "enteredAt", message: "A data de entrada não pode ser no futuro." });
    } else if (!sameLocalDay(entered, now) && !(input.entryDateReason ?? "").trim()) {
      errors.push({ field: "entryDateReason", message: "Informe o motivo do lançamento com data de outro dia." });
    }
  }

  return errors;
}

const MINUTE_MS = 60_000;

function sameLocalDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** Valor do campo "Entrada (data e hora)" (datetime-local, hora deste navegador), truncado no minuto. */
export function entryDateInputValue(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** O valor do campo vira o instante ISO enviado ao servidor; vazio ou inválido = não informado. */
export function entryDateToIso(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? trimmed : parsed.toISOString();
}

/** A data informada é de outro dia (pede o motivo e, no servidor, a autorização diária). */
export function entryDateIsAnotherDay(value: string, now: Date = new Date()): boolean {
  const parsed = new Date(value.trim());
  return !Number.isNaN(parsed.getTime()) && !sameLocalDay(parsed, now);
}

const CLOCK_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const DISTANCE_PATTERN = /^(?:0|[1-9]\d{0,8})(?:\.\d{1,3})?$/;

const PROCESS_CREATE_REQUIRED_MESSAGES = {
  ownerName: "Informe o nome do proprietário.",
  vehicleTypeId: "Informe o tipo de veículo.",
  vehicleBrand: "Informe o fabricante.",
  vehicleModel: "Informe o modelo.",
  vehicleColor: "Informe a cor.",
  removalDocumentNumber: "Informe o documento de remoção.",
  yardId: "Escolha o pátio.",
} as const;

// B-LEG-M12-12b — mensagem de quando o SERVIDOR recusa um campo (o erro traz `field`): diz o que falta, em PT-BR.
const SERVER_FIELD_MESSAGES: Readonly<Record<ProcessCreateField, string>> = {
  profileId: "Falta o perfil normativo.",
  originAuthority: "Falta a autoridade solicitante.",
  vehiclePlate: "Falta a identificação do veículo.",
  ownerName: "Falta o nome do proprietário.",
  unidentifiedReason: "Falta a justificativa do bem não identificado.",
  vehicleTypeId: "Falta o tipo de veículo.",
  vehicleBrand: "Falta o fabricante do veículo.",
  vehicleModel: "Falta o modelo do veículo.",
  vehicleColor: "Falta a cor do veículo.",
  removalDocumentNumber: "Falta o documento de remoção.",
  yardId: "Falta o pátio.",
  branchId: "O setor escolhido não vale para este lançamento.",
  uopId: "A UOP escolhida não vale para este pátio.",
  supplierId: "O prestador escolhido não foi aceito.",
  towDriverId: "O guincheiro escolhido não foi aceito.",
  authorityCredentialId: "A credencial da autoridade escolhida não foi aceita.",
  removalCalledTime: "A hora do chamado está em formato inválido.",
  removalArrivalTime: "A hora da chegada está em formato inválido.",
  removalDistanceKm: "O km percorrido está inválido.",
  enteredAt: "A data de entrada não foi aceita.",
  entryDateReason: "Falta o motivo do lançamento com data de outro dia.",
  chargeItems: "Confirme o item de remoção sugerido pelo perfil.",
};

// B-LEG-M09-06 — recusas do prestador, do guincheiro e da credencial (abertura e correção do processo).
export const REMOVAL_PARTY_MESSAGES: Readonly<Record<string, string>> = {
  supplier_not_found: "O prestador escolhido não foi encontrado. Escolha outro.",
  tow_driver_not_found: "O guincheiro escolhido não foi encontrado. Escolha outro.",
  authority_credential_not_found: "A credencial da autoridade não foi encontrada. Escolha outra.",
  supplier_inactive: "O prestador está inativo. Escolha um prestador ativo.",
  tow_driver_inactive: "O guincheiro está inativo. Escolha um guincheiro ativo.",
  tow_driver_supplier_mismatch: "O guincheiro não é deste prestador. Escolha um guincheiro do prestador.",
  authority_credential_inactive: "A credencial da autoridade não está ativa. Escolha uma credencial ativa.",
};

// B-LEG-M12-12C — recusas do servidor com mensagem própria (o motivo vence a mensagem genérica do campo).
const SERVER_REASON_MESSAGES: Readonly<Record<string, string>> = {
  ...REMOVAL_PARTY_MESSAGES,
  uop_inactive: "A UOP escolhida está inativa. Escolha uma UOP ativa.",
  entry_date_in_future: "A data de entrada não pode ser no futuro.",
  invalid_date: "A data de entrada está em formato inválido.",
  late_entry_grant_required:
    "Lançar com data de outro dia exige a autorização diária de lançamento fora do prazo. Peça a autorização ao gestor e tente de novo.",
  entry_charge_items_required: "Confirme o item de remoção sugerido pelo perfil.",
  entry_charge_preview_stale: "O valor de um item mudou desde a prévia. A prévia foi atualizada: confira os itens e salve de novo.",
  entry_charge_tariff_not_applicable: "Um item não vale mais para este perfil, pátio e tipo de veículo. A prévia foi atualizada: confira os itens.",
  charge_item_source_mismatch: "Um item não corresponde à tarifa que a prévia mostrou. A prévia foi atualizada: confira os itens.",
  charge_item_duplicated: "Há item de cobrança repetido. Confira os itens.",
  removal_duplicated: "Só pode haver um item de remoção por processo. Confira os itens.",
  charge_items_forbidden: "Seu acesso não lança itens de cobrança. Desmarque os itens ou peça a um gestor.",
};

// Recusas que pedem uma prévia nova (o preço ou a tarifa mudaram).
const PREVIEW_REFRESH_REASONS = new Set(["entry_charge_preview_stale", "entry_charge_tariff_not_applicable", "charge_item_source_mismatch"]);

export type ProcessCreateFailure = {
  readonly field: ProcessCreateField | null;
  readonly step: 0 | 1 | 2 | null;
  readonly message: string;
  readonly refreshPreview: boolean;
};

/**
 * O que a tela faz com a recusa do servidor: o campo a marcar, o passo a voltar e a mensagem. Sempre diz que nada foi
 * gravado (a criação é atômica). Erro sem campo nem motivo conhecido cai na mensagem por situação.
 */
export function describeProcessCreateFailure(
  error: { readonly status: number; readonly reason?: string; readonly field?: string },
  /** Janela sem passos (pré-entrada): a mensagem não manda voltar a um passo. */
  { singlePage = false }: { readonly singlePage?: boolean } = {},
): ProcessCreateFailure {
  const field = processCreateServerField(error.field);
  const reasonMessage = error.reason ? SERVER_REASON_MESSAGES[error.reason] : undefined;
  const refreshPreview = Boolean(error.reason && PREVIEW_REFRESH_REASONS.has(error.reason));
  if (field) {
    const step = processCreateFieldStep(field);
    const message = reasonMessage ?? processCreateServerMessage(field);
    return { field, step, message: singlePage ? `${message} Nada foi gravado.` : `${message} Volte ao passo ${step + 1}: o campo com problema fica marcado. Nada foi gravado.`, refreshPreview };
  }
  if (reasonMessage) return { field: null, step: null, message: `${reasonMessage} Nada foi gravado.`, refreshPreview };
  if (error.status === 409) return { field: null, step: null, message: "Já existe um processo com estes dados nesta organização.", refreshPreview };
  if (error.status === 404 && singlePage) return { field: null, step: null, message: "O pátio ou o perfil escolhido não está no seu acesso. Nada foi gravado.", refreshPreview };
  if (error.status === 404) return { field: null, step: null, message: "O pátio, o setor ou a UOP escolhidos não estão no seu acesso. Revise o passo 2.", refreshPreview };
  if (error.status === 403) return { field: null, step: null, message: "Seu perfil não pode registrar este processo. Nada foi gravado.", refreshPreview };
  return { field: null, step: null, message: "Dados do processo inválidos. Revise os campos e tente novamente.", refreshPreview };
}

/** Campo do formulário que o servidor apontou no erro; campo desconhecido = nenhum (a tela mostra a mensagem geral). */
export function processCreateServerField(field: string | undefined): ProcessCreateField | null {
  // Os critérios de abertura são apontados com o nome do corpo do pedido (`owner_name`).
  const name = field?.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
  return name && Object.prototype.hasOwnProperty.call(SERVER_FIELD_MESSAGES, name) ? (name as ProcessCreateField) : null;
}

export function processCreateServerMessage(field: ProcessCreateField): string {
  return SERVER_FIELD_MESSAGES[field];
}

// Passo do modal onde cada campo mora: 0 = Veículo e proprietário, 1 = Origem e remoção, 2 = Conferir e salvar.
const STEP_BY_FIELD: Readonly<Record<ProcessCreateField, 0 | 1 | 2>> = {
  vehiclePlate: 0,
  unidentifiedReason: 0,
  ownerName: 0,
  vehicleTypeId: 0,
  vehicleBrand: 0,
  vehicleModel: 0,
  vehicleColor: 0,
  profileId: 1,
  originAuthority: 1,
  removalDocumentNumber: 1,
  yardId: 1,
  branchId: 1,
  uopId: 1,
  supplierId: 1,
  towDriverId: 1,
  authorityCredentialId: 1,
  removalCalledTime: 1,
  removalArrivalTime: 1,
  removalDistanceKm: 1,
  enteredAt: 1,
  entryDateReason: 1,
  chargeItems: 2,
};

export function processCreateFieldStep(field: ProcessCreateField): 0 | 1 | 2 {
  return STEP_BY_FIELD[field];
}

/** O primeiro passo com erro (para a tela voltar a ele); sem erro, null. */
export function firstStepWithError(errors: readonly ProcessCreateFieldError[]): 0 | 1 | 2 | null {
  if (errors.length === 0) return null;
  return errors.reduce<0 | 1 | 2>((first, error) => (STEP_BY_FIELD[error.field] < first ? STEP_BY_FIELD[error.field] : first), 2);
}

// ─────────────────────── B-LEG-M12-12C — prévia dos itens de cobrança da entrada ───────────────────────
const MONEY_PATTERN = /^-?\d+(?:\.\d{1,2})?$/;

function readMoney(record: Record<string, unknown> | undefined, keys: readonly string[]): string | undefined {
  const value = readString(record, keys);
  return value && MONEY_PATTERN.test(value) ? value : undefined;
}

function adaptPreviewItem(input: unknown): EntryChargePreviewItem | null {
  const record = readRecord(input);
  const tariffId = readString(record, ["tariffId"]);
  const serviceCatalogId = readString(record, ["serviceCatalogId"]);
  const unitAmount = readMoney(record, ["unitAmount"]);
  const totalAmount = readMoney(record, ["totalAmount"]);
  const quantity = readString(record, ["quantity"]);
  if (readString(record, ["kind"]) !== "REMOVAL" || !tariffId || !serviceCatalogId || !unitAmount || !totalAmount || !quantity) return null;
  return {
    source: "PROFILE_REMOVAL",
    kind: "REMOVAL",
    tariffId,
    serviceCatalogId,
    serviceCatalogName: readString(record, ["serviceCatalogName"]) ?? "Remoção",
    kindLabel: readString(record, ["kindLabel"]) ?? "Remoção",
    billingModeLabel: readString(record, ["billingModeLabel"]) ?? "Por valor",
    quantity,
    unitAmount,
    totalAmount,
  };
}

function adaptPreviewDaily(input: unknown, currency: string): EntryChargePreviewDaily | null {
  const record = readRecord(input);
  const unitAmount = readMoney(record, ["unitAmount"]);
  if (!record || !unitAmount) return null;
  return {
    serviceCatalogName: readString(record, ["serviceCatalogName"]) ?? "Diária",
    billingModeLabel: readString(record, ["billingModeLabel"]) ?? "Por dia",
    quantity: readString(record, ["quantity"]) ?? "1",
    unitAmount,
    currency: readString(record, ["currency"]) ?? currency,
  };
}

/** Resposta da prévia → só o que a tela mostra (nada de id de organização; ids de tarifa ficam para o envio). */
export function adaptEntryChargePreviewResponse(response: unknown): EntryChargePreview {
  const payload = readRecord(response);
  const data = readRecord(payload?.data) ?? payload;
  const currency = readString(data, ["currency"]) ?? "BRL";
  const warnings = (readArray(data?.warnings) ?? [])
    .map((item) => readRecord(item))
    .map((item) => ({ code: readString(item, ["code"]) ?? "", message: readString(item, ["message"]) ?? "" }))
    .filter((item): item is ProcessCreateWarning => Boolean(item.code && item.message));
  return {
    currency,
    items: (readArray(data?.items) ?? []).map(adaptPreviewItem).filter((item): item is EntryChargePreviewItem => item !== null),
    daily: adaptPreviewDaily(data?.daily, currency),
    warnings,
  };
}

/** O item da prévia como a criação o recebe: a mesma tarifa, o mesmo serviço e o mesmo valor que a tela mostrou. */
export function chargeItemFromPreview(item: EntryChargePreviewItem, currency: string): ProcessChargeItemInput {
  return {
    source: item.source,
    kind: item.kind,
    tariffId: item.tariffId,
    serviceCatalogId: item.serviceCatalogId,
    quantity: item.quantity,
    unitAmount: item.unitAmount,
    currency,
  };
}

/**
 * Itens confirmados depois de uma prévia nova: sem a pessoa ter mexido, todos os sugeridos; depois de mexer, só os
 * que ela manteve e que a prévia ainda sugere (com o valor da prévia nova, nunca o guardado).
 */
export function selectEntryChargeItems(
  preview: EntryChargePreview,
  current: readonly ProcessChargeItemInput[],
  touched: boolean,
): ProcessChargeItemInput[] {
  const kept = new Set(current.map((item) => item.tariffId));
  return preview.items.filter((item) => !touched || kept.has(item.tariffId)).map((item) => chargeItemFromPreview(item, preview.currency));
}

/** Aviso (não bloqueia): a chegada ao local antes do chamado, no mesmo dia. A remoção pode atravessar a meia-noite. */
export function removalTimesWarning(calledTime: string | undefined, arrivalTime: string | undefined): string | null {
  const called = (calledTime ?? "").trim();
  const arrival = (arrivalTime ?? "").trim();
  if (!CLOCK_PATTERN.test(called) || !CLOCK_PATTERN.test(arrival)) return null;
  return arrival < called ? "A chegada está antes do chamado. Confira as horas (se a remoção passou da meia-noite, está certo)." : null;
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric" }).format(date);
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(date);
}

/** Entrada só informada no cadastro: aparece com o nome certo e nunca entra em conta de dias. `null` = nada a mostrar. */
export function declaredEntryText(process: Pick<ProcessListItem, "enteredAt" | "declaredEnteredAt" | "status">): string | null {
  if (process.enteredAt || !process.declaredEnteredAt || process.status === "CANCELLED") return null;
  const date = new Date(process.declaredEnteredAt);
  if (Number.isNaN(date.getTime())) return null;
  const part = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("pt-BR", options).format(date);
  return `Informada: ${part({ day: "2-digit", month: "2-digit" })} ${part({ hour: "2-digit", minute: "2-digit" })}, confirma na chegada`;
}

function adaptListItem(input: unknown): ProcessListItem | null {
  const item = readRecord(input);
  if (!item) return null;
  const id = readString(item, ["id"]);
  if (!id) return null;
  const status = coerceStatus(readString(item, ["status"]));
  return {
    id,
    vehiclePlate: readString(item, ["vehiclePlate", "vehicle_plate"]) ?? null,
    vehicleChassis: readString(item, ["vehicleChassis", "vehicle_chassis"]) ?? null,
    vehicleBrand: readString(item, ["vehicleBrand", "vehicle_brand"]) ?? null,
    vehicleModel: readString(item, ["vehicleModel", "vehicle_model"]) ?? null,
    vehicleColor: readString(item, ["vehicleColor", "vehicle_color"]) ?? null,
    vehicleTypeId: readString(item, ["vehicleTypeId", "vehicle_type_id"]) ?? null,
    vehicleTypeName: readString(item, ["vehicleTypeName"]) ?? null,
    removalDocumentNumber: readString(item, ["removalDocumentNumber", "removal_document_number"]) ?? null,
    ownerDisplayName: readString(item, ["ownerDisplayName", "owner_display_name"]) ?? null,
    financialInstitutionId: readString(item, ["financialInstitutionId", "financial_institution_id"]) ?? null,
    financialInstitutionName: readString(item, ["financialInstitutionName", "financial_institution_name"]) ?? null,
    vehicleUnidentified: readBoolean(item, ["vehicleUnidentified", "vehicle_unidentified"]) ?? false,
    yardId: readString(item, ["yardId", "yard_id"]) ?? null,
    yardName: readString(item, ["yardName"]) ?? null,
    branchId: readString(item, ["branchId", "branch_id"]) ?? null,
    branchName: readString(item, ["branchName", "branch_name"]) ?? null,
    uopId: readString(item, ["uopId", "uop_id"]) ?? null,
    uopName: readString(item, ["uopName", "uop_name"]) ?? null,
    sealNumber: readString(item, ["sealNumber", "seal_number"]) ?? null,
    restrictionAlerts: adaptRestrictionAlerts(item),
    profileId: readString(item, ["profileId", "profile_id"]) ?? "",
    status,
    statusLabel: readString(item, ["statusLabel"]) ?? getStatusLabel(status),
    enteredAt: readString(item, ["enteredAt", "entered_at"]) ?? null,
    declaredEnteredAt: readString(item, ["declaredEnteredAt", "declared_entered_at"]) ?? null,
    releasedAt: readString(item, ["releasedAt", "released_at"]) ?? null,
    entryCount: readNumber(item, ["entryCount", "entry_count"]) ?? null,
    frozenAt: readString(item, ["frozenAt", "frozen_at"]) ?? null,
    originAuthority: readString(item, ["originAuthority", "origin_authority"]) ?? "",
    custodySeqHead: readNumber(item, ["custodySeqHead", "custody_seq_head"]) ?? 0,
    createdAt: readString(item, ["createdAt", "created_at"]) ?? new Date().toISOString(),
    exit: adaptExitSummary(readRecord(item.exit)),
    termIssued: readBoolean(item, ["termIssued", "term_issued"]) ?? false,
    originProcessId: readString(item, ["originProcessId", "origin_process_id"]) ?? null,
    delivery: adaptDelivery(readRecord(item.delivery)),
    receptionPending: adaptReceptionPending(readRecord(item.receptionPending)),
    nfse: adaptProcessNfse(item.nfse),
  };
}

/** Sem motivo ou sem data não há pendência a mostrar. Como na entrega, só o nome de quem registrou desce. */
function adaptReceptionPending(input: Record<string, unknown> | undefined): ProcessReceptionPending | null {
  const reason = readString(input, ["reason"])?.trim();
  const recordedAt = readString(input, ["recordedAt", "recorded_at"]);
  if (!reason || !recordedAt) return null;
  return { reason, actorName: readString(input, ["actorName", "actor_name"])?.trim() || null, recordedAt };
}

/** A entrega pelo guincho. O identificador de quem entregou não desce para a tela: só o nome. */
function adaptDelivery(input: Record<string, unknown> | undefined): ProcessDelivery | null {
  if (!input) return null;
  return {
    deliveredAt: readString(input, ["deliveredAt", "delivered_at"]) ?? null,
    deliveredByName: readString(input, ["deliveredByName", "delivered_by_name"])?.trim() || null,
  };
}

// ─────────────── B-LEG-M01-01 (fatia 01c) — filas de saída (R/O) e o ato de saída ───────────────

const EXIT_KINDS: readonly ProcessExitKind[] = ["OTHER_DESTINATION", "JUDICIAL"];
const EXIT_DESTINATION_TYPES: readonly ProcessExitDestinationType[] = ["AUTHORITY", "SAME_TENANT_YARD", "REPAIR", "THEFT_REPORT", "OTHER"];
const EXIT_DOCUMENT_KINDS: readonly ExitDocumentKind[] = ["RELEASE_DOCUMENT", "WRITTEN_ORDER", "POLICE_REPORT"];

function readExitKind(value: string | undefined): ProcessExitKind | null {
  return value && EXIT_KINDS.includes(value as ProcessExitKind) ? (value as ProcessExitKind) : null;
}

function readDestinationType(value: string | undefined): ProcessExitDestinationType | null {
  return value && EXIT_DESTINATION_TYPES.includes(value as ProcessExitDestinationType) ? (value as ProcessExitDestinationType) : null;
}

function readExitDocumentKind(value: string | undefined): ExitDocumentKind | null {
  return value && (EXIT_DOCUMENT_KINDS as readonly string[]).includes(value) ? (value as ExitDocumentKind) : null;
}

/** Resumo do ato na linha da fila. Sem tipo ou data válidos → null (a linha não inventa saída). */
function adaptExitSummary(input: Record<string, unknown> | undefined): ProcessExitSummary | null {
  if (!input) return null;
  const kind = readExitKind(readString(input, ["kind"]));
  const exitAt = readString(input, ["exitAt", "exit_at"]);
  if (!kind || !exitAt) return null;
  return {
    kind,
    destinationType: readDestinationType(readString(input, ["destinationType", "destination_type"])),
    destinationLabel: readString(input, ["destinationLabel", "destination_label"]) ?? "Destino restrito",
    exitAt,
    reason: readString(input, ["reason"]) ?? null,
    courtCaseNumber: readString(input, ["courtCaseNumber", "court_case_number"]) ?? null,
    courtName: readString(input, ["courtName"]) ?? null,
    officerName: readString(input, ["officerName"]) ?? null,
    orderReference: readString(input, ["orderReference"]) ?? null,
    ...("debtOpenAmount" in input ? { debtOpenAmount: readString(input, ["debtOpenAmount"]) ?? null } : {}),
  };
}

function adaptBuckets(value: unknown): ExitAggregateBucket[] | null {
  const items = readArray(value);
  if (!items) return null;
  const buckets: ExitAggregateBucket[] = [];
  for (const raw of items) {
    const item = readRecord(raw);
    const key = readString(item, ["key"]);
    const count = readNumber(item, ["count"]);
    if (!key || count === undefined || count < 0) return null;
    buckets.push({ key, label: readString(item, ["label"]) ?? key, count });
  }
  return buckets;
}

/** GET /impound-processes/exit-aggregates. Carga fora do contrato → null (a tela mostra erro, nunca número inventado). */
export function adaptExitAggregatesResponse(response: unknown): ExitAggregates | null {
  const payload = readRecord(response);
  const data = readRecord(payload?.data) ?? payload;
  if (!data) return null;
  const total = readNumber(data, ["total"]);
  const byDestination = adaptBuckets(data.byDestination);
  const byYardDays = adaptBuckets(data.byYardDays);
  const byCourt = adaptBuckets(data.byCourt);
  const byYard = adaptBuckets(data.byYard);
  const series = readArray(data.monthlySeries);
  const trendRecord = readRecord(data.trend);
  const periodStart = readString(data, ["periodStart"]);
  const periodEnd = readString(data, ["periodEnd"]);
  if (total === undefined || !byDestination || !byYardDays || !byCourt || !byYard || !series || !trendRecord || !periodStart || !periodEnd) return null;
  const monthlySeries: ExitMonthlyPoint[] = [];
  for (const raw of series) {
    const point = readRecord(raw);
    const month = readString(point, ["month"]);
    const otherDestinations = readNumber(point, ["otherDestinations"]);
    const judicial = readNumber(point, ["judicial"]);
    if (!month || otherDestinations === undefined || judicial === undefined) return null;
    monthlySeries.push({ month, otherDestinations, judicial });
  }
  const direction = readString(trendRecord, ["direction"]);
  return {
    total,
    monthlySeries,
    byDestination,
    byYardDays,
    byCourt,
    byYard,
    trend: {
      current: readNumber(trendRecord, ["current"]) ?? 0,
      previous: readNumber(trendRecord, ["previous"]) ?? 0,
      delta: readNumber(trendRecord, ["delta"]) ?? 0,
      direction: direction === "up" || direction === "down" ? direction : "stable",
    },
    periodStart,
    periodEnd,
  };
}

/**
 * Resposta do POST de saída (toProcessExitDto). O débito em aberto é o TEXTO que o servidor devolveu: a tela não soma,
 * não recalcula e não altera dinheiro (E-01C-06).
 */
export function adaptProcessExitActResponse(response: unknown): ProcessExitAct | null {
  const payload = readRecord(response);
  const data = readRecord(payload?.data) ?? payload;
  if (!data) return null;
  const id = readString(data, ["id"]);
  const processId = readString(data, ["processId", "process_id"]);
  const kind = readExitKind(readString(data, ["kind"]));
  const exitAt = readString(data, ["exitAt", "exit_at"]);
  if (!id || !processId || !kind || !exitAt) return null;
  return {
    id,
    processId,
    kind,
    destinationType: readDestinationType(readString(data, ["destinationType", "destination_type"])),
    destinationLabel: readString(data, ["destinationLabel", "destination_label"]) ?? "Destino restrito",
    destinationRef: readString(data, ["destinationRef", "destination_ref"]) ?? null,
    destinationYardId: readString(data, ["destinationYardId", "destination_yard_id"]) ?? null,
    exitAt,
    recordedAt: readString(data, ["recordedAt", "recorded_at"]) ?? exitAt,
    reason: readString(data, ["reason"]) ?? null,
    courtCaseNumber: readString(data, ["courtCaseNumber", "court_case_number"]) ?? null,
    courtName: readString(data, ["courtName", "court_name"]) ?? null,
    officerName: readString(data, ["officerName", "officer_name"]) ?? null,
    orderReference: readString(data, ["orderReference", "order_reference"]) ?? null,
    orderDocumentId: readString(data, ["orderDocumentId", "order_document_id"]) ?? null,
    debtOpenAmount: readString(data, ["debtOpenAmount", "debt_open_amount"]) ?? null,
    termDocumentId: readString(data, ["termDocumentId", "term_document_id"]) ?? null,
    authorizationDocumentKind: readExitDocumentKind(readString(data, ["authorizationDocumentKind", "authorization_document_kind"])),
  };
}

function adaptExitDocument(input: unknown): CustodyDocumentOption | null {
  const item = readRecord(input);
  const id = readString(item, ["id"]);
  if (!item || !id) return null;
  const documentType = readString(item, ["documentType"]);
  return {
    id,
    documentType: documentType === "oficio" || documentType === "mandado" ? documentType : null,
    fileName: readString(item, ["fileName"]) ?? null,
    uploadedAt: readString(item, ["uploadedAt"]) ?? "",
    uploadedByName: readString(item, ["uploadedByName"]) ?? null,
  };
}

/** Os campos de saída da ficha só existem para quem pode: ausência fica ausente, nunca lista vazia nem zero. */
function adaptExitView(item: Record<string, unknown>, processId: string): Pick<ProcessDetail, "exitDocuments" | "exitAct"> {
  const documents = readArray(item.exitDocuments);
  const exit = readRecord(item.exitAct);
  const act = exit ? adaptProcessExitActResponse({ data: { ...exit, id: processId, processId } }) : null;
  return {
    ...(documents ? { exitDocuments: documents.map(adaptExitDocument).filter((entry): entry is CustodyDocumentOption => Boolean(entry)) } : {}),
    ...(act && exit ? { exitAct: { ...act, document: adaptExitDocument(exit.document), debtHidden: !("debtOpenAmount" in exit) } } : {}),
  };
}

function adaptYardTransferView(input: unknown): YardTransferView | null {
  const item = readRecord(input);
  const [id, processId, fromYardId, toYardId, toSpotId, toSpotCode, startedAt] =
    ["id", "processId", "fromYardId", "toYardId", "toSpotId", "toSpotCode", "startedAt"].map((key) => readString(item, [key]));
  if (!item || !id || !processId || !fromYardId || !toYardId || !toSpotId || !toSpotCode || !startedAt) return null;
  return {
    id,
    processId,
    vehiclePlate: readString(item, ["vehiclePlate"]) ?? null,
    vehicleBrand: readString(item, ["vehicleBrand"]) ?? null,
    vehicleModel: readString(item, ["vehicleModel"]) ?? null,
    fromYardId,
    fromYardName: readString(item, ["fromYardName"]) ?? "Não informado",
    toYardId,
    toYardName: readString(item, ["toYardName"]) ?? "Não informado",
    toSpotId,
    toSpotCode,
    authorizedByName: readString(item, ["authorizedByName"]) ?? null,
    startedAt,
  };
}

/** null = resposta fora do contrato (nunca "nenhuma troca"). */
export function adaptYardTransfersResponse(response: unknown): YardTransferView[] | null {
  const rows = readArray(readRecord(response)?.data);
  return rows ? rows.map(adaptYardTransferView).filter((item): item is YardTransferView => item !== null) : null;
}

/** null = resposta fora do contrato (nunca "nenhum pátio"). */
export function adaptYardTransferOptions(response: unknown): YardTransferOption[] | null {
  const rows = readArray(readRecord(readRecord(response)?.data)?.yards);
  if (!rows) return null;
  return rows.flatMap((row): YardTransferOption[] => {
    const yard = readRecord(row);
    const [id, name] = [readString(yard, ["id"]), readString(yard, ["name"])];
    if (!id || !name) return [];
    const spots = (readArray(yard?.spots) ?? []).flatMap((item) => {
      const spot = readRecord(item);
      const [spotId, code] = [readString(spot, ["id"]), readString(spot, ["code"])];
      return spotId && code ? [{ id: spotId, code, vehicleClassLabel: getVehicleClassLabel(readString(spot, ["vehicleClass"])), covered: spot?.covered === true }] : [];
    });
    return [{ id, name, spots }];
  });
}

export function adaptYardTransferStarted(response: unknown): YardTransferStarted | null {
  const data = readRecord(readRecord(response)?.data);
  const id = readString(data, ["id"]);
  const processId = readString(data, ["processId"]);
  return id && processId && readString(data, ["status"]) === "IN_TRANSIT" ? { id, processId } : null;
}

// Vínculo presente é vínculo, mesmo incompleto: a proteção não depende de nome nem de lote legíveis.
function adaptAuctionLink(event: Record<string, unknown> | undefined): ProcessAuctionLink | null {
  if (!event) return null;
  return { id: readString(event, ["id"]) ?? null, name: readString(event, ["name"]) ?? null, lotId: readString(event, ["lotId"]) ?? null };
}

function adaptCurrentSpot(input: Record<string, unknown> | undefined): { readonly id: string; readonly code: string } | null {
  const id = readString(input, ["id"]);
  const code = readString(input, ["code"]);
  return id && code ? { id, code } : null;
}

function adaptDetail(input: unknown): ProcessDetail | null {
  const base = adaptListItem(input);
  const item = readRecord(input);
  if (!base || !item) return null;
  const yardTransfer = adaptYardTransferView(item.yardTransfer);
  return {
    ...base,
    ...adaptExitView(item, base.id),
    ...(yardTransfer ? { yardTransfer } : {}),
    ...("currentSpot" in item ? { currentSpot: adaptCurrentSpot(readRecord(item.currentSpot)) } : {}),
    activeAuctionEvent: adaptAuctionLink(readRecord(item.activeAuctionEvent)),
    vehicleChassis: readString(item, ["vehicleChassis", "vehicle_chassis"]) ?? null,
    vehicleRenavam: readString(item, ["vehicleRenavam", "vehicle_renavam"]) ?? null,
    vehicleBrand: readString(item, ["vehicleBrand", "vehicle_brand"]) ?? null,
    vehicleModel: readString(item, ["vehicleModel", "vehicle_model"]) ?? null,
    vehicleColor: readString(item, ["vehicleColor", "vehicle_color"]) ?? null,
    vehicleYear: readNumber(item, ["vehicleYear", "vehicle_year"]) ?? null,
    unidentifiedReason: readString(item, ["unidentifiedReason", "unidentified_reason"]) ?? null,
    originAgentName: readString(item, ["originAgentName", "origin_agent_name"]) ?? null,
    authorityCaseNumber: readString(item, ["authorityCaseNumber", "authority_case_number"]) ?? null,
    incidentReportNumber: readString(item, ["incidentReportNumber", "incident_report_number"]) ?? null,
    legalBasis: readString(item, ["legalBasis", "legal_basis"]) ?? null,
    serviceOrderId: readString(item, ["serviceOrderId", "service_order_id"]) ?? null,
    custodyHashHead: readString(item, ["custodyHashHead", "custody_hash_head"]) ?? null,
    updatedAt: readString(item, ["updatedAt", "updated_at"]) ?? base.createdAt,
    engineNumber: readString(item, ["engineNumber", "engine_number"]) ?? null,
    driverName: readString(item, ["driverName", "driver_name"]) ?? null,
    supplierId: readString(item, ["supplierId", "supplier_id"]) ?? null,
    towDriverId: readString(item, ["towDriverId", "tow_driver_id"]) ?? null,
    authorityCredentialId: readString(item, ["authorityCredentialId", "authority_credential_id"]) ?? null,
    removalCalledTime: readString(item, ["removalCalledTime", "removal_called_time"]) ?? null,
    removalArrivalTime: readString(item, ["removalArrivalTime", "removal_arrival_time"]) ?? null,
    removalDistanceKm: readString(item, ["removalDistanceKm", "removal_distance_km"]) ?? null,
    removalOriginCity: readString(item, ["removalOriginCity", "removal_origin_city"]) ?? null,
    removalDestinationCity: readString(item, ["removalDestinationCity", "removal_destination_city"]) ?? null,
    entryRecordOnly: item.entryRecordOnly === true,
    billingEnteredAt: readString(item, ["billingEnteredAt"]) ?? null,
    ownerName: readString(readRecord(item["owner"]), ["name"]) ?? null,
    ownerAddress: adaptOwnerAddress(readRecord(readRecord(item["owner"])?.["address"])),
    legalRestrictions: (readArray(item.legalRestrictions) ?? readArray(item.legal_restrictions) ?? [])
      .map(adaptLegalRestriction)
      .filter((restriction): restriction is LegalRestriction => restriction !== null),
    operationalProfile: adaptOperationalProfile(readRecord(item.operationalProfile) ?? readRecord(item.operational_profile)),
    regimeEntryCompositionRequired: readBoolean(item, ["regimeEntryCompositionRequired"]) === true, // M03-03e-b F-4
    canConfirmReceptionDocuments: readBoolean(item, ["canConfirmReceptionDocuments"]) === true,
    canRegisterReceptionPending: readBoolean(item, ["canRegisterReceptionPending"]) === true,
    canReceiveVehicle: readBoolean(item, ["canReceiveVehicle"]) === true,
  };
}

// B-LEG-M01-04 (04b, passo 3 do C3) — motivos em texto da linha. O vetor do servidor passa como veio: vazio continua
// vazio (a tela diz "Nada registrado", T-03); item sem motivo é descartado (nunca alerta mudo, só de cor).
function adaptRestrictionAlerts(item: Record<string, unknown>): RestrictionAlert[] {
  return (readArray(item.restrictionAlerts) ?? readArray(item.restriction_alerts) ?? [])
    .map((entry) => {
      const record = readRecord(entry);
      const type = readString(record, ["type"]);
      const reason = readString(record, ["reason"]);
      if (!type || !reason) return null;
      return { type, typeLabel: readString(record, ["typeLabel", "type_label"]) ?? type, reason };
    })
    .filter((alert): alert is RestrictionAlert => alert !== null);
}

function adaptLegalRestriction(input: unknown): LegalRestriction | null {
  const item = readRecord(input);
  const id = readString(item, ["id"]);
  const type = readString(item, ["type"]);
  const validFrom = readString(item, ["validFrom", "valid_from"]);
  if (!item || !id || !type || !validFrom) return null;
  const origin = readString(item, ["origin"]) ?? "";
  return {
    id,
    type,
    typeLabel: readString(item, ["typeLabel", "type_label"]) ?? type,
    reason: readString(item, ["reason"]) ?? "",
    origin,
    originLabel: readString(item, ["originLabel", "origin_label"]) ?? origin,
    validFrom,
    validTo: readString(item, ["validTo", "valid_to"]) ?? null,
    caseNumber: readString(item, ["caseNumber", "case_number"]) ?? null,
  };
}

function adaptOperationalProfile(input: Record<string, unknown> | undefined): OperationalProfile | null {
  if (!input) return null;
  return {
    removalKm: readString(input, ["removalKm", "removal_km"]) ?? null,
    removalPlatformType: readString(input, ["removalPlatformType", "removal_platform_type"]) ?? null,
    // Chave ausente = o servidor não manda o valor declarado a quem não tem a permissão de valores (undefined);
    // chave presente sem valor = "Não informado" (null). Nunca vira zero.
    ...("declaredVehicleValue" in input || "declared_vehicle_value" in input
      ? { declaredVehicleValue: readString(input, ["declaredVehicleValue", "declared_vehicle_value"]) ?? null }
      : {}),
    updatedAt: readString(input, ["updatedAt", "updated_at"]) ?? null,
  };
}

function adaptEvent(input: unknown): CustodyEventItem | null {
  const item = readRecord(input);
  if (!item) return null;
  const id = readString(item, ["id"]);
  if (!id) return null;
  const type = coerceEventType(readString(item, ["type"]));
  const payloadRecord = readRecord(item.payload) ?? null;
  return {
    id,
    seq: readNumber(item, ["seq"]) ?? 0,
    type,
    typeLabel: readString(item, ["typeLabel"]) ?? getEventTypeLabel(type),
    payload: payloadRecord,
    occurredAt: readString(item, ["occurredAt", "occurred_at"]) ?? new Date().toISOString(),
    actorId: readString(item, ["actorId", "actor_id"]) ?? null,
    prevHash: readString(item, ["prevHash", "prev_hash"]) ?? null,
    hash: readString(item, ["hash"]) ?? null,
    createdAt: readString(item, ["createdAt", "created_at"]) ?? new Date().toISOString(),
    approvalUndo: adaptApprovalUndo(readRecord(item.approvalUndo)),
  };
}

function adaptApprovalUndo(record: Record<string, unknown> | undefined): ApprovalUndoEntry | undefined {
  if (!record) return undefined;
  const read = (key: keyof ApprovalUndoEntry) => readString(record, [key]) ?? null;
  return {
    approvedByName: read("approvedByName"),
    approvedAt: read("approvedAt"),
    authorityReference: read("authorityReference"),
    documentType: read("documentType"),
    documentUploadedAt: read("documentUploadedAt"),
    undoneByName: read("undoneByName"),
    reason: read("reason"),
    samePersonReason: read("samePersonReason"),
  };
}

const UNDO_DOCUMENT_LABELS: Record<string, string> = { oficio: "Ofício de liberação", mandado: "Mandado judicial" };

/** O que a linha do tempo conta de uma autorização desfeita, em pares rótulo e valor. Motivo que não veio não vira linha. */
export function describeApprovalUndo(undo: ApprovalUndoEntry): EventPayloadEntry[] {
  const document = undo.documentType
    ? `${UNDO_DOCUMENT_LABELS[undo.documentType] ?? "Documento"}${undo.documentUploadedAt ? `, anexado em ${formatDateTime(undo.documentUploadedAt)}` : ""}`
    : "Sem documento guardado";
  const entries: readonly (readonly [string, string | null])[] = [
    ["Desfeita por", undo.undoneByName ?? "Não informado"],
    ["Motivo", undo.reason],
    ["Tinha sido autorizada por", undo.approvedByName ?? "Não informado"],
    ["Em", undo.approvedAt ? formatDateTime(undo.approvedAt) : null],
    ["Número do documento", undo.authorityReference],
    ["Documento", document],
    ["Motivo de ter autorizado sem outra pessoa", undo.samePersonReason],
  ];
  return entries.flatMap(([label, value]) => (value ? [{ label, value }] : []));
}

function adaptInspection(item: Record<string, unknown>): InspectionData | null {
  const id = readString(item, ["id"]);
  if (!id) return null;
  const signatureStatus = coerceSignature(readString(item, ["signatureStatus", "signature_status"]));
  return {
    id,
    processId: readString(item, ["processId", "process_id"]) ?? "",
    inspectedAt: readString(item, ["inspectedAt", "inspected_at"]) ?? new Date().toISOString(),
    agentName: readString(item, ["agentName", "agent_name"]) ?? null,
    bodyworkState: readString(item, ["bodyworkState", "bodywork_state"]) ?? null,
    paintState: readString(item, ["paintState", "paint_state"]) ?? null,
    tiresState: readString(item, ["tiresState", "tires_state"]) ?? null,
    internalObjects: readString(item, ["internalObjects", "internal_objects"]) ?? null,
    missingEquipment: readString(item, ["missingEquipment", "missing_equipment"]) ?? null,
    odometerKm: readString(item, ["odometerKm", "odometer_km"]) ?? null,
    ...adaptInspectionAssessment(item),
    observations: readString(item, ["observations"]) ?? null,
    signerName: readString(item, ["signerName", "signer_name"]) ?? null,
    signatureStatus,
    signatureStatusLabel: readString(item, ["signatureStatusLabel"]) ?? getSignatureLabel(signatureStatus),
    signedAt: readString(item, ["signedAt", "signed_at"]) ?? null,
    completedAt: readString(item, ["completedAt", "completed_at"]) ?? null,
  };
}

function adaptPhoto(input: unknown): InspectionPhotoItem | null {
  const item = readRecord(input);
  if (!item) return null;
  const id = readString(item, ["id"]);
  const fileUrl = readString(item, ["downloadPath", "download_path", "fileUrl", "file_url"]);
  if (!id || !fileUrl) return null;
  const stage = readString(item, ["stage"]);
  const position = readString(item, ["position"]);
  const presentationId = readString(item, ["presentationId", "presentation_id"]);
  return {
    id,
    ...(presentationId ? { presentationId } : {}),
    stage: coercePhotoStage(stage),
    position: position ?? null,
    set: position ?? stage ?? readString(item, ["set"]) ?? "GERAL",
    fileUrl,
    status: readString(item, ["status"]) ?? "stored",
    createdAt: readString(item, ["createdAt", "created_at"]) ?? new Date().toISOString(),
    uploadedByName: readString(item, ["uploadedByName", "uploaded_by_name"]) ?? null,
    duplicate: readBoolean(item, ["duplicate"]) ?? false,
  };
}

function adaptPhotoHistoryItem(input: unknown): InspectionPhotoHistoryItem | null {
  const photo = adaptPhoto(input);
  const item = readRecord(input);
  if (!photo || !item) return null;
  return {
    ...photo,
    invalidatedReason: readString(item, ["invalidatedReason", "invalidated_reason"]) ?? null,
    invalidatedBy: readString(item, ["invalidatedBy", "invalidated_by"]) ?? null,
    invalidatedByName: readString(item, ["invalidatedByName", "invalidated_by_name"]) ?? null,
    invalidatedAt: readString(item, ["invalidatedAt", "invalidated_at"]) ?? null,
  };
}

function adaptPhotoStageDescriptor(input: unknown): InspectionPhotoStageDescriptor | null {
  const item = readRecord(input);
  const code = coercePhotoStage(readString(item, ["code"]));
  const label = readString(item, ["label"]);
  return code && label ? { code, label } : null;
}

function adaptPhotoPositionDescriptor(input: unknown): InspectionPhotoPositionDescriptor | null {
  const item = readRecord(input);
  const stage = coercePhotoStage(readString(item, ["stage"]));
  const code = readString(item, ["code"]);
  const label = readString(item, ["label"]);
  const howTo = readString(item, ["howTo", "how_to"]);
  if (!stage || !code || !label || !howTo) return null;
  return {
    stage,
    code,
    label,
    howTo,
    recommended: readBoolean(item, ["recommended"]) ?? false,
    compareKey: readString(item, ["compareKey", "compare_key"]) ?? null,
  };
}

function coercePhotoStage(value: string | undefined): InspectionPhotoStage | null {
  return value === "ENTRY" || value === "EXIT" || value === "DOCUMENTS" || value === "REPAIRS" ? value : null;
}

function adaptPagination(
  payload: Record<string, unknown> | undefined,
  dataRecord: Record<string, unknown> | undefined,
  fallbackTotal: number,
): ProcessesPagination {
  const pagination = readRecord(dataRecord?.pagination) ?? readRecord(payload?.pagination);
  return {
    limit: readNumber(pagination, ["limit"]) ?? 20,
    offset: readNumber(pagination, ["offset"]) ?? 0,
    total: readNumber(pagination, ["total"]) ?? fallbackTotal,
  };
}

function coerceStatus(value: string | undefined): ImpoundStatus {
  return value && STATUSES.includes(value as ImpoundStatus) ? (value as ImpoundStatus) : "IN_REMOVAL";
}

// B-LEG-M01-05 (05c, D2) — bloqueio ativo derivado dos eventos (o servidor grava `payload.action` "HOLD" ou
// "HOLD_RELEASE" e devolve todos os eventos em ordem de `seq`). Do último para o primeiro: o primeiro marcador achado
// decide. O bloqueio judicial da FSM antiga não traz `action` e não conta (o caminho judicial da FSM segue igual).
export function deriveActiveHold(events: readonly CustodyEventItem[]): ActiveHold | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const item = events[index];
    const action = typeof item?.payload?.action === "string" ? item.payload.action : null;
    if (action === "HOLD_RELEASE") return null;
    if (action === "HOLD" && item) {
      const from = item.payload?.from;
      return { originStatus: coerceStatus(typeof from === "string" ? from : undefined), since: item.occurredAt };
    }
  }
  return null;
}

/** B-GRV-PROCESSO-ENTRADA-REENVIO (F2) — de qual processo este anulado é repetido, lido do evento da anulação. */
export function deriveDuplicateOf(events: readonly CustodyEventItem[]): string | null {
  for (const item of events) {
    const original = item.payload?.duplicateOfProcessId;
    if (item.payload?.to === "CANCELLED" && typeof original === "string" && original) return original;
  }
  return null;
}

/** B-LEG-M09-05 — em qual processo este veículo voltou depois da saída, lido do evento que liga os dois. */
export function deriveReturnProcess(events: readonly CustodyEventItem[], processId: string): string | null {
  for (const item of events) {
    const returned = item.payload?.newProcessId;
    if (typeof returned === "string" && returned && returned !== processId) return returned;
  }
  return null;
}

function coerceEventType(value: string | undefined): CustodyEventType {
  return value && EVENT_TYPES.includes(value as CustodyEventType) ? (value as CustodyEventType) : "STATUS_CHANGE";
}

function coerceSignature(value: string | undefined): SignatureStatus {
  return value && SIGNATURE_STATUSES.includes(value as SignatureStatus) ? (value as SignatureStatus) : "ABSENT";
}

function readArray(value: unknown): unknown[] | undefined {
  return Array.isArray(value) ? value : undefined;
}

function readRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function readString(input: Record<string, unknown> | undefined, keys: readonly string[]): string | undefined {
  if (!input) return undefined;
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function readNumber(input: Record<string, unknown> | undefined, keys: readonly string[]): number | undefined {
  if (!input) return undefined;
  for (const key of keys) {
    const value = input[key];
    const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function readBoolean(input: Record<string, unknown> | undefined, keys: readonly string[]): boolean | undefined {
  if (!input) return undefined;
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "boolean") return value;
    if (value === "true") return true;
    if (value === "false") return false;
  }
  return undefined;
}

function adaptOwnerAddress(input: Record<string, unknown> | undefined): ProcessOwnerAddress | null {
  if (!input) return null;
  return {
    postalCode: readString(input, ["postalCode", "postal_code"]) ?? undefined,
    street: readString(input, ["street"]) ?? undefined,
    number: readString(input, ["number"]) ?? undefined,
    complement: readString(input, ["complement"]) ?? undefined,
    neighborhood: readString(input, ["neighborhood"]) ?? undefined,
    city: readString(input, ["city"]) ?? undefined,
    state: readString(input, ["state"]) ?? undefined,
    ibge: readString(input, ["ibge"]) ?? undefined,
  };
}

function normalize(value: string): string {
  return value.trim().toLowerCase();
}

// ─────────────────────── Ω-VID PR-08 — Checklist do Guincho (aba do dossiê) ───────────────────────
// Rótulos/tons PT-BR do estado da ChecklistRun (o dossiê só LÊ; o preenchimento é do guincheiro no mobile).
const CHECKLIST_RUN_STATUSES: readonly ChecklistRunStatus[] = [
  "in_progress", "completed", "completed_with_divergence", "pending_acknowledgement", "cancelled",
];

const CHECKLIST_RUN_STATUS_LABELS: Record<ChecklistRunStatus, string> = {
  in_progress: "Em preenchimento",
  completed: "Concluído",
  completed_with_divergence: "Concluído com avarias",
  pending_acknowledgement: "Aguardando ciência",
  cancelled: "Cancelado",
};

const CHECKLIST_RUN_STATUS_TONES: Record<ChecklistRunStatus, ChipTone> = {
  in_progress: "info",
  completed: "success",
  completed_with_divergence: "warning",
  pending_acknowledgement: "pending",
  cancelled: "default",
};

export function getChecklistRunStatusLabel(status: ChecklistRunStatus | string | null | undefined): string {
  return CHECKLIST_RUN_STATUS_LABELS[(status ?? "in_progress") as ChecklistRunStatus] ?? "Em preenchimento";
}

export function getChecklistRunStatusTone(status: ChecklistRunStatus | string | null | undefined): ChipTone {
  return CHECKLIST_RUN_STATUS_TONES[(status ?? "in_progress") as ChecklistRunStatus] ?? "default";
}

// B-SAN3-11 (ciclo 2, D-C2-1) — as três chaves de versão fazem parte do contrato de 12 chaves do resumo. `null` EMITIDO
// pelo backend quer dizer "não se aplica" (vigente/única); chave AUSENTE ou valor inválido NÃO é `null`: é contrato
// quebrado e fica do lado fechado — a resposta inteira é recusada (o hook mostra o estado de erro, nenhuma linha), porque
// um item sem a chave é renderizável ERRADO (a substituída viraria "Concluído"). Não se captura aqui.
export class ChecklistRunContractError extends Error {
  name = "ChecklistRunContractError";
}

function readVersionRef(record: Record<string, unknown>, keys: readonly [string, string]): string | null {
  for (const key of keys) {
    if (!(key in record)) continue;
    const value = record[key];
    if (value === null) return null;
    if (typeof value === "string" && value.trim()) return value.trim();
    throw new ChecklistRunContractError(`campo de versão inválido: ${key}`);
  }
  throw new ChecklistRunContractError(`campo de versão ausente: ${keys[0]}`);
}

function adaptChecklistRun(input: unknown): ChecklistRunSummaryItem | null {
  const record = readRecord(input);
  if (!record) return null;
  const id = readString(record, ["id"]);
  const templateId = readString(record, ["templateId", "template_id"]);
  const startedAt = readString(record, ["startedAt", "started_at"]);
  if (!id || !templateId || !startedAt) return null;
  const readings = readRecord(record["collectionInstruments"]);
  const rawStatus = readString(record, ["status"]);
  const status = (CHECKLIST_RUN_STATUSES as readonly string[]).includes(rawStatus ?? "")
    ? (rawStatus as ChecklistRunStatus)
    : "in_progress";
  return {
    id,
    templateId,
    templateName: readString(record, ["templateName", "template_name"]) ?? null,
    templateVersion: readNumber(record, ["templateVersion", "template_version"]) ?? 1,
    role: readString(record, ["role"]) ?? null,
    status,
    relatedEntityType: readString(record, ["relatedEntityType", "related_entity_type"]) ?? null,
    relatedEntityId: readString(record, ["relatedEntityId", "related_entity_id"]) ?? null,
    startedAt,
    completedAt: readString(record, ["completedAt", "completed_at"]) ?? null,
    reopenedFromRunId: readVersionRef(record, ["reopenedFromRunId", "reopened_from_run_id"]),
    supersededByRunId: readVersionRef(record, ["supersededByRunId", "superseded_by_run_id"]),
    currentRunId: readVersionRef(record, ["currentRunId", "current_run_id"]),
    historical: record["historical"] === true,
    ...(readings ? {
      collectionInstruments: {
        odometerKm: typeof readings.odometerKm === "number" ? readings.odometerKm : null,
        fuelLevel: typeof readings.fuelLevel === "string" ? readings.fuelLevel : null,
      },
    } : {}),
    collectionJustification: adaptCollectionJustification(record["collectionJustification"]),
  };
}

function adaptCollectionJustification(value: unknown): ChecklistRunSummaryItem["collectionJustification"] {
  const record = readRecord(value);
  const reason = record ? readString(record, ["reason"]) : undefined;
  const justifiedAt = record ? readString(record, ["justifiedAt"]) : undefined;
  if (!record || !reason || !justifiedAt) return null;
  return { reason, justifiedByName: readString(record, ["justifiedByName"]) ?? null, justifiedAt };
}

export function adaptYardChecklistComparison(response: unknown): YardChecklistComparison {
  const data = readRecord(readRecord(response)?.data);
  const state = data?.state;
  const acknowledgementStatus = data?.acknowledgementStatus;
  const exitProofStatus = readString(data, ["exitProofStatus"]);
  const differences = readArray(data?.differences);
  if ((state !== "missing_entry" && state !== "missing_exit" && state !== "incompatible_models" && state !== "comparable") ||
      (acknowledgementStatus !== "not_required" && acknowledgementStatus !== "pending" && acknowledgementStatus !== "acknowledged") ||
      !exitProofStatus || !differences) {
    throw new ChecklistRunContractError("comparação das vistorias inválida");
  }
  return {
    state,
    acknowledgementStatus,
    exitProofStatus,
    entryRunId: readString(data, ["entryRunId"]) ?? null,
    exitRunId: readString(data, ["exitRunId"]) ?? null,
    entryStatus: readString(data, ["entryStatus"]) ?? null,
    exitStatus: readString(data, ["exitStatus"]) ?? null,
    releaseId: readString(data, ["releaseId"]) ?? null,
    recipientName: readString(data, ["recipientName"]) ?? null,
    recipientPartyId: readString(data, ["recipientPartyId"]) ?? null,
    recipientVersion: readNumber(data, ["recipientVersion"]) ?? null,
    differences: state !== "comparable" ? [] : differences.map((value) => {
      const item = readRecord(value);
      const componentKey = readString(item, ["componentKey"]);
      const label = readString(item, ["label"]);
      if (!componentKey || !label || !item || !("entryValue" in item) || !("exitValue" in item)) {
        throw new ChecklistRunContractError("diferença de vistoria inválida");
      }
      return { componentKey, label, entryValue: item.entryValue, exitValue: item.exitValue };
    }),
  };
}

export type YardExitInspectionAction =
  | { readonly kind: "hidden" | "start" | "empty" | "invalid" }
  | { readonly kind: "summary"; readonly status: ChecklistRunStatus }
  | { readonly kind: "open"; readonly runId: string; readonly status: ChecklistRunStatus };

export function yardExitInspectionAction(
  processId: string,
  runs: readonly ChecklistRunSummaryItem[],
  permissions: readonly string[],
): YardExitInspectionAction {
  if (!permissions.includes("impound:read") || !permissions.includes("checklist_runs:read")) {
    return { kind: "hidden" };
  }

  const exitRuns = runs.filter((run) => run.role === "custody_exit" && !run.historical);
  const current = exitRuns.filter((run) => run.supersededByRunId === null && run.currentRunId === null);
  if (exitRuns.some((run) => run.relatedEntityType !== "impound_process" || run.relatedEntityId !== processId) ||
      (exitRuns.length > 0 && current.length !== 1)) {
    return { kind: "invalid" };
  }

  const canOpenRuntime = permissions.includes("impound:yard_exit_checklist_execute");
  const run = current[0];
  if (run) {
    return canOpenRuntime ? { kind: "open", runId: run.id, status: run.status } : { kind: "summary", status: run.status };
  }
  return { kind: canOpenRuntime ? "start" : "empty" };
}

export function selectCurrentYardExitRun(response: unknown, processId: string): ChecklistRunSummaryItem | null {
  const items = readArray(readRecord(response)?.items);
  if (!items) throw new ChecklistRunContractError("lista de vistorias inválida");

  const exits = items.flatMap((item) => {
    const record = readRecord(item);
    if (!record || !(record.role === null || typeof record.role === "string")) {
      throw new ChecklistRunContractError("tipo de vistoria inválido");
    }
    if (record.role !== "custody_exit") return [];

    const run = adaptChecklistRun(record);
    if (!run || !CHECKLIST_RUN_STATUSES.includes(record.status as ChecklistRunStatus) ||
        run.relatedEntityType !== "impound_process" ||
        run.relatedEntityId?.toLowerCase() !== processId.toLowerCase()) {
      throw new ChecklistRunContractError("vistoria de saída inválida");
    }
    return [run];
  });

  const current = exits.filter((run) => run.supersededByRunId === null && run.currentRunId === null);
  if (exits.length && current.length !== 1) {
    throw new ChecklistRunContractError("vistoria de saída vigente indeterminada");
  }
  return current[0] ?? null;
}

export function adaptChecklistRunsResponse(response: unknown): ChecklistRunSummaryItem[] {
  const payload = readRecord(response);
  const dataRecord = readRecord(payload?.data);
  const itemsSource = Array.isArray(response) ? response : readArray(dataRecord?.items) ?? readArray(payload?.items) ?? [];
  const runs = itemsSource.map((item) => adaptChecklistRun(item)).filter((item): item is ChecklistRunSummaryItem => Boolean(item));
  // Mais recentes primeiro (startedAt desc) — o guincheiro/operador vê o último preenchimento no topo.
  return runs.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

// ─────────────── B-LEG-M02-10 fatia 10d — versões da vistoria de recepção (EMENDA 10d-AP, item 4) ───────────────
// Molde: `adaptChecklistRunsResponse` + `ChecklistRunContractError`. A versão é PROVA: chave obrigatória ausente ou
// valor inválido não vira padrão silencioso — a resposta inteira é recusada (o hook mostra o estado de erro), porque um
// item sem `version`/`state`/`createdAt` seria renderizado ERRADO (ex.: a correção passaria por original). Allowlist: só
// o laudo e os metadados; `authorId`, `completedBy`, `tenantId` e os ids de anexo das fotos são descartados aqui.
export class InspectionVersionContractError extends Error {
  name = "InspectionVersionContractError";
}

const INSPECTION_VERSION_STATES: readonly InspectionVersionState[] = ["ORIGINAL", "CORRECTION"];

function requireVersionString(record: Record<string, unknown>, keys: readonly string[]): string {
  const value = readString(record, keys);
  if (value === undefined) throw new InspectionVersionContractError(`campo da versão ausente: ${keys[0]}`);
  return value;
}

function adaptInspectionAssessment(record: Record<string, unknown>): InspectionAssessmentFields {
  return {
    doorCount: readNumber(record, ["doorCount", "door_count"]) ?? null,
    manufactureYear: readNumber(record, ["manufactureYear", "manufacture_year"]) ?? null,
    // Campos antigos fora da lista conservam o texto original.
    plateCondition: typeof record.plateCondition === "string" && record.plateCondition !== "" ? record.plateCondition : null,
    fuelType: typeof record.fuelType === "string" && record.fuelType !== "" ? record.fuelType : null,
    fuelQuantity: readString(record, ["fuelQuantity", "fuel_quantity"]) ?? null,
    hasKey: readBoolean(record, ["hasKey", "has_key"]) ?? null,
  };
}

function adaptInspectionLaudo(input: unknown): InspectionLaudo {
  const record = readRecord(input);
  if (!record) throw new InspectionVersionContractError("laudo da versão ausente");
  return {
    ...adaptInspectionAssessment(record),
    inspectedAt: requireVersionString(record, ["inspectedAt", "inspected_at"]),
    agentName: readString(record, ["agentName", "agent_name"]) ?? null,
    bodyworkState: readString(record, ["bodyworkState", "bodywork_state"]) ?? null,
    paintState: readString(record, ["paintState", "paint_state"]) ?? null,
    tiresState: readString(record, ["tiresState", "tires_state"]) ?? null,
    internalObjects: readString(record, ["internalObjects", "internal_objects"]) ?? null,
    missingEquipment: readString(record, ["missingEquipment", "missing_equipment"]) ?? null,
    odometerKm: readString(record, ["odometerKm", "odometer_km"]) ?? null,
    observations: readString(record, ["observations"]) ?? null,
    signerName: readString(record, ["signerName", "signer_name"]) ?? null,
    signatureStatus: coerceSignature(readString(record, ["signatureStatus", "signature_status"])),
    signedAt: readString(record, ["signedAt", "signed_at"]) ?? null,
    completedAt: readString(record, ["completedAt", "completed_at"]) ?? null,
  };
}

function adaptInspectionVersion(input: unknown): InspectionVersionItem {
  const record = readRecord(input);
  if (!record) throw new InspectionVersionContractError("versão da vistoria inválida");
  const version = readNumber(record, ["version"]);
  if (version === undefined || !Number.isInteger(version) || version < 1) throw new InspectionVersionContractError("número da versão inválido");
  const rawState = readString(record, ["state"]);
  if (!rawState || !(INSPECTION_VERSION_STATES as readonly string[]).includes(rawState)) throw new InspectionVersionContractError("estado da versão inválido");
  const state = rawState as InspectionVersionState;
  return {
    id: requireVersionString(record, ["id"]),
    version,
    state,
    stateLabel: readString(record, ["stateLabel", "state_label"]) ?? (state === "CORRECTION" ? "Correção" : "Original"),
    reason: readString(record, ["reason"]) ?? null,
    previousVersionId: readString(record, ["previousVersionId", "previous_version_id"]) ?? null,
    createdAt: requireVersionString(record, ["createdAt", "created_at"]),
    laudo: adaptInspectionLaudo(record.inspection),
  };
}

/** GET …/inspection/versions → `{ currentVersion, items }`, itens em ordem crescente de versão. */
export function adaptInspectionVersionsResponse(response: unknown): InspectionVersionsData {
  const payload = readRecord(response);
  const data = readRecord(payload?.data) ?? payload;
  const currentVersion = readNumber(data, ["currentVersion", "current_version"]);
  if (currentVersion === undefined || !Number.isInteger(currentVersion) || currentVersion < 1) {
    throw new InspectionVersionContractError("versão vigente ausente");
  }
  const itemsSource = readArray(data?.items);
  if (!itemsSource) throw new InspectionVersionContractError("lista de versões ausente");
  const items = itemsSource.map(adaptInspectionVersion).sort((a, b) => a.version - b.version);
  return { currentVersion, items };
}

/** POST …/inspection/versions (201) → a versão nova e a corrigida. */
export function adaptInspectionCorrectionResponse(response: unknown): InspectionCorrectionResult {
  const payload = readRecord(response);
  const data = readRecord(payload?.data) ?? payload;
  return { version: adaptInspectionVersion(data?.version), previous: adaptInspectionVersion(data?.previous) };
}

// ─────────────────────── Ω-VID PR-09 — Histórico de Custódias (aba do dossiê) ───────────────────────
function adaptCustodyHistoryItem(input: unknown): CustodyHistoryItem | null {
  const record = readRecord(input);
  if (!record) return null;
  const id = readString(record, ["id"]);
  if (!id) return null;
  return {
    id,
    vehiclePlate: readString(record, ["vehiclePlate", "vehicle_plate"]) ?? null,
    vehicleUnidentified: readBoolean(record, ["vehicleUnidentified", "vehicle_unidentified"]) ?? false,
    status: readString(record, ["status"]) ?? "IN_REMOVAL",
    enteredAt: readString(record, ["enteredAt", "entered_at"]) ?? null,
    yardName: readString(record, ["yardName", "yard_name"]) ?? null,
    isCurrent: readBoolean(record, ["isCurrent", "is_current"]) ?? false,
  };
}

export function adaptCustodyHistoryResponse(response: unknown): CustodyHistoryItem[] {
  const payload = readRecord(response);
  const dataRecord = readRecord(payload?.data);
  const itemsSource = Array.isArray(response) ? response : readArray(dataRecord?.items) ?? readArray(payload?.items) ?? [];
  return itemsSource.map((item) => adaptCustodyHistoryItem(item)).filter((item): item is CustodyHistoryItem => Boolean(item));
}

// B-LEG-M01-04 (04b): textos e formato comuns à lista e à ficha. Ficam aqui, e não em processes.list.ts, para a ficha
// não importar a configuração de colunas da lista (o censo B-PADRAO-00 acusaria "ações na linha" na rota da ficha).

/** Texto honesto para o que o servidor não devolve (E-M.3): sem zero e sem traço que pareça valor. */
export const NO_SERVER_DATA = "Sem dado do servidor";

/** Linha sem restrição registrada: neutro, nunca "sem restrição" (T-03; lista vazia não prova ausência). */
export const NO_RESTRICTION_TEXT = "Nada registrado";

/** Contagem do servidor para a tela: carregando → "…"; sem resposta → "—" (nunca zero inventado). */
export function formatCount(value: number | null | undefined): string {
  if (value === undefined) return "…";
  if (value === null) return "—";
  return value.toLocaleString("pt-BR");
}

// B-LEG-M01-13 (fatia 13b) — consulta externa do veículo. Allowlist: só as chaves do §3.7 do plano entram no tipo da
// tela; chave desconhecida (inclusive custo, moeda, organização ou reserva) é descartada aqui e nunca chega ao DOM.
const VEHICLE_LOOKUP_STATUSES: readonly VehicleLookupStatus[] = ["FOUND", "NOT_FOUND", "FAILED"];
const VEHICLE_LOOKUP_APPLICATIONS: readonly VehicleLookupApplication[] = ["FILLED", "NO_EMPTY_FIELD", "NOT_APPLIED"];
const VEHICLE_LOOKUP_FIELDS: readonly VehicleLookupField[] = ["vehicleBrand", "vehicleModel", "vehicleColor", "vehicleYear", "vehicleChassis", "vehicleRenavam"];
const VEHICLE_LOOKUP_AVAILABILITIES: readonly VehicleLookupAvailability[] = ["AVAILABLE", "PROVIDER_UNAVAILABLE", "NO_DAILY_LIMIT", "LIMIT_REACHED"];

function adaptLookupVehicle(input: unknown): VehicleLookupVehicle | null {
  const record = readRecord(input);
  if (!record) return null;
  return {
    brand: readString(record, ["brand"]) ?? null,
    model: readString(record, ["model"]) ?? null,
    color: readString(record, ["color"]) ?? null,
    year: readNumber(record, ["year"]) ?? null,
    chassis: readString(record, ["chassis"]) ?? null,
    renavam: readString(record, ["renavam"]) ?? null,
  };
}

function adaptLookupRestrictions(input: unknown): VehicleLookupRestriction[] | null {
  const list = readArray(input);
  if (!list) return null;
  return list
    .map((entry) => readString(readRecord(entry), ["code"]))
    .filter((code): code is string => Boolean(code))
    .slice(0, 50)
    .map((code) => ({ code }));
}

function adaptVehicleLookupItem(input: unknown): VehicleLookupItem | null {
  const record = readRecord(input);
  const id = readString(record, ["id"]);
  const occurredAt = readString(record, ["occurredAt"]);
  const status = readString(record, ["status"]) as VehicleLookupStatus | undefined;
  if (!record || !id || !occurredAt || !status || !VEHICLE_LOOKUP_STATUSES.includes(status)) return null;
  const application = readString(record, ["vehicleApplication"]) as VehicleLookupApplication | undefined;
  const fields = (readArray(record.filledFields) ?? []).filter((field): field is VehicleLookupField => typeof field === "string" && VEHICLE_LOOKUP_FIELDS.includes(field as VehicleLookupField));
  const found = status === "FOUND";
  const unitCost = readString(record, ["unitCost"]);
  const currency = readString(record, ["currency"]);
  return {
    ...(unitCost !== undefined && currency !== undefined ? { unitCost, currency } : {}),
    id,
    occurredAt,
    source: readString(record, ["source"]) ?? null,
    status,
    failureReason: status === "FAILED" ? (readString(record, ["failureReason"]) ?? null) : null,
    vehicleApplication: found && application && VEHICLE_LOOKUP_APPLICATIONS.includes(application) ? application : null,
    filledFields: found ? fields : [],
    vehicle: found ? adaptLookupVehicle(record.vehicle) : null,
    restrictions: found ? adaptLookupRestrictions(record.restrictions) : null,
    observedAt: found ? (readString(record, ["observedAt"]) ?? null) : null,
    performedByName: readString(readRecord(record.performedBy), ["name"]) ?? null,
  };
}

export function adaptVehicleLookupPage(response: unknown): { readonly items: VehicleLookupItem[]; readonly nextCursor: string | null } {
  const data = readRecord(readRecord(response)?.data);
  const items = (readArray(data?.items) ?? []).map(adaptVehicleLookupItem).filter((item): item is VehicleLookupItem => Boolean(item));
  return { items, nextCursor: readString(data, ["nextCursor"]) ?? null };
}

export function adaptLatestVehicleLookupSummary(response: unknown) {
  const items = readArray(readRecord(readRecord(response)?.data)?.items);
  if (!items) throw new Error("Histórico de consulta inválido.");
  if (!items.length) return null;

  const item = readRecord(items[0]);
  const occurredAt = readString(item, ["occurredAt"]);
  if (!occurredAt) throw new Error("Data da consulta inválida.");
  return {
    source: readString(item, ["source"]) ?? null,
    occurredAt,
    observedAt: readString(item, ["observedAt"]) ?? null,
  };
}

/** Resposta do POST (201): o mesmo item do histórico, sem quem consultou (a tela relê o histórico logo depois). */
export function adaptVehicleLookupResult(response: unknown): VehicleLookupItem | null {
  return adaptVehicleLookupItem(readRecord(response)?.data);
}

export function adaptVehicleLookupQuota(response: unknown): VehicleLookupQuota | null {
  const data = readRecord(readRecord(response)?.data);
  const availability = readString(data, ["availability"]) as VehicleLookupAvailability | undefined;
  if (!data || !availability || !VEHICLE_LOOKUP_AVAILABILITIES.includes(availability)) return null;
  return {
    availability,
    dailyLimit: readNumber(data, ["dailyLimit"]) ?? null,
    usedToday: readNumber(data, ["usedToday"]) ?? 0,
    remainingToday: readNumber(data, ["remainingToday"]) ?? null,
    resetsAt: readString(data, ["resetsAt"]) ?? null,
  };
}

const OWNER_LOOKUP_STATUSES: readonly OwnerLookupStatus[] = ["FOUND", "NOT_FOUND", "FAILED"];
const OWNER_LOOKUP_APPLICATIONS: readonly OwnerLookupApplication[] = ["OWNER_CREATED", "OWNER_LINKED", "CONTACTS_MERGED", "SUGGESTION_MISMATCH", "SUGGESTION_UNCONFIRMED", "NOT_APPLIED"];

function adaptOwnerLookupBase(record: Record<string, unknown>): { status: OwnerLookupStatus; application: OwnerLookupApplication | null; contactsAdded: number } | null {
  const status = readString(record, ["status"]) as OwnerLookupStatus | undefined;
  if (!status || !OWNER_LOOKUP_STATUSES.includes(status)) return null;
  const application = readString(record, ["application"]) as OwnerLookupApplication | undefined;
  return { status, application: application && OWNER_LOOKUP_APPLICATIONS.includes(application) ? application : null, contactsAdded: readNumber(record, ["contactsAdded"]) ?? 0 };
}

export function adaptOwnerLookupResult(response: unknown): OwnerLookupResult | null {
  const data = readRecord(readRecord(response)?.data);
  const base = data ? adaptOwnerLookupBase(data) : null;
  if (!data || !base) return null;
  const suggestion = readRecord(data.ownerSuggestion);
  const reason = readString(suggestion, ["reason"]);
  return {
    ...base,
    suggestion: suggestion && (reason === "IDENTITY_MISMATCH" || reason === "IDENTITY_UNCONFIRMED")
      ? { reason, documentMasked: readString(suggestion, ["externalDocumentMasked"]) ?? null, nameMasked: readString(suggestion, ["externalDisplayNameMasked"]) ?? null }
      : null,
    remainingToday: readNumber(data, ["remainingToday"]) ?? null,
  };
}

export function adaptOwnerLookupPage(response: unknown): { readonly items: OwnerLookupCall[]; readonly nextCursor: string | null } {
  const data = readRecord(readRecord(response)?.data);
  const items = (readArray(data?.items) ?? []).flatMap((input): OwnerLookupCall[] => {
    const record = readRecord(input);
    const id = readString(record, ["id"]);
    const occurredAt = readString(record, ["occurredAt"]);
    const base = record ? adaptOwnerLookupBase(record) : null;
    if (!record || !id || !occurredAt || !base) return [];
    return [{ id, occurredAt, ...base, performedByName: readString(readRecord(record.performedBy), ["name"]) ?? null }];
  });
  return { items, nextCursor: readString(data, ["nextCursor"]) ?? null };
}
