import { isMockMode } from "../../../config/env";
import { apiRequest, type ApiReadOptions } from "../../../services/api/client";
import { adaptReboqueResponse, adaptReboquesResponse } from "./reboques.adapter";
import type {
  ReboqueAuthorizationFilter,
  ReboqueAuthorizationTotals,
  ReboqueCreatePayload,
  ReboqueItem,
  ReboqueUpdatePayload,
  ReboquesApiContext,
  ReboquesData,
  ReboquesFilters,
} from "./reboques.types";

// Colunas da LISTA (contrato publicado no smoke): o DTO de lista do backend expõe {id, plate, kind,
// supplierId, isActive, authorizedUntil, authorizationStatus, createdAt}. `branchId` é do DETALHE, NUNCA coluna.
export const REBOQUES_LIST_COLUMN_KEYS = ["plate", "kind", "isActive", "supplier", "authorizedUntil", "authorization"] as const;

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
    return await readReboquesCatalog(context, params);
  } catch {
    return {
      items: [],
      pagination: { ...EMPTY_PAGINATION },
      source: "fallback",
      fallbackReason: "Não foi possível consultar os Reboques.",
    };
  }
}

export async function readReboquesCatalog(context: ReboquesApiContext, params: Partial<ReboquesFilters>, options?: ApiReadOptions): Promise<ReboquesData> {
  const response = await apiRequest<unknown>(`/provider-vehicles${buildQuery(params)}`, { ...context, ...options });
  return adaptReboquesResponse(response, "api");
}

export async function getReboque(context: ReboquesApiContext, id: string): Promise<ReboqueItem | null> {
  const response = await apiRequest<unknown>(`/provider-vehicles/${id}`, context);
  return adaptReboqueResponse(response);
}

export async function createReboque(context: ReboquesApiContext, payload: ReboqueCreatePayload): Promise<ReboqueItem | null> {
  const { plate, kind, isActive, authorizedUntil, supplierId, yardId } = payload;
  const body = { plate, kind, isActive, authorizedUntil, supplierId, yardId };
  const response = await apiRequest<unknown>("/provider-vehicles", {
    ...context,
    method: "POST",
    body,
  });
  return adaptReboqueResponse(response);
}

export async function updateReboque(context: ReboquesApiContext, id: string, payload: ReboqueUpdatePayload): Promise<ReboqueItem | null> {
  const { expectedAuthorizedUntil, ...patch } = payload;
  const response = await apiRequest<unknown>(`/provider-vehicles/${id}`, {
    ...context,
    method: "PATCH",
    body: expectedAuthorizedUntil === undefined ? patch : { ...patch, expected_authorized_until: expectedAuthorizedUntil },
  });
  return adaptReboqueResponse(response);
}

/** Renovar por 7 dias: o corpo leva só `renewAuthorization` (nada de reenviar situação ou outros campos). */
export async function renewReboqueAuthorization(context: ReboquesApiContext, id: string): Promise<ReboqueItem | null> {
  return updateReboque(context, id, { renewAuthorization: true });
}

/** O número de um bloco de validade vem do servidor (`total`), só de reboques ativos: a página carrega no máximo 100. */
export async function countReboquesByAuthorization(context: ReboquesApiContext, authorization: ReboqueAuthorizationFilter): Promise<number> {
  if (isMockMode()) return 0;
  const response = await apiRequest<unknown>(`/provider-vehicles${buildQuery({ authorization, isActive: true, limit: 1 })}`, context);
  return adaptReboquesResponse(response, "api").pagination.total;
}

export async function loadReboqueAuthorizationTotals(context: ReboquesApiContext): Promise<ReboqueAuthorizationTotals> {
  const filters: readonly ReboqueAuthorizationFilter[] = ["valid", "expiring", "expired", "none"];
  const entries = await Promise.all(
    filters.map(async (filter) => [filter, await countReboquesByAuthorization(context, filter).catch(() => null)] as const),
  );
  return Object.fromEntries(entries) as ReboqueAuthorizationTotals;
}

function buildQuery(params: Partial<ReboquesFilters>): string {
  const searchParams = new URLSearchParams();
  const search = params.search?.trim();
  if (search) searchParams.set("search", search);
  if (params.limit && Number.isFinite(params.limit)) searchParams.set("limit", String(params.limit));
  const filter = params.authorization;
  if (filter) searchParams.set("authorization", filter);
  if (params.isActive !== undefined) searchParams.set("is_active", String(params.isActive));
  return searchParams.size ? `?${searchParams.toString()}` : "";
}