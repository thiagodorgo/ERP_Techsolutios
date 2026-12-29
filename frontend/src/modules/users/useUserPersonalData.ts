import { useCallback, useEffect, useRef, useState } from "react";

import { listPersonalDataStatus } from "./users.service";
import type { UserPersonalPending } from "./personal-data-status";
import type { UsersApiContext } from "./users.types";

type State = {
  readonly key: string;
  readonly status: "loading" | "ready" | "error";
  readonly pending: ReadonlyMap<string, UserPersonalPending>;
};

const EMPTY: ReadonlyMap<string, UserPersonalPending> = new Map();

/** As pendências da organização e pessoa atuais. Resposta de outro contexto é descartada; falha é erro, nunca lista vazia. */
export function useUserPersonalData(context: UsersApiContext, key: string) {
  const [state, setState] = useState<State>({ key, status: "loading", pending: EMPTY });
  const request = useRef(0);
  const reload = useCallback(async () => {
    const seq = ++request.current;
    try {
      const pending = await listPersonalDataStatus(context);
      if (seq === request.current) setState({ key, status: "ready", pending });
    } catch {
      if (seq === request.current) setState({ key, status: "error", pending: EMPTY });
    }
  }, [key, context]);
  useEffect(() => {
    void reload();
  }, [reload]);
  const current = state.key === key ? state : { key, status: "loading" as const, pending: EMPTY };
  return { ...current, reload };
}
