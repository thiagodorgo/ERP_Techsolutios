import { useCallback, useEffect, useRef, useState } from "react";

import { listActiveYards } from "./authority-credentials.service";
import type { AuthorityCredentialApiContext, YardOption } from "./authority-credentials.types";

export type ActiveYards = { readonly yards: readonly YardOption[] | null; readonly failed: boolean; readonly allowed: boolean; readonly reload: () => void };

/** Os pátios ativos que o servidor deixa a pessoa ver. `yards` nulo = ainda lendo, falhou ou sem permissão. */
export function useActiveYards(context: AuthorityCredentialApiContext, allowed: boolean): ActiveYards {
  const [yards, setYards] = useState<readonly YardOption[] | null>(null);
  const [failed, setFailed] = useState(false);
  // A resposta que chega depois de fechar, ou de outra leitura, é descartada.
  const reading = useRef(0);

  const load = useCallback(async () => {
    const mine = ++reading.current;
    setFailed(false); setYards(null);
    try {
      const active = await listActiveYards(context);
      if (mine === reading.current) setYards(active);
    } catch {
      if (mine === reading.current) setFailed(true);
    }
  }, [context]);
  useEffect(() => {
    if (allowed) void load();
    return () => { reading.current += 1; };
  }, [allowed, load]);

  return { yards, failed, allowed, reload: () => void load() };
}
