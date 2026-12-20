import { isMockMode } from "../../../config/env";
import { ApiError, apiRequest } from "../../../services/api/client";
import { adaptCostCenter, adaptCostCentersResponse } from "./cost-centers.adapter";
import type { CostCenterApiContext, CostCenterItem, CostCenterPayload, CostCentersData } from "./cost-centers.types";

export const EMPTY_COST_CENTER_PAGINATION = { limit: 20, offset: 0, total: 0 } as const;

export async function listCostCenters(
  context: CostCenterApiContext,
  pagination: { readonly limit?: number; readonly offset?: number } = {},
): Promise<CostCentersData> {
  if (isMockMode()) return { items: [], pagination: EMPTY_COST_CENTER_PAGINATION, source: "mock" };
  const limit = pagination.limit ?? EMPTY_COST_CENTER_PAGINATION.limit;
  const offset = pagination.offset ?? EMPTY_COST_CENTER_PAGINATION.offset;
  try {
    const query = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    return adaptCostCentersResponse(await apiRequest<unknown>(`/cost-centers?${query.toString()}`, context), "api");
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 403) throw cause;
    return {
      items: [],
      pagination: { limit, offset, total: 0 },
      source: "fallback",
      fallbackReason: "Não foi possível carregar os centros de custo.",
    };
  }
}

export async function createCostCenter(context: CostCenterApiContext, payload: CostCenterPayload): Promise<CostCenterItem> {
  const response = await apiRequest<unknown>("/cost-centers", { ...context, method: "POST", body: payload });
  const item = adaptCostCenter((response as { data?: unknown }).data ?? response);
  if (!item) throw new Error("O servidor não devolveu o centro de custo cadastrado.");
  return item;
}

export async function updateCostCenter(context: CostCenterApiContext, id: string, payload: CostCenterPayload): Promise<CostCenterItem> {
  const response = await apiRequest<unknown>(`/cost-centers/${encodeURIComponent(id)}`, { ...context, method: "PATCH", body: payload });
  const item = adaptCostCenter((response as { data?: unknown }).data ?? response);
  if (!item) throw new Error("O servidor não devolveu o centro de custo atualizado.");
  return item;
}
