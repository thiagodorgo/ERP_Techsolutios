import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { createLatestRequestGate } from "../../../hooks/latestRequestGate";
import { useAutoRefresh } from "../../../hooks/useAutoRefresh";
import { useAuth } from "../../../providers/AuthProvider";
import { usePermissions } from "../../../providers/PermissionProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { ApiError } from "../../../services/api/client";
import { getLegacyGate } from "../legacy-billing/legacy-billing.service";
import type { LegacyGate } from "../legacy-billing/legacy-billing.types";
import { mergeReleaseCheck, SCREEN_OPERATION_DENIED_MESSAGE } from "./release.adapter";
import { getRelease } from "./release.service";
import type { ReleaseCheckDto, ReleaseDto } from "./release.types";

const NO_CHECKS: ReleaseCheckDto[] = [];

// Hook da liberação em curso. GET /impound-processes/:id/release (impound:read) + auto-refresh em segundo plano
// (a diária acumula por job; o dossiê muda mesmo sem ação do operador). 404 release_not_found → null (EmptyState
// honesto: "Nenhuma liberação em andamento"). D-007: mock → null.
export function useRelease(processId: string | undefined) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const { can } = usePermissions();

  const canRead = can("impound:read");

  // De qual organização e processo são os dados guardados. Ao navegar de um processo para outro sem recarregar, o que é
  // do anterior (telefone e endereço inclusive) deixa de valer no mesmo desenho, sem esperar a resposta nova.
  const identity = `${activeContext?.tenantId ?? ""}/${processId ?? ""}`;
  const identityRef = useRef(identity);
  identityRef.current = identity;
  const [loadedIdentity, setLoadedIdentity] = useState<string | null>(null);
  // Processo da última leitura que DEU CERTO: só ela pode continuar na tela quando a atualização automática falha.
  const goodIdentity = useRef<string | null>(null);
  const current = loadedIdentity === identity;

  const [release, setRelease] = useState<ReleaseDto | null>(null);
  const [checks, setChecks] = useState<ReleaseCheckDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const [stale, setStale] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const [deniedDetail, setDeniedDetail] = useState<string | null>(null);
  // Só a leitura mais nova vale: uma resposta antiga (auto-refresh, recarga anterior) que chega depois não pinta de
  // novo o estado de ANTES de uma gravação.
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

  // Devolve a liberação que passou a valer na tela; `undefined` = a leitura falhou ou uma mais nova tomou o lugar dela.
  const reload = useCallback(
    async (background = false): Promise<ReleaseDto | null | undefined> => {
      if (!processId || !activeContext || !canRead) return undefined;
      // Recarga pedida por uma ação do processo anterior: não lê nem descarta a leitura do atual.
      if (identity !== identityRef.current) return undefined;
      const ticket = gate.begin();
      if (!background) setLoading(true);
      setError(null);
      try {
        const view = await getRelease(context, processId);
        if (!gate.isLatest(ticket) || identity !== identityRef.current) return undefined;
        goodIdentity.current = identity;
        setRelease(view?.data ?? null);
        setChecks(view?.checks ?? []);
        setDenied(false);
        setStale(false);
        setLastUpdatedAt(new Date().toISOString());
        return view?.data ?? null;
      } catch (err) {
        if (!gate.isLatest(ticket) || identity !== identityRef.current) return undefined;
        if (goodIdentity.current !== identity) {
          setRelease(null);
          setChecks([]);
        }
        if (err instanceof ApiError && (err.status === 403 || err.status === 401)) {
          setDenied(true);
          setDeniedDetail(err.reason === "screen_permission_required" ? SCREEN_OPERATION_DENIED_MESSAGE : null);
        } else if (background && goodIdentity.current === identity) {
          // Queda momentânea: o que já foi lido continua na tela, com o aviso, e o que a pessoa digitou não se perde.
          setStale(true);
        } else {
          setError("Não foi possível carregar a liberação deste processo.");
        }
        return undefined;
      } finally {
        if (gate.isLatest(ticket) && identity === identityRef.current) {
          setLoading(false);
          setLoadedIdentity(identity);
        }
      }
    },
    [processId, activeContext, canRead, context, gate, identity],
  );

  // Aplica o requisito como o SERVIDOR o gravou (resposta do POST) e descarta as leituras que já estavam em voo.
  const applyCheck = useCallback(
    (saved: ReleaseCheckDto) => {
      gate.invalidate();
      setChecks((current) => mergeReleaseCheck(current, saved));
    },
    [gate],
  );

  // Aplica o que o SERVIDOR respondeu à gravação, com a versão nova. O que falta para autorizar só vem na leitura.
  const applyRelease = useCallback(
    (saved: ReleaseDto | null) => {
      gate.invalidate();
      setRelease((current) => (saved && current?.id === saved.id ? { ...saved, approval: current.approval, approvalUndo: current.approvalUndo } : current));
    },
    [gate],
  );

  useEffect(() => {
    void reload();
  }, [reload]);

  const refresh = useCallback(async (background?: boolean): Promise<void> => void (await reload(background)), [reload]);
  useAutoRefresh(refresh, { enabled: Boolean(processId && activeContext && canRead) });

  return {
    release: current ? release : null,
    checks: current ? checks : NO_CHECKS,
    loading: loading || (!current && canRead),
    error: current ? error : null,
    denied: (current && denied) || !canRead,
    deniedDetail,
    stale: current && stale,
    lastUpdatedAt,
    loaded: current,
    reload,
    applyCheck,
    applyRelease,
  };
}

/**
 * B-LEG-M03-04c — a conferência do que o sistema antigo já cobrou, para abrir ou fechar os gestos da saída definitiva.
 * `view` nulo depois de lido = não deu para confirmar: a saída fica fechada, com nova tentativa.
 */
export function useLegacyBilledPeriod(processId: string) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const token = session?.accessToken;
  const identity = `${activeContext?.tenantId ?? ""}/${processId}`;
  const [entry, setEntry] = useState<{ readonly identity: string; readonly view: LegacyGate | null } | null>(null);
  const gate = useRef(createLatestRequestGate()).current;

  const reload = useCallback(async (): Promise<void> => {
    if (!activeContext?.tenantId) return;
    const ticket = gate.begin();
    const { tenantId, branchId, role, permissions } = activeContext;
    const view = await getLegacyGate({ token, tenantId, branchId, role, permissions }, processId).catch(() => null);
    if (gate.isLatest(ticket)) setEntry({ identity, view });
  }, [activeContext, gate, identity, processId, token]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const current = entry?.identity === identity ? entry : null;
  return { view: current?.view ?? null, loaded: current !== null, reload };
}
