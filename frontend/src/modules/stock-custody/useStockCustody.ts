import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { readAllPages } from "../../services/api/read-all-pages";
import { useAuth } from "../../providers/AuthProvider";
import { useTenantContext } from "../../providers/TenantProvider";
import { ApiError } from "../../services/api/client";
import { listVehicleTypesFromApi } from "../registry/vehicle-types/vehicle-types.service";
import { buildStockReportPath, collectStockForPrint, fetchStockReport, fetchYardOptions, StockChangedError, StockPrintLimitError, summaryFilters, type StockPrintData } from "./stock-custody.service";
import type { StockFilters, StockOption, StockReport, StockStatus } from "./stock-custody.types";

type Loaded = { readonly key: string; readonly summaryKey: string; readonly list: StockReport; readonly summary: StockReport; readonly at: string };
const IDLE = { busy: false, error: null };

/**
 * Lista e indicadores do estoque. A resposta só vale para os filtros (e a organização) que a pediram: ao trocar o filtro a
 * lista volta a carregar, em vez de mostrar valores de um filtro com o nome de outro. "Dados desatualizados" (§7) é só
 * quando a atualização dos MESMOS filtros falha.
 */
export function useStockCustody(filters: StockFilters, canReadVehicleTypes: boolean) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const sequence = useRef(0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failure, setFailure] = useState<{ readonly key: string; readonly forbidden: boolean } | null>(null);
  const [printState, setPrintState] = useState<{ busy: boolean; error: string | null }>(IDLE);
  const [printData, setPrintData] = useState<StockPrintData | null>(null);
  const [yards, setYards] = useState<readonly StockOption[]>([]);
  const [vehicleTypes, setVehicleTypes] = useState<readonly StockOption[]>([]);

  const tenantId = activeContext?.tenantId;
  const context = useMemo(
    () => ({ token: session?.accessToken, tenantId, branchId: activeContext?.branchId, role: activeContext?.role, permissions: activeContext?.permissions }),
    [activeContext, session?.accessToken, tenantId],
  );
  const scope = `${tenantId ?? ""}|${activeContext?.branchId ?? ""}`;
  const key = `${scope}|${buildStockReportPath(filters)}`;
  const summaryKey = `${scope}|${buildStockReportPath(summaryFilters(filters))}`;
  const searchVehicles = useCallback(async (plate: string) => {
    const report = await fetchStockReport({ ...filters, plate, limit: 8, offset: 0 }, context);
    return report.items;
  }, [context, filters]);

  const refresh = useCallback(async () => {
    const current = ++sequence.current;
    try {
      const [list, summary] = await Promise.all([fetchStockReport(filters, context), fetchStockReport(summaryFilters(filters), context)]);
      if (current !== sequence.current) return;
      setLoaded({ key, summaryKey, list, summary, at: new Date().toISOString() });
      setFailure(null);
    } catch (cause) {
      if (current !== sequence.current) return;
      const forbidden = cause instanceof ApiError && (cause.status === 401 || cause.status === 403);
      if (forbidden) setLoaded(null);
      setFailure({ key, forbidden });
    }
    // `key` resume os filtros e a organização.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, context]);
  useEffect(() => { void refresh(); return () => { sequence.current += 1; }; }, [refresh]);

  useEffect(() => {
    let alive = true;
    setYards([]);
    setVehicleTypes([]);
    void fetchYardOptions().then((options) => { if (alive) setYards(options); });
    if (canReadVehicleTypes) void readAllPages((page) => listVehicleTypesFromApi(context, page)).then((page) => { if (alive) setVehicleTypes(page.items.map(({ id, name }) => ({ id, name }))); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, canReadVehicleTypes]);

  const printPath = buildStockReportPath({ ...filters, offset: 0 });
  const currentPrint = useRef<symbol | null>(null);
  useLayoutEffect(() => {
    currentPrint.current = Symbol(printPath);
    setPrintData(null);
    setPrintState(IDLE);
    return () => { currentPrint.current = null; };
  }, [printPath]);

  const print = useCallback(async () => {
    const requested = currentPrint.current;
    setPrintState({ busy: true, error: null });
    try {
      const data = await collectStockForPrint(filters, (page) => fetchStockReport(page, context));
      if (requested !== currentPrint.current) return;
      setPrintData(data);
      setPrintState(IDLE);
    } catch (cause) {
      if (requested !== currentPrint.current) return;
      const message = cause instanceof StockChangedError || cause instanceof StockPrintLimitError
        ? cause.message
        : "Não foi possível preparar a impressão. Tente de novo.";
      setPrintState({ busy: false, error: message });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, context]);
  const clearPrint = useCallback(() => setPrintData(null), []);

  const failed = failure?.key === key ? failure : null;
  const list = loaded?.key === key ? loaded.list : null;
  const status: StockStatus = failed?.forbidden ? "forbidden" : list ? (list.items.length === 0 ? "empty" : "ready") : failed ? "error" : "loading";
  const summary = status !== "forbidden" && loaded?.summaryKey === summaryKey ? loaded.summary : null;
  return { status, list, summary, stale: Boolean(list && failed && !failed.forbidden), updatedAt: loaded?.at ?? null, refresh, searchVehicles, yards, vehicleTypes, print, printState, printData: status === "forbidden" ? null : printData, clearPrint };
}
