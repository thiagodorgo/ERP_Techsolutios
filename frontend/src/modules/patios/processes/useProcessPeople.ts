import { useCallback, useEffect, useRef, useState } from "react";

import { endProcessPartyRole, listProcessParties, listProcessPartyInsights, registerProcessParty } from "./processes.service";
import type { ProcessPartyDto, ProcessPartyInsight, ProcessesApiContext, RegisterProcessPartyBody } from "./processes.types";

export function useProcessPeople(context: ProcessesApiContext, processId: string) {
  const [items, setItems] = useState<ProcessPartyDto[]>([]);
  const [insights, setInsights] = useState<ProcessPartyInsight[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const [stale, setStale] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savingCode, setSavingCode] = useState<string | null>(null);
  const request = useRef(0);
  const loaded = useRef(false);

  const reload = useCallback(async () => {
    const current = ++request.current;
    if (!loaded.current) setLoading(true);
    setError(null);
    try {
      const [nextItems, nextInsights] = await Promise.all([
        listProcessParties(context, processId),
        listProcessPartyInsights(context, processId),
      ]);
      if (current !== request.current) return;
      setItems(nextItems);
      setInsights(nextInsights);
      setDenied(false);
      setStale(false);
      loaded.current = true;
    } catch (cause) {
      if (current !== request.current) return;
      const status = cause && typeof cause === "object" && "status" in cause ? (cause as { status?: number }).status : undefined;
      if (status === 401 || status === 403) setDenied(true);
      else if (loaded.current) setStale(true);
      else setError("Não foi possível carregar as pessoas do processo.");
    } finally {
      if (current === request.current) setLoading(false);
    }
  }, [context, processId]);

  useEffect(() => {
    void reload();
    return () => { request.current += 1; };
  }, [reload]);

  const register = async (body: RegisterProcessPartyBody) => {
    setSaving(true);
    setSavingCode(body.role);
    setError(null);
    try {
      await registerProcessParty(context, processId, body);
      await reload();
    } finally {
      setSaving(false);
      setSavingCode(null);
    }
  };
  const end = async (roleId: string) => {
    setSaving(true);
    setSavingCode(roleId);
    setError(null);
    try {
      await endProcessPartyRole(context, processId, roleId);
      await reload();
    } finally {
      setSaving(false);
      setSavingCode(null);
    }
  };
  return { items, insights, loading, error, denied, stale, reload, register, end, saving, savingCode };
}
