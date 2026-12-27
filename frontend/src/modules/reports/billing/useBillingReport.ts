import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { ApiError } from "../../../services/api/client";
import { saveReportFile } from "../../process-reports/process-reports.service";
import type { ReportActionState } from "../../process-reports/process-reports.types";
import { buildBillingPath, chartFilters, downloadBilling, fetchBillingReport, fetchBillingScopes, summaryFilters } from "./billing-report.service";
import type { BillingFilters, BillingReport, BillingScopes, BillingStatus } from "./billing-report.types";

type Loaded = { readonly key: string; readonly summaryKey: string; readonly chartKey: string; readonly list: BillingReport; readonly summary: BillingReport; readonly chart: BillingReport; readonly at: string };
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
      // A lista já traz os totais e os 12 meses: só há outro pedido quando os indicadores ou o gráfico pedem outro recorte.
      const summary = filters.withAdjustment === undefined ? list : fetchBillingReport(summaryFilters(filters), context);
      const chart = chartKey === summaryKey ? summary : fetchBillingReport(chartFilters(filters, today), context);
      const [listData, summaryData, chartData] = await Promise.all([list, summary, chart]);
      if (current !== sequence.current) return;
      setLoaded({ key, summaryKey, chartKey, list: listData, summary: summaryData, chart: chartData, at: new Date().toISOString() });
      setFailure(null);
    } catch (cause) {
      if (current !== sequence.current) return;
      const status = cause instanceof ApiError ? cause.status : 0;
      if (status >= 400 && status < 500 && status !== 408 && status !== 429) setLoaded(null);
      setFailure({ key, forbidden: status === 401 || status === 403, message: refusalMessage(cause) });
    }
    // `key` resume os filtros e a organização.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, chartKey, context]);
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

  const failed = failure?.key === key ? failure : null;
  const list = loaded?.key === key ? loaded.list : null;
  const status: BillingStatus = failed?.forbidden ? "forbidden" : list ? (list.items.length === 0 ? "empty" : "ready") : failed ? "error" : "loading";
  const visible = status !== "forbidden";
  return {
    status, list, exportState, runExport, refresh, scopes,
    summary: visible && loaded?.summaryKey === summaryKey ? loaded.summary : null,
    chart: visible && loaded?.chartKey === chartKey ? loaded.chart : null,
    stale: Boolean(list && failed && !failed.forbidden),
    errorDetail: failed?.message ?? null,
    updatedAt: loaded?.at ?? null,
  };
}

/** O servidor recusa somar o que não fecha; a tela diz o que fazer, sem código nem termo técnico. */
export function refusalMessage(cause: unknown): string | null {
  if (!(cause instanceof ApiError)) return null;
  if (cause.reason === "mixed_currency") return "Os valores deste período estão em mais de uma moeda e não podem ser somados. Escolha um pátio ou um período menor.";
  if (cause.reason === "billing_allocation_mismatch") return "Há um recebimento cujo valor não bate com os itens dele. O relatório não soma valores que não fecham: confira os recebimentos do período.";
  if (cause.reason === "scope_not_found") return "O pátio ou a filial escolhida não está no seu acesso. Tire esse filtro para continuar.";
  return null;
}

function exportMessage(cause: unknown): string {
  if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) return "Seu perfil não pode gerar este arquivo.";
  if (cause instanceof Error && /preparado/.test(cause.message)) return cause.message;
  return refusalMessage(cause) ?? "Não foi possível gerar o arquivo. Tente de novo.";
}
