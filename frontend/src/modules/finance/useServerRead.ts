import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError } from "../../services/api/client";

// B-LEG-M04-07 — uma leitura do servidor com os estados da tela. `scope` é o recorte inteiro (organização e filtros): ao
// mudar, o dado anterior sai na hora e a resposta atrasada do recorte antigo é descartada. Releitura em segundo plano que
// falha mantém o dado e liga `stale`; sem dado, é erro (nunca vazio). 403 fecha a leitura.

export type ServerReadStatus = "loading" | "ready" | "error" | "forbidden";

export type ServerRead<T> = {
  readonly data: T | null;
  readonly status: ServerReadStatus;
  readonly stale: boolean;
  readonly lastUpdatedAt: string | null;
  readonly refresh: () => Promise<void>;
};

type Held<T> = Omit<ServerRead<T>, "refresh"> & { readonly scope: string };

const waiting = (scope: string) => ({ scope, data: null, status: "loading", stale: false, lastUpdatedAt: null }) as const;

export function useServerRead<T>(scope: string, load: () => Promise<T>, enabled = true): ServerRead<T> {
  const [held, setHeld] = useState<Held<T>>(() => waiting(scope));
  const loader = useRef(load);
  loader.current = load;
  const sequence = useRef(0);

  const refresh = useCallback(async () => {
    if (!enabled) return;
    const mine = ++sequence.current;
    setHeld((current) => (current.scope === scope && current.data !== null ? current : waiting(scope)));
    try {
      const data = await loader.current();
      if (mine === sequence.current) setHeld({ scope, data, status: "ready", stale: false, lastUpdatedAt: new Date().toISOString() });
    } catch (error) {
      if (mine !== sequence.current) return;
      const forbidden = error instanceof ApiError && error.status === 403;
      setHeld((current) =>
        !forbidden && current.scope === scope && current.data !== null
          ? { ...current, stale: true }
          : { ...waiting(scope), status: forbidden ? "forbidden" : "error" },
      );
    }
  }, [scope, enabled]);

  useEffect(() => {
    void refresh();
    return () => {
      sequence.current += 1;
    };
  }, [refresh]);

  const { data, status, stale, lastUpdatedAt } = held.scope === scope ? held : waiting(scope);
  return { data, status, stale, lastUpdatedAt, refresh };
}
