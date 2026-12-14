import { isMockMode } from "../../../config/env";
import { apiRequest } from "../../../services/api/client";
import { adaptHistoryCategoriesResponse } from "./financial-categories.adapter";
import type { FinancialCategoriesApiContext, HistoryCategoriesData, HistoryCategory } from "./financial-categories.types";

// B-LEG-M12-08H — serviço da lista fechada de HISTÓRICOS. Paginação NO SERVIDOR (nunca filtro client-side):
// kind=HISTORICO, is_active=true, limit=100 e offset avança até a última página.

export const HISTORY_CATEGORIES_LIMIT = 100;

export function historyCategoriesPath(offset = 0): string {
  const params = new URLSearchParams({ kind: "HISTORICO", is_active: "true", limit: String(HISTORY_CATEGORIES_LIMIT), offset: String(offset) });
  return `/financial-categories?${params.toString()}`;
}

export async function listHistoryCategories(context: FinancialCategoriesApiContext): Promise<HistoryCategoriesData> {
  if (isMockMode()) {
    return { items: [], pagination: { limit: 0, offset: 0, total: 0 }, source: "mock" };
  }

  const items: HistoryCategory[] = [];
  let offset = 0;
  let total = 0;
  for (;;) {
    const page = adaptHistoryCategoriesResponse(await apiRequest<unknown>(historyCategoriesPath(offset), context), "api");
    items.push(...page.items);
    total = page.pagination.total;
    if (page.items.length < HISTORY_CATEGORIES_LIMIT || items.length >= total || offset >= total) break;
    offset += page.items.length;
    if (offset === 0) break;
  }
  return { items, pagination: { limit: HISTORY_CATEGORIES_LIMIT, offset: 0, total }, source: "api" };
}