import { useLayoutEffect, useSyncExternalStore } from "react";

// D-BUSCA-PADRAO — a tela aberta entrega à busca da barra lateral os itens dela (um gancho único, reutilizável). A fonte
// só usa leituras que a própria tela já faz, então permissão, organização e pátio continuam os do servidor.

export type PaletteItem = {
  readonly id: string;
  readonly label: string;
  /** Abre o detalhe do item na tela que o ofereceu. */
  readonly open: () => void;
};

export type PaletteSource = (query: string) => readonly PaletteItem[] | Promise<readonly PaletteItem[]>;

const sources = new Set<{ readonly search: PaletteSource }>();
const listeners = new Set<() => void>();
let revision = 0;
const MIN_QUERY = 2;
const MAX_ITEMS = 8;

export function registerPaletteSource(source: PaletteSource): () => void {
  const registration = { search: source };
  sources.add(registration);
  announceSourceChange();
  return () => {
    if (sources.delete(registration)) announceSourceChange();
  };
}

function announceSourceChange(): void {
  revision++;
  listeners.forEach((listener) => listener());
}

function subscribeToSources(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function usePaletteSourceRevision(): number {
  return useSyncExternalStore(subscribeToSources, () => revision, () => 0);
}

/** Registra enquanto a tela está montada. `source` precisa ser estável (`useCallback`); `null` não registra. */
export function usePaletteSource(source: PaletteSource | null): void {
  useLayoutEffect(() => (source ? registerPaletteSource(source) : undefined), [source]);
}

/** Os itens da tela aberta para o texto digitado. Fonte que falha fica de fora, sem derrubar o resto da busca. */
export async function findPaletteItems(query: string): Promise<PaletteItem[]> {
  const term = query.trim();
  if (term.length < MIN_QUERY) return [];
  const registrations = [...sources];
  const found = await Promise.allSettled(registrations.map(async ({ search }) => search(term)));
  return found.flatMap((result, index) => {
    const registration = registrations[index]!;
    if (!sources.has(registration) || result.status !== "fulfilled") return [];
    return result.value.map((item) => ({
      ...item,
      open: () => { if (sources.has(registration)) item.open(); },
    }));
  }).slice(0, MAX_ITEMS);
}
