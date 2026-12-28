import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useAuth } from "../../../providers/AuthProvider";
import { useTenantContext } from "../../../providers/TenantProvider";
import { listProcessesFromApi } from "../processes/processes.service";
import type { ImpoundStatus, ProcessesApiContext, ProcessesData, ProcessesFilters, ProcessListItem } from "../processes/processes.types";
import { fetchQueueTotals, type QueueStatusTotals } from "./release-queue-totals";
import { releaseQueueStatuses } from "./release.adapter";

// B-LEG-M10-05 (05d) — a fila de Liberações pedida ao servidor POR SITUAÇÃO. Antes a tela pegava os primeiros 100 processos
// de qualquer situação e separava a fila no navegador: com mais de 100 processos na organização, liberação em andamento
// sumia da fila. Cada situação agora é uma leitura própria, com o total do servidor (`pagination.total`).
const PAGE_LIMIT = 100;
const MAX_PAGES = 5;

type StatusRead = { readonly items: readonly ProcessListItem[]; readonly read: number; readonly total: number };
export type ReleaseQueueTotals = Partial<Record<ImpoundStatus, { readonly read: number; readonly total: number }>>;
/** Totais contados no servidor, só das situações com mais processos do que a tela lê. */
export type ReleaseQueueServerTotals = Partial<Record<ImpoundStatus, QueueStatusTotals>>;
type QueueData = { readonly items: readonly ProcessListItem[]; readonly totals: ReleaseQueueTotals; readonly serverTotals: ReleaseQueueServerTotals };
/** O recorte que o servidor sabe fazer na lista: pátio, autoridade ou com restrição. */
export type ReleaseQueueSlice = Pick<Partial<ProcessesFilters>, "yardId" | "authority" | "restrictionType">;

const EMPTY: QueueData = { items: [], totals: {}, serverTotals: {} };

async function readStatus(context: ProcessesApiContext, status: ImpoundStatus, slice: ReleaseQueueSlice = {}): Promise<StatusRead | ProcessesData> {
  const rows: ProcessListItem[] = [];
  let total = 0;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const data = await listProcessesFromApi(context, { ...slice, status, limit: PAGE_LIMIT, offset: page * PAGE_LIMIT });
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
      const cut = statuses.filter((_, index) => good[index]!.total > good[index]!.read);
      const counted = await Promise.all(cut.map((status) => fetchQueueTotals(context, status)));
      if (id !== request.current) return;
      setData({
        serverTotals: Object.fromEntries(cut.flatMap((status, index) => (counted[index] ? [[status, counted[index]]] : []))),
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

  return { ...data, context, loading, error, denied, stale, lastUpdatedAt, refresh };
}

/**
 * As linhas de um filtro nas situações cortadas, pedidas ao servidor: o processo pode estar além do que a fila leu.
 * `items: null` = ainda não chegou, falhou ou não há o que pedir; aí valem as linhas já lidas, e a tela diz quantas faltam.
 */
export function useReleaseQueueSlice(context: ProcessesApiContext, statuses: readonly ImpoundStatus[], slice: ReleaseQueueSlice | null, version: string | null) {
  const wanted = slice && statuses.length > 0 ? JSON.stringify({ statuses, slice }) : null;
  const [read, setRead] = useState<{ readonly wanted: string; readonly items: readonly ProcessListItem[] | null } | null>(null);
  useEffect(() => {
    if (!wanted) return undefined;
    let active = true;
    const { statuses: asked, slice: filters } = JSON.parse(wanted) as { statuses: ImpoundStatus[]; slice: ReleaseQueueSlice };
    void Promise.all(asked.map((status) => readStatus(context, status, filters))).then((reads) => {
      if (!active) return;
      const failed = reads.some((item) => "source" in item);
      // A recarga que falha não tira as linhas do mesmo filtro que já estavam na tela.
      setRead((previous) => (failed && previous?.wanted === wanted ? previous : { wanted, items: failed ? null : reads.flatMap((item) => item.items) }));
    });
    return () => {
      active = false;
    };
  }, [context, version, wanted]);
  // A recarga da fila repete o pedido sem tirar da tela as linhas do mesmo filtro.
  const current = read && read.wanted === wanted ? read : null;
  return { items: current?.items ?? null, loading: wanted !== null && current === null };
}
