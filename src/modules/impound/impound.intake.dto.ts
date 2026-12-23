import { entryDraftRevision } from "./impound.intake.js";
import type { InspectionView } from "./impound.service.js";
import type {
  InspectionPhoto,
  IntakeInspection,
  SignatureStatus,
} from "./impound.intake.types.js";
import {
  PHOTO_POSITION_DESCRIPTORS,
  PHOTO_STAGE_DESCRIPTORS,
} from "./impound.intake.types.js";

// Labels PT-BR (neutralidade white-label — nada de "polícia"/público-alvo).
const SIGNATURE_LABELS: Record<SignatureStatus, string> = {
  SIGNED: "Assinado",
  REFUSED: "Recusado (presente = notificado, art. 14 §2º)",
  ABSENT: "Ausente",
};

// §allowlist / §2.8: tenant_id NUNCA sai; nenhum storage_key/token. odometer_km é STRING (Decimal(10,1)). Esta
// é a superfície do CONSOLE AUTENTICADO (impound:read/inspect); o portal público (PR-16) usará DTO próprio.
export function toIntakeInspectionDto(inspection: IntakeInspection) {
  return {
    id: inspection.id,
    processId: inspection.processId,
    inspectedAt: inspection.inspectedAt.toISOString(),
    agentName: inspection.agentName ?? null,
    bodyworkState: inspection.bodyworkState ?? null,
    paintState: inspection.paintState ?? null,
    tiresState: inspection.tiresState ?? null,
    internalObjects: inspection.internalObjects ?? null,
    missingEquipment: inspection.missingEquipment ?? null,
    odometerKm: inspection.odometerKm ?? null,
    // B-LEG-M02-13a — Ficha de Avaliação (allowlist campo a campo; fuelQuantity é STRING).
    doorCount: inspection.doorCount ?? null,
    manufactureYear: inspection.manufactureYear ?? null,
    plateCondition: inspection.plateCondition ?? null,
    fuelType: inspection.fuelType ?? null,
    fuelQuantity: inspection.fuelQuantity ?? null,
    hasKey: inspection.hasKey ?? null,
    observations: inspection.observations ?? null,
    signerName: inspection.signerName ?? null,
    signatureStatus: inspection.signatureStatus,
    signatureStatusLabel: SIGNATURE_LABELS[inspection.signatureStatus] ?? inspection.signatureStatus,
    signedAt: inspection.signedAt ? inspection.signedAt.toISOString() : null,
    completedAt: inspection.completedAt ? inspection.completedAt.toISOString() : null,
    completedBy: inspection.completedBy ?? null,
    createdBy: inspection.createdBy ?? null,
    updatedBy: inspection.updatedBy ?? null,
    createdAt: inspection.createdAt.toISOString(),
    updatedAt: inspection.updatedAt.toISOString(),
  };
}

// §2.8: allowlist sem file_url/storage_key/provider/checksum; o arquivo só sai pela rota autenticada.
// A prova invalidada continua acessível no histórico do console autenticado.
export function toInspectionPhotoDto(photo: InspectionPhoto, processId: string) {
  return {
    id: photo.id,
    stage: photo.stage,
    position: photo.position,
    presentationId: photo.presentationId ?? null,
    downloadPath:
      (photo.status === "stored" || photo.status === "invalidated")
        ? `/api/v1/impound-processes/${encodeURIComponent(processId)}/inspection/photos/${encodeURIComponent(photo.id)}/download`
        : null,
    status: photo.status,
    createdAt: photo.createdAt.toISOString(),
    uploadedByName: photo.uploadedByName ?? null,
    duplicate: photo.duplicate === true,
  };
}

// Histórico (vfd-013): mesmo DTO da galeria + motivo/autor/data da invalidação (null quando não invalidada).
export function toInspectionPhotoHistoryDto(photo: InspectionPhoto, processId: string) {
  return {
    ...toInspectionPhotoDto(photo, processId),
    invalidatedReason: photo.invalidatedReason ?? null,
    invalidatedBy: photo.invalidatedBy ?? null,
    invalidatedByName: photo.invalidatedByName ?? null,
    invalidatedAt: photo.invalidatedAt ? photo.invalidatedAt.toISOString() : null,
  };
}

export function toInspectionViewDto(view: InspectionView) {
  return {
    inspection: toIntakeInspectionDto(view.inspection),
    // Valor opaco que o PUT compara em `expected_draft_revision` (B-FECHA-RECEPCAO-TELA): duas pessoas no mesmo
    // rascunho deixam de se sobrescrever sem aviso.
    draftRevision: entryDraftRevision(view.inspection),
    photos: view.photos.map((photo) => toInspectionPhotoDto(photo, view.inspection.processId)),
    requiredSets: [...view.requiredSets],
    complete: view.complete,
    stages: PHOTO_STAGE_DESCRIPTORS.map((stage) => ({ ...stage })),
    positions: PHOTO_POSITION_DESCRIPTORS.map((position) => ({ ...position })),
  };
}
