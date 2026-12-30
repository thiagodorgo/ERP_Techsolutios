import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { countProcesses, getExitAggregates, listProcessesFromApi, ProcessExitError } from "./processes.service";
import type { ExitAggregates, ExitQueue, ProcessesData, ProcessesFilters } from "./processes.types";

// Hook de listagem de Processos de custódia. Carrega a janela (limit) uma vez; filtros de estado/pátio/placa são
// client-side na dense-list (mesmo padrão dos cadastros irmãos: yards/profiles/registry).
export function useProcesses(filters: ProcessesFilters) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const [data, setData] = useState<ProcessesData>({ items: [], pagination: { limit: 20, offset: 0, total: 0 }, source: "api" });
  const [loading, setLoading] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // B-LEG-M01-04 (04b, §7) — "acesso não permitido" e "desatualizado" como estados próprios. Desatualizado: havia
  // dado na tela e a atualização em segundo plano falhou; o dado fica, a faixa avisa.
  const [denied, setDenied] = useState(false);
  const [stale, setStale] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const loadedOnce = useRef(false);
  // Só a leitura mais nova entra: a resposta atrasada do filtro (ou da organização) anterior é descartada.
  const request = useRef(0);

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

  const refresh = useCallback(async (background = false) => {
    if (!activeContext) return;
    const id = ++request.current;

    if (background) setIsRefreshing(true);
    else setLoading(true);
    setError(null);
    const nextData = await listProcessesFromApi(context, filters);
    if (id !== request.current) return;
    const failed = nextData.source === "fallback";
    const deniedNow = failed && (nextData.fallbackStatus === 401 || nextData.fallbackStatus === 403);
    // A recusa vale até uma leitura boa: a queda em segundo plano que vier depois dela não vira "sem processos".
    setDenied((previous) => deniedNow || (failed && background && previous));
    if (failed && background && !deniedNow && loadedOnce.current) {
      setStale(true);
    } else {
      setData(nextData);
      setStale(false);
      if (failed) setError(nextData.fallbackReason ?? "Fallback local ativo.");
      else {
        loadedOnce.current = true;
        setLastUpdatedAt(new Date().toISOString());
      }
    }
    setLoading(false);
    setIsRefreshing(false);
  }, [activeContext, context, filters]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return {
    items: data.items,
    pagination: data.pagination,
    source: data.source,
    loading,
    isRefreshing,
    error,
    denied,
    stale,
    lastUpdatedAt,
    refresh,
  };
}

/**
 * B-LEG-M01-04 (04b, E-M.3) — contagens dos indicadores: cada chave é UMA consulta (`countProcesses`, limit=1) e o número
 * é o `pagination.total` dela. Nada de somar chaves. Enquanto carrega, a chave falta (undefined); erro/negado → null.
 */
export function useProcessCounts<K extends string>(specs: Readonly<Record<K, Partial<ProcessesFilters>>>, enabled = true, revision = 0, yardId = "") {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const [counts, setCounts] = useState<Partial<Record<K, number | null>>>({});
  const [loading, setLoading] = useState(false);
  const signature = JSON.stringify(specs);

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

  useEffect(() => {
    if (!activeContext || !enabled) return undefined;
    let active = true;
    const parsed = JSON.parse(signature) as Record<K, Partial<ProcessesFilters>>;
    const keys = Object.keys(parsed) as K[];
    setLoading(true);
    void Promise.all(keys.map(async (key) => [key, await countProcesses(context, yardId ? { yardId, ...parsed[key] } : parsed[key])] as const)).then((entries) => {
      if (!active) return;
      setCounts(Object.fromEntries(entries) as Partial<Record<K, number | null>>);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [activeContext, context, enabled, signature, revision, yardId]);

  return { counts, loading };
}

export type ExitAggregatesLoad =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly aggregates: ExitAggregates }
  | { readonly status: "unavailable" }
  | { readonly status: "forbidden" }
  | { readonly status: "error" };

/**
 * B-LEG-M01-01 (fatia 01c) — agregados da fila de saída (GET /impound-processes/exit-aggregates). Os números das análises
 * vêm prontos do servidor, com o mesmo recorte de pátio e organização da lista; a tela não soma. Modo sem servidor →
 * "unavailable" (sem dado do servidor); 403 → acesso não permitido; outro erro → erro com "tentar de novo".
 */
export function useExitAggregates(queue: ExitQueue, yardId: string, enabled = true) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const [load, setLoad] = useState<ExitAggregatesLoad>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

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

  useEffect(() => {
    if (!activeContext || !enabled) return undefined;
    let active = true;
    setLoad({ status: "loading" });
    getExitAggregates(context, queue, { yardId })
      .then((aggregates) => {
        if (active) setLoad(aggregates ? { status: "ready", aggregates } : { status: "unavailable" });
      })
      .catch((error: unknown) => {
        if (!active) return;
        setLoad(error instanceof ProcessExitError && (error.status === 401 || error.status === 403) ? { status: "forbidden" } : { status: "error" });
      });
    return () => {
      active = false;
    };
  }, [activeContext, context, enabled, queue, yardId, attempt]);

  const retry = useCallback(() => setAttempt((current) => current + 1), []);
  return { load, retry };
}
