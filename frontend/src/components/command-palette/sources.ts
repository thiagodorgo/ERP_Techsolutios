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

export type PaletteSearchResult = {
  readonly items: PaletteItem[];
  readonly failed: boolean;
};

/** Busca os itens da tela aberta e informa se alguma consulta falhou. */
export async function searchPaletteItems(query: string): Promise<PaletteSearchResult> {
  const term = query.trim();
  if (term.length < MIN_QUERY) return { items: [], failed: false };
  const requested = [...sources];
  const found = await Promise.allSettled(requested.map(async ({ search }) => search(term)));
  const current = found.filter((_, index) => sources.has(requested[index]!));
  return {
    items: found.flatMap((result, index) => {
      const registration = requested[index]!;
      if (!sources.has(registration) || result.status !== "fulfilled") return [];
      return result.value.map((item) => ({
        ...item,
        open: () => { if (sources.has(registration)) item.open(); },
      }));
    }).slice(0, MAX_ITEMS),
    failed: current.some((result) => result.status === "rejected"),
  };
}

export async function findPaletteItems(query: string): Promise<PaletteItem[]> {
  return (await searchPaletteItems(query)).items;
}
