import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "../../providers/AuthProvider";
import { useTenantContext } from "../../providers/TenantProvider";
import { ApiError } from "../../services/api/client";
import { saveReportFile } from "../process-reports/process-reports.service";
import type { ReportActionState } from "../process-reports/process-reports.types";
import { buildBillingPath, chartFilters, downloadBilling, fetchBillingPrintReport, fetchBillingReport, fetchBillingScopes, refusalMessageFor, summaryFilters } from "./billing-report.service";
import type { BillingFilters, BillingReport, BillingScopes, BillingStatus } from "./billing-report.types";

type Loaded = { readonly key: string; readonly summaryKey: string; readonly chartKey: string; readonly list: BillingReport; readonly chart: BillingReport; readonly at: string };
type Failure = { readonly key: string; readonly forbidden: boolean; readonly message: string | null };

const NO_SCOPES: BillingScopes = { yards: [], branches: [] };
const IDLE: ReportActionState = { busy: false, error: null };

/**
 * Lista, indicadores e gráfico do faturamento. A resposta só vale para os filtros (e a organização) que a pediram: trocar o
 * filtro volta a carregar, em vez de mostrar valores de um filtro com o nome de outro. Queda do servidor na atualização dos
 * MESMOS filtros mantém o que está na tela, com aviso; recusa do servidor (acesso, sessão, valores que não fecham) apaga.
 */
export function useBillingReport(filters: BillingFilters, today: string) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const sequence = useRef(0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [scopes, setScopes] = useState<BillingScopes>(NO_SCOPES);
  const [exportState, setExportState] = useState<ReportActionState>(IDLE);

  const tenantId = activeContext?.tenantId;
  const context = useMemo(
    () => ({ token: session?.accessToken, tenantId, branchId: activeContext?.branchId, role: activeContext?.role, permissions: activeContext?.permissions }),
    [activeContext, session?.accessToken, tenantId],
  );
  const scope = `${tenantId ?? ""}|${activeContext?.branchId ?? ""}`;
  const key = `${scope}|${buildBillingPath(filters)}`;
  const summaryKey = `${scope}|${buildBillingPath(summaryFilters(filters))}`;
  const chartKey = `${scope}|${buildBillingPath(chartFilters(filters, today))}`;

  const refresh = useCallback(async () => {
    const current = ++sequence.current;
    try {
      const list = fetchBillingReport(filters, context);
      // A lista já traz os totais dos cartões e os 12 meses: só há outro pedido quando o gráfico termina em outro mês.
      const chart = chartKey === summaryKey ? list : fetchBillingReport(chartFilters(filters, today), context);
      const [listData, chartData] = await Promise.all([list, chart]);
      if (current !== sequence.current) return;
      setLoaded({ key, summaryKey, chartKey, list: listData, chart: chartData, at: new Date().toISOString() });
      setFailure(null);
    } catch (cause) {
      if (current !== sequence.current) return;
      const status = cause instanceof ApiError ? cause.status : 0;
      if (status >= 400 && status < 500 && status !== 408 && status !== 429) setLoaded(null);
      setFailure({ key, forbidden: status === 401 || status === 403, message: refusalMessageFor(cause) });
    }
    // `key` resume os filtros e a organização.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, summaryKey, chartKey, context]);
  useEffect(() => { void refresh(); return () => { sequence.current += 1; }; }, [refresh]);

  useEffect(() => {
    let alive = true;
    setScopes(NO_SCOPES);
    void fetchBillingScopes().then((next) => { if (alive) setScopes(next); });
    return () => { alive = false; };
  }, [scope]);

  const activeScope = useRef(scope);
  useEffect(() => { activeScope.current = scope; setExportState(IDLE); return () => { activeScope.current = ""; }; }, [scope]);
  const runExport = useCallback(async (format: "csv" | "xlsx") => {
    const asked = scope;
    setExportState({ busy: true, error: null });
    try {
      const file = await downloadBilling(filters, format);
      // Trocou de organização ou saiu da tela durante o preparo: o arquivo da anterior não é entregue.
      if (activeScope.current !== asked) return;
      saveReportFile(file);
      setExportState(IDLE);
    } catch (cause) {
      if (activeScope.current !== asked) return;
      setExportState({ busy: false, error: exportMessage(cause) });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const printSequence = useRef(0);
  const [printState, setPrintState] = useState<ReportActionState>(IDLE);
  const [printReport, setPrintReport] = useState<BillingReport | null>(null);
  const clearPrint = useCallback(() => setPrintReport(null), []);
  useLayoutEffect(() => {
    clearPrint();
    setPrintState(IDLE);
    return () => { printSequence.current += 1; };
  }, [key, context, clearPrint]);
  const runPrint = async () => {
    const request = ++printSequence.current;
    setPrintState({ busy: true, error: null });
    try {
      const report = await fetchBillingPrintReport(filters, context);
      if (request !== printSequence.current) return;
      setPrintReport(report);
      setPrintState(IDLE);
    } catch (cause) {
      if (request !== printSequence.current) return;
      setPrintState({ busy: false, error: refusalMessageFor(cause) ?? "Não foi possível preparar a impressão. Tente de novo." });
    }
  };

  const failed = failure?.key === key ? failure : null;
  const list = loaded?.key === key ? loaded.list : null;
  const status: BillingStatus = failed?.forbidden ? "forbidden" : list ? (list.items.length === 0 ? "empty" : "ready") : failed ? "error" : "loading";
  const visible = status !== "forbidden";
  return {
    status, list, exportState, runExport, refresh, scopes,
    printState, printReport: visible ? printReport : null, runPrint, clearPrint,
    summary: visible && loaded?.summaryKey === summaryKey ? loaded.list : null,
    chart: visible && loaded?.chartKey === chartKey ? loaded.chart : null,
    stale: Boolean(list && failed && !failed.forbidden),
    errorDetail: failed?.message ?? null,
    updatedAt: loaded?.at ?? null,
  };
}

function exportMessage(cause: unknown): string {
  if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) return "Seu perfil não pode gerar este arquivo.";
  if (cause instanceof Error && /preparado/.test(cause.message)) return cause.message;
  return refusalMessageFor(cause) ?? "Não foi possível gerar o arquivo. Tente de novo.";
}
