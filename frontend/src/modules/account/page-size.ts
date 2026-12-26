// B-CONFIGURACOES-USUARIO — "Itens por página" de quem entrou, lido pelas listas padrão (`useDenseList`). Quem preenche é
// o shell, a partir das preferências da conta; sem escolha, cada lista segue o padrão dela.
import { useSyncExternalStore } from "react";

let preferred: number | undefined;
const listeners = new Set<() => void>();

export function setPreferredPageSize(next: number | undefined): void {
  if (next === preferred) return;
  preferred = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const snapshot = () => preferred;

export function usePreferredPageSize(): number | undefined {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
