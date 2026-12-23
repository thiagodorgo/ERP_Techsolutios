import { isMockMode } from "../../../config/env";
import { apiRequest } from "../../../services/api/client";
import { uploadInspectionPhoto } from "../processes/processes.service";
import { adaptInspectionReviewResponse } from "./inspection-review.adapter";
import {
  EMPTY_INSPECTION_REVIEW,
  type InspectionReviewApiContext,
  type InspectionReviewData,
  type InspectionReviewQuery,
} from "./inspection-review.types";

// B-LEG-M02-09 — camada de dados da Conferência de vistorias. A tela nunca faz fetch direto (UI → hook → service).
// O modo demonstração devolve a fila VAZIA (D-007: nada de número inventado).

export const INSPECTION_REVIEW_EXPORT_LIMIT = 1000;

export function buildInspectionReviewQuery(query: InspectionReviewQuery): string {
  const params = new URLSearchParams();
  if (query.filter !== "all") params.set("filter", query.filter);
  if (query.yardId) params.set("yard_id", query.yardId);
  if (query.search.trim()) params.set("search", query.search.trim());
  if (query.sort !== "pending") {
    params.set("sort_by", query.sort);
    params.set("sort_dir", query.sortDir);
  }
  params.set("limit", String(query.limit));
  params.set("offset", String(query.offset));
  return `?${params.toString()}`;
}

export async function listInspectionReview(
  context: InspectionReviewApiContext,
  query: InspectionReviewQuery,
): Promise<InspectionReviewData> {
  if (isMockMode()) return EMPTY_INSPECTION_REVIEW;
  const response = await apiRequest<unknown>(`/impound-inspection-review${buildInspectionReviewQuery(query)}`, context);
  return adaptInspectionReviewResponse(response);
}

// Exportação: a lista filtrada inteira (até o teto do servidor), na mesma ordem da tela.
export async function listInspectionReviewForExport(
  context: InspectionReviewApiContext,
  query: InspectionReviewQuery,
): Promise<InspectionReviewData> {
  return listInspectionReview(context, { ...query, limit: INSPECTION_REVIEW_EXPORT_LIMIT, offset: 0 });
}

// "Enviar foto" da fila: reusa a rota do dossiê (POST /impound-processes/:id/inspection/photos, impound:inspect).
// A foto entra como foto de ENTRADA no conjunto que falta.
export async function sendMissingEntryPhoto(
  context: InspectionReviewApiContext,
  processId: string,
  setCode: string,
  file: File,
): Promise<void> {
  await uploadInspectionPhoto(context, processId, "ENTRY", setCode, file);
}
