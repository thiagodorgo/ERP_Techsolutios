import { useEffect, useSyncExternalStore } from "react";

// B-SIDEBAR-NOME-PATIO — o pátio que está aberto na tela, contado por quem já o leu (a página do pátio) ao menu lateral.
// Sem leitura nova no shell. O registro leva a organização e o pátio: o menu só usa o nome se os dois forem os da tela.
// Leva também QUANDO o dado foi pedido: entre dois nomes do mesmo pátio vale o do pedido mais novo, nunca o da resposta
// que chegou por último.

/** A leitura que trouxe um dado: a organização que a pediu e a ordem do pedido. */
export type ReadStamp = { readonly tenantId: string; readonly seq: number };
export type OpenYard = ReadStamp & { readonly id: string; readonly name: string };

let sequence = 0;
/** Carimbo de um pedido, tirado ANTES de enviá-lo. */
export function stampRequest(): number {
  return ++sequence;
}

let open: OpenYard | null = null;
const listeners = new Set<() => void>();

function publish(next: OpenYard | null) {
  open = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function useAnnounceOpenYard(read: ReadStamp | null | undefined, yard: { readonly id: string; readonly name: string } | null | undefined): void {
  const id = yard?.id;
  const name = yard?.name;
  const tenantId = read?.tenantId;
  const seq = read?.seq;
  useEffect(() => {
    if (!tenantId || !seq || !id || !name) return undefined;
    publish({ tenantId, seq, id, name });
    return () => publish(null);
  }, [tenantId, seq, id, name]);
}

export function useOpenYard(): OpenYard | null {
  return useSyncExternalStore(subscribe, () => open, () => null);
}
