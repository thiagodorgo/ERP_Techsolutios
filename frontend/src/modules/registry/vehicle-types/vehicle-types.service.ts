import { isMockMode } from "../../../config/env";
import { ApiError, apiRequest } from "../../../services/api/client";
import { adaptVehicleTypeResponse, adaptVehicleTypesResponse } from "./vehicle-types.adapter";
import type {
  VehicleTypeCreatePayload,
  VehicleTypeItem,
  VehicleTypeUpdatePayload,
  VehicleTypesApiContext,
  VehicleTypesData,
  VehicleTypesFilters,
} from "./vehicle-types.types";

const EMPTY_PAGINATION = { limit: 20, offset: 0, total: 0 } as const;

// D-007: nunca fabricar linhas. Modo mock → dataset vazio (mock honesto); erro real → fallback vazio.
export async function listVehicleTypesFromApi(
  context: VehicleTypesApiContext,
  params: Partial<VehicleTypesFilters> = {},
): Promise<VehicleTypesData> {
  if (isMockMode()) {
    return { items: [], pagination: { ...EMPTY_PAGINATION }, source: "mock" };
  }

  try {
    const response = await apiRequest<unknown>(`/vehicle-types${buildQuery(params)}`, context);
    return adaptVehicleTypesResponse(response, "api");
  } catch (error) {
    return {
      // 401/403 é recusa do servidor, não queda: a tela tira o que mostrava.
      ...(error instanceof ApiError && (error.status === 401 || error.status === 403) ? { refused: true } : {}),
      items: [],
      pagination: { ...EMPTY_PAGINATION },
      source: "fallback",
      fallbackReason: "Não foi possível consultar os Tipos de Veículo.",
    };
  }
}

export async function getVehicleType(context: VehicleTypesApiContext, id: string, signal?: AbortSignal): Promise<VehicleTypeItem | null> {
  const response = await apiRequest<unknown>(`/vehicle-types/${encodeURIComponent(id)}`, { ...context, signal });
  return adaptVehicleTypeResponse(response);
}

export async function createVehicleType(
  context: VehicleTypesApiContext,
  payload: VehicleTypeCreatePayload,
): Promise<VehicleTypeItem | null> {
  const response = await apiRequest<unknown>("/vehicle-types", {
    ...context,
    method: "POST",
    body: payload,
  });
  return adaptVehicleTypeResponse(response);
}

export async function updateVehicleType(
  context: VehicleTypesApiContext,
  id: string,
  patch: VehicleTypeUpdatePayload,
): Promise<VehicleTypeItem | null> {
  const response = await apiRequest<unknown>(`/vehicle-types/${id}`, {
    ...context,
    method: "PATCH",
    body: patch,
  });
  return adaptVehicleTypeResponse(response);
}

function buildQuery(params: Partial<VehicleTypesFilters>): string {
  const query = new URLSearchParams();
  const search = params.search?.trim();
  if (search) query.set("search", search);
  if (params.isActive === "active") query.set("is_active", "true");
  if (params.isActive === "inactive") query.set("is_active", "false");
  if (params.limit && Number.isFinite(params.limit)) query.set("limit", String(params.limit));
  if (params.offset && Number.isFinite(params.offset)) query.set("offset", String(params.offset));
  return query.size ? `?${query.toString()}` : "";
}