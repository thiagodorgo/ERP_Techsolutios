import { useEffect, useSyncExternalStore } from "react";

// D-BUSCA-PADRAO — a tela aberta entrega à busca da barra lateral os itens dela (um gancho único, reutilizável). A fonte
// só usa leituras que a própria tela já faz, então permissão, organização e pátio continuam os do servidor.

export type PaletteItem = {
  readonly id: string;
  readonly label: string;
  /** Abre o detalhe do item na tela que o ofereceu. */
  readonly open: () => void;
};

export type PaletteSource = (query: string) => readonly PaletteItem[] | Promise<readonly PaletteItem[]>;

const sources = new Set<PaletteSource>();
const MIN_QUERY = 2;
const MAX_ITEMS = 8;

const subscribers = new Set<() => void>();
let revision = 0;

function subscribeToSources(listener: () => void): () => void {
  subscribers.add(listener);
  return () => void subscribers.delete(listener);
}

function notifySourceChange(): void {
  revision += 1;
  for (const listener of subscribers) listener();
}

/** Invalidates already displayed results when the active routes, filters or permissions change. */
export function usePaletteSourceRevision(): number {
  return useSyncExternalStore(subscribeToSources, () => revision, () => 0);
}

export function registerPaletteSource(source: PaletteSource): () => void {
  sources.add(source);
  notifySourceChange();
  return () => {
    if (sources.delete(source)) notifySourceChange();
  };
}

/** Registra enquanto a tela está montada. `source` precisa ser estável (`useCallback`); `null` não registra. */
export function usePaletteSource(source: PaletteSource | null): void {
  useEffect(() => (source ? registerPaletteSource(source) : undefined), [source]);
}

/** Os itens da tela aberta para o texto digitado. Fonte que falha fica de fora, sem derrubar o resto da busca. */
export async function findPaletteItems(query: string): Promise<PaletteItem[]> {
  const term = query.trim();
  if (term.length < MIN_QUERY) return [];
  const requested = [...sources];
  const found = await Promise.allSettled(requested.map(async (source) => source(term)));
  return found.flatMap((result, index) =>
    result.status === "fulfilled" && sources.has(requested[index]!) ? result.value : [],
  ).slice(0, MAX_ITEMS);
}
