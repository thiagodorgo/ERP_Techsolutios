import { useEffect, useRef, useState } from "react";
import { ApiError } from "../../services/api/client";
import { changeAppMapSettings, getAppMapSettings, type AppMapGroup, type AppMapMode, type AppMapSettings } from "./navigation-settings.service";

export function useAppMapSettings() {
  const [data, setData] = useState<AppMapSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadedAt, setLoadedAt] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [forbidden, setForbidden] = useState(false);
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    let current = true;
    const controller = new AbortController();
    setLoading(true); setError(null); setLoadFailed(false);
    getAppMapSettings(controller.signal).then(value => { if (current) { setData(value); setLoadedAt(new Date().toISOString()); setForbidden(false); } })
      .catch((cause: unknown) => { if (current) { setLoadFailed(true); setForbidden(cause instanceof ApiError && [401, 403].includes(cause.status)); } })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; controller.abort(); };
  }, [attempt]);
  async function save(group: AppMapGroup, mode: AppMapMode, reason: string): Promise<boolean> {
    if (inFlight.current) return false;
    inFlight.current = true; setSaving(true); setError(null);
    try {
      const updated = await changeAppMapSettings(group.id, mode, group.version, reason);
      if (mounted.current) setData(current => current ? { ...current, groups: current.groups.map(item => item.id === group.id ? updated : item) } : current);
      return true;
    } catch (cause) {
      if (mounted.current) {
        setError(cause instanceof ApiError && cause.status === 409 ? "A configuração mudou. Recarregue a lista antes de confirmar novamente." : "Não foi possível confirmar a alteração. Recarregue para conferir a situação atual.");
        if (cause instanceof ApiError && [401, 403].includes(cause.status)) setForbidden(true);
      }
      return false;
    } finally { inFlight.current = false; if (mounted.current) setSaving(false); }
  }
  // A recarga que falha não apaga o que já estava na tela: avisa que pode estar desatualizado.
  return { data, loading, error, loadedAt, stale: loadFailed && data !== null, forbidden, saving, save, reload: () => setAttempt(value => value + 1) };
}
