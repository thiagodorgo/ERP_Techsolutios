import { useCallback, useEffect, useState } from "react";

import { ApiError } from "../../../services/api/client";
import { useFinanceApiContext } from "../../finance/classifications/useFinancialCategories";
import { EMPTY_COST_CENTER_PAGINATION, listCostCenters } from "./cost-centers.service";
import type { CostCenterItem, CostCenterPagination, CostCentersData } from "./cost-centers.types";

export function useCostCenters(options: { readonly enabled: boolean }) {
  const { context, ready } = useFinanceApiContext();
  const [items, setItems] = useState<readonly CostCenterItem[]>([]);
  const [pagination, setPagination] = useState<CostCenterPagination>(EMPTY_COST_CENTER_PAGINATION);
  const [source, setSource] = useState<CostCentersData["source"]>("api");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);

  const refresh = useCallback(async (nextOffset = pagination.offset, nextLimit = pagination.limit) => {
    if (!ready || !options.enabled) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setForbidden(false);
    try {
      const data = await listCostCenters(context, { limit: nextLimit, offset: nextOffset });
      setSource(data.source);
      if (data.source === "fallback") {
        setError(data.fallbackReason ?? "Não foi possível carregar os centros de custo.");
      } else {
        setItems(data.items);
        setPagination(data.pagination);
        setError(null);
      }
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 403) setForbidden(true);
      else setError("Não foi possível carregar os centros de custo.");
    } finally {
      setLoading(false);
    }
  }, [context, options.enabled, pagination.limit, pagination.offset, ready]);

  useEffect(() => { void refresh(); }, [refresh]);
  const setPage = (page: number) => void refresh((page - 1) * pagination.limit, pagination.limit);
  const setPageSize = (limit: number) => void refresh(0, limit);
  return { items, pagination, source, loading, error, forbidden, stale: Boolean(error && items.length), refresh, setPage, setPageSize, context };
}
