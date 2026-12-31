import { isMockMode } from "../../../config/env";
import { ApiError, apiRequest } from "../../../services/api/client";
import { adaptServiceCatalogResponse, adaptServiceItemResponse } from "./service-catalog.adapter";
import type {
  ServiceCatalogApiContext,
  ServiceCatalogData,
  ServiceCatalogFilters,
  ServiceItem,
  ServiceItemCreatePayload,
  ServiceItemUpdatePayload,
} from "./service-catalog.types";

const EMPTY_PAGINATION = { limit: 20, offset: 0, total: 0 } as const;

// D-007: nunca fabricar linhas. Modo mock → dataset vazio; erro real → fallback vazio.
export async function listServiceCatalogFromApi(
  context: ServiceCatalogApiContext,
  params: Partial<ServiceCatalogFilters> = {},
): Promise<ServiceCatalogData> {
  if (isMockMode()) {
    return { items: [], pagination: { ...EMPTY_PAGINATION }, hasActiveCustodyLink: false, source: "mock" };
  }

  try {
    const response = await apiRequest<unknown>(`/service-catalog${buildQuery(params)}`, context);
    return adaptServiceCatalogResponse(response, "api");
  } catch (error) {
    return {
      items: [],
      pagination: { ...EMPTY_PAGINATION },
      hasActiveCustodyLink: false,
      source: "fallback",
      fallbackReason: "Não foi possível consultar o Catálogo de Serviços.",
      ...(error instanceof ApiError && (error.status === 401 || error.status === 403) ? { refused: true } : {}),
    };
  }
}

export async function getServiceItem(context: ServiceCatalogApiContext, id: string): Promise<ServiceItem | null> {
  const response = await apiRequest<unknown>(`/service-catalog/${id}`, context);
  return adaptServiceItemResponse(response);
}

export type CustodyProfileOption = { readonly id: string; readonly name: string };

// Todos os perfis ativos são necessários no seletor; uma falha não é uma lista vazia.
export async function listCustodyProfilesForSelect(context: ServiceCatalogApiContext): Promise<CustodyProfileOption[]> {
  if (isMockMode()) return [];

  const options: CustodyProfileOption[] = [];
  let offset = 0;
  for (;;) {
    const response = await apiRequest<unknown>(`/jurisdiction-profiles?active=true&limit=100&offset=${offset}`, context);
    const page = readCustodyProfilePage(response);
    options.push(...page.options);
    offset += page.count;
    if (offset >= page.total) return options;
    if (page.count === 0) throw new Error("Não foi possível carregar todos os perfis de custódia.");
  }
}

function readCustodyProfilePage(response: unknown): { options: CustodyProfileOption[]; count: number; total: number } {
  const outer = typeof response === "object" && response !== null ? (response as Record<string, unknown>) : {};
  const payload = typeof outer.data === "object" && outer.data !== null ? outer.data as Record<string, unknown> : outer;
  const pagination = typeof payload.pagination === "object" && payload.pagination !== null
    ? payload.pagination as Record<string, unknown> : {};
  if (!Array.isArray(payload.items) || !Number.isInteger(pagination.total) || (pagination.total as number) < 0) {
    throw new Error("Não foi possível carregar os perfis de custódia.");
  }
  const options: CustodyProfileOption[] = [];
  for (const item of payload.items) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    const id = record.id;
    const name = record.name;
    if (typeof id !== "string" || typeof name !== "string" || !id.trim() || !name.trim()) continue;
    if (record.active === false) continue;
    options.push({ id, name: name.trim() });
  }
  return { options, count: payload.items.length, total: pagination.total as number };
}

export async function createServiceItem(context: ServiceCatalogApiContext, payload: ServiceItemCreatePayload): Promise<ServiceItem | null> {
  const response = await apiRequest<unknown>("/service-catalog", {
    ...context,
    method: "POST",
    body: payload,
  });
  return adaptServiceItemResponse(response);
}

export async function updateServiceItem(context: ServiceCatalogApiContext, id: string, patch: ServiceItemUpdatePayload): Promise<ServiceItem | null> {
  const response = await apiRequest<unknown>(`/service-catalog/${id}`, {
    ...context,
    method: "PATCH",
    body: patch,
  });
  return adaptServiceItemResponse(response);
}

function buildQuery(params: Partial<ServiceCatalogFilters>): string {
  const query = new URLSearchParams();
  const search = params.search?.trim();
  if (search) query.set("search", search);
  if (params.isActive === "active") query.set("is_active", "true");
  if (params.isActive === "inactive") query.set("is_active", "false");
  if (params.limit && Number.isFinite(params.limit)) query.set("limit", String(params.limit));
  if (params.offset && Number.isFinite(params.offset)) query.set("offset", String(params.offset));
  return query.size ? `?${query.toString()}` : "";
}
