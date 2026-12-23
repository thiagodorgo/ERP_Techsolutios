import {
  EMPTY_INSPECTION_REVIEW,
  type InspectionReviewData,
  type InspectionReviewRow,
  type InspectionReviewYardSlice,
  type InspectionState,
  type PhotoSet,
} from "./inspection-review.types";

// B-LEG-M02-09 — leitura FAIL-CLOSED do corpo de GET /api/v1/impound-inspection-review: campo ausente ou de tipo
// errado vira o valor neutro (nunca número inventado); linha sem id é descartada.

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

function sets(value: unknown): PhotoSet[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!isRecord(entry)) return [];
    const code = text(entry.code);
    if (!code) return [];
    return [{ code, label: text(entry.label) ?? "Outro conjunto" }];
  });
}

function inspectionState(value: unknown): InspectionState {
  return value === "complete" || value === "pending" ? value : "missing";
}

export function adaptInspectionReviewRow(value: unknown): InspectionReviewRow | null {
  if (!isRecord(value)) return null;
  const id = text(value.id);
  if (!id) return null;
  const entry = isRecord(value.entryPhotos) ? value.entryPhotos : {};
  const exit = isRecord(value.exitPhotos) ? value.exitPhotos : {};
  const state = inspectionState(value.inspectionState);
  return {
    id,
    vehiclePlate: text(value.vehiclePlate),
    vehicleUnidentified: value.vehicleUnidentified === true,
    vehicleBrand: text(value.vehicleBrand),
    vehicleModel: text(value.vehicleModel),
    vehicleColor: text(value.vehicleColor),
    vehicleTypeName: text(value.vehicleTypeName),
    yardId: text(value.yardId),
    yardName: text(value.yardName),
    statusLabel: text(value.statusLabel) ?? "Em pátio",
    enteredAt: text(value.enteredAt) ?? "",
    removalDocumentNumber: text(value.removalDocumentNumber),
    hasRemovalDocument: value.hasRemovalDocument === true,
    entryPhotos: {
      stored: count(entry.stored),
      required: count(entry.required),
      present: count(entry.present),
      missingSets: sets(entry.missingSets),
      presentSets: sets(entry.presentSets),
    },
    exitPhotos: { stored: count(exit.stored) },
    inspectionState: state,
    inspectionStateLabel: text(value.inspectionStateLabel) ?? (state === "complete" ? "Vistoria completa" : state === "pending" ? "Vistoria incompleta" : "Sem vistoria"),
    intakeComplete: value.intakeComplete === true,
    complete: value.complete === true,
  };
}

function adaptYardSlice(value: unknown): InspectionReviewYardSlice | null {
  if (!isRecord(value)) return null;
  return { yardId: text(value.yardId), yardName: text(value.yardName), total: count(value.total), complete: count(value.complete) };
}

export function adaptInspectionReviewResponse(response: unknown): InspectionReviewData {
  if (!isRecord(response)) return EMPTY_INSPECTION_REVIEW;
  const items = Array.isArray(response.items) ? response.items.map(adaptInspectionReviewRow).filter((row): row is InspectionReviewRow => row !== null) : [];
  const pagination = isRecord(response.pagination) ? response.pagination : {};
  const summary = isRecord(response.summary) ? response.summary : {};
  const byYard = Array.isArray(response.byYard)
    ? response.byYard.map(adaptYardSlice).filter((slice): slice is InspectionReviewYardSlice => slice !== null)
    : [];
  return {
    items,
    total: count(pagination.total),
    limit: count(pagination.limit) || EMPTY_INSPECTION_REVIEW.limit,
    offset: count(pagination.offset),
    summary: {
      total: count(summary.total),
      withoutEntryPhotos: count(summary.withoutEntryPhotos),
      inspectionIncomplete: count(summary.inspectionIncomplete),
      withoutRemovalDocument: count(summary.withoutRemovalDocument),
      complete: count(summary.complete),
    },
    byYard,
    truncated: response.truncated === true,
    generatedAt: text(response.generatedAt),
  };
}
