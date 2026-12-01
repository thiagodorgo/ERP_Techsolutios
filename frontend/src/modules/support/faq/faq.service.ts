import { isMockMode } from "../../../config/env";
import { apiData, apiRequest } from "../../../services/api/client";
import { adaptFaqListResponse, adaptFaqResponse } from "./faq.adapter";
import type {
  FaqApiContext,
  FaqCreatePayload,
  FaqData,
  FaqFilters,
  FaqItem,
  FaqUpdatePayload,
} from "./faq.types";

const EMPTY_PAGINATION = { limit: 20, offset: 0, total: 0 } as const;

// D-007: nunca fabricar linhas. Modo mock → dataset vazio (mock honesto); erro real → fallback vazio.
export async function listFaqFromApi(context: FaqApiContext, params: Partial<FaqFilters> = {}): Promise<FaqData> {
  if (isMockMode()) {
    return { items: [], pagination: { ...EMPTY_PAGINATION }, source: "mock" };
  }

  try {
    const response = await apiRequest<unknown>(`/faq${buildQuery(params)}`, context);
    return adaptFaqListResponse(response, "api");
  } catch {
    return {
      items: [],
      pagination: { ...EMPTY_PAGINATION },
      source: "fallback",
      fallbackReason: "Não foi possível consultar as dúvidas.",
    };
  }
}

export async function createFaq(context: FaqApiContext, payload: FaqCreatePayload): Promise<FaqItem | null> {
  const response = await apiData<unknown>("/faq", {
    ...context,
    method: "POST",
    body: payload,
  });
  return adaptFaqResponse(response);
}

export async function updateFaq(context: FaqApiContext, id: string, patch: FaqUpdatePayload): Promise<FaqItem | null> {
  const response = await apiData<unknown>(`/faq/${id}`, {
    ...context,
    method: "PATCH",
    body: patch,
  });
  return adaptFaqResponse(response);
}

function buildQuery(params: Partial<FaqFilters>): string {
  const query = new URLSearchParams();
  const search = params.search?.trim();
  if (search) query.set("search", search);
  if (params.isActive === "active") query.set("is_active", "true");
  if (params.isActive === "inactive") query.set("is_active", "false");
  if (params.limit && Number.isFinite(params.limit)) query.set("limit", String(params.limit));
  return query.size ? `?${query.toString()}` : "";
}
