import { isMockMode } from "../../../config/env";
import { ApiError, apiRequest, type ApiReadOptions } from "../../../services/api/client";
import { adaptReboqueResponse, adaptReboquesResponse, adaptTransportadores } from "./reboques.adapter";
import type {
  ReboqueAuthorizationFilter,
  ReboqueAuthorizationTotals,
  ReboqueCreatePayload,
  ReboqueItem,
  ReboqueUpdatePayload,
  ReboquesApiContext,
  ReboquesData,
  ReboquesFilters,
  TransportadorCreatePayload,
  TransportadorOption,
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
  } catch (cause) {
    return {
      items: [],
      pagination: { ...EMPTY_PAGINATION },
      source: "fallback",
      fallbackReason: "Não foi possível consultar os Reboques.",
      retryable: !(cause instanceof ApiError) || cause.status >= 500,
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
  const { plate, kind, isActive, authorizedUntil, supplierId, yardId, brand, model, trailerPlate, transporterPartyId } = payload;
  const body = { plate, kind, isActive, authorizedUntil, supplierId, yardId, ...(transporterPartyId ? { transporterPartyId } : {}), ...(brand ? { brand } : {}), ...(model ? { model } : {}), ...(trailerPlate ? { trailerPlate } : {}) };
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

// Transportadores autorizados: as duas rotas exigem `parties:screen_authorized_transporters`; a tela só as chama com a chave.
export async function listTransportadores(context: ReboquesApiContext, options?: ApiReadOptions): Promise<TransportadorOption[]> {
  if (isMockMode()) return [];
  return adaptTransportadores(await apiRequest<unknown>("/parties/authorized-transporters", { ...context, ...options }));
}

export async function createTransportador(context: ReboquesApiContext, payload: TransportadorCreatePayload): Promise<TransportadorOption | null> {
  const body = {
    display_name: payload.name,
    document_type: payload.documentType,
    document: payload.document,
    contacts: [
      { kind: "PHONE", source: "OPERATOR", phone: payload.phone },
      { kind: "EMAIL", source: "OPERATOR", email: payload.email },
    ],
  };
  const response = await apiRequest<{ data?: unknown }>("/parties/authorized-transporters", { ...context, method: "POST", body });
  return adaptTransportadores({ data: [response.data] })[0] ?? null;
}

/** Nome do proprietário como o servidor o entrega: mascarado, salvo para quem lê dado pessoal. */
export async function getReboqueOwnerName(context: ReboquesApiContext, partyId: string, options?: ApiReadOptions): Promise<string | null> {
  const response = await apiRequest<{ data?: { displayName?: string | null } }>(`/parties/${encodeURIComponent(partyId)}`, { ...context, ...options });
  return response.data?.displayName ?? null;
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
  if (params.offset && Number.isFinite(params.offset)) searchParams.set("offset", String(params.offset));
  const filter = params.authorization;
  if (filter) searchParams.set("authorization", filter);
  if (params.isActive !== undefined) searchParams.set("is_active", String(params.isActive));
  return searchParams.size ? `?${searchParams.toString()}` : "";
}
