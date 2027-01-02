import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "../../../../services/api/client";
import { listRemovals, REMOVALS_PAGE_LIMIT } from "../../../patios/requests/requests.service";
import type { RemovalItem } from "../../../patios/requests/requests.types";
import type { OperationsMapApiContext } from "../operations-map.types";

export type MapRemovalsState = {
  readonly items: readonly RemovalItem[];
  readonly status: "loading" | "ready" | "error" | "forbidden" | "disabled";
  readonly stale: boolean;
  readonly lastUpdatedAt?: string;
};

export function canReadMapRemovals(context: OperationsMapApiContext): boolean {
  return Boolean(context.permissions?.includes("authority_removals:read") &&
    context.permissions.includes("screen:patios.authorityRemovals"));
}

/** Falhar numa página invalida a leitura inteira; nunca publicar uma contagem parcial. */
export async function listAllMapRemovals(context: OperationsMapApiContext, signal?: AbortSignal): Promise<readonly RemovalItem[]> {
  if (!canReadMapRemovals(context)) return [];
  const items: RemovalItem[] = [];
  const seen = new Set<string>();
  let offset = 0;
  for (;;) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const page = await listRemovals(context, { status: "RECEIVED" }, REMOVALS_PAGE_LIMIT, signal, offset);
    if (page.items.length === 0 && offset < page.total) throw new Error("incomplete_removals_page");
    for (const item of page.items) {
      if (seen.has(item.id)) throw new Error("unstable_removals_page");
      seen.add(item.id);
      if (item.status === "RECEIVED") items.push(item);
    }
    offset += page.items.length;
    if (offset >= page.total) return items;
  }
}

const NO_REMOVALS: readonly RemovalItem[] = [];

export function useMapRemovals(context: OperationsMapApiContext, enabled = true, managed = false) {
  const allowed = enabled && canReadMapRemovals(context);
  const empty: MapRemovalsState = { items: NO_REMOVALS, status: allowed ? "loading" : "disabled", stale: false };
  const [snapshot, setSnapshot] = useState<{ context: OperationsMapApiContext; state: MapRemovalsState }>();
  const currentContext = useRef(context);
  currentContext.current = context;
  const inFlight = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    if (!allowed || currentContext.current !== context) return;
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    try {
      const items = await listAllMapRemovals(context, controller.signal);
      if (controller.signal.aborted || currentContext.current !== context) return;
      setSnapshot({ context, state: { items, status: "ready", stale: false, lastUpdatedAt: new Date().toISOString() } });
    } catch (error) {
      if (controller.signal.aborted || currentContext.current !== context) return;
      const denied = error instanceof ApiError && [401, 403].includes(error.status);
      setSnapshot((previous) => ({ context, state: !denied && previous?.context === context && previous.state.lastUpdatedAt
        ? { ...previous.state, status: "error", stale: true }
        : { items: [], status: denied ? "forbidden" : "error", stale: false } }));
    } finally {
      if (inFlight.current === controller) inFlight.current = null;
    }
  }, [allowed, context]);

  useEffect(() => {
    if (!managed) void refresh();
    const timer = allowed && !managed ? setInterval(() => { if (!inFlight.current) void refresh(); }, 30_000) : undefined;
    return () => { inFlight.current?.abort(); clearInterval(timer); };
  }, [allowed, managed, refresh]);

  return { ...(allowed && snapshot?.context === context ? snapshot.state : empty), refresh };
}
