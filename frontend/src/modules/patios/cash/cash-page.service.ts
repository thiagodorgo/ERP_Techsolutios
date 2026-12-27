import { apiRequest } from "../../../services/api/client";
import type { ReleaseApiContext } from "../release/release.types";
import { normalizePlate } from "../../stock-custody/stock-custody.service";
import { adaptCashDay, adaptCashToReview } from "./cash-page.adapter";
import { CASH_METHODS, type CashDayReport, type CashFilters, type CashToReview } from "./cash-page.types";

export const CASH_PAGE_SIZES = [20, 50, 100] as const;

/** O dia não vai no pedido: "hoje" é o do servidor, no fuso do negócio, e não o do relógio do navegador. */
export function buildCashDayPath(filters: CashFilters): string {
  const query = new URLSearchParams();
  if (filters.yardId) query.set("yard_id", filters.yardId);
  if (filters.method) query.set("method", filters.method);
  if (filters.plate) query.set("search", filters.plate);
  query.set("limit", String(filters.limit));
  query.set("offset", String(filters.offset));
  return `/yard-cash-sessions/movements?${query.toString()}`;
}

/** Só o resumo "a conferir" interessa aqui; a lista de caixas anteriores não é pedida. */
export function buildCashReviewPath(yardId: string | undefined): string {
  const query = new URLSearchParams();
  if (yardId) query.set("yard_id", yardId);
  query.set("limit", "1");
  return `/yard-cash-sessions/history?${query.toString()}`;
}

export async function fetchCashDay(context: ReleaseApiContext, filters: CashFilters): Promise<CashDayReport> {
  return adaptCashDay(await apiRequest<unknown>(buildCashDayPath(filters), context));
}

export async function fetchCashToReview(context: ReleaseApiContext, yardId: string | undefined): Promise<CashToReview> {
  return adaptCashToReview(await apiRequest<unknown>(buildCashReviewPath(yardId), context));
}

/** Os filtros ficam no endereço: voltar da ficha do veículo traz a mesma lista. */
export function cashFiltersFromSearch(params: URLSearchParams): CashFilters {
  const limit = CASH_PAGE_SIZES.find((size) => String(size) === params.get("por")) ?? CASH_PAGE_SIZES[0];
  const page = Math.max(1, Number.parseInt(params.get("pagina") ?? "1", 10) || 1);
  return {
    yardId: params.get("patio") || undefined,
    method: CASH_METHODS.find((method) => method === params.get("forma")),
    plate: normalizePlate(params.get("placa") ?? "") || undefined,
    limit,
    offset: (page - 1) * limit,
  };
}

export function searchFromCashFilters(filters: CashFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.yardId) params.set("patio", filters.yardId);
  if (filters.method) params.set("forma", filters.method);
  if (filters.plate) params.set("placa", filters.plate);
  if (filters.limit !== CASH_PAGE_SIZES[0]) params.set("por", String(filters.limit));
  if (filters.offset > 0) params.set("pagina", String(filters.offset / filters.limit + 1));
  return params;
}
