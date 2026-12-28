import { createHash } from "node:crypto";

import {
  PHOTO_POSITION_DESCRIPTORS,
  PHOTO_SET_CODES,
  type IntakeInspection,
  type PhotoPosition,
  type PhotoSetCode,
  type PhotoStage,
  type UpsertIntakeInspectionInput,
} from "./impound.intake.types.js";
import { ImpoundError } from "./impound.types.js";

// ── I3 — CUSTODIA_ATIVA só com vistoria de recepção completa (art. 9º I) ─────────────────────────────────────
// Predicados PUROS in-module: a guarda I3 lê um estado DETERMINÍSTICO (D-Ω5P-REC-01), sem acoplar o motor
// genérico de checklist. Parametrizado por perfil (não hardcode): os conjuntos obrigatórios vêm do perfil.

// Default federal = a lista COMPLETA de conjuntos (o safe-máximo probatório). A spec federal de imagens ainda
// não saiu (ESTUDO §11a) → o perfil sobrescreve via JurisdictionProfile.required_photo_sets (D-Ω5P-REC-09).
export const DEFAULT_REQUIRED_PHOTO_SETS: readonly PhotoSetCode[] = [...PHOTO_SET_CODES];

// Resolve os conjuntos OBRIGATÓRIOS de um processo: o array configurado no perfil (validado contra os SET codes
// conhecidos) ou, se ausente/vazio/nulo, o default federal completo. Nunca hardcode no ponto de guarda.
export function resolveRequiredPhotoSets(configured: readonly string[] | null | undefined, vehicleType?: string | null): readonly PhotoSetCode[] {
  const required = resolveProfilePhotoSets(configured);
  const excluded: readonly PhotoSetCode[] = vehicleType === "MOTORCYCLE"
    ? ["ROOF", "INNER_OBJECTS"]
    : vehicleType === "TRAILER"
      ? ["DASH_PANEL", "ENGINE", "ODOMETER", "INNER_OBJECTS"]
      : [];
  return required.filter((code) => !excluded.includes(code));
}

function resolveProfilePhotoSets(configured: readonly string[] | null | undefined): readonly PhotoSetCode[] {
  if (!configured || configured.length === 0) {
    return DEFAULT_REQUIRED_PHOTO_SETS;
  }
  const known = new Set<string>(PHOTO_SET_CODES);
  const resolved = configured
    .map((code) => String(code).trim().toUpperCase())
    .filter((code): code is PhotoSetCode => known.has(code));
  // Perfil sem NENHUM código válido cai no default (nunca deixa a vistoria "sem requisitos" por config quebrada).
  return resolved.length > 0 ? [...new Set(resolved)] : DEFAULT_REQUIRED_PHOTO_SETS;
}

// B-LEG-M10-04b — requisitos públicos de foto da RECEPÇÃO (ENTRY) para o DTO de disponibilidade do app:
// posição/rótulo saem de PHOTO_POSITION_DESCRIPTORS (sem ids internos, tenant ou storage); `required` vem de
// resolveRequiredPhotoSets(perfil), `recommended` do descritor. O app nunca crava posição obrigatória.
export type YardPhotoRequirement = {
  readonly position: PhotoPosition;
  readonly stage: PhotoStage;
  readonly label: string;
  readonly howTo: string;
  readonly required: boolean;
  readonly recommended: boolean;
};

export function buildYardPhotoRequirements(
  profileRequiredSets: readonly string[] | null | undefined,
  vehicleType?: string | null,
): readonly YardPhotoRequirement[] {
  const required = new Set<string>(resolveRequiredPhotoSets(profileRequiredSets, vehicleType));
  return PHOTO_POSITION_DESCRIPTORS
    .filter((descriptor) => descriptor.stage === "ENTRY")
    .map((descriptor) => ({
      position: descriptor.code,
      stage: descriptor.stage,
      label: descriptor.label,
      howTo: descriptor.howTo,
      required: required.has(descriptor.code),
      recommended: descriptor.recommended,
    }));
}

// Dados mínimos da vistoria (art. 9º I + art. 14 §1º). "nenhum" em internal_objects/missing_equipment é um
// REGISTRO explícito (string não-vazia), não a ausência do campo. signature_status sempre presente (default
// ABSENT). completed_at marcado = o operador declarou a vistoria concluída.
export function hasMinimumIntakeData(inspection: IntakeInspection | undefined): boolean {
  if (!inspection) return false;
  const filled = (value: string | undefined): boolean => typeof value === "string" && value.trim().length > 0;
  return (
    inspection.inspectedAt instanceof Date &&
    filled(inspection.bodyworkState) &&
    filled(inspection.paintState) &&
    filled(inspection.tiresState) &&
    filled(inspection.internalObjects) &&
    filled(inspection.missingEquipment) &&
    typeof inspection.signatureStatus === "string" &&
    inspection.signatureStatus.length > 0
  );
}

// Todos os conjuntos obrigatórios presentes com ≥1 foto armazenada (status=stored, não-deletada) — o repositório
// já filtra por status/deleted_at ao montar `storedSets`.
export function hasAllRequiredPhotoSets(
  storedSets: readonly string[],
  requiredSets: readonly string[],
): boolean {
  const stored = new Set(storedSets.map((code) => code.toUpperCase()));
  return requiredSets.every((code) => stored.has(code.toUpperCase()));
}

// Predicado I3 completo: (i) dados mínimos + completed_at marcado E (ii) todos os conjuntos obrigatórios do
// perfil com ≥1 foto. Usado tanto pela guarda RECEPTION→ACTIVE_CUSTODY quanto (defense-in-depth) na marcação.
export function isIntakeComplete(
  inspection: IntakeInspection | undefined,
  storedSets: readonly string[],
  requiredSets: readonly string[],
): boolean {
  if (!inspection) return false;
  if (!(inspection.completedAt instanceof Date)) return false;
  return hasMinimumIntakeData(inspection) && hasAllRequiredPhotoSets(storedSets, requiredSets);
}

// Motivo estruturado da incompletude (para 400 ao MARCAR completa — ajuda o operador). Não exposto pela guarda
// (que só devolve 409 reception_inspection_incomplete), mas útil no completeInspection.
export function intakeCompletenessGaps(
  inspection: IntakeInspection | undefined,
  storedSets: readonly string[],
  requiredSets: readonly string[],
): readonly string[] {
  const gaps: string[] = [];
  if (!inspection) {
    gaps.push("inspection_missing");
    return gaps;
  }
  if (!hasMinimumIntakeData(inspection)) gaps.push("minimum_data_missing");
  const stored = new Set(storedSets.map((code) => code.toUpperCase()));
  for (const code of requiredSets) {
    if (!stored.has(code.toUpperCase())) gaps.push(`photo_set_missing:${code}`);
  }
  return gaps;
}

// B-LEG-M10-04b — revisão OPACA do rascunho de recepção (A-07/R2): digest determinístico da projeção
// canônica de UMA recepção (id + campos editáveis + estado/conclusão + última autoria e instante,
// incluindo nulos). O app transporta o valor sem recomputá-lo; o servidor calcula e compara.
export function entryDraftRevision(inspection: IntakeInspection): string {
  const canonical = JSON.stringify([
    inspection.id,
    inspection.inspectedAt instanceof Date ? inspection.inspectedAt.toISOString() : null,
    inspection.agentName ?? null,
    inspection.bodyworkState ?? null,
    inspection.paintState ?? null,
    inspection.tiresState ?? null,
    inspection.internalObjects ?? null,
    inspection.missingEquipment ?? null,
    inspection.odometerKm ?? null,
    inspection.doorCount ?? null,
    inspection.manufactureYear ?? null,
    inspection.plateCondition ?? null,
    inspection.fuelType ?? null,
    inspection.fuelQuantity ?? null,
    inspection.hasKey ?? null,
    inspection.observations ?? null,
    inspection.signerName ?? null,
    inspection.signatureStatus,
    inspection.signedAt instanceof Date ? inspection.signedAt.toISOString() : null,
    inspection.completedAt instanceof Date ? inspection.completedAt.toISOString() : null,
    inspection.updatedBy ?? null,
    inspection.updatedAt instanceof Date ? inspection.updatedAt.toISOString() : null,
  ]);
  return createHash("sha256").update(canonical).digest("hex");
}

// Curto-circuito de replay (A-11/EIXOS): só os campos ENVIADOS (undefined fica fora), já normalizados,
// comparados com a linha corrente ABERTA. Usado pelo repositório ANTES de qualquer UPDATE, com a trava
// de revisão habilitada. Sem escrita, sem updated_at/updated_by novos e sem auditoria de sucesso nova.
export function entryDraftContentMatches(current: IntakeInspection, input: UpsertIntakeInspectionInput): boolean {
  return (
    (input.inspectedAt === undefined || (current.inspectedAt instanceof Date && input.inspectedAt.getTime() === current.inspectedAt.getTime())) &&
    (input.agentName === undefined || (current.agentName ?? null) === (input.agentName ?? null)) &&
    (input.bodyworkState === undefined || (current.bodyworkState ?? null) === (input.bodyworkState ?? null)) &&
    (input.paintState === undefined || (current.paintState ?? null) === (input.paintState ?? null)) &&
    (input.tiresState === undefined || (current.tiresState ?? null) === (input.tiresState ?? null)) &&
    (input.internalObjects === undefined || (current.internalObjects ?? null) === (input.internalObjects ?? null)) &&
    (input.missingEquipment === undefined || (current.missingEquipment ?? null) === (input.missingEquipment ?? null)) &&
    (input.odometerKm === undefined || (current.odometerKm ?? null) === (input.odometerKm ?? null)) &&
    (input.doorCount === undefined || (current.doorCount ?? null) === (input.doorCount ?? null)) &&
    (input.manufactureYear === undefined || (current.manufactureYear ?? null) === (input.manufactureYear ?? null)) &&
    (input.plateCondition === undefined || (current.plateCondition ?? null) === (input.plateCondition ?? null)) &&
    (input.fuelType === undefined || (current.fuelType ?? null) === (input.fuelType ?? null)) &&
    (input.fuelQuantity === undefined || (current.fuelQuantity ?? null) === (input.fuelQuantity ?? null)) &&
    (input.hasKey === undefined || (current.hasKey ?? null) === (input.hasKey ?? null)) &&
    (input.observations === undefined || (current.observations ?? null) === (input.observations ?? null)) &&
    (input.signerName === undefined || (current.signerName ?? null) === (input.signerName ?? null)) &&
    (input.signatureStatus === undefined || (current.signatureStatus ?? null) === (input.signatureStatus ?? null)) &&
    (input.signedAt === undefined || (current.signedAt?.getTime() ?? null) === (input.signedAt?.getTime() ?? null))
  );
}

// B-LEG-M10-04b — canal estreito do guincho (PUT da vistoria de entrada). Lista FECHADA dos campos de
// recepção aceitos (pares de grafia já lidos por saveInspection). expected_draft_revision, stage e
// phase são os únicos metadados permitidos.
export const ENTRY_DRAFT_ALLOWED_FIELDS: ReadonlySet<string> = new Set([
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
// nunca confirma nem altera a identidade do veículo (A-06/R2 — decisão pendente de placa).
export const ENTRY_PLATE_ALIASES = [
  "confirmed_plate", "confirmedPlate",
  "vehicle_plate", "vehiclePlate",
  "plate",
] as const;

// Valida o corpo do PUT estreito em DOIS passos com motivos distintos (E-M4): (1) presença de qualquer
// alias de placa → 400 entry_plate_not_allowed; (2) campo fora da lista fechada → 400 entry_field_not_allowed.
export function assertEntryDraftBody(body: Record<string, unknown>): void {
  for (const alias of ENTRY_PLATE_ALIASES) {
    if (Object.prototype.hasOwnProperty.call(body, alias)) {
      throw new ImpoundError(
        400,
        "IMPOUND_INVALID",
        "entry_plate_not_allowed",
        `A confirmação/edição de placa não é permitida no canal estreito de entrada: "${alias}".`,
      );
    }
  }
  for (const key of Object.keys(body)) {
    if (!ENTRY_DRAFT_ALLOWED_FIELDS.has(key)) {
      throw new ImpoundError(
        400,
        "IMPOUND_INVALID",
        "entry_field_not_allowed",
        `Campo não permitido no canal estreito de entrada: "${key}".`,
      );
    }
  }
}
