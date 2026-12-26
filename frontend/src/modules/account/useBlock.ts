// B-CONFIGURACOES-USUARIO — um bloco de Minhas configurações que lê do servidor, com carregando, erro e acesso negado
// próprios: a falha de um não derruba os outros.
import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError } from "../../services/api/client";
import type { AccountContext } from "./account.service";

export type Block<T> = {
  readonly data: T | null;
  readonly failure: "error" | "forbidden" | null;
  readonly reload: () => Promise<void>;
};

export function useBlock<T>(context: AccountContext, load: (context: AccountContext) => Promise<T>): Block<T> {
  const [state, setState] = useState<Pick<Block<T>, "data" | "failure">>({ data: null, failure: null });
  const sequence = useRef(0);

  const reload = useCallback(async () => {
    const call = ++sequence.current;
    try {
      const data = await load(context);
      if (call === sequence.current) setState({ data, failure: null });
    } catch (error) {
      if (call !== sequence.current) return;
      const forbidden = error instanceof ApiError && (error.status === 401 || error.status === 403);
      setState((current) => ({ data: forbidden ? null : current.data, failure: forbidden ? "forbidden" : "error" }));
    }
  }, [context, load]);

  useEffect(() => {
    void reload();
    return () => {
      sequence.current += 1;
    };
  }, [reload]);

  return { ...state, reload };
}
