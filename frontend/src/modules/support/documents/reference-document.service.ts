import { isMockMode } from "../../../config/env";
import { apiRequest } from "../../../services/api/client";
import { adaptReferenceDocumentListResponse } from "./reference-document.adapter";
import type {
  ReferenceDocumentApiContext,
  ReferenceDocumentData,
  ReferenceDocumentFilters,
} from "./reference-document.types";

const EMPTY_PAGINATION = { limit: 20, offset: 0, total: 0 } as const;

// Manuais são somente leitura (decisão 4 = C): a listagem é o único acesso da tela.
export async function listReferenceDocumentsFromApi(
  context: ReferenceDocumentApiContext,
  params: Partial<ReferenceDocumentFilters> = {},
): Promise<ReferenceDocumentData> {
  if (isMockMode()) {
    return { items: [], pagination: { ...EMPTY_PAGINATION }, source: "mock" };
  }

  try {
    const response = await apiRequest<unknown>(`/reference-documents${buildQuery(params)}`, context);
    return adaptReferenceDocumentListResponse(response, "api");
  } catch {
    return {
      items: [],
      pagination: { ...EMPTY_PAGINATION },
      source: "fallback",
      fallbackReason: "Não foi possível consultar os manuais.",
    };
  }
}

function buildQuery(params: Partial<ReferenceDocumentFilters>): string {
  const query = new URLSearchParams();
  const search = params.search?.trim();
  if (search) query.set("search", search);
  if (params.isActive === "active") query.set("is_active", "true");
  if (params.isActive === "inactive") query.set("is_active", "false");
  if (params.limit && Number.isFinite(params.limit)) query.set("limit", String(params.limit));
  return query.size ? `?${query.toString()}` : "";
}
