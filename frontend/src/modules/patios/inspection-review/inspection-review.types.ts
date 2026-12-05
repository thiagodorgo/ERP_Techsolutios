// B-LEG-M02-09 — Conferência de vistorias e fotos (Análise de Veículos em Pátio, modo F do sistema anterior).
// Tipos da tela, espelhando o contrato de GET /api/v1/impound-inspection-review (DTO em
// src/modules/impound/impound.inspection-review.dto.ts). Nenhum identificador técnico vai para a tela crua.

export const INSPECTION_REVIEW_FILTERS = [
  "all",
  "without_entry_photos",
  "inspection_incomplete",
  "without_removal_document",
  "complete",
] as const;
export type InspectionReviewFilter = (typeof INSPECTION_REVIEW_FILTERS)[number];

export type InspectionReviewSort = "pending" | "entered_at" | "plate" | "entry_photos" | "exit_photos";

export type PhotoSet = { readonly code: string; readonly label: string };

export type InspectionState = "missing" | "pending" | "complete";

export type InspectionReviewRow = {
  readonly id: string;
  readonly vehiclePlate: string | null;
  readonly vehicleUnidentified: boolean;
  readonly vehicleBrand: string | null;
  readonly vehicleModel: string | null;
  readonly vehicleColor: string | null;
  readonly vehicleTypeName: string | null;
  readonly yardId: string | null;
  readonly yardName: string | null;
  readonly statusLabel: string;
  readonly enteredAt: string;
  readonly removalDocumentNumber: string | null;
  readonly hasRemovalDocument: boolean;
  readonly entryPhotos: {
    readonly stored: number;
    readonly required: number;
    readonly present: number;
    readonly missingSets: readonly PhotoSet[];
    readonly presentSets: readonly PhotoSet[];
  };
  readonly exitPhotos: { readonly stored: number };
  readonly inspectionState: InspectionState;
  readonly inspectionStateLabel: string;
  readonly intakeComplete: boolean;
  readonly complete: boolean;
};

export type InspectionReviewSummary = {
  readonly total: number;
  readonly withoutEntryPhotos: number;
  readonly inspectionIncomplete: number;
  readonly withoutRemovalDocument: number;
  readonly complete: number;
};

export type InspectionReviewYardSlice = {
  readonly yardId: string | null;
  readonly yardName: string | null;
  readonly total: number;
  readonly complete: number;
};

export type InspectionReviewData = {
  readonly items: readonly InspectionReviewRow[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
  readonly summary: InspectionReviewSummary;
  readonly byYard: readonly InspectionReviewYardSlice[];
  readonly truncated: boolean;
  readonly generatedAt: string | null;
};

export type InspectionReviewQuery = {
  readonly filter: InspectionReviewFilter;
  readonly yardId: string | null;
  readonly search: string;
  readonly sort: InspectionReviewSort;
  readonly sortDir: "asc" | "desc";
  readonly limit: number;
  readonly offset: number;
};

export type InspectionReviewApiContext = {
  readonly token?: string;
  readonly tenantId?: string;
  readonly branchId?: string;
  readonly role?: string;
  readonly permissions?: string[];
};

export const EMPTY_INSPECTION_REVIEW: InspectionReviewData = {
  items: [],
  total: 0,
  limit: 25,
  offset: 0,
  summary: { total: 0, withoutEntryPhotos: 0, inspectionIncomplete: 0, withoutRemovalDocument: 0, complete: 0 },
  byYard: [],
  truncated: false,
  generatedAt: null,
};
