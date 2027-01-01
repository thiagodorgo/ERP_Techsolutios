import { readAllApiPages } from "../../../services/api/read-all-api-pages";
import { isMockMode } from "../../../config/env";
import { ApiError, apiRequest } from "../../../services/api/client";
import { adaptCitiesResponse, adaptCityResponse } from "./cities.adapter";
import type {
  CitiesApiContext,
  CitiesData,
  CitiesFilters,
  CityCreatePayload,
  CityItem,
  CityUpdatePayload,
} from "./cities.types";

const EMPTY_PAGINATION = { limit: 20, offset: 0, total: 0 } as const;

// D-007: nunca fabricar linhas. Modo mock → dataset vazio (mock honesto); erro real → fallback vazio.
// A tela mostra só as cidades ATENDIDAS da organização (attended_only=true): o catálogo IBGE global
// é escrito pelo importador da plataforma e não aparece nesta lista.
export async function listCitiesFromApi(context: CitiesApiContext, params: Partial<CitiesFilters> = {}, options: { readonly allPages?: boolean } = {}): Promise<CitiesData> {
  if (isMockMode()) {
    return { items: [], pagination: { ...EMPTY_PAGINATION }, source: "mock" };
  }

  try {
    const response = await (options.allPages ? readAllApiPages<unknown> : apiRequest<unknown>)(`/geographic-codes${buildQuery(params)}`, context);
    return adaptCitiesResponse(response, "api");
  } catch (error) {
    return {
      items: [],
      forbidden: error instanceof ApiError && error.status === 403,
      pagination: { ...EMPTY_PAGINATION },
      source: "fallback",
      fallbackReason: "Não foi possível consultar as Cidades.",
    };
  }
}

export async function createCity(context: CitiesApiContext, payload: CityCreatePayload): Promise<CityItem | null> {
  const response = await apiRequest<unknown>("/geographic-codes", {
    ...context,
    method: "POST",
    body: payload,
  });
  return adaptCityResponse(response);
}

export async function updateCity(context: CitiesApiContext, id: string, patch: CityUpdatePayload): Promise<CityItem | null> {
  const response = await apiRequest<unknown>(`/geographic-codes/${id}`, {
    ...context,
    method: "PATCH",
    body: patch,
  });
  return adaptCityResponse(response);
}

function buildQuery(params: Partial<CitiesFilters>): string {
  const query = new URLSearchParams();
  // A tela de cidades é a lista de cidades atendidas da organização.
  if (!params.wholeCatalog) query.set("attended_only", "true");
  const search = params.search?.trim();
  if (search) query.set("search", search);
  if (params.kind && params.kind !== "all") query.set("kind", params.kind);
  if (params.limit && Number.isFinite(params.limit)) query.set("limit", String(params.limit));
  return `?${query.toString()}`;
}