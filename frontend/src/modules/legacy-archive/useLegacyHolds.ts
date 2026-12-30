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

  const [data, setData] = useState<LegacyHoldsData>(() => emptyLegacyHoldsData("mock"));
  const [dataContext, setDataContext] = useState<LegacyArchiveApiContext>();
  const request = useRef(0);
  const [loading, setLoading] = useState(false);
  const issueCode = filter.issueCode;

  const refresh = useCallback(async (background = false) => {
    if (!context.tenantId) return;
    const id = ++request.current;
    if (!background) setLoading(true);
    const result = await listLegacyImportIssues(context, issueCode ? { issueCode } : {});
    if (id === request.current) {
      setData(result);
      setDataContext(context);
      setLoading(false);
    }
  }, [context, issueCode]);

  useEffect(() => {
    void refresh();
    return () => { request.current++; };
  }, [refresh]);

  return { data, loading, refresh, context, matchingOrganization: dataContext === context };
}
