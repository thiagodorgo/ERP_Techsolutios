import { useEffect } from "react";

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
const subscribers = new Set<() => void>();
let revision = 0;
const MIN_QUERY = 2;
const MAX_ITEMS = 8;

export function subscribePaletteSources(listener: () => void): () => void {
  subscribers.add(listener);
  return () => void subscribers.delete(listener);
}

export function paletteSourcesRevision(): number {
  return revision;
}

function notifySourcesChanged(): void {
  revision += 1;
  subscribers.forEach((listener) => listener());
}

export function registerPaletteSource(source: PaletteSource): () => void {
  sources.add(source);
  notifySourcesChanged();
  return () => {
    if (sources.delete(source)) notifySourcesChanged();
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
  const startedAt = paletteSourcesRevision();
  const found = await Promise.allSettled([...sources].map(async (source) => source(term)));
  if (startedAt !== paletteSourcesRevision()) return [];
  return found.flatMap((result) => (result.status === "fulfilled" ? result.value : [])).slice(0, MAX_ITEMS);
}
