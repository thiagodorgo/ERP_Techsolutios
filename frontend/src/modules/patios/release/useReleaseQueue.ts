import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { listProcessesFromApi } from "../processes/processes.service";
import type { ImpoundStatus, ProcessesApiContext, ProcessesData, ProcessListItem } from "../processes/processes.types";
import { releaseQueueStatuses } from "./release.adapter";

// B-LEG-M10-05 (05d) — a fila de Liberações pedida ao servidor POR SITUAÇÃO. Antes a tela pegava os primeiros 100 processos
// de qualquer situação e separava a fila no navegador: com mais de 100 processos na organização, liberação em andamento
// sumia da fila. Cada situação agora é uma leitura própria, com o total do servidor (`pagination.total`).
const PAGE_LIMIT = 100;
const MAX_PAGES = 5;

type StatusRead = { readonly items: readonly ProcessListItem[]; readonly read: number; readonly total: number };
export type ReleaseQueueTotals = Partial<Record<ImpoundStatus, { readonly read: number; readonly total: number }>>;
type QueueData = { readonly items: readonly ProcessListItem[]; readonly totals: ReleaseQueueTotals };

const EMPTY: QueueData = { items: [], totals: {} };

async function readStatus(context: ProcessesApiContext, status: ImpoundStatus): Promise<StatusRead | ProcessesData> {
  const rows: ProcessListItem[] = [];
  let total = 0;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const data = await listProcessesFromApi(context, { status, limit: PAGE_LIMIT, offset: page * PAGE_LIMIT });
    if (data.source === "fallback") return data;
    rows.push(...data.items);
    total = data.pagination.total;
    if (data.items.length < PAGE_LIMIT || rows.length >= total) break;
  }
  return { items: rows.filter((row) => row.status === status), read: rows.length, total };
}

export function useReleaseQueue(includeEligible: boolean) {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const [data, setData] = useState<QueueData>(EMPTY);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const [stale, setStale] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const loadedOnce = useRef(false);
  const request = useRef(0);

  const context = useMemo<ProcessesApiContext>(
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
    if (!background) setLoading(true);
    setError(null);
    const statuses = releaseQueueStatuses(includeEligible);
    const reads = await Promise.all(statuses.map((status) => readStatus(context, status)));
    // Resposta atrasada (outra organização, caixa marcada depois ou tela fechada) não entra.
    if (id !== request.current) return;
    const failures = reads.filter((read): read is ProcessesData => "source" in read);
    const deniedNow = failures.some((read) => read.fallbackStatus === 401 || read.fallbackStatus === 403);
    // A recusa vale até uma leitura boa: a queda em segundo plano que vier depois dela não vira "sem processos".
    setDenied((previous) => deniedNow || (failures.length > 0 && background && previous));
    if (failures.length > 0) {
      if (background && !deniedNow && loadedOnce.current) setStale(true);
      else {
        setData(EMPTY);
        setStale(false);
        setError(failures[0]!.fallbackReason ?? "Não foi possível consultar a fila de liberações.");
      }
    } else {
      const good = reads as readonly StatusRead[];
      setData({
        items: good.flatMap((read) => read.items),
        totals: Object.fromEntries(statuses.map((status, index) => [status, { read: good[index]!.read, total: good[index]!.total }])),
      });
      setStale(false);
      loadedOnce.current = true;
      setLastUpdatedAt(new Date().toISOString());
    }
    setLoading(false);
  }, [activeContext, context, includeEligible]);

  useEffect(() => {
    void refresh();
    return () => {
      request.current += 1;
    };
  }, [refresh]);

  return { ...data, loading, error, denied, stale, lastUpdatedAt, refresh };
}
