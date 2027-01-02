import { readAllPages } from "../../../services/api/read-all-pages";
import { isMockMode } from "../../../config/env";
import { ApiError, apiRequest, type ApiReadOptions } from "../../../services/api/client";
import {
  adaptYardAreaResponse,
  adaptYardAreasResponse,
  adaptYardOccupancyResponse,
  describeYardSaveError,
  adaptYardResponse,
  adaptYardsResponse,
  adaptYardSpotResponse,
  adaptYardSpotsResponse,
  adaptYardGroupsResponse,
  adaptYardGroupResponse,
  adaptYardPriceSheet,
  adaptYardPriceSheetItem,
  adaptYardPriceSheetItems,
  adaptYardPriceSheets,
} from "./yards.adapter";
import type {
  YardAreaCreatePayload,
  YardAreaItem,
  YardAreaUpdatePayload,
  YardCreatePayload,
  YardGroup,
  YardItem,
  YardOccupancy,
  YardPriceSheet,
  YardPriceSheetCreatePayload,
  YardPriceSheetItem,
  YardPriceSheetItemCreatePayload,
  YardPriceSheetWithItems,
  YardSpotCreatePayload,
  YardSpotItem,
  YardSpotUpdatePayload,
  YardsApiContext,
  YardsData,
  YardsFilters,
  YardUpdatePayload,
} from "./yards.types";

const EMPTY_PAGINATION = { limit: 20, offset: 0, total: 0 } as const;
const EMPTY_OCCUPANCY: YardOccupancy = { summary: { total: 0, free: 0, occupied: 0, blocked: 0 }, items: [] };

// D-007: nunca fabricar linhas. Modo mock → dataset vazio (mock honesto); erro real → fallback vazio.
export async function listYardsFromApi(context: YardsApiContext, params: Partial<YardsFilters> = {}): Promise<YardsData> {
  if (isMockMode()) {
    return { items: [], pagination: { ...EMPTY_PAGINATION }, source: "mock" };
  }

  try {
    return await readYardsCatalog(context, params);
  } catch (error) {
    return {
      items: [],
      pagination: { ...EMPTY_PAGINATION },
      source: "fallback",
      failureKind: error instanceof ApiError && error.status === 403 ? "forbidden" : "unavailable",
      fallbackReason: error instanceof ApiError && error.status === 403 ? "Falta acesso ao catálogo de pátios." : "Não foi possível consultar os Pátios.",
    };
  }
}

export async function readYardsCatalog(context: YardsApiContext, params: Partial<YardsFilters>, options?: ApiReadOptions): Promise<YardsData> {
  const response = await apiRequest<unknown>(`/yards${buildQuery(params)}`, { ...context, ...options });
  return adaptYardsResponse(response, "api");
}

export async function getYard(context: YardsApiContext, yardId: string): Promise<YardItem | null> {
  const response = await apiRequest<unknown>(`/yards/${yardId}`, context);
  return adaptYardResponse(response);
}

export async function createYard(context: YardsApiContext, payload: YardCreatePayload): Promise<YardItem | null> {
  const response = await apiRequest<unknown>("/yards", { ...context, method: "POST", body: payload });
  announceYardChange();
  return adaptYardResponse(response);
}

export async function updateYard(context: YardsApiContext, yardId: string, patch: YardUpdatePayload): Promise<YardItem | null> {
  const response = await apiRequest<unknown>(`/yards/${yardId}`, { ...context, method: "PATCH", body: patch });
  announceYardChange();
  return adaptYardResponse(response);
}

/** B-SIDEBAR-NOME-PATIO — o menu lateral mostra o nome do pátio: pátio gravado, ele relê. */
function announceYardChange(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event("yards:changed"));
}

// B-CADASTROS-COMPLETOS (F4) — grupos de pátios: lista, cria (POST) e renomeia (PATCH). Sem apagar (desativação lógica).
export async function listYardGroups(context: YardsApiContext): Promise<YardGroup[]> {
  if (isMockMode()) return [];
  const response = await apiRequest<unknown>("/yard-groups", context);
  return adaptYardGroupsResponse(response);
}

export async function createYardGroup(context: YardsApiContext, name: string): Promise<YardGroup | null> {
  const response = await apiRequest<unknown>("/yard-groups", { ...context, method: "POST", body: { name } });
  return adaptYardGroupResponse(response);
}

export async function renameYardGroup(context: YardsApiContext, groupId: string, name: string): Promise<YardGroup | null> {
  const response = await apiRequest<unknown>(`/yard-groups/${groupId}`, { ...context, method: "PATCH", body: { name } });
  return adaptYardGroupResponse(response);
}

// B-CADASTROS-COMPLETOS (F4) — lote "Sem grupo": UM PATCH por pátio, cada uma com o grupo escolhido. Falha
// individual não derruba o resto: volta como lista de falhas (com a frase PT-BR), para a tela manter os
// selecionados que não avançaram e seguir com os demais.
export type YardGroupAssignFailure = { readonly yardId: string; readonly message: string };
export type YardGroupAssignResult = { readonly okIds: readonly string[]; readonly failures: readonly YardGroupAssignFailure[] };

export async function assignYardGroupToMany(context: YardsApiContext, yardIds: readonly string[], groupId: string): Promise<YardGroupAssignResult> {
  const okIds: string[] = [];
  const failures: YardGroupAssignFailure[] = [];
  for (const yardId of yardIds) {
    try {
      await updateYard(context, yardId, { yardGroupId: groupId });
      okIds.push(yardId);
    } catch (error) {
      const translated = error instanceof ApiError ? describeYardSaveError(error.status, error.reason) : undefined;
      failures.push({
        yardId,
        message: translated ?? (error instanceof Error ? error.message : "Não foi possível mover o pátio de grupo."),
      });
    }
  }
  return { okIds, failures };
}

// Áreas (Quadra→Corredor→Fileira). Mock → vazio (D-007). Erro real propaga (a página trata).
export async function listYardAreas(context: YardsApiContext, yardId: string): Promise<YardAreaItem[]> {
  if (isMockMode()) return [];
  const response = await apiRequest<unknown>(`/yards/${yardId}/areas`, context);
  return adaptYardAreasResponse(response);
}

export async function createYardArea(context: YardsApiContext, yardId: string, payload: YardAreaCreatePayload): Promise<YardAreaItem | null> {
  const response = await apiRequest<unknown>(`/yards/${yardId}/areas`, { ...context, method: "POST", body: payload });
  return adaptYardAreaResponse(response);
}

export async function updateYardArea(context: YardsApiContext, areaId: string, patch: YardAreaUpdatePayload): Promise<YardAreaItem | null> {
  const response = await apiRequest<unknown>(`/yard-areas/${areaId}`, { ...context, method: "PATCH", body: patch });
  return adaptYardAreaResponse(response);
}

// Vagas de uma área. Mock → vazio (D-007).
export async function listYardSpots(context: YardsApiContext, areaId: string): Promise<YardSpotItem[]> {
  if (isMockMode()) return [];
  const response = await apiRequest<unknown>(`/yard-areas/${areaId}/spots`, context);
  return adaptYardSpotsResponse(response);
}

export async function createYardSpot(context: YardsApiContext, areaId: string, payload: YardSpotCreatePayload): Promise<YardSpotItem | null> {
  const response = await apiRequest<unknown>(`/yard-areas/${areaId}/spots`, { ...context, method: "POST", body: payload });
  return adaptYardSpotResponse(response);
}

// Bloqueio operacional (FREE⇄BLOCKED) e config da vaga. OCCUPIED é READ-ONLY (alocação por processo = PR-06/08).
export async function updateYardSpot(context: YardsApiContext, spotId: string, patch: YardSpotUpdatePayload): Promise<YardSpotItem | null> {
  const response = await apiRequest<unknown>(`/yard-spots/${spotId}`, { ...context, method: "PATCH", body: patch });
  return adaptYardSpotResponse(response);
}

// Ocupação REAL (PR-08a): resumo + vagas com o processo que as ocupa (mapa de ocupação). Mock → vazio (D-007).
export async function getYardOccupancy(context: YardsApiContext, yardId: string): Promise<YardOccupancy> {
  if (isMockMode()) return { summary: { ...EMPTY_OCCUPANCY.summary }, items: [] };
  const response = await apiRequest<unknown>(`/yards/${yardId}/occupancy`, context);
  return adaptYardOccupancyResponse(response);
}

function buildQuery(params: Partial<YardsFilters>): string {
  const query = new URLSearchParams();
  const search = params.search?.trim();
  if (search) query.set("search", search);
  if (params.isActive === "active") query.set("active", "true");
  if (params.isActive === "inactive") query.set("active", "false");
  if (params.missingFiscal) query.set("missing_fiscal", "true");
  if (params.missingComplete) query.set("missing_complete", "true");
  if (params.limit && Number.isFinite(params.limit)) query.set("limit", String(params.limit));
  if (params.offset !== undefined) query.set("offset", String(params.offset));
  return query.size ? `?${query.toString()}` : "";
}

// B-LEG-M01-10 — planilha de custos do pátio (associação pátio × tipo de veículo; itens Valor/Percentual).
export async function listYardPriceSheets(context: YardsApiContext, yardId: string): Promise<YardPriceSheet[]> {
  if (isMockMode()) return [];
  const { items } = await readAllPages(async ({ limit, offset }) => {
    const response = await apiRequest<{ pagination?: { total?: number } }>(`/price-tables/yard-sheets?yard_id=${encodeURIComponent(yardId)}&limit=${limit}${offset ? `&offset=${offset}` : ""}`, context);
    const page = adaptYardPriceSheets(response);
    return { items: page, pagination: { total: response?.pagination?.total ?? page.length }, source: "api" };
  });
  return items;
}

export async function createYardPriceSheet(context: YardsApiContext, payload: YardPriceSheetCreatePayload): Promise<YardPriceSheet | null> {
  const response = await apiRequest<unknown>("/price-tables/yard-sheets", { ...context, method: "POST", body: payload });
  return adaptYardPriceSheet(response);
}

export async function getYardPriceSheet(context: YardsApiContext, sheetId: string): Promise<YardPriceSheetWithItems | null> {
  const response = await apiRequest<unknown>(`/price-tables/yard-sheets/${sheetId}`, context);
  return adaptYardPriceSheet(response);
}

export async function listYardPriceSheetItems(context: YardsApiContext, sheetId: string): Promise<YardPriceSheetItem[]> {
  const response = await apiRequest<unknown>(`/price-tables/yard-sheets/${sheetId}/items`, context);
  return adaptYardPriceSheetItems(response);
}

export async function createYardPriceSheetItem(context: YardsApiContext, sheetId: string, payload: YardPriceSheetItemCreatePayload): Promise<YardPriceSheetItem | null> {
  const response = await apiRequest<unknown>(`/price-tables/yard-sheets/${sheetId}/items`, { ...context, method: "POST", body: payload });
  return adaptYardPriceSheetItem(response);
}

export async function updateYardPriceSheetItem(context: YardsApiContext, itemId: string, payload: Partial<YardPriceSheetItemCreatePayload>): Promise<YardPriceSheetItem | null> {
  const response = await apiRequest<unknown>(`/price-tables/yard-sheet-items/${itemId}`, { ...context, method: "PATCH", body: payload });
  return adaptYardPriceSheetItem(response);
}
