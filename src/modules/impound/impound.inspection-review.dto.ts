// B-LEG-M02-09 — DTO da fila de conferência de vistorias e fotos. Allowlist (§2.8): nada de tenant_id, storage
// key, caminho ou URL de arquivo; o documento de remoção sai só como presença (o arquivo segue no dossiê, sob a
// permissão de documentos). Rótulos PT-BR saem do servidor.

import type {
  InspectionReviewResult,
  InspectionReviewRow,
  InspectionState,
} from "./impound.inspection-review.js";
import type { ImpoundStatus } from "./impound.types.js";

const PHOTO_SET_LABELS: Record<string, string> = {
  FRONT: "Frente",
  REAR: "Traseira",
  LEFT: "Lateral esquerda",
  RIGHT: "Lateral direita",
  ROOF: "Teto",
  DASH_PANEL: "Painel",
  ENGINE: "Motor",
  CHASSIS_ID: "Chassi",
  ODOMETER: "Hodômetro",
  INNER_OBJECTS: "Objetos internos",
  DAMAGES: "Avarias",
};

const INSPECTION_STATE_LABELS: Record<InspectionState, string> = {
  missing: "Sem vistoria",
  pending: "Vistoria incompleta",
  complete: "Vistoria completa",
};

const STATUS_LABELS: Partial<Record<ImpoundStatus, string>> = {
  RECEPTION: "Recepção",
  ACTIVE_CUSTODY: "Custódia ativa",
  AUCTION_ELIGIBLE: "Elegível a leilão",
  AUCTION_PREP: "Em preparação de leilão",
  LOTTED: "Loteado",
  AUCTIONED: "Arrematado",
  AUCTION_CLOSED: "Leilão encerrado",
  JUDICIAL_HOLD: "Bloqueio judicial",
};

export function photoSetLabel(code: string): string {
  return PHOTO_SET_LABELS[code] ?? "Outro conjunto";
}

function toSetDto(code: string) {
  return { code, label: photoSetLabel(code) };
}

export function toInspectionReviewRowDto(row: InspectionReviewRow) {
  const process = row.process;
  return {
    id: process.id,
    vehiclePlate: process.vehiclePlate ?? null,
    vehicleUnidentified: process.vehicleUnidentified,
    vehicleBrand: process.vehicleBrand ?? null,
    vehicleModel: process.vehicleModel ?? null,
    vehicleColor: process.vehicleColor ?? null,
    vehicleTypeName: row.vehicleTypeName ?? null,
    yardId: process.yardId ?? null,
    yardName: row.yardName ?? null,
    status: process.status,
    statusLabel: STATUS_LABELS[process.status] ?? process.status,
    enteredAt: (process.enteredAt ?? process.createdAt).toISOString(),
    removalDocumentNumber: process.removalDocumentNumber ?? null,
    hasRemovalDocument: row.hasRemovalDocument,
    entryPhotos: {
      stored: row.entryPhotos.stored,
      required: row.entryPhotos.requiredSets.length,
      present: row.entryPhotos.presentSets.length,
      missingSets: row.entryPhotos.missingSets.map(toSetDto),
      presentSets: row.entryPhotos.presentSets.map(toSetDto),
    },
    exitPhotos: { stored: row.exitPhotos.stored },
    inspectionState: row.inspectionState,
    inspectionStateLabel: INSPECTION_STATE_LABELS[row.inspectionState],
    intakeComplete: row.intakeComplete,
    complete: row.complete,
  };
}

export function toInspectionReviewDto(result: InspectionReviewResult) {
  return {
    items: result.items.map(toInspectionReviewRowDto),
    pagination: { limit: result.limit, offset: result.offset, total: result.total },
    filter: result.filter,
    summary: result.summary,
    byYard: result.byYard.map((slice) => ({
      yardId: slice.yardId ?? null,
      yardName: slice.yardName ?? null,
      total: slice.total,
      complete: slice.complete,
    })),
    truncated: result.truncated,
    generatedAt: result.generatedAt.toISOString(),
  };
}
