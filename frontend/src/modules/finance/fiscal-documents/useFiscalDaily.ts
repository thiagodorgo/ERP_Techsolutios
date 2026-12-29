import { useCallback, useEffect, useRef, useState } from "react";

import { createLatestRequestGate } from "../../../hooks/latestRequestGate";
import { getFiscalDaily, type FiscalDocumentsFilterQuery } from "./fiscal-documents.service";
import type { FiscalApiContext, FiscalDaily } from "./fiscal-documents.types";

// B-LEG-M07-07 (07c) — as emissões por dia, relidas junto com a lista (`stamp`). `query` nula = período maior que o gráfico.

export type FiscalDailyState = { readonly status: "loading" | "failed" | "too-long" } | { readonly status: "ready"; readonly daily: FiscalDaily };

export function useFiscalDaily(context: FiscalApiContext, query: FiscalDocumentsFilterQuery | null, stamp: string | null): { readonly state: FiscalDailyState; readonly retry: () => void } {
  const key = JSON.stringify(query);
  const [read, setRead] = useState<{ readonly key: string; readonly daily: FiscalDaily | null } | null>(null);
  const gate = useRef(createLatestRequestGate()).current;
  const load = useCallback(async () => {
    const ticket = gate.begin();
    if (key === "null") return;
    const daily = await getFiscalDaily(context, JSON.parse(key) as FiscalDocumentsFilterQuery).catch(() => null);
    if (gate.isLatest(ticket)) setRead({ key, daily });
  }, [context, key, gate]);
  useEffect(() => {
    if (stamp !== null) void load();
  }, [load, stamp]);
  const retry = useCallback(() => {
    setRead(null);
    void load();
  }, [load]);
  if (query === null) return { state: { status: "too-long" }, retry };
  if (read?.key !== key) return { state: { status: "loading" }, retry };
  return { state: read.daily ? { status: "ready", daily: read.daily } : { status: "failed" }, retry };
}
