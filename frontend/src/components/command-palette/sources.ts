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

const sources = new Map<PaletteSource, number>();
const MIN_QUERY = 2;
const MAX_ITEMS = 8;

export function registerPaletteSource(source: PaletteSource, minQuery = MIN_QUERY): () => void {
  sources.set(source, minQuery);
  return () => void sources.delete(source);
}

/** Registra enquanto a tela está montada. `source` precisa ser estável (`useCallback`); `null` não registra. */
export function usePaletteSource(source: PaletteSource | null, minQuery = MIN_QUERY): void {
  useEffect(() => (source ? registerPaletteSource(source, minQuery) : undefined), [source, minQuery]);
}

/** Os itens da tela aberta e a indicação de falha, preservando resultados das demais fontes. */
export async function findPaletteItems(query: string, onError?: () => void): Promise<PaletteItem[]> {
  const term = query.trim();
  const eligible = [...sources].filter(([, minQuery]) => term.length >= minQuery);
  const found = await Promise.allSettled(eligible.map(async ([source]) => source(term)));
  if (found.some((result) => result.status === "rejected")) onError?.();
  return found.flatMap((result) => (result.status === "fulfilled" ? result.value : [])).slice(0, MAX_ITEMS);
}
