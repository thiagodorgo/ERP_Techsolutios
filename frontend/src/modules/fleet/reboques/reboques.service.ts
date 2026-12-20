import { isMockMode } from "../../../config/env";
import { apiRequest } from "../../../services/api/client";
import { adaptReboqueResponse, adaptReboquesResponse } from "./reboques.adapter";
import type {
  ReboqueCreatePayload,
  ReboqueItem,
  ReboqueUpdatePayload,
  ReboquesApiContext,
  ReboquesData,
  ReboquesFilters,
} from "./reboques.types";

// Colunas da LISTA (contrato publicado no smoke): o DTO de lista do backend expõe {id, plate, kind,
// supplierId, isActive, createdAt}. `authorizedUntil` e `branchId` são do DETALHE, NUNCA colunas.
export const REBOQUES_LIST_COLUMN_KEYS = ["plate", "kind", "isActive", "supplier"] as const;

const EMPTY_PAGINATION = { limit: 20, offset: 0, total: 0 } as const;

// D-007: nunca fabricar linhas. Modo mock → dataset vazio (mock honesto); erro real → fallback vazio.
export async function listReboquesFromApi(context: ReboquesApiContext, params: Partial<ReboquesFilters> = {}): Promise<ReboquesData> {
  if (isMockMode()) {
    return {
      items: [],
      pagination: { ...EMPTY_PAGINATION },
      source: "mock",
    };
  }

  try {
    const response = await apiRequest<unknown>(`/provider-vehicles${buildQuery(params)}`, context);
    return adaptReboquesResponse(response, "api");
  } catch {
    return {
      items: [],
      pagination: { ...EMPTY_PAGINATION },
      source: "fallback",
      fallbackReason: "Não foi possível consultar os Reboques.",
    };
  }
}

export async function getReboque(context: ReboquesApiContext, id: string): Promise<ReboqueItem | null> {
  const response = await apiRequest<unknown>(`/provider-vehicles/${id}`, context);
  return adaptReboqueResponse(response);
}

export async function createReboque(context: ReboquesApiContext, payload: ReboqueCreatePayload): Promise<ReboqueItem | null> {
  const { plate, kind, isActive, authorizedUntil, supplierId } = payload;
  const body = { plate, kind, isActive, authorizedUntil, supplierId };
  const response = await apiRequest<unknown>("/provider-vehicles", {
    ...context,
    method: "POST",
    body,
  });
  return adaptReboqueResponse(response);
}

export async function updateReboque(context: ReboquesApiContext, id: string, patch: ReboqueUpdatePayload): Promise<ReboqueItem | null> {
  const response = await apiRequest<unknown>(`/provider-vehicles/${id}`, {
    ...context,
    method: "PATCH",
    body: patch,
  });
  return adaptReboqueResponse(response);
}

function buildQuery(params: Partial<ReboquesFilters>): string {
  const query = new URLSearchParams();
  const search = params.search?.trim();
  if (search) query.set("search", search);
  if (params.limit && Number.isFinite(params.limit)) query.set("limit", String(params.limit));
  return query.size ? `?${query.toString()}` : "";
}