import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "../../providers/AuthProvider";
import { useTenantContext } from "../../providers/TenantProvider";
import { ApiError } from "../../services/api/client";
import type { ReportActionState } from "../process-reports/process-reports.types";
import { fetchAllBillingItems, fetchBillingServices, refusalMessageFor, type BillingServiceOption } from "./billing-report.service";
import type { BillingFilters, BillingItem } from "./billing-report.types";

const IDLE: ReportActionState = { busy: false, error: null };

/** A lista de serviços do período e a preparação do papel. A lista de veículos e o arquivo são do `useBillingReport`. */
export function useBillingServices(filters: BillingFilters) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const context = useMemo(
    () => ({ token: session?.accessToken, tenantId: activeContext?.tenantId, branchId: activeContext?.branchId, role: activeContext?.role, permissions: activeContext?.permissions }),
    [activeContext, session?.accessToken],
  );
  // A escolha do serviço e a página não mudam a lista de serviços.
  const key = [activeContext?.tenantId, activeContext?.branchId, filters.from, filters.to, filters.yardId, filters.branchId].join("|");
  const sequence = useRef(0);
  const [loaded, setLoaded] = useState<{ readonly key: string; readonly options: readonly BillingServiceOption[] } | null>(null);
  const [failure, setFailure] = useState<{ readonly key: string; readonly forbidden: boolean; readonly message: string | null } | null>(null);

  const refresh = useCallback(async () => {
    const current = ++sequence.current;
    setFailure(null);
    try {
      const options = await fetchBillingServices(filters, context);
      if (current === sequence.current) setLoaded({ key, options });
    } catch (cause) {
      if (current !== sequence.current) return;
      const forbidden = cause instanceof ApiError && (cause.status === 401 || cause.status === 403);
      setLoaded(null);
      setFailure({ key, forbidden, message: refusalMessageFor(cause) });
    }
    // `key` resume os filtros e a organização.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, context]);
  useEffect(() => { void refresh(); return () => { sequence.current += 1; }; }, [refresh]);

  // O papel: só sai se os filtros ainda forem os de quando a pessoa pediu.
  const printKey = `${key}|${filters.serviceId ?? ""}`;
  const activePrint = useRef(printKey);
  const [printRows, setPrintRows] = useState<readonly BillingItem[] | null>(null);
  const [printState, setPrintState] = useState<ReportActionState>(IDLE);
  useEffect(() => { activePrint.current = printKey; setPrintState(IDLE); setPrintRows(null); return () => { activePrint.current = ""; }; }, [printKey]);
  const runPrint = useCallback(async () => {
    const asked = printKey;
    setPrintState({ busy: true, error: null });
    try {
      const rows = await fetchAllBillingItems(filters, context);
      if (activePrint.current !== asked) return;
      setPrintRows(rows);
      setPrintState(IDLE);
    } catch (cause) {
      if (activePrint.current !== asked) return;
      setPrintState({ busy: false, error: refusalMessageFor(cause) ?? "Não foi possível preparar a impressão. Tente de novo." });
    }
    // `printKey` resume os filtros.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [printKey, context]);
  const clearPrint = useCallback(() => setPrintRows(null), []);

  const failed = failure?.key === key ? failure : null;
  return { tenantKey: `${activeContext?.tenantId ?? ""}|${activeContext?.branchId ?? ""}`, options: loaded?.key === key ? loaded.options : null, failed, refresh, printRows, printState, runPrint, clearPrint };
}
