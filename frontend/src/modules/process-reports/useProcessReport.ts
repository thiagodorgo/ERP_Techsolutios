import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError } from "../../services/api/client";
import { fetchProcessMovements, fetchRemovals } from "./process-reports.service";
import type { ProcessMovementFilters, ProcessMovementsReport, ProcessReportStatus, RemovalFilters, RemovalsReport } from "./process-reports.types";

export function useProcessMovements(filters: ProcessMovementFilters) {
  return useReport<ProcessMovementsReport>(() => fetchProcessMovements(filters), filters);
}

export function useRemovals(filters: RemovalFilters) {
  return useReport<RemovalsReport>(() => fetchRemovals(filters), filters);
}

function useReport<T extends { readonly items: readonly unknown[] }>(load: () => Promise<T>, dependency: unknown) {
  const sequence = useRef(0);
  const [data, setData] = useState<T | null>(null);
  const [status, setStatus] = useState<ProcessReportStatus>("loading");
  const [stale, setStale] = useState(false);
  const refresh = useCallback(async () => {
    const current = ++sequence.current;
    if (!data) setStatus("loading");
    try {
      const next = await load();
      if (current !== sequence.current) { setStale(true); return; }
      setData(next);
      setStatus(next.items.length === 0 ? "empty" : "ready");
      setStale(false);
    } catch (cause) {
      if (current !== sequence.current) { setStale(true); return; }
      if (cause instanceof ApiError && cause.status === 403) setStatus("forbidden");
      else if (data) setStale(true);
      else setStatus("error");
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dependency]);
  useEffect(() => { void refresh(); return () => { sequence.current += 1; }; }, [refresh]);
  return { data, status, stale, refresh };
}

