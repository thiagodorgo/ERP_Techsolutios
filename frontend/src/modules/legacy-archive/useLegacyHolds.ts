import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "../../providers/AuthProvider";
import { useTenantContext } from "../../providers/TenantProvider";
import { listLegacyImportIssues } from "./legacy-archive.service";
import { emptyLegacyHoldsData, type LegacyArchiveApiContext, type LegacyHoldsData, type LegacyHoldsFilter } from "./legacy-archive.types";

// B-LEG-M14-08 — área de espera (fila de decisão humana). GET /legacy-import/issues (tenant-scoped; read + tela).
// B-GRV-CARGA-EXCLUIDOS F5 — o filtro do cartão de motivo é NO SERVIDOR: `filter.issueCode` vira `issue_code` na
// query e a resposta traz a lista E o `summary` do mesmo recorte. A dependência é o valor primitivo (nunca a
// identidade do objeto) para que renderizações seguidas não repitam a leitura.
export function useLegacyHolds(filter: LegacyHoldsFilter = {}) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const context = useMemo<LegacyArchiveApiContext>(
    () => ({
      token: session?.accessToken,
      tenantId: activeContext?.tenantId,
      branchId: activeContext?.branchId,
      role: activeContext?.role,
      permissions: activeContext?.permissions,
    }),
    [activeContext, session?.accessToken],
  );

  const { batchId, issueCode, origin, situation } = filter;
  const [result, setResult] = useState<{
    readonly context: LegacyArchiveApiContext;
    readonly batchId?: string;
    readonly issueCode?: string;
    readonly origin?: LegacyHoldsFilter["origin"];
    readonly situation?: LegacyHoldsFilter["situation"];
    readonly data: LegacyHoldsData;
  } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const sequence = useRef(0);
  const current = result?.context === context && result.batchId === batchId && result.issueCode === issueCode
    && result.origin === origin && result.situation === situation ? result.data : null;
  const data = current ?? emptyLegacyHoldsData("mock");
  const loading = Boolean(context.tenantId) && (refreshing || current === null);

  const refresh = useCallback(async (background = false) => {
    const request = ++sequence.current;
    if (!context.tenantId) return;
    if (!background) setRefreshing(true);
    const snapshot = await listLegacyImportIssues(context, { batchId, issueCode, origin, situation });
    if (sequence.current !== request) return;
    setResult({ context, batchId, issueCode, origin, situation, data: snapshot });
    setRefreshing(false);
  }, [batchId, context, issueCode, origin, situation]);

  useEffect(() => {
    void refresh();
    return () => { sequence.current += 1; };
  }, [refresh]);

  return { data, loading, refresh, context, matchingOrganization: current !== null };
}
