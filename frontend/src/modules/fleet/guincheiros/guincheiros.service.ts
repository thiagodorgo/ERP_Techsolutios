import { isMockMode } from "../../../config/env";
import { apiData, apiRequest, type ApiReadOptions } from "../../../services/api/client";
import { adaptGuincheiroResponse, adaptGuincheirosResponse } from "./guincheiros.adapter";
import type {
  GuincheiroCreatePayload,
  GuincheiroFromUserPayload,
  GuincheiroItem,
  GuincheiroUpdatePayload,
  GuincheirosApiContext,
  GuincheirosData,
  GuincheirosFilters,
} from "./guincheiros.types";

const EMPTY_PAGINATION = { limit: 20, offset: 0, total: 0 } as const;

// D-007: nunca fabricar linhas. Modo mock → dataset vazio (mock honesto); erro real → fallback vazio.
export async function listGuincheirosFromApi(context: GuincheirosApiContext, params: Partial<GuincheirosFilters> = {}): Promise<GuincheirosData> {
  if (isMockMode()) {
    return { items: [], pagination: { ...EMPTY_PAGINATION }, source: "mock" };
  }

  try {
    const response = await apiRequest<unknown>(`/tow-drivers${buildQuery(params)}`, context);
    return adaptGuincheirosResponse(response, "api");
  } catch {
    return {
      items: [],
      pagination: { ...EMPTY_PAGINATION },
      source: "fallback",
      fallbackReason: "Não foi possível consultar os Guincheiros.",
    };
  }
}

// Cadastrar e editar guincheiro são de quem vê a empresa inteira (o servidor recusa os demais); `GET /me` diz o
// alcance da própria pessoa. Sem resposta clara, a tela não oferece a ação.
export async function readsWholeCompany(context: GuincheirosApiContext): Promise<boolean> {
  if (isMockMode()) return true;
  try {
    return await readWholeCompanyAccess(context);
  } catch {
    return false;
  }
}

export async function readWholeCompanyAccess(context: GuincheirosApiContext, options?: ApiReadOptions): Promise<boolean> {
  const me = await apiData<{ accessScope?: { organizationWide?: boolean } | null }>("/me", { ...context, ...options });
  return me.accessScope?.organizationWide === true;
}

export async function getGuincheiro(context: GuincheirosApiContext, id: string): Promise<GuincheiroItem | null> {
  const response = await apiRequest<unknown>(`/tow-drivers/${id}`, context);
  return adaptGuincheiroResponse(response);
}

export async function createGuincheiro(context: GuincheirosApiContext, payload: GuincheiroCreatePayload): Promise<GuincheiroItem | null> {
  const { fullName, supplierId, yardId, isActive, usualVehicleId } = payload;
  const response = await apiRequest<unknown>("/tow-drivers", {
    ...context,
    method: "POST",
    body: { fullName, supplierId, yardId, isActive, ...(usualVehicleId ? { usualVehicleId } : {}) },
  });
  return adaptGuincheiroResponse(response);
}

export async function linkUserAsGuincheiro(context: GuincheirosApiContext, payload: GuincheiroFromUserPayload): Promise<GuincheiroItem | null> {
  const { userId, fullName, supplierId, yardId, usualVehicleId } = payload;
  const response = await apiRequest<unknown>("/tow-drivers/from-user", {
    ...context,
    method: "POST",
    body: { userId, fullName, supplierId, yardId, ...(usualVehicleId ? { usualVehicleId } : {}) },
  });
  return adaptGuincheiroResponse(response);
}

export async function updateGuincheiro(context: GuincheirosApiContext, id: string, patch: GuincheiroUpdatePayload): Promise<GuincheiroItem | null> {
  const response = await apiRequest<unknown>(`/tow-drivers/${id}`, {
    ...context,
    method: "PATCH",
    body: patch,
  });
  return adaptGuincheiroResponse(response);
}

function buildQuery(params: Partial<GuincheirosFilters>): string {
  const searchParams = new URLSearchParams();
  const search = params.search?.trim();
  if (search) searchParams.set("search", search);
  if (params.limit && Number.isFinite(params.limit)) searchParams.set("limit", String(params.limit));
  if (params.offset && Number.isFinite(params.offset)) searchParams.set("offset", String(params.offset));
  if (params.isActive !== undefined) searchParams.set("is_active", String(params.isActive));
  return searchParams.size ? `?${searchParams.toString()}` : "";
}