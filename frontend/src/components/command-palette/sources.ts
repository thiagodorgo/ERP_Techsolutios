import { useLayoutEffect } from "react";

// D-BUSCA-PADRAO — a tela aberta entrega à busca da barra lateral os itens dela (um gancho único, reutilizável). A fonte
// só usa leituras que a própria tela já faz, então permissão, organização e pátio continuam os do servidor.

export type PaletteItem = {
  readonly id: string;
  readonly label: string;
  /** Abre o detalhe do item na tela que o ofereceu. */
  readonly open: () => void;
};

export type PaletteSource = (query: string) => readonly PaletteItem[] | Promise<readonly PaletteItem[]>;

type Registration = { readonly search: PaletteSource; readonly minQuery: number };
type Registrations = ReadonlySet<Registration>;
const emptySources: Registrations = new Set();
let sources = emptySources;
const listeners = new Set<() => void>();
const MIN_QUERY = 2;
const MAX_ITEMS = 8;

export const getPaletteSources = (): Registrations => sources;
export const getServerPaletteSources = (): Registrations => emptySources;

export function subscribePaletteSources(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function setSources(next: Registrations): void {
  sources = next;
  for (const listener of listeners) listener();
}

/** `minQuery`: letras a partir das quais esta fonte responde (a lista de clientes procura com uma). */
export function registerPaletteSource(source: PaletteSource, minQuery = MIN_QUERY): () => void {
  // Uma reinscrição tem identidade própria, mesmo que reutilize o callback anterior.
  const registration = { search: source, minQuery };
  setSources(new Set([...sources, registration]));
  return () => {
    const next = new Set(sources);
    if (next.delete(registration)) setSources(next);
  };
}

/** Registra enquanto a tela está montada. `source` precisa ser estável (`useCallback`); `null` não registra. */
export function usePaletteSource(source: PaletteSource | null, minQuery = MIN_QUERY): void {
  useLayoutEffect(() => (source ? registerPaletteSource(source, minQuery) : undefined), [source, minQuery]);
}

/** As fontes que respondem ao texto digitado. Vazio = nada a procurar na tela. */
export const eligiblePaletteSources = (query: string, registered = sources): Registration[] => {
  const { length } = query.trim();
  return length ? [...registered].filter((source) => length >= source.minQuery) : [];
};

export type PaletteSearchResult = ReadonlyMap<Registration, PromiseSettledResult<readonly PaletteItem[]>>;

/** Consulta as fontes da tela e conserva a origem de cada resposta, inclusive das falhas. */
export async function searchPaletteItems(query: string, registered = sources): Promise<PaletteSearchResult> {
  const term = query.trim();
  const requested = eligiblePaletteSources(term, registered).filter((source) => sources.has(source));
  const found = await Promise.allSettled(requested.map(async ({ search }) => search(term)));
  return new Map(requested.flatMap((source, index) =>
    sources.has(source) ? [[source, found[index]!] as const] : [],
  ));
}

export function collectPaletteItems(found: PaletteSearchResult | null, registered = sources) {
  const current = [...registered].flatMap((source) => {
    const result = found?.get(source);
    return result ? [{ source, result }] : [];
  });
  return {
    // O registro só abre enquanto a tela que o ofereceu continua inscrita.
    items: current.flatMap(({ source, result }) => result.status === "fulfilled"
      ? result.value.map((item) => ({ ...item, open: () => { if (sources.has(source)) item.open(); } }))
      : []).slice(0, MAX_ITEMS),
    failed: current.some(({ result }) => result.status === "rejected"),
  };
}

export async function findPaletteItems(query: string): Promise<PaletteItem[]> {
  return collectPaletteItems(await searchPaletteItems(query)).items;
}
