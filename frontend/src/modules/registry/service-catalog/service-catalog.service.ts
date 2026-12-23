import { isMockMode } from "../../../config/env";
import { apiRequest } from "../../../services/api/client";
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
  } catch {
    return {
      items: [],
      pagination: { ...EMPTY_PAGINATION },
      hasActiveCustodyLink: false,
      source: "fallback",
      fallbackReason: "Não foi possível consultar o Catálogo de Serviços.",
    };
  }
}

export async function getServiceItem(context: ServiceCatalogApiContext, id: string): Promise<ServiceItem | null> {
  const response = await apiRequest<unknown>(`/service-catalog/${id}`, context);
  return adaptServiceItemResponse(response);
}

export type CustodyProfileOption = { readonly id: string; readonly name: string };

// D-DONO-2312-CHAMADO-SERVICO-RECIBO — perfis de custódia ATIVOS da própria organização para o seletor
// "Abre custódia com o perfil". Consome o endpoint já existente /jurisdiction-profiles (jurisdiction:read,
// que todo editor de Serviços tem). Vazio/erro → seletor só oferece "Não abre custódia" (fail-closed).
export async function listCustodyProfilesForSelect(context: ServiceCatalogApiContext): Promise<CustodyProfileOption[]> {
  if (isMockMode()) return [];

  try {
    const response = await apiRequest<unknown>(`/jurisdiction-profiles?active=true&limit=100`, context);
    return readCustodyProfileOptions(response);
  } catch {
    return [];
  }
}

function readCustodyProfileOptions(response: unknown): CustodyProfileOption[] {
  const payload = typeof response === "object" && response !== null ? (response as Record<string, unknown>) : {};
  const items = Array.isArray(payload?.items)
    ? payload.items
    : Array.isArray((payload?.data as Record<string, unknown> | undefined)?.items)
      ? ((payload.data as Record<string, unknown>).items as unknown[])
      : [];

  const options: CustodyProfileOption[] = [];
  for (const item of items) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    const id = record.id;
    const name = record.name;
    const active = record.active;
    if (typeof id !== "string" || typeof name !== "string" || !id.trim() || !name.trim()) continue;
    if (active === false) continue;
    options.push({ id, name: name.trim() });
  }
  return options;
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
  return query.size ? `?${query.toString()}` : "";
}
