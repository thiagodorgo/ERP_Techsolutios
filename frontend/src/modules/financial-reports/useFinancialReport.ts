import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "../../providers/AuthProvider";
import { useTenantContext } from "../../providers/TenantProvider";
import { ApiError } from "../../services/api/client";
import { listFinancialAccounts } from "../finance/accounts/financial-accounts.service";
import { listHistoryCategories } from "../finance/classifications/financial-categories.service";
import { listClassifications } from "../registry/financial-classifications/financial-classifications.service";
import { saveReportFile } from "../process-reports/process-reports.service";
import type { ReportActionState } from "../process-reports/process-reports.types";
import {
  buildFinancialPath, downloadFinancial, fetchFinancialReport, fetchFinancialScopes, NO_FINANCIAL_SCOPES, VIEWS,
  type FinancialFilters, type FinancialReport, type FinancialScopes, type FinancialView, type ScopeOption,
} from "./financial-reports.service";

export type FinancialStatus = "loading" | "ready" | "empty" | "error" | "forbidden";
export type ViewSummary = { readonly total: number; readonly amount: string; readonly currency: string | null };
export type FinancialOptions = FinancialScopes & {
  readonly accounts: readonly ScopeOption[];
  readonly histories: readonly ScopeOption[];
  readonly costCenters: readonly ScopeOption[];
  readonly origins: readonly ScopeOption[];
};
export const NO_OPTIONS: FinancialOptions = { ...NO_FINANCIAL_SCOPES, accounts: [], histories: [], costCenters: [], origins: [] };

type Loaded = { readonly key: string; readonly summaryKey: string; readonly list: FinancialReport; readonly summaries: Partial<Record<FinancialView, ViewSummary>>; readonly at: string };
type Failure = { readonly key: string; readonly forbidden: boolean; readonly message: string | null };
const IDLE: ReportActionState = { busy: false, error: null };
/**
 * O total do servidor soma todos os títulos da visão e não traz moeda. Só há símbolo quando a página carregada contém todos
 * eles e todos têm a mesma moeda; fora disso o número sai sem símbolo, nunca com o símbolo de outra visão.
 */
export function guaranteedCurrency(report: FinancialReport | null): string | null {
  if (!report || report.items.length !== report.total) return null;
  const currencies = new Set(report.items.map((row) => row.currency));
  return currencies.size === 1 ? [...currencies][0] : null;
}
const summaryOf = (view: FinancialView, report: FinancialReport): ViewSummary => ({
  total: report.total, amount: view.endsWith("_paid") ? report.totalPaidAmount : report.totalAmount, currency: guaranteedCurrency(report),
});

/**
 * Lista da visão escolhida e os quatro blocos (cada um é uma consulta de uma linha, para o total vir do servidor). A resposta
 * só vale para os filtros e a organização que a pediram. Queda na atualização dos mesmos filtros mantém a tela, com aviso.
 */
export function useFinancialReport(filters: FinancialFilters, online: boolean) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const sequence = useRef(0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [options, setOptions] = useState<FinancialOptions>(NO_OPTIONS);
  const [exportState, setExportState] = useState<ReportActionState>(IDLE);
  const tenantId = activeContext?.tenantId;
  const context = useMemo(
    () => ({ token: session?.accessToken, tenantId, branchId: activeContext?.branchId, role: activeContext?.role, permissions: activeContext?.permissions }),
    [activeContext, session?.accessToken, tenantId],
  );
  const scope = `${tenantId ?? ""}|${activeContext?.branchId ?? ""}`;
  const key = `${scope}|${buildFinancialPath(filters)}`;
  const summaryKey = `${scope}|${buildFinancialPath({ ...filters, view: "receivable_open", offset: 0 })}`;

  const refresh = useCallback(async () => {
    if (!online) return;
    const current = ++sequence.current;
    try {
      const list = fetchFinancialReport(filters, context);
      const others = VIEWS.filter((view) => view.id !== filters.view).map(async (view) => {
        const report = await fetchFinancialReport({ ...filters, view: view.id, limit: 1, offset: 0 }, context);
        return [view.id, summaryOf(view.id, report)] as const;
      });
      const [listData, settled] = await Promise.all([list, Promise.allSettled(others)]);
      if (current !== sequence.current) return;
      const summaries: Partial<Record<FinancialView, ViewSummary>> = { [filters.view]: summaryOf(filters.view, listData) };
      for (const result of settled) if (result.status === "fulfilled") summaries[result.value[0]] = result.value[1];
      setLoaded({ key, summaryKey, list: listData, summaries, at: new Date().toISOString() });
      setFailure(null);
    } catch (cause) {
      if (current !== sequence.current) return;
      const status = cause instanceof ApiError ? cause.status : 0;
      if (status >= 400 && status < 500 && status !== 408 && status !== 429) setLoaded(null);
      setFailure({ key, forbidden: status === 401 || status === 403, message: refusalMessage(cause) });
    }
    // `key` resume os filtros e a organização.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, context, online]);
  useEffect(() => { void refresh(); return () => { sequence.current += 1; }; }, [refresh]);

  useEffect(() => {
    let alive = true;
    setOptions(NO_OPTIONS);
    const only = <T,>(work: Promise<T>, fallback: T) => work.catch(() => fallback);
    const classify = (type: "costCenter" | "origin") => listClassifications(context, type, { search: "", status: "active", limit: 100, offset: 0 })
      .then((list) => list.items.map((item) => ({ id: item.id, name: item.name })));
    void Promise.all([
      fetchFinancialScopes(),
      only(listFinancialAccounts(context).then((data) => data.items.map((account) => ({ id: account.id, name: account.name }))), []),
      only(listHistoryCategories(context).then((data) => data.items.map((item) => ({ id: item.id, name: item.name }))), []),
      only(classify("costCenter"), []),
      only(classify("origin"), []),
    ]).then(([scopes, accounts, histories, costCenters, origins]) => { if (alive) setOptions({ ...scopes, accounts, histories, costCenters, origins }); });
    return () => { alive = false; };
    // As listas mudam só com a organização.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope]);

  const activeScope = useRef(scope);
  useEffect(() => { activeScope.current = scope; setExportState(IDLE); return () => { activeScope.current = ""; }; }, [scope]);
  const runExport = useCallback(async (format: "csv" | "xlsx") => {
    const asked = scope;
    setExportState({ busy: true, error: null });
    try {
      const file = await downloadFinancial(filters, format);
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
  const status: FinancialStatus = failed?.forbidden ? "forbidden" : list ? (list.items.length === 0 ? "empty" : "ready") : failed || !online ? "error" : "loading";
  return {
    status, list, exportState, runExport, refresh, options,
    summaries: status !== "forbidden" && loaded?.summaryKey === summaryKey ? loaded.summaries : null,
    stale: Boolean(list && ((failed && !failed.forbidden) || !online)),
    errorDetail: failed?.message ?? null,
    updatedAt: loaded?.at ?? null,
  };
}

function refusalMessage(cause: unknown): string | null {
  if (cause instanceof ApiError && cause.reason === "scope_forbidden") return "A filial, o pátio ou a unidade escolhida não está no seu acesso. Tire esse filtro para continuar.";
  return null;
}

function exportMessage(cause: unknown): string {
  if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) return "Seu perfil não pode gerar este arquivo.";
  if (cause instanceof Error && /preparado/.test(cause.message)) return cause.message;
  return refusalMessage(cause) ?? "Não foi possível gerar o arquivo. Tente de novo.";
}
