import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "../../providers/AuthProvider";
import { useTenantContext } from "../../providers/TenantProvider";
import { ApiError } from "../../services/api/client";
import { fetchBillingScopes } from "../billing-report/billing-report.service";
import type { BillingScopes } from "../billing-report/billing-report.types";
import { saveReportFile } from "../process-reports/process-reports.service";
import type { ReportActionState } from "../process-reports/process-reports.types";
import { buildReceiptsPath, downloadReceipts, fetchReceipts, refusalMessageFor, withoutMethod, withoutStatus } from "./payment-receipts.service";
import type { ReceiptFilters, ReceiptPageStatus, ReceiptReport } from "./payment-receipts.types";

type Loaded = { readonly key: string; readonly list: ReceiptReport; readonly byStatus: ReceiptReport; readonly byMethod: ReceiptReport; readonly at: string };
type Failure = { readonly key: string; readonly forbidden: boolean; readonly message: string | null };

const NO_SCOPES: BillingScopes = { yards: [], branches: [] };
const IDLE: ReportActionState = { busy: false, error: null };

/**
 * Lista, indicadores e gráficos. A resposta só vale para os filtros e a organização que a pediram. Queda do servidor na
 * atualização dos MESMOS filtros mantém o que está na tela, com aviso; recusa (acesso, sessão, moedas misturadas) apaga.
 */
export function usePaymentReceipts(filters: ReceiptFilters) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const sequence = useRef(0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [scopes, setScopes] = useState<BillingScopes>(NO_SCOPES);
  const [exportState, setExportState] = useState<ReportActionState>(IDLE);

  const context = useMemo(
    () => ({ token: session?.accessToken, tenantId: activeContext?.tenantId, branchId: activeContext?.branchId, role: activeContext?.role, permissions: activeContext?.permissions }),
    [activeContext, session?.accessToken],
  );
  const scope = `${activeContext?.tenantId ?? ""}|${activeContext?.branchId ?? ""}|${session?.user.id ?? ""}`;
  const key = `${scope}|${buildReceiptsPath(filters)}`;

  const refresh = useCallback(async () => {
    const current = ++sequence.current;
    try {
      const list = fetchReceipts(filters, context);
      // Sem o filtro que o bloco liga, a própria lista já traz os totais dele: não há outro pedido.
      const [listData, byStatus, byMethod] = await Promise.all([
        list,
        filters.status ? fetchReceipts(withoutStatus(filters), context) : list,
        filters.method ? fetchReceipts(withoutMethod(filters), context) : list,
      ]);
      if (current !== sequence.current) return;
      setLoaded({ key, list: listData, byStatus, byMethod, at: new Date().toISOString() });
      setFailure(null);
    } catch (cause) {
      if (current !== sequence.current) return;
      const status = cause instanceof ApiError ? cause.status : 0;
      if (status >= 400 && status < 500 && status !== 408 && status !== 429) setLoaded(null);
      setFailure({ key, forbidden: status === 401 || status === 403, message: refusalMessageFor(cause) });
    }
    // `key` resume os filtros, a organização e a pessoa.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, context]);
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
      const file = await downloadReceipts(filters, format);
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
  const current = loaded?.key === key && !failed?.forbidden ? loaded : null;
  const status: ReceiptPageStatus = failed?.forbidden ? "forbidden" : current ? (current.list.items.length === 0 ? "empty" : "ready") : failed ? "error" : "loading";
  return {
    status, scopes, exportState, runExport, refresh, context,
    list: current?.list ?? null, byStatus: current?.byStatus ?? null, byMethod: current?.byMethod ?? null,
    stale: Boolean(current && failed), errorDetail: failed?.message ?? null, updatedAt: current?.at ?? null,
  };
}

function exportMessage(cause: unknown): string {
  if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) return "Seu perfil não pode gerar este arquivo.";
  if (cause instanceof Error && /preparado/.test(cause.message)) return cause.message;
  return refusalMessageFor(cause) ?? "Não foi possível gerar o arquivo. Tente de novo.";
}
