import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { createLatestRequestGate } from "../../../hooks/latestRequestGate";
import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { ApiError } from "../../../services/api/client";
import { getStatement } from "./charges.service";
import type { ChargeStatementView } from "./charges.types";

// Hook da guia de débitos. Carrega GET /charges/statement e auto-atualiza em segundo plano (o motor de diárias
// acumula por job — a memória de cálculo muda mesmo sem ação do operador). D-007: mock → null (guia vazia honesta).
export function useStatement(processId: string | undefined) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();

  const canRead = can("charging:read") && can("screen:impound_charges");
  const canProject = can("charging:project") && canRead;

  const [statement, setStatement] = useState<ChargeStatementView | null>(null);
  const statementIdentity = `${session?.user.id ?? ""}/${activeContext?.tenantId ?? ""}/${activeContext?.branchId ?? ""}/${processId ?? ""}`;
  const loadedIdentity = useRef<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [stale, setStale] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const lastUpdatedAtRef = useRef<string | null>(null);
  const projectionIdentity = canProject ? statementIdentity : null;
  const [projection, setProjection] = useState<{ identity: string | null; date?: string }>({ identity: projectionIdentity });
  const asOfDate = projection.identity === projectionIdentity ? projection.date : undefined;
  if (projection.identity !== projectionIdentity) {
    setProjection({ identity: projectionIdentity });
  }
  const setAsOfDate = (date: string | undefined) => {
    if (projectionIdentity !== null) setProjection({ identity: projectionIdentity, date });
  };
  // Só a leitura mais nova vale: o auto-refresh que saiu ANTES do "Registrar encargo" e volta DEPOIS não pode
  // pintar a guia sem o encargo recém-lançado (demo 02/11).
  const gate = useRef(createLatestRequestGate()).current;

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

  const reload = useCallback(
    async (background = false) => {
      if (!processId || !activeContext || !canRead) return;
      const ticket = gate.begin();
      if (!background) setLoading(true);
      setError(null);
      try {
        const next = await getStatement(context, processId, canProject ? asOfDate : undefined);
        if (!gate.isLatest(ticket)) return;
        setStatement(next);
        loadedIdentity.current = statementIdentity;
        setDenied(false);
        setStale(false);
        lastUpdatedAtRef.current = new Date().toISOString();
        setLastUpdatedAt(lastUpdatedAtRef.current);
      } catch (err) {
        if (!gate.isLatest(ticket)) return;
        if (err instanceof ApiError && (err.status === 403 || err.status === 401)) {
          setDenied(true);
        } else if (background && lastUpdatedAtRef.current) {
          setStale(true);
        } else {
          setError("Não foi possível carregar a guia de débitos.");
        }
      } finally {
        if (gate.isLatest(ticket)) {
          setLoading(false);
          setLoaded(true);
        }
      }
    },
    [processId, activeContext, canRead, canProject, asOfDate, context, gate, statementIdentity],
  );

  useEffect(() => {
    void reload();
    return gate.invalidate;
  }, [gate, reload]);

  useAutoRefresh(reload, { enabled: Boolean(processId && activeContext && canRead) });

  // Leitura concluída da organização, da filial e do processo atuais. Sem isto, `statement: null` é "não se sabe".
  const canShowStatement = canRead && !denied && loadedIdentity.current === statementIdentity;
  const read = canShowStatement && !loading && !error && !stale;

  return { statement: canShowStatement ? statement : null, read, loading, error, denied: denied || !canRead, loaded, reload, stale, lastUpdatedAt, canRead, canProject, asOfDate, setAsOfDate };
}
