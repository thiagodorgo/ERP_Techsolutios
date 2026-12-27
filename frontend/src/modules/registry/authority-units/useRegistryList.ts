import { useCallback, useEffect, useRef, useState } from "react";

import { describeRegistryError, isAccessDenied } from "./authority-units.errors";
import type { RegistryApiContext } from "./authority-units.types";

export type RegistryList<T> = {
  /** Nulo enquanto nada foi lido: número nenhum aparece, nem zero. */
  readonly items: readonly T[] | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly denied: boolean;
  readonly lastUpdatedAt: string | null;
  readonly refresh: () => Promise<void>;
  readonly applySaved: (saved: T) => void;
};

/** Lista que sobrevive à queda da conexão e some quando o servidor nega o acesso. */
export function useRegistryList<T extends { readonly id: string }>(load: (context: RegistryApiContext) => Promise<readonly T[]>, context: RegistryApiContext): RegistryList<T> {
  const [state, setState] = useState<{ items: readonly T[] | null; error: string | null; denied: boolean; at: string | null }>({ items: null, error: null, denied: false, at: null });
  const [loading, setLoading] = useState(true);
  // Só a leitura mais nova vale: a que começou antes de uma gravação traria o registro velho de volta.
  const reading = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++reading.current;
    setLoading(true);
    try {
      const items = await load(context);
      if (mine === reading.current) setState({ items, error: null, denied: false, at: new Date().toISOString() });
    } catch (cause) {
      if (mine !== reading.current) return;
      if (isAccessDenied(cause)) setState({ items: null, error: null, denied: true, at: null });
      else setState((current) => ({ ...current, error: describeRegistryError(cause, "Verifique a conexão e tente de novo.") }));
    } finally {
      if (mine === reading.current) setLoading(false);
    }
  }, [context, load]);

  useEffect(() => {
    void refresh();
    return () => {
      reading.current += 1;
    };
  }, [refresh]);

  const applySaved = useCallback((saved: T) => {
    setState((current) => {
      if (!current.items) return current;
      const exists = current.items.some((item) => item.id === saved.id);
      return { ...current, items: exists ? current.items.map((item) => (item.id === saved.id ? saved : item)) : [...current.items, saved] };
    });
  }, []);

  return { items: state.items, error: state.error, denied: state.denied, lastUpdatedAt: state.at, loading, refresh, applySaved };
}
