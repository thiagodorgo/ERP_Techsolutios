import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { ApiError } from "../../../services/api/client";
import { getPatiosDashboardSummary } from "./dashboard.service";
import type { PatiosDashboardSummary } from "./dashboard.types";

// Hook do painel gerencial dos Pátios (/patios/painel). GET /patios/dashboard/summary sob impound:read (REUSADA).
// Auto-refresh em segundo plano (mesmo padrão dos demais painéis de Pátios: a diária/ocupação mudam sem ação do
// operador). "Acesso não permitido" e "desatualizado" (dados carregados que a última atualização não confirmou)
// são estados de primeira classe — nunca um spinner infinito nem um número fabricado.
export function usePatiosDashboardSummary() {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();

  const canRead = can("impound:read");

  const [summary, setSummary] = useState<PatiosDashboardSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [stale, setStale] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);

  const context = useMemo(
    () => ({
      token: session?.accessToken,
      tenantId: activeContext?.tenantId,
      branchId: activeContext?.branchId,
      role: activeContext?.role,
      permissions: activeContext?.permissions,
    }),
    [activeContext, session?.accessToken],
  );

  // O painel na tela é de UMA organização: na troca, o anterior sai antes de o novo chegar.
  const loadedTenant = useRef<string | null>(null);

  const reload = useCallback(
    async (background = false) => {
      if (!activeContext || !canRead) return;
      if (loadedTenant.current !== null && loadedTenant.current !== activeContext.tenantId) {
        loadedTenant.current = null;
        setSummary(null);
        setDenied(false);
        setStale(false);
      }
      if (!background) setLoading(true);
      setError(null);
      try {
        const next = await getPatiosDashboardSummary(context);
        setSummary(next);
        loadedTenant.current = activeContext.tenantId;
        setDenied(false);
        setStale(false);
        setUpdatedAt(new Date());
      } catch (err) {
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
          setDenied(true);
          setSummary(null);
        } else {
          setError("Não foi possível carregar o painel gerencial dos pátios.");
          // Dados carregados anteriormente seguem em tela, marcados como desatualizados (§7).
          setStale(loadedTenant.current === activeContext.tenantId);
        }
      } finally {
        setLoading(false);
        setLoaded(true);
      }
    },
    [activeContext, canRead, context],
  );

  useEffect(() => {
    void reload();
  }, [reload]);

  useAutoRefresh(() => reload(true), { enabled: Boolean(activeContext && canRead) });

  return { summary, loading, error, denied: denied || !canRead, loaded, stale, updatedAt, reload };
}
