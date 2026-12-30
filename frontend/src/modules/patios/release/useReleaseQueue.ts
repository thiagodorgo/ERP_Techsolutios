import { useCallback, useEffect, useState } from "react";

import type { DenseListSort } from "../../../components/dense-list";
import { isMockMode } from "../../../config/env";
import { ApiError, apiRequest } from "../../../services/api/client";
import { adaptProcessesResponse } from "../processes/processes.adapter";
import type { ImpoundStatus, ProcessesApiContext, ProcessListItem } from "../processes/processes.types";
import { releaseQueueQuery, type ReleaseQueueOutputFilters } from "./release-queue-output.service";
import { adaptQueueTotals, type QueueStatusTotals } from "./release-queue-totals";
import { releaseQueueStatuses } from "./release.adapter";

const SORT_FIELDS: Record<string, string> = {
  vehicle: "vehicle_plate",
  brand: "vehicle_brand",
  model: "vehicle_model",
  color: "vehicle_color",
  owner: "release_owner",
  status: "status",
  enteredAt: "entered_at",
  authority: "origin_authority",
};

type QueuePage = {
  readonly items: readonly ProcessListItem[];
  readonly total: number;
  readonly totals: Partial<Record<ImpoundStatus, QueueStatusTotals>>;
};

const EMPTY: QueuePage = { items: [], total: 0, totals: {} };

export async function readReleaseQueue(
  context: ProcessesApiContext,
  filters: ReleaseQueueOutputFilters,
  page: { readonly limit: number; readonly offset?: number; readonly sort?: DenseListSort },
  withTotals: boolean,
  signal?: AbortSignal,
): Promise<QueuePage> {
  if (isMockMode()) return EMPTY;
  const query = releaseQueueQuery(filters);
  query.set("release_queue", "true");
  query.set("limit", String(page.limit));
  if (page.offset) query.set("offset", String(page.offset));
  if (withTotals) query.set("queue_totals", "true");
  if (page.sort && SORT_FIELDS[page.sort.key]) {
    query.set("sort_by", SORT_FIELDS[page.sort.key]!);
    query.set("sort_dir", page.sort.dir);
  }
  const response = await apiRequest<unknown>(`/impound-processes?${query}`, { ...context, signal });
  const { items, pagination } = adaptProcessesResponse(response);
  const totals: QueuePage["totals"] = {};
  if (withTotals) {
    for (const status of releaseQueueStatuses(filters.includeEligible)) {
      const count = adaptQueueTotals(response, status);
      if (!count) throw new Error("Não foi possível carregar os totais das liberações.");
      totals[status] = count;
    }
  }
  return { items, total: pagination.total, totals };
}

type QueueSelection = {
  readonly filters: ReleaseQueueOutputFilters;
  readonly limit: number;
  readonly offset: number;
  readonly sort: DenseListSort;
  readonly hasFilter: boolean;
};

type QueueRead = {
  readonly context: ProcessesApiContext;
  readonly selection: QueueSelection;
  readonly page: QueuePage;
  readonly summary: QueuePage;
  readonly updatedAt: string | null;
  readonly denied: boolean;
  readonly error: boolean;
  readonly stale: boolean;
};

export function useReleaseQueue(context: ProcessesApiContext, selection: QueueSelection, enabled: boolean) {
  const [read, setRead] = useState<QueueRead | null>(null);
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((value) => value + 1), []);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const { filters, hasFilter, limit, offset, sort } = selection;
    const pageRequest = readReleaseQueue(context, filters, { limit, offset, sort }, !hasFilter, controller.signal);
    const summaryRequest = hasFilter
      ? readReleaseQueue(context, { includeEligible: filters.includeEligible, search: filters.search }, { limit: 1 }, true, controller.signal)
      : pageRequest;
    void Promise.all([pageRequest, summaryRequest]).then(([page, summary]) => {
      if (controller.signal.aborted) return;
      setRead({ context, selection, page, summary, updatedAt: new Date().toISOString(), denied: false, error: false, stale: false });
    }).catch((cause: unknown) => {
      if (controller.signal.aborted) return;
      controller.abort();
      const denied = cause instanceof ApiError && (cause.status === 401 || cause.status === 403);
      setRead((previous) => {
        if (!denied && previous?.context === context && previous.selection === selection && previous.updatedAt) {
          return { ...previous, stale: true };
        }
        return { context, selection, page: EMPTY, summary: EMPTY, updatedAt: null, denied, error: !denied, stale: false };
      });
    });
    return () => controller.abort();
  }, [context, enabled, selection, version]);

  const current = enabled && read?.context === context && read.selection === selection ? read : null;
  return {
    page: current?.page ?? EMPTY,
    summary: current?.summary ?? EMPTY,
    loading: enabled && !current && !isMockMode(),
    denied: current?.denied ?? false,
    error: current?.error ?? false,
    stale: current?.stale ?? false,
    lastUpdatedAt: current?.updatedAt ?? null,
    refresh,
  };
}
