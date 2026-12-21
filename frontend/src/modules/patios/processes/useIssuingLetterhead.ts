import { useEffect, useState } from "react";

import type { IssuingLetterhead } from "../../registry/branches/branches.types";
import { getIssuingLetterhead } from "./processes.service";
import type { ProcessesApiContext } from "./processes.types";

export type IssuingLetterheadState =
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly letterhead: IssuingLetterhead }
  | { readonly status: "unavailable" };

export type IssuingLetterheadDeps = {
  readonly getIssuingLetterhead: typeof getIssuingLetterhead;
};

const DEFAULT_DEPS: IssuingLetterheadDeps = { getIssuingLetterhead };

type LetterheadEntry<C> = {
  readonly context: C | undefined;
  readonly processId: string | null | undefined;
  readonly state: IssuingLetterheadState;
};

export function isIssuingLetterheadSettled(state: IssuingLetterheadState): boolean {
  return state.status !== "loading";
}

export async function loadIssuingLetterhead(
  context: ProcessesApiContext,
  processId: string,
  deps: IssuingLetterheadDeps = DEFAULT_DEPS,
): Promise<Extract<IssuingLetterheadState, { status: "ready" | "unavailable" }>> {
  try {
    return { status: "ready", letterhead: await deps.getIssuingLetterhead(context, processId) };
  } catch {
    return { status: "unavailable" };
  }
}

/** Uma tentativa por par (contexto, processo), sem conservar nem aceitar resposta atrasada do par anterior. */
export function useIssuingLetterhead<C extends ProcessesApiContext>(
  context: C | undefined,
  processId: string | null | undefined,
  deps: IssuingLetterheadDeps = DEFAULT_DEPS,
): IssuingLetterheadState {
  const enabled = Boolean(context && processId);
  const [entry, setEntry] = useState<LetterheadEntry<C>>({
    context,
    processId,
    state: enabled ? { status: "loading" } : { status: "idle" },
  });

  useEffect(() => {
    if (!context || !processId) {
      setEntry({ context, processId, state: { status: "idle" } });
      return;
    }
    let cancelled = false;
    setEntry({ context, processId, state: { status: "loading" } });
    void loadIssuingLetterhead(context, processId, deps).then((state) => {
      if (!cancelled) setEntry({ context, processId, state });
    });
    return () => {
      cancelled = true;
    };
    // `deps` é estável por chamada; contexto e processo formam a identidade da leitura.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [context, processId]);

  if (entry.context !== context || entry.processId !== processId) {
    return enabled ? { status: "loading" } : { status: "idle" };
  }
  return entry.state;
}
