import { useCallback, useEffect, useMemo, useState } from "react";

import { useAuth } from "../../providers/AuthProvider";
import { useTenantContext } from "../../providers/TenantProvider";
import { listLegacyImportIssues } from "./legacy-archive.service";
import { emptyLegacyHoldsData, type LegacyArchiveApiContext, type LegacyHoldsData } from "./legacy-archive.types";

// B-LEG-M14-08 — área de espera (fila de decisão humana). GET /legacy-import/issues (tenant-scoped; read + tela).
export function useLegacyHolds() {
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
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async (background = false) => {
    if (!context.tenantId) return;
    if (!background) setLoading(true);
    setData(await listLegacyImportIssues(context));
    setLoading(false);
  }, [context]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { data, loading, refresh, context };
}
