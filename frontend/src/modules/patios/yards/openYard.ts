import { useEffect, useSyncExternalStore } from "react";

// B-SIDEBAR-NOME-PATIO — o pátio que está aberto na tela, contado por quem já o leu (a página do pátio) ao menu lateral.
// Sem leitura nova no shell. O registro leva a organização e o pátio: o menu só usa o nome se os dois forem os da tela.

export type OpenYard = { readonly tenantId: string; readonly id: string; readonly name: string };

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

export function useAnnounceOpenYard(tenantId: string | undefined, yard: { readonly id: string; readonly name: string } | null | undefined): void {
  const id = yard?.id;
  const name = yard?.name;
  useEffect(() => {
    if (!tenantId || !id || !name) return undefined;
    publish({ tenantId, id, name });
    return () => publish(null);
  }, [tenantId, id, name]);
}

export function useOpenYard(): OpenYard | null {
  return useSyncExternalStore(subscribe, () => open, () => null);
}
