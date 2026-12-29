import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "../../providers/AuthProvider";
import { useTenantContext } from "../../providers/TenantProvider";
import { ApiError } from "../../services/api/client";
import { fetchScopes, saveReportFile } from "../process-reports/process-reports.service";
import type { ReportActionState } from "../process-reports/process-reports.types";
import { adaptMonthlyScopes, buildMonthlyPath, downloadMonthly, fetchMonthly, NO_MONTHLY_SCOPES, type MonthlyFilters, type MonthlyReport, type MonthlyScopes } from "./monthly-authority.service";

export type MonthlyStatus = "loading" | "ready" | "empty" | "error" | "forbidden";
type Loaded = { readonly key: string; readonly report: MonthlyReport; readonly at: string };
type Failure = { readonly key: string; readonly forbidden: boolean; readonly message: string | null };
const IDLE: ReportActionState = { busy: false, error: null };

/** A resposta só vale para o recorte e a organização que a pediram; queda na atualização do mesmo recorte mantém a tela. */
export function useMonthlyAuthority(filters: MonthlyFilters, online: boolean) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const sequence = useRef(0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [scopes, setScopes] = useState<MonthlyScopes>(NO_MONTHLY_SCOPES);
  const [exportState, setExportState] = useState<ReportActionState>(IDLE);
  const tenantId = activeContext?.tenantId;
  const context = useMemo(
    () => ({ token: session?.accessToken, tenantId, branchId: activeContext?.branchId, role: activeContext?.role, permissions: activeContext?.permissions }),
    [activeContext, session?.accessToken, tenantId],
  );
  const scope = `${tenantId ?? ""}|${activeContext?.branchId ?? ""}`;
  const key = `${scope}|${buildMonthlyPath(filters)}`;

  const refresh = useCallback(async () => {
    if (!online) return;
    const current = ++sequence.current;
    try {
      const report = await fetchMonthly(filters, context);
      if (current !== sequence.current) return;
      setLoaded({ key, report, at: new Date().toISOString() });
      setFailure(null);
    } catch (cause) {
      if (current !== sequence.current) return;
      const status = cause instanceof ApiError ? cause.status : 0;
      if (status >= 400 && status < 500 && status !== 408 && status !== 429) setLoaded(null);
      setFailure({ key, forbidden: status === 401 || status === 403, message: null });
    }
    // `key` resume os filtros e a organização.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, context, online]);
  useEffect(() => { void refresh(); return () => { sequence.current += 1; }; }, [refresh]);

  useEffect(() => {
    let alive = true;
    setScopes(NO_MONTHLY_SCOPES);
    void fetchScopes().then(adaptMonthlyScopes).then((next) => { if (alive) setScopes(next); }).catch(() => undefined);
    return () => { alive = false; };
  }, [scope]);

  const activeScope = useRef(scope);
  useEffect(() => { activeScope.current = scope; setExportState(IDLE); return () => { activeScope.current = ""; }; }, [scope]);
  const runExport = useCallback(async () => {
    const asked = scope;
    setExportState({ busy: true, error: null });
    try {
      const file = await downloadMonthly(filters);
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
  const report = loaded?.key === key ? loaded.report : null;
  const status: MonthlyStatus = failed?.forbidden ? "forbidden" : report ? (report.items.length === 0 ? "empty" : "ready") : failed || !online ? "error" : "loading";
  return {
    status, report, scopes, exportState, runExport, refresh,
    stale: Boolean(report && ((failed && !failed.forbidden) || !online)),
    updatedAt: loaded?.at ?? null,
  };
}

function exportMessage(cause: unknown): string {
  if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) return "Seu perfil não pode gerar este arquivo.";
  if (cause instanceof Error && /preparado/.test(cause.message)) return cause.message;
  return "Não foi possível gerar o arquivo. Tente de novo.";
}
