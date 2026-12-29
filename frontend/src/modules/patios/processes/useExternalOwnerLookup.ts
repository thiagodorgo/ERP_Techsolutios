import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError } from "../../../services/api/client";
import { getExternalLookupQuota, listExternalOwnerLookups, lookupExternalOwner } from "./processes.service";
import type { OwnerLookupCall, OwnerLookupResult, ProcessesApiContext, VehicleLookupQuota } from "./processes.types";

// B-LEG-M08-10b (10b2) — leituras e ação da consulta externa do proprietário. Só é montado para quem tem
// `parties:external_lookup`; o saldo (`/parties/external-lookups/me`) só é lido enquanto a ação existe (sem proprietário).
// A consulta é paga: UM POST por confirmação, sem repetição automática. O servidor é quem decide o que pode.

export type OwnerQuotaLoad = { readonly status: "loading" } | { readonly status: "ready"; readonly quota: VehicleLookupQuota } | { readonly status: "error" };
export type OwnerHistoryState = "carregando" | "sem_acesso" | "erro" | "pronto";

export type OwnerLookupNotice =
  | { readonly kind: "done"; readonly result: OwnerLookupResult }
  | { readonly kind: "provider_unavailable" | "daily_limit_reached" | "daily_limit_not_configured" | "plate_required" | "not_applied" | "unconfirmed" | "generic" };

export function useExternalOwnerLookup(context: ProcessesApiContext, processId: string, actionEnabled: boolean, onApplied: () => void) {
  const [state, setState] = useState<OwnerHistoryState>("carregando");
  const [items, setItems] = useState<readonly OwnerLookupCall[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [stale, setStale] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const [quotaLoad, setQuotaLoad] = useState<OwnerQuotaLoad>({ status: "loading" });
  const [consulting, setConsulting] = useState(false);
  const [notice, setNotice] = useState<OwnerLookupNotice | null>(null);
  const loadedOnce = useRef(false);
  const inFlight = useRef(false);
  const alive = useRef(true);
  const itemsRef = useRef<readonly OwnerLookupCall[]>([]);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const loadHistory = useCallback(async (): Promise<readonly OwnerLookupCall[] | null> => {
    try {
      const page = await listExternalOwnerLookups(context, processId);
      if (!alive.current) return null;
      loadedOnce.current = true;
      itemsRef.current = page.items;
      setItems(page.items);
      setHasMore(page.nextCursor !== null);
      setStale(false);
      setLastUpdatedAt(new Date().toISOString());
      setState("pronto");
      return page.items;
    } catch (error) {
      if (!alive.current) return null;
      if (error instanceof ApiError && (error.status === 403 || error.status === 404)) setState("sem_acesso");
      else if (loadedOnce.current) setStale(true);
      else setState("erro");
      return null;
    }
  }, [context, processId]);

  const loadQuota = useCallback(async () => {
    try {
      const quota = await getExternalLookupQuota(context);
      if (alive.current) setQuotaLoad(quota ? { status: "ready", quota } : { status: "error" });
    } catch {
      if (alive.current) setQuotaLoad({ status: "error" });
    }
  }, [context]);

  useEffect(() => { void loadHistory(); }, [loadHistory]);
  useEffect(() => {
    if (!actionEnabled) return;
    setQuotaLoad({ status: "loading" });
    void loadQuota();
  }, [actionEnabled, loadQuota]);

  const reload = useCallback(() => {
    if (!loadedOnce.current) setState("carregando");
    void loadHistory();
    if (actionEnabled) void loadQuota();
  }, [actionEnabled, loadHistory, loadQuota]);

  const consult = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    const before = new Set(itemsRef.current.map((item) => item.id));
    setConsulting(true);
    setNotice(null);
    try {
      const result = await lookupExternalOwner(context, processId);
      if (!alive.current) return;
      setNotice(result ? { kind: "done", result } : { kind: "unconfirmed" });
      // Sucesso: pessoas, saldo e histórico são relidos; a tela não presume o que o servidor gravou.
      onApplied();
      await Promise.all([loadHistory(), loadQuota()]);
    } catch (error) {
      if (!alive.current) return;
      const api = error instanceof ApiError ? error : null;
      const reason = api?.reason;
      if (api && (api.status === 404 || reason === "scope_forbidden")) {
        setState("sem_acesso");
      } else if (reason === "provider_unavailable" || reason === "daily_limit_reached" || reason === "daily_limit_not_configured" || reason === "plate_required") {
        setNotice({ kind: reason });
        await loadHistory();
      } else {
        // Sem resposta clara: o histórico do servidor diz se a chamada ficou registrada. Nunca se repete sozinho.
        const list = await loadHistory();
        const fresh = (list ?? []).find((item) => !before.has(item.id));
        setNotice(fresh?.application === "NOT_APPLIED" ? { kind: "not_applied" } : { kind: api && api.status >= 400 && api.status < 500 ? "generic" : "unconfirmed" });
      }
      onApplied();
      await loadQuota();
    } finally {
      inFlight.current = false;
      if (alive.current) setConsulting(false);
    }
  }, [context, processId, loadHistory, loadQuota, onApplied]);

  return { state, items, hasMore, stale, lastUpdatedAt, quotaLoad, consulting, notice, consult, reload };
}
