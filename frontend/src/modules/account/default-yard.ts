// B-CONFIGURACOES-USUARIO (d2) — o pátio padrão de quem entrou, lido pelas listas do dia a dia. Quem preenche é o shell, a
// partir das preferências da conta (o servidor só devolve pátio que a pessoa ainda alcança). O padrão só ESTREITA a lista:
// filtro que veio no endereço, ou que a pessoa escolheu (inclusive "Todos os pátios"), vence.
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";

import { useAuth } from "../../providers/AuthProvider";
import { useTenantContext } from "../../providers/TenantProvider";

type DefaultYard = { readonly owner: string; readonly yardId: string };

let stored: DefaultYard | null = null;
const listeners = new Set<() => void>();

/** `owner` é a pessoa na organização (`useAccount().key`): o pátio de um nunca vale para outro. */
export function setDefaultYard(owner: string, yardId: string | undefined): void {
  if (yardId ? stored?.owner === owner && stored.yardId === yardId : stored === null) return;
  stored = yardId ? { owner, yardId } : null;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const snapshot = () => stored;

/**
 * Aplica o pátio padrão uma vez, quando a lista já conhece os pátios da pessoa (`yardIds`). Ao trocar de pessoa ou de
 * organização, o pátio que estava ligado sai (`apply("")`) e o padrão da nova entra.
 * Devolve o pátio padrão que vale aqui e `markChosen`, para a lista avisar que a pessoa mexeu no filtro.
 */
export function useDefaultYardFilter({ yardIds, explicit = false, apply }: {
  readonly yardIds: readonly string[];
  readonly explicit?: boolean;
  readonly apply: (yardId: string) => void;
}): { readonly defaultYardId: string | null; readonly markChosen: () => void } {
  const { session } = useAuth();
  const { activeContext } = useTenantContext();
  const owner = `${session?.user?.id ?? ""}:${activeContext?.tenantId ?? ""}`;
  const current = useSyncExternalStore(subscribe, snapshot, snapshot);
  const defaultYardId = current?.owner === owner && yardIds.includes(current.yardId) ? current.yardId : null;
  const settled = useRef(explicit);
  const lastOwner = useRef(owner);
  const applyRef = useRef(apply);
  applyRef.current = apply;

  useEffect(() => {
    if (lastOwner.current !== owner) {
      lastOwner.current = owner;
      settled.current = false;
      applyRef.current("");
    }
    if (settled.current || !defaultYardId) return;
    settled.current = true;
    applyRef.current(defaultYardId);
  }, [owner, defaultYardId]);

  const markChosen = useCallback(() => {
    settled.current = true;
  }, []);
  return { defaultYardId, markChosen };
}
