// Ω5P PR-06 — Vistoria de recepção (Res. CONTRAN 1025/2026 art. 9º I / art. 14). Tipos + enums em INGLÊS
// validados na APP (SEM enum-CHECK no banco); labels PT-BR no DTO. km = Decimal(10,1) → string na fronteira.

// SET codes dos conjuntos fotográficos (art. 9º I "imagens do estado físico" + art. 14 §1º lataria/pintura/
// pneus/objetos). App-validado NO SERVIDOR no upload (nunca metadata livre do cliente). O default federal e o
// override por perfil vivem em impound.intake.ts.
export const PHOTO_SET_CODES = [
  "FRONT",
  "REAR",
  "LEFT",
  "RIGHT",
  "ROOF",
  "DASH_PANEL",
  "ENGINE",
  "CHASSIS_ID",
  "ODOMETER",
  "INNER_OBJECTS",
  "DAMAGES",
] as const;
export type PhotoSetCode = (typeof PHOTO_SET_CODES)[number];

export const PHOTO_STAGES = ["ENTRY", "EXIT", "DOCUMENTS", "REPAIRS"] as const;
export type PhotoStage = (typeof PHOTO_STAGES)[number];

export const ENTRY_PHOTO_POSITIONS = [
  ...PHOTO_SET_CODES,
  "ADDITIONAL_01",
  "ADDITIONAL_02",
  "ADDITIONAL_03",
  "ADDITIONAL_04",
  "ADDITIONAL_05",
  "ADDITIONAL_06",
  "ADDITIONAL_07",
] as const;
export const EXIT_PHOTO_POSITIONS = [
  "RELEASE_DOCUMENT",
  "PHOTO_01",
  "PHOTO_02",
  "PHOTO_03",
  "PHOTO_04",
  "PHOTO_05",
  "PHOTO_06",
  "PHOTO_07",
  "PHOTO_08",
  "PHOTO_09",
  "PHOTO_10",
  "PHOTO_11",
] as const;
export const AUXILIARY_PHOTO_POSITIONS = [
  "PHOTO_01",
  "PHOTO_02",
  "PHOTO_03",
  "PHOTO_04",
  "PHOTO_05",
  "PHOTO_06",
  "PHOTO_07",
  "PHOTO_08",
  "PHOTO_09",
  "PHOTO_10",
  "PHOTO_11",
  "PHOTO_12",
  "PHOTO_13",
  "PHOTO_14",
  "PHOTO_15",
  "PHOTO_16",
  "PHOTO_17",
  "PHOTO_18",
] as const;
export type PhotoPosition =
  | (typeof ENTRY_PHOTO_POSITIONS)[number]
  | (typeof EXIT_PHOTO_POSITIONS)[number]
  | (typeof AUXILIARY_PHOTO_POSITIONS)[number];

export type PhotoStageDescriptor = {
  readonly code: PhotoStage;
  readonly label: string;
};

export type PhotoPositionDescriptor = {
  readonly stage: PhotoStage;
  readonly code: PhotoPosition;
  readonly label: string;
  readonly howTo: string;
  readonly recommended: boolean;
  readonly compareKey?: string;
};

export const PHOTO_STAGE_DESCRIPTORS: readonly PhotoStageDescriptor[] = [
  { code: "ENTRY", label: "Entrada" },
  { code: "EXIT", label: "Saída" },
  { code: "DOCUMENTS", label: "Documentos" },
  { code: "REPAIRS", label: "Reparos" },
] as const;

const ENTRY_POSITION_LABELS: Readonly<Record<(typeof ENTRY_PHOTO_POSITIONS)[number], string>> = {
  FRONT: "Frente do veículo",
  REAR: "Traseira do veículo",
  LEFT: "Lateral esquerda",
  RIGHT: "Lateral direita",
  ROOF: "Teto",
  DASH_PANEL: "Painel",
  ENGINE: "Compartimento do motor",
  CHASSIS_ID: "Identificação do chassi",
  ODOMETER: "Hodômetro",
  INNER_OBJECTS: "Objetos no interior",
  DAMAGES: "Avarias",
  ADDITIONAL_01: "Foto adicional 1",
  ADDITIONAL_02: "Foto adicional 2",
  ADDITIONAL_03: "Foto adicional 3",
  ADDITIONAL_04: "Foto adicional 4",
  ADDITIONAL_05: "Foto adicional 5",
  ADDITIONAL_06: "Foto adicional 6",
  ADDITIONAL_07: "Foto adicional 7",
};

const EXIT_POSITION_LABELS: Readonly<Record<(typeof EXIT_PHOTO_POSITIONS)[number], string>> = {
  RELEASE_DOCUMENT: "Documento de liberação",
  PHOTO_01: "Frente na saída",
  PHOTO_02: "Traseira na saída",
  PHOTO_03: "Lateral esquerda na saída",
  PHOTO_04: "Lateral direita na saída",
  PHOTO_05: "Teto na saída",
  PHOTO_06: "Painel na saída",
  PHOTO_07: "Compartimento do motor na saída",
  PHOTO_08: "Identificação do chassi na saída",
  PHOTO_09: "Hodômetro na saída",
  PHOTO_10: "Interior na saída",
  PHOTO_11: "Avarias na saída",
};

const ENTRY_COMPARE_KEYS: Partial<Record<(typeof ENTRY_PHOTO_POSITIONS)[number], string>> = {
  FRONT: "FRONT", REAR: "REAR", LEFT: "LEFT", RIGHT: "RIGHT", ROOF: "ROOF",
  DASH_PANEL: "DASH_PANEL", ENGINE: "ENGINE", CHASSIS_ID: "CHASSIS_ID",
  ODOMETER: "ODOMETER", INNER_OBJECTS: "INNER_OBJECTS", DAMAGES: "DAMAGES",
};

const EXIT_COMPARE_KEYS: Partial<Record<(typeof EXIT_PHOTO_POSITIONS)[number], string>> = {
  PHOTO_01: "FRONT", PHOTO_02: "REAR", PHOTO_03: "LEFT", PHOTO_04: "RIGHT", PHOTO_05: "ROOF",
  PHOTO_06: "DASH_PANEL", PHOTO_07: "ENGINE", PHOTO_08: "CHASSIS_ID", PHOTO_09: "ODOMETER",
  PHOTO_10: "INNER_OBJECTS", PHOTO_11: "DAMAGES",
};

function auxiliaryDescriptors(stage: "DOCUMENTS" | "REPAIRS", noun: string): readonly PhotoPositionDescriptor[] {
  return AUXILIARY_PHOTO_POSITIONS.map((code, index) => ({
    stage,
    code,
    label: `${noun} ${index + 1}`,
    howTo: stage === "DOCUMENTS"
      ? "Fotografe o documento inteiro, sem cortes, reflexos ou texto ilegível."
      : "Fotografe a área reparada com iluminação suficiente e o veículo inteiro como referência.",
    recommended: false,
  }));
}

export const PHOTO_POSITION_DESCRIPTORS: readonly PhotoPositionDescriptor[] = [
  ...ENTRY_PHOTO_POSITIONS.map((code) => ({
    stage: "ENTRY" as const,
    code,
    label: ENTRY_POSITION_LABELS[code],
    howTo: `Enquadre ${ENTRY_POSITION_LABELS[code].toLowerCase()} com o veículo visível e boa iluminação.`,
    recommended: false,
    compareKey: ENTRY_COMPARE_KEYS[code],
  })),
  ...EXIT_PHOTO_POSITIONS.map((code) => ({
    stage: "EXIT" as const,
    code,
    label: EXIT_POSITION_LABELS[code],
    howTo: code === "RELEASE_DOCUMENT"
      ? "Fotografe o documento inteiro e legível; a ausência não bloqueia a saída."
      : `Repita o enquadramento de ${EXIT_POSITION_LABELS[code].toLowerCase()} para permitir a comparação.`,
    recommended: code === "RELEASE_DOCUMENT",
    compareKey: EXIT_COMPARE_KEYS[code],
  })),
  ...auxiliaryDescriptors("DOCUMENTS", "Documento"),
  ...auxiliaryDescriptors("REPAIRS", "Reparo"),
] as const;

// art. 14 §2º — presente no ato = notificado, ainda que se recuse a assinar.
export const SIGNATURE_STATUSES = ["SIGNED", "REFUSED", "ABSENT"] as const;
export type SignatureStatus = (typeof SIGNATURE_STATUSES)[number];

export type IntakeInspection = {
  readonly id: string;
  readonly tenantId: string;
  readonly processId: string;
  readonly inspectedAt: Date;
  readonly agentName?: string;
  readonly bodyworkState?: string;
  readonly paintState?: string;
  readonly tiresState?: string;
  readonly internalObjects?: string;
  readonly missingEquipment?: string;
  readonly odometerKm?: string; // Decimal(10,1) como STRING (invariante; nunca number)
  // B-LEG-M02-13a — Ficha de Avaliação (6 campos opcionais; não bloqueiam a conclusão).
  readonly doorCount?: number;
  readonly manufactureYear?: number;
  readonly plateCondition?: string;
  readonly fuelType?: string;
  readonly fuelQuantity?: string; // Decimal(10,1) como STRING (invariante; nunca number)
  readonly hasKey?: boolean;
  readonly observations?: string;
  readonly signerName?: string;
  readonly signatureStatus: SignatureStatus;
  readonly signedAt?: Date;
  readonly completedAt?: Date;
  readonly completedBy?: string;
  readonly createdBy?: string;
  readonly updatedBy?: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

// Foto da vistoria = Attachment polimórfico REUSADO (entity_type="impound_intake_inspection"). §allowlist:
// file_url/storage_key/provider/checksum NUNCA saem; o download autenticado usa rota própria.
export type InspectionPhoto = {
  readonly id: string;
  readonly stage: PhotoStage;
  readonly position: PhotoPosition;
  readonly status: string;
  readonly createdAt: Date;
  readonly uploadedByName?: string;
  readonly duplicate?: boolean;
  readonly presentationId?: string;
  readonly releaseId?: string;
  readonly invalidatedReason?: string;
  readonly invalidatedBy?: string;
  readonly invalidatedByName?: string;
  readonly invalidatedAt?: Date;
};

export type UpsertIntakeInspectionInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly inspectedAt?: Date;
  readonly agentName?: string | null;
  readonly bodyworkState?: string | null;
  readonly paintState?: string | null;
  readonly tiresState?: string | null;
  readonly internalObjects?: string | null;
  readonly missingEquipment?: string | null;
  readonly odometerKm?: string | null;
  // B-LEG-M02-13a — Ficha de Avaliação (opcionais; undefined = não mexe, null = limpa).
  readonly doorCount?: number | null;
  readonly manufactureYear?: number | null;
  readonly plateCondition?: string | null;
  readonly fuelType?: string | null;
  readonly fuelQuantity?: string | null;
  readonly hasKey?: boolean | null;
  readonly observations?: string | null;
  readonly signerName?: string | null;
  readonly signatureStatus?: SignatureStatus;
  readonly signedAt?: Date | null;
  // Ω-VID PR-05 FIX-JUNTA (D-Ω-VID-05-SEED) — placa CONFIRMADA na vistoria de recepção, já normalizada
  // (normalizePlateKey) pelo serviço. Quando presente, o repositório RE-RESOLVE e RE-APONTA
  // ImpoundProcess.identity_id para a identidade correta dessa placa (SPLIT da colisão-por-reuso semeada no
  // sweep). A vistoria é a fonte de verdade da identidade do veículo (D-Ω5P-REC-10). undefined = operador não
  // confirmou placa nesta gravação (sem reconciliação). É metadado do agregado — NUNCA entra na cadeia/hash.
  readonly confirmedPlateKey?: string;
  readonly actorId?: string;
  // B-LEG-M10-04b — revisão opaca vista pelo app no momento da captura (trava otimista do ramo estreito).
  readonly expectedDraftRevision?: string;
};

// Ω5P PR-17b — leitura ESTREITA do Attachment BRUTO (storage_key/provider) de UMA foto da vistoria — usada SÓ
// pelo owner-portal, e SÓ DEPOIS que o opaqueRef do cliente já foi validado por HMAC (nunca o attachmentId cru
// do cliente chega até este tipo sem validação prévia — C3/D1). NÃO é o InspectionPhoto público (aquele nunca
// leva storage_key/provider — §2.8); este tipo fica interno ao módulo impound/owner-portal, nunca serializado.
export type InspectionPhotoAttachment = {
  readonly attachmentId: string;
  readonly tenantId: string;
  readonly fileName?: string;
  readonly contentType?: string;
  readonly sizeBytes?: number;
  readonly storageProvider?: string;
  readonly storageKey?: string;
  readonly status: string;
};

export type AddInspectionPhotoInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly inspectionId: string;
  readonly stage: PhotoStage;
  readonly position: PhotoPosition;
  readonly presentationId?: string;
  readonly releaseId?: string;
  readonly fileUrl: string;
  readonly fileName?: string;
  readonly contentType?: string;
  readonly sizeBytes?: number;
  readonly checksumSha256?: string;
  readonly storageProvider?: string;
  readonly storageKey?: string;
  readonly actorId?: string;
  // B-LEG-M10-04b — chave durável do reenvio (replay-safe da foto de inspeção).
  readonly clientActionId?: string;
  readonly occurredAt: Date;
};

// Invalidação de foto (vfd-013 · D-MIG-FOTO-INVALIDA-NAO-APAGA): NUNCA apaga — marca status=invalidated,
// grava motivo/autor/data e encadeia PHOTO_INVALIDATED na trilha append-only.
export type InvalidateInspectionPhotoInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly inspectionId: string;
  readonly attachmentId: string;
  readonly reason: string;
  readonly actorId?: string;
  readonly occurredAt: Date;
};

export type CompleteInspectionInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly actorId?: string;
  readonly occurredAt: Date;
};

// Estado bruto que o repositório entrega ao predicado I3 (completude determinística in-module). Os requiredSets
// já vêm resolvidos (default federal aplicado) pelo serviço.
export type IntakeState = {
  readonly inspection?: IntakeInspection;
  readonly storedSets: readonly string[];
  readonly profileRequiredSets: readonly string[] | null;
  readonly vehicleInspectionType?: string;
};

// ── B-LEG-M02-10b — versões da vistoria de recepção ─────────────────────────────────────────────────────────
// A vistoria CONCLUÍDA não se sobrescreve: a correção grava uma versão nova (motivo + autor + vínculo com a
// anterior) e atualiza a projeção vigente (IntakeInspection) na mesma transação. A versão 1 é o laudo como foi
// concluído, gravada na primeira correção. Enum validado na APP (sem enum-CHECK no banco).
export const INSPECTION_VERSION_STATES = ["ORIGINAL", "CORRECTION"] as const;
export type InspectionVersionState = (typeof INSPECTION_VERSION_STATES)[number];

export const INSPECTION_CORRECTION_REASON_MIN = 5;
export const INSPECTION_CORRECTION_REASON_MAX = 500;

// Laudo congelado na versão. As fotos entram só por ID de anexo (Attachment verificado) + etapa/posição;
// nunca storage key, caminho, bucket, base64 ou bytes (§2.8).
export type InspectionVersionSnapshot = {
  readonly inspectedAt: string;
  readonly agentName: string | null;
  readonly bodyworkState: string | null;
  readonly paintState: string | null;
  readonly tiresState: string | null;
  readonly internalObjects: string | null;
  readonly missingEquipment: string | null;
  readonly odometerKm: string | null;
  // B-LEG-M02-13a — Ficha de Avaliação congelada na versão (allowlist campo a campo).
  readonly doorCount: number | null;
  readonly manufactureYear: number | null;
  readonly plateCondition: string | null;
  readonly fuelType: string | null;
  readonly fuelQuantity: string | null;
  readonly hasKey: boolean | null;
  readonly observations: string | null;
  readonly signerName: string | null;
  readonly signatureStatus: SignatureStatus;
  readonly signedAt: string | null;
  readonly completedAt: string | null;
  readonly completedBy: string | null;
  readonly photos: readonly { readonly attachmentId: string; readonly stage: string; readonly position: string }[];
};

export type IntakeInspectionVersion = {
  readonly id: string;
  readonly tenantId: string;
  readonly processId: string;
  readonly inspectionId: string;
  readonly version: number;
  readonly state: InspectionVersionState;
  readonly snapshot: InspectionVersionSnapshot;
  readonly reason?: string;
  readonly authorId?: string;
  readonly previousVersionId?: string;
  readonly createdAt: Date;
};

// Campos corrigíveis do laudo (mesma semântica de PATCH do PUT: undefined = mantém; null = limpa). A placa
// confirmada (reconciliação de identidade) e o lacre NÃO entram na correção.
export type InspectionCorrectionPatch = {
  readonly inspectedAt?: Date;
  readonly agentName?: string | null;
  readonly bodyworkState?: string | null;
  readonly paintState?: string | null;
  readonly tiresState?: string | null;
  readonly internalObjects?: string | null;
  readonly missingEquipment?: string | null;
  readonly odometerKm?: string | null;
  // B-LEG-M02-13a — Ficha de Avaliação corrigível por versão nova (mesma semântica PATCH).
  readonly doorCount?: number | null;
  readonly manufactureYear?: number | null;
  readonly plateCondition?: string | null;
  readonly fuelType?: string | null;
  readonly fuelQuantity?: string | null;
  readonly hasKey?: boolean | null;
  readonly observations?: string | null;
  readonly signerName?: string | null;
  readonly signatureStatus?: SignatureStatus;
  readonly signedAt?: Date | null;
};

// `expectedVersion` é a versão vigente que o cliente viu (1 antes de qualquer correção). Divergente da vigente
// no momento da gravação = 409 sem mutação: duas correções concorrentes sobre a mesma base produzem no máximo
// UMA versão nova (a outra relê e decide de novo).
export type CorrectInspectionVersionInput = {
  readonly tenantId: string;
  readonly processId: string;
  readonly expectedVersion: number;
  readonly reason: string;
  readonly patch: InspectionCorrectionPatch;
  readonly actorId: string;
  readonly occurredAt: Date;
};

export type CorrectInspectionVersionResult = {
  readonly inspection: IntakeInspection;
  readonly version: IntakeInspectionVersion;
  readonly previous: IntakeInspectionVersion;
};
